import { common } from '@kit.AbilityKit'
import { util } from '@kit.ArkTS'
import { fileIo as fs } from '@kit.CoreFileKit'
import { image } from '@kit.ImageKit'
import { media } from '@kit.MediaKit'
import { Frame, isSessionExpired } from './Library'
import { discardAsync, exists, Library, saveFileAsync } from './Media'
import {
  exifWall,
  MOMENT_MAX_IMAGE_BYTES,
  MOMENT_MAX_VIDEO_BYTES,
  MOMENT_MAX_VIDEO_SECONDS,
  MomentCoords,
  MomentExifHints,
  parseExifCoordinate,
  validCoords
} from './MomentModel'
import { checkVideoLimits, inferVideoMime, PreparedMedia } from './MomentTransfer'

export interface PreparedPhotoResult {
  media: PreparedMedia
  wall?: number
  coords?: MomentCoords
}

interface ImageExifResult {
  wall?: number
  coords?: MomentCoords
}

interface PackedImage {
  path: string
  size: number
}

interface VideoProbeResult {
  seconds: number
  mime: string
  posterPath?: string
  posterSize?: number
}

export function momentStageDir(ctx: common.UIAbilityContext): string {
  const dir = ctx.cacheDir + '/moment-stage'
  try {
    if (!exists(dir)) fs.mkdirSync(dir)
  } catch (_) {
    throw new Error('无法创建临时缓存目录，请检查设备可用空间')
  }
  return dir
}

export async function cleanMomentStage(ctx: common.UIAbilityContext): Promise<void> {
  const dir = ctx.cacheDir + '/moment-stage'
  if (!exists(dir)) return
  try {
    const names = await fs.listFile(dir)
    for (let i = 0; i < names.length; i++) {
      await discardAsync(dir + '/' + names[i])
    }
  } catch (_) {}
}

export async function discardPreparedMedia(items: PreparedMedia[]): Promise<void> {
  for (let i = 0; i < items.length; i++) {
    await discardAsync(items[i].path)
    if (items[i].posterPath) await discardAsync(items[i].posterPath!)
  }
}

function stagePath(stageDir: string, prefix: string, ext: string): string {
  return stageDir + '/' + prefix + '-' + util.generateRandomUUID() + ext
}

function isGifBuffer(data: ArrayBuffer): boolean {
  if (data.byteLength < 6) return false
  const v = new DataView(data)
  return v.getUint32(0) === 0x47494638
}

async function readImageProperty(source: image.ImageSource, key: image.PropertyKey): Promise<string> {
  try {
    return (await source.getImageProperty(key)) || ''
  } catch (_) {
    return ''
  }
}

async function extractImageExif(source: image.ImageSource): Promise<ImageExifResult> {
  const info: ImageExifResult = {}
  info.wall = exifWall(await readImageProperty(source, image.PropertyKey.DATE_TIME_ORIGINAL)) ??
    exifWall(await readImageProperty(source, image.PropertyKey.DATE_TIME_DIGITIZED)) ??
    exifWall(await readImageProperty(source, image.PropertyKey.DATE_TIME))
  const lat = parseExifCoordinate(await readImageProperty(source, image.PropertyKey.GPS_LATITUDE),
    await readImageProperty(source, image.PropertyKey.GPS_LATITUDE_REF))
  const lng = parseExifCoordinate(await readImageProperty(source, image.PropertyKey.GPS_LONGITUDE),
    await readImageProperty(source, image.PropertyKey.GPS_LONGITUDE_REF))
  const candidate: MomentCoords = { lat: lat, lng: lng }
  if (validCoords(candidate)) info.coords = candidate
  return info
}

async function packPixelsToJpeg(pixels: image.PixelMap, destPath: string, quality: number): Promise<number> {
  const packer = image.createImagePacker()
  let file: fs.File | undefined
  let keep = false
  try {
    file = await fs.open(destPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC)
    await packer.packToFile(pixels, file.fd, { format: 'image/jpeg', quality: quality })
    const size = (await fs.stat(file.fd)).size
    if (size < 1) throw new Error('压缩后的图片为空')
    keep = true
    return size
  } finally {
    if (file) await fs.close(file).catch(() => {})
    await packer.release().catch(() => {})
    if (!keep) await discardAsync(destPath)
  }
}

async function encodeImageSourceToJpeg(
  src: image.ImageSource,
  stageDir: string,
  maxEdge: number
): Promise<PackedImage> {
  let pixels: image.PixelMap | undefined
  try {
    const info = await src.getImageInfo()
    const longEdge = Math.max(info.size.width, info.size.height)
    const ratio = longEdge > 0 ? Math.min(1, maxEdge / longEdge) : 1
    pixels = await src.createPixelMap({
      editable: true,
      desiredSize: {
        width: Math.max(1, Math.round(info.size.width * ratio)),
        height: Math.max(1, Math.round(info.size.height * ratio))
      }
    })
    const orientation = await readImageProperty(src, image.PropertyKey.ORIENTATION)
    if (['6', '5', '7', 'Right-top', 'Left-top', 'Right-bottom'].includes(orientation)) await pixels.rotate(90)
    if (['3', 'Bottom-right'].includes(orientation)) await pixels.rotate(180)
    if (['8', 'Left-bottom'].includes(orientation)) await pixels.rotate(270)
    if (['2', '5', 'Top-right', 'Left-top'].includes(orientation)) await pixels.flip(true, false)
    if (['4', '7', 'Bottom-left', 'Right-bottom'].includes(orientation)) await pixels.flip(false, true)
    const dest = stagePath(stageDir, 'img', '.jpg')
    let size = await packPixelsToJpeg(pixels, dest, 85)
    if (size > MOMENT_MAX_IMAGE_BYTES) {
      size = await packPixelsToJpeg(pixels, dest, 72)
    }
    if (size > MOMENT_MAX_IMAGE_BYTES) {
      await discardAsync(dest)
      throw new Error('压缩后的图片仍超过 Moment 的 10 MB 上限')
    }
    return { path: dest, size: size }
  } finally {
    await pixels?.release().catch(() => {})
  }
}

async function copyLocalOriginal(library: Library, frame: Frame): Promise<ArrayBuffer | undefined> {
  if (frame.video() || frame.sharedAlbum || frame.team || frame.sample) return undefined
  const granted = await library.local.original(frame)
  if (!granted) return undefined
  let file: fs.File | undefined
  try {
    file = await fs.open(granted, fs.OpenMode.READ_ONLY)
    const stat = await fs.stat(file.fd)
    if (stat.size < 1 || stat.size > 45 * 1024 * 1024) return undefined
    const buf = new ArrayBuffer(stat.size)
    const read = await fs.read(file.fd, buf, { offset: 0, length: stat.size })
    if (read !== stat.size) return undefined
    return buf
  } catch (_) {
    return undefined
  } finally {
    if (file) await fs.close(file).catch(() => {})
  }
}

export async function preparePhotoForMoment(
  library: Library,
  frame: Frame,
  stageDir: string,
  isActive: () => boolean
): Promise<PreparedPhotoResult> {
  if (!isActive()) throw new Error('已取消发布')
  let bytes: ArrayBuffer | undefined = await copyLocalOriginal(library, frame)
  if (!bytes) {
    const preferFull = frame.size === 0 || frame.size <= 45 * 1024 * 1024
    try {
      bytes = await library.data(frame, preferFull ? 'full' : 'xl')
    } catch (e) {
      if (isSessionExpired(e)) throw e as Error
      if (!preferFull) throw e as Error
      bytes = await library.data(frame, 'xl')
    }
  }
  if (!isActive()) throw new Error('已取消发布')
  if (isGifBuffer(bytes) && bytes.byteLength <= MOMENT_MAX_IMAGE_BYTES) {
    const gifPath = stagePath(stageDir, 'img', '.gif')
    await saveFileAsync(gifPath, bytes)
    return {
      media: {
        key: frame.selectionKey(),
        kind: 'image',
        path: gifPath,
        mime: 'image/gif',
        size: bytes.byteLength
      }
    }
  }
  let src: image.ImageSource | undefined
  try {
    src = image.createImageSource(bytes)
    const exif = await extractImageExif(src)
    const packed = await encodeImageSourceToJpeg(src, stageDir, 2048)
    return {
      media: {
        key: frame.selectionKey(),
        kind: 'image',
        path: packed.path,
        mime: 'image/jpeg',
        size: packed.size
      },
      wall: exif.wall,
      coords: exif.coords
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('10 MB')) throw e
    throw new Error('无法处理图片「' + frame.name + '」，请重试')
  } finally {
    await src?.release().catch(() => {})
  }
}

async function generatePosterFromNas(library: Library, frame: Frame, stageDir: string): Promise<PackedImage | undefined> {
  for (const size of ['xl', 'm']) {
    let src: image.ImageSource | undefined
    try {
      const bytes = await library.data(frame, size)
      src = image.createImageSource(bytes)
      return await encodeImageSourceToJpeg(src, stageDir, 1280)
    } catch (_) {
      // Try next thumbnail tier or fall back to local frame extraction.
    } finally {
      await src?.release().catch(() => {})
    }
  }
  return undefined
}

async function probeVideoAndPoster(
  videoPath: string,
  fallbackMime: string,
  fallbackSeconds: number,
  stageDir: string,
  needPoster: boolean
): Promise<VideoProbeResult> {
  let file: fs.File | undefined
  let extractor: media.AVMetadataExtractor | undefined
  let framePixels: image.PixelMap | undefined
  try {
    file = await fs.open(videoPath, fs.OpenMode.READ_ONLY)
    const stat = await fs.stat(file.fd)
    extractor = await media.createAVMetadataExtractor()
    extractor.fdSrc = { fd: file.fd, offset: 0, length: stat.size }
    const meta = await extractor.fetchMetadata()
    const rawDuration = Number(meta.duration) / 1000
    const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : fallbackSeconds
    if (durationSec > MOMENT_MAX_VIDEO_SECONDS) {
      throw new Error('视频超过 5 分钟上限，Moment 仅支持 5 分钟以内的视频')
    }
    const detectedMime = typeof meta.mimeType === 'string' &&
      ['video/mp4', 'video/quicktime', 'video/webm'].includes(meta.mimeType) ? meta.mimeType : fallbackMime
    let posterPath: string | undefined
    let posterSize: number | undefined
    if (needPoster) {
      try {
        const w = Number(meta.videoWidth)
        const h = Number(meta.videoHeight)
        const ratio = w > 0 && h > 0 ? Math.min(1, 1280 / Math.max(w, h)) : 1
        framePixels = await extractor.fetchFrameByTime(0, media.AVImageQueryOptions.AV_IMAGE_QUERY_CLOSEST_SYNC, {
          width: Math.max(1, Math.round((w || 1280) * ratio)),
          height: Math.max(1, Math.round((h || 720) * ratio))
        })
        const dest = stagePath(stageDir, 'poster', '.jpg')
        const size = await packPixelsToJpeg(framePixels, dest, 82)
        if (size <= MOMENT_MAX_IMAGE_BYTES) {
          posterPath = dest
          posterSize = size
        } else {
          await discardAsync(dest)
        }
      } catch (_) {}
    }
    return {
      seconds: Math.max(1, Math.min(MOMENT_MAX_VIDEO_SECONDS, Math.round(durationSec || 1))),
      mime: detectedMime,
      posterPath: posterPath,
      posterSize: posterSize
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('5 分钟')) throw e
    return {
      seconds: Math.max(1, Math.min(MOMENT_MAX_VIDEO_SECONDS, Math.round(fallbackSeconds || 1))),
      mime: fallbackMime
    }
  } finally {
    await framePixels?.release().catch(() => {})
    await extractor?.release().catch(() => {})
    if (file) await fs.close(file).catch(() => {})
  }
}

export async function prepareVideoForMoment(
  library: Library,
  frame: Frame,
  stageDir: string,
  onProgress: (bytes: number) => void,
  isActive: () => boolean,
  registerCancel?: (cancel?: () => void) => void
): Promise<PreparedMedia> {
  if (!isActive()) throw new Error('已取消发布')
  const limitError = checkVideoLimits(frame)
  if (limitError) throw new Error(limitError)
  if (!library.api || !library.wire) throw new Error('请重新连接群晖')
  const directMime = inferVideoMime(frame.name)
  const useStreamFallback = !directMime
  const targetMime = directMime || 'video/mp4'
  const ext = targetMime === 'video/quicktime' ? '.mov' : targetMime === 'video/webm' ? '.webm' : '.mp4'
  const destPath = stagePath(stageDir, 'vid', ext)
  const body = library.api.sharedForm(frame, 'movie', useStreamFallback)
  const url = body ? library.api.mediaEndpoint() : library.api.video(frame, useStreamFallback)
  const task = library.wire.downloadToFile(url, library.api.headers(), destPath,
    MOMENT_MAX_VIDEO_BYTES, body, onProgress)
  registerCancel?.(task.cancel)
  let bytesWritten = 0
  try {
    bytesWritten = await task.promise
  } catch (e) {
    await discardAsync(destPath)
    throw e as Error
  } finally {
    registerCancel?.(undefined)
  }
  if (!isActive()) {
    await discardAsync(destPath)
    throw new Error('已取消发布')
  }
  const nasPoster = await generatePosterFromNas(library, frame, stageDir)
  let probed: VideoProbeResult
  try {
    probed = await probeVideoAndPoster(destPath, targetMime, frame.seconds, stageDir, !nasPoster)
  } catch (e) {
    await discardAsync(destPath)
    if (nasPoster) await discardAsync(nasPoster.path)
    throw e as Error
  }
  return {
    key: frame.selectionKey(),
    kind: 'video',
    path: destPath,
    mime: probed.mime,
    size: bytesWritten,
    seconds: probed.seconds,
    posterPath: nasPoster?.path ?? probed.posterPath,
    posterSize: nasPoster?.size ?? probed.posterSize
  }
}

export async function prepareLiveVideoForMoment(
  library: Library,
  frame: Frame,
  pairedVideo: Frame | undefined,
  stageDir: string,
  onProgress: (bytes: number) => void,
  isActive: () => boolean,
  registerCancel?: (cancel?: () => void) => void
): Promise<PreparedMedia> {
  if (pairedVideo) {
    return prepareVideoForMoment(library, pairedVideo, stageDir, onProgress, isActive, registerCancel)
  }
  if (!isActive()) throw new Error('已取消发布')
  const mode = frame.kind === 'live' ? 'movie' : 'embedded'
  const cachedPath = await library.obtain(frame, mode)
  if (!isActive()) throw new Error('已取消发布')
  const destPath = stagePath(stageDir, 'live', '.mp4')
  await fs.copyFile(cachedPath, destPath)
  const stat = await fs.stat(destPath)
  if (stat.size < 1 || stat.size > MOMENT_MAX_VIDEO_BYTES) {
    await discardAsync(destPath)
    throw new Error('动态短片大小异常，建议改为按照片发布')
  }
  const nasPoster = await generatePosterFromNas(library, frame, stageDir)
  const probed = await probeVideoAndPoster(destPath, 'video/mp4', 3, stageDir, !nasPoster)
  return {
    key: frame.selectionKey(),
    kind: 'video',
    path: destPath,
    mime: 'video/mp4',
    size: stat.size,
    seconds: probed.seconds,
    posterPath: nasPoster?.path ?? probed.posterPath,
    posterSize: nasPoster?.size ?? probed.posterSize
  }
}

export async function collectSynologyHints(library: Library, frames: Frame[]): Promise<MomentExifHints> {
  const hints: MomentExifHints = { people: [], tags: [] }
  if (!library.api || library.demo) return hints
  const targets = frames.slice(0, 3)
  for (let i = 0; i < targets.length; i++) {
    const item = targets[i]
    if (item.sharedAlbum > 0 || item.sample > 0) continue
    try {
      const meta = await library.api.itemMetadata(item)
      if (!hints.coords && meta.lat !== undefined && meta.lng !== undefined) {
        hints.coords = { lat: meta.lat, lng: meta.lng }
      }
      if (!hints.placeName && meta.placeName) {
        hints.placeName = meta.placeName
      }
      for (let j = 0; j < meta.people.length; j++) {
        if (!hints.people.includes(meta.people[j])) hints.people.push(meta.people[j])
      }
      for (let j = 0; j < meta.tags.length; j++) {
        if (!hints.tags.includes(meta.tags[j])) hints.tags.push(meta.tags[j])
      }
    } catch (e) {
      if (isSessionExpired(e)) throw e as Error
    }
  }
  return hints
}
