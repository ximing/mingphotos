/** Lightweight metadata only. An asset URI can expire when the picker grant ends. */
export interface AssetRef {
  uri: string
  key: string
  name: string
  stamp: number
  isMoving: boolean
  video: boolean
  size?: number
  added?: number
}

export interface AssetFile {
  path: string
  name: string
  size: number
  hash: string
  // Only for a private export while held by the queue. Reuse the older
  // whole-file comparison when DSM also asks for this digest.
  checksum?: string
}

export interface AssetAlbum {
  uri: string
  name: string
  count: number
}

export function photoStamp(taken: number, added: number, modified: number): number {
  for (const value of [taken, added, modified]) {
    if (!Number.isFinite(value) || value <= 0) continue
    const seconds = Math.floor(value > 100000000000 ? value / 1000 : value)
    if (seconds > 0 && seconds < 10000000000) return seconds
  }
  throw new Error('图库没有提供拍摄或创建时间，请检查原片')
}

/** Preserve the display name. Only a verified extension is copied into a local path. */
export function fileExtension(name: string): string {
  if (!name || /[\\/\x00-\x1f\x7f]/.test(name) || name.lastIndexOf('.') < 1) {
    throw new Error('图库文件名异常，请先检查原片')
  }
  const ext = name.slice(name.lastIndexOf('.') + 1)
  if (!/^[a-zA-Z0-9]{1,10}$/.test(ext)) throw new Error('图库文件扩展名异常')
  return ext.toLowerCase()
}

export function companionName(name: string): string {
  const ext = fileExtension(name)
  if (!/^(jpe?g|heic|heif|png|webp|avif)$/.test(ext)) {
    throw new Error('无法确定动态照片的图片格式，请保留源文件')
  }
  return name.slice(0, name.lastIndexOf('.')) + '.mp4'
}
