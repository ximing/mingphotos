// Inputs are transient rectangles in decoded preview pixels. Only image
// placement and an animation pivot are sent to the desktop.
export interface Region {
  left: number
  top: number
  width: number
  height: number
}

export class PhotoCrop {
  width: number = 100
  height: number = 100
  x: number = 0
  y: number = 0
  pivotX: number = 50
  pivotY: number = 50
  zoom: number = 1.04
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

function percent(value: number): number {
  return Math.round(value * 1000) / 10
}

// Fit the group with a small margin. Let a single person sit a little
// above center so the text does not cover their face. Bound both the
// initial crop and the final zoom, even with people on opposite edges.
export function framePeople(width: number, height: number, cardAspect: number, regions: Region[]): PhotoCrop {
  const crop = new PhotoCrop()
  const ratio = width / height / cardAspect
  if (!(width > 0 && height > 0 && ratio >= 0.1 && ratio <= 10)) return crop
  let l = 1, t = 1, r = 0, b = 0, count = 0
  for (const rect of regions) {
    const x1 = Math.max(0, rect.left / width)
    const y1 = Math.max(0, rect.top / height)
    const x2 = Math.min(1, (rect.left + rect.width) / width)
    const y2 = Math.min(1, (rect.top + rect.height) / height)
    if (!(x2 > x1 && y2 > y1)) continue
    l = Math.min(l, x1)
    t = Math.min(t, y1)
    r = Math.max(r, x2)
    b = Math.max(b, y2)
    count++
  }
  if (!count) return crop
  const cx = (l + r) / 2, cy = (t + b) / 2
  const coverW = Math.max(1, ratio), coverH = Math.max(1, 1 / ratio)
  const spanX = (r - l) * coverW, spanY = (b - t) * coverH
  const fit = Math.min(1, 0.92 / spanX, 0.84 / spanY)
  const w = coverW * fit, h = coverH * fit
  // For distant faces use a slightly closer starting crop. Hold a large
  // close-up or a spread-out group almost still.
  const start = count === 1 && Math.max(spanX, spanY) < 0.45 ? 1.08 : 1
  const sw = w * start, sh = h * start
  const x = sw < 1 ? (1 - sw) / 2 : clamp(0.5 - cx * sw, 1 - sw, 0)
  const y = sh < 1 ? (1 - sh) / 2 : clamp(0.43 - cy * sh, 1 - sh, 0)
  const zx = 2 * Math.min(x + cx * sw, 1 - x - cx * sw) / ((r - l) * sw)
  const zy = 2 * Math.min(y + cy * sh, 1 - y - cy * sh) / ((b - t) * sh)
  crop.width = percent(sw)
  crop.height = percent(sh)
  crop.x = percent(x)
  crop.y = percent(y)
  crop.pivotX = percent(cx)
  crop.pivotY = percent(cy)
  const desired = count > 1 || fit < 1 ? 1.035 : 1.085
  crop.zoom = Math.max(1, Math.floor(Math.min(desired, zx * 0.98, zy * 0.98) * 1000) / 1000)
  return crop
}
