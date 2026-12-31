import type { Frame } from './Library'

const MAX_VIDEO_BYTES = 500 * 1024 * 1024
const MAX_VIDEO_SECONDS = 300
const DEFAULT_PART_SIZE = 8 * 1024 * 1024

export interface UploadTicket {
  mediaId: string
  method: string
  url?: string | null
  partSize?: number | null
}

export interface SignedPart {
  partNumber: number
  url: string
}

export interface PartBatch {
  urls: SignedPart[]
}

export interface CompletedPart {
  partNumber: number
  etag: string
}

export interface PartRequest {
  partNumbers: number[]
}

export interface PreparedMedia {
  key: string
  kind: string
  path: string
  mime: string
  size: number
  seconds?: number
  posterPath?: string
  posterSize?: number
}

export interface UploadProgress {
  index: number
  totalCount: number
  percent: number
}

export type SignPartsFn = (request: PartRequest) => Promise<PartBatch>
export type PutChunkFn = (url: string, start: number, length: number, onChunkBytes: (sent: number) => void) => Promise<string>

export function inferVideoMime(name: string): string {
  const lower = name.trim().toLowerCase()
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4'
  if (lower.endsWith('.mov')) return 'video/quicktime'
  if (lower.endsWith('.webm')) return 'video/webm'
  return ''
}

export function inferImageMime(name: string): string {
  const lower = name.trim().toLowerCase()
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.heic')) return 'image/heic'
  if (lower.endsWith('.heif')) return 'image/heif'
  return 'image/jpeg'
}

export function checkVideoLimits(frame: Frame): string {
  if (frame.size > MAX_VIDEO_BYTES) {
    return '视频超过 500 MB 上限，无法直接上传到 Moment'
  }
  if (frame.seconds > MAX_VIDEO_SECONDS) {
    return '视频超过 5 分钟上限，Moment 仅支持 5 分钟以内的视频'
  }
  return ''
}

export function uploadPercent(bytes: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(100, Math.max(0, Math.floor(bytes * 100 / total)))
}

export async function uploadMomentParts(
  ticket: UploadTicket,
  size: number,
  signBatch: SignPartsFn,
  putChunk: PutChunkFn,
  onLoaded: (bytes: number) => void = () => {}
): Promise<CompletedPart[]> {
  const partSize = ticket.partSize || DEFAULT_PART_SIZE
  if (partSize < 5 * 1024 * 1024 || partSize > 20 * 1024 * 1024) {
    throw new Error('Moment 返回的分片大小无效')
  }
  const totalParts = Math.ceil(size / partSize)
  const completed: CompletedPart[] = []
  let uploadedBase = 0
  for (let first = 1; first <= totalParts; first += 10) {
    const req: PartRequest = { partNumbers: [] }
    for (let n = first; n <= totalParts && n < first + 10; n++) {
      req.partNumbers.push(n)
    }
    const batch = await signBatch(req)
    for (let i = 0; i < req.partNumbers.length; i++) {
      const n = req.partNumbers[i]
      const entry = batch.urls.find((u: SignedPart) => u.partNumber === n)
      if (!entry || !entry.url) throw new Error('缺少分片上传地址，请重试')
      const offset = (n - 1) * partSize
      const length = Math.min(partSize, size - offset)
      const partStart = uploadedBase
      const etag = await putChunk(entry.url, offset, length, (sent: number) => {
        onLoaded(partStart + Math.min(length, Math.max(0, sent)))
      })
      if (!etag) throw new Error('对象存储未返回分片校验标记，请重试')
      uploadedBase += length
      onLoaded(uploadedBase)
      completed.push({ partNumber: n, etag: etag })
    }
  }
  return completed
}

export async function retryMomentTransfer(
  send: () => Promise<string>,
  isActive: () => boolean,
  statusOf: (err: Error) => number = () => 0,
  maxAttempts: number = 3
): Promise<string> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await send()
    } catch (e) {
      const err = e as Error
      const status = statusOf(err)
      const transient = err.message === 'NETWORK_ERROR' || status === 408 || status === 429 || status >= 500
      if (!isActive() || attempt === maxAttempts || !transient) throw err
    }
  }
  throw new Error('上传失败，请重试')
}

export interface SizedTransfer {
  size: number
}

export async function runMomentUploadQueue<T extends SizedTransfer>(
  items: T[],
  sendItem: (item: T, index: number, onLoaded: (bytes: number) => void) => Promise<string>,
  onProgress: (info: UploadProgress) => void
): Promise<string[]> {
  const ids: string[] = []
  if (items.length === 0) return ids
  let totalBytes = 0
  for (let i = 0; i < items.length; i++) totalBytes += items[i].size
  let doneBytes = 0
  onProgress({ index: 0, totalCount: items.length, percent: 0 })
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const id = await sendItem(item, i, (loaded: number) => {
      const clamped = Math.min(item.size, Math.max(0, loaded))
      onProgress({ index: i, totalCount: items.length, percent: uploadPercent(doneBytes + clamped, totalBytes) })
    })
    ids.push(id)
    doneBytes += item.size
    onProgress({ index: i, totalCount: items.length, percent: uploadPercent(doneBytes, totalBytes) })
  }
  return ids
}

export class MomentPosterCache {
  private chainId: string = ''
  private fileKey: string = ''
  private mediaId: string = ''

  async get(chainId: string, fileKey: string, uploadPoster: () => Promise<string>): Promise<string> {
    if (this.mediaId && this.chainId === chainId && this.fileKey === fileKey) {
      return this.mediaId
    }
    this.mediaId = ''
    const id = await uploadPoster()
    this.chainId = chainId
    this.fileKey = fileKey
    this.mediaId = id
    return id
  }

  rejected(status: number, code: string): void {
    if (status < 400 || status >= 500 || status === 408 || code === 'MEDIA_INVALID') {
      this.mediaId = ''
    }
  }

  clear(): void {
    this.chainId = ''
    this.fileKey = ''
    this.mediaId = ''
  }
}
