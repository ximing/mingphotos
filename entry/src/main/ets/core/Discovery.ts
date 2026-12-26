import type { Frame } from './Library'

export interface TimeWindow { start_time: number; end_time: number }
export function yearsAgo(today: Date, count: number = 12): TimeWindow[] {
  const result: TimeWindow[] = []
  for (let n = 1; n <= count; n++) {
    const start = Date.UTC(today.getFullYear() - n, today.getMonth(), today.getDate()) / 1000
    if (new Date(start * 1000).getUTCMonth() === today.getMonth()) {
      result.push({start_time: start, end_time: start + 86399})
    }
  }
  return result
}

export function dateQuery(value: string): TimeWindow[] {
  const input = value.trim().replace(/年|月|\/|\./g, '-').replace(/[-日]$/, '')
  const parts = /^((?:19|20)\d\d)(?:-([01]?\d)(?:-([0-3]?\d))?)?$/.exec(input)
  if (!parts) return []
  const y = Number(parts[1])
  const m = parts[2] ? Number(parts[2]) - 1 : 0
  const d = parts[3] ? Number(parts[3]) : 1
  const time = Date.UTC(y, m, d)
  if (new Date(time).getUTCMonth() !== m || m < 0 || m > 11 || d < 1) return []
  const end = parts[3] ? time + 86400000 : parts[2] ? Date.UTC(y, m + 1, 1) : Date.UTC(y + 1, 0, 1)
  return [{start_time: time / 1000, end_time: end / 1000 - 1}]
}

export function inside(stamp: number, ranges: TimeWindow[]): boolean {
  return ranges.some((range: TimeWindow) => stamp >= range.start_time && stamp <= range.end_time)
}

export function browse(frames: Frame[], keyword: string, kind: string): Frame[] {
  const query = keyword.trim().toLowerCase()
  if (!query && !kind) return frames
  const dates = dateQuery(query)
  return frames.filter((f: Frame) => {
    if (kind === 'dji' ? !/^dji[_-]/i.test(f.name) : kind && kind !== f.kind) return false
    if (!query || f.name.toLowerCase().includes(query)) return true
    if (dates.length) return inside(f.stamp, dates)
    const date = new Date(f.stamp * 1000)
    const label = date.getUTCFullYear() + '年' + (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日'
    return f.stamp > 0 && label.includes(query)
  })
}

export function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知大小'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB'
  return (bytes / 1073741824).toFixed(2) + ' GB'
}

// Only use a crease that crosses this window. A floating split-screen window
// may not cross the panel hinge even when the physical display is half open.
export class Hinge {
  top: number = 0
  bottom: number = 0
  left: number = 0
  right: number = 0
}
export function hingeFor(width: number, height: number, x: number, y: number,
  w: number, h: number): Hinge {
  const hinge = new Hinge()
  if (w >= width * 0.7 && w > h && y >= 200 && height - y - h >= 155) {
    hinge.top = Math.floor(y - 10)
    hinge.bottom = Math.ceil(y + h + 10)
  } else if (h >= height * 0.7 && h > w && x > 265 && width - x - w > 230) {
    hinge.left = Math.floor(x - 12)
    hinge.right = Math.ceil(x + w + 12)
  }
  return hinge
}

export function navigationSize(w: number, h: number): number {
  if (w < 684 || h < 320) return 0
  return w >= 1024 && h >= 470 ? 162 : 78
}
