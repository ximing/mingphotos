import { fileIo as fs } from '@kit.CoreFileKit'
import { image } from '@kit.ImageKit'
import { faceDetector } from '@kit.CoreVisionKit'
import { framePeople, PhotoCrop } from '../core/Framing'
import type { Region } from '../core/Framing'

// The UI and form processes have independent, short-lived caches. No face
// records, features, image contents or derived crops are written to disk.
const crops = new Map<string, PhotoCrop>()
let pending: Promise<void> = Promise.resolve()
let generation: number = 0

function key(path: string, aspect: number): string { return path + ':' + aspect }

export function cachedCrop(path: string, aspect: number): PhotoCrop | undefined {
  return crops.get(key(path, aspect))
}

export function resetCrops(): void {
  generation++
  crops.clear()
}

export function supportsFocus(): boolean {
  try { return canIUse('SystemCapability.AI.Face.Detector') } catch (_) { return false }
}

async function inspectPreview(path: string, aspect: number): Promise<PhotoCrop> {
  const file = fs.openSync(path, fs.OpenMode.READ_ONLY)
  let source: image.ImageSource | undefined
  let pixels: image.PixelMap | undefined
  try {
    source = image.createImageSource(file.fd)
    const info = await source.getImageInfo()
    const w = info.size.width, h = info.size.height
    if (!(w > 0 && h > 0 && w <= 16384 && h <= 16384)) return new PhotoCrop()
    const scale = Math.min(1, 640 / Math.max(w, h))
    pixels = await source.createPixelMap({
      desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
      desiredSize: {width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale))}
    })
    const size = (await pixels.getImageInfo()).size
    const faces = await faceDetector.detect({pixelMap: pixels})
    const regions: Region[] = []
    for (const f of faces) {
      if (f.probability >= 0.65 && f.rect) {
        regions.push({left: f.rect.left, top: f.rect.top, width: f.rect.width, height: f.rect.height})
      }
    }
    return framePeople(size.width, size.height, aspect, regions)
  } finally {
    if (pixels) { try { await pixels.release() } catch (_) {} }
    if (source) { try { await source.release() } catch (_) {} }
    try { fs.closeSync(file) } catch (_) {}
  }
}

async function scan(paths: string[], aspect: number, active: () => boolean, epoch: number): Promise<void> {
  const current = (): boolean => generation === epoch && active()
  if (!current() || paths.every((p: string) => !!cachedCrop(p, aspect))) return
  let initialized = false
  try {
    initialized = await faceDetector.init()
    if (!initialized) return
    for (const path of paths) {
      if (!current()) break
      if (cachedCrop(path, aspect)) continue
      let crop = new PhotoCrop()
      try { crop = await inspectPreview(path, aspect) } catch (_) {}
      if (!current()) break
      crops.set(key(path, aspect), crop)
      if (crops.size > 64) {
        for (const first of crops.keys()) { crops.delete(first); break }
      }
    }
  } finally {
    if (initialized) { try { await faceDetector.release() } catch (_) {} }
  }
}

// The detector is process-wide. Bound work to the current card window, not
// the full recommendation pool. Only one decoded preview is held at a time.
export async function prepareCrops(paths: string[], aspect: number, active: () => boolean): Promise<void> {
  const epoch = generation
  let expired = false
  const current = (): boolean => !expired && active()
  pending = pending.then(() => scan(paths.slice(0, 5), aspect, current, epoch)).catch(() => {})
  // A slow or unavailable detector must not hold a card update hostage.
  let timeout = -1
  const budget = new Promise<void>((resolve) => {
    timeout = setTimeout(() => { expired = true; resolve() }, 1600)
  })
  try { await Promise.race([pending, budget]) } finally { clearTimeout(timeout) }
}
