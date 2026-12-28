import type { Frame } from './Library'

export function previewKey(f: Frame, size: string): string {
  return f.sharedAlbum + ':' + f.key() + ':' + f.unitId + ':' + f.cache + ':' + size
}

// Metadata stays in the current authenticated session. Share an in-flight
// read as well, so navigating away and back cannot launch a second copy.
class MemoEntry<T> {
  at: number
  request: Promise<T>
  constructor(at: number, request: Promise<T>) {
    this.at = at
    this.request = request
  }
}

export class BrowseCache<T> {
  private items: Map<string, MemoEntry<T>> = new Map<string, MemoEntry<T>>()
  private limit: number
  constructor(limit: number) { this.limit = limit }

  get(key: string, load: () => Promise<T>, now: number = Date.now()): Promise<T> {
    const hit = this.items.get(key)
    this.items.delete(key)
    if (hit && now >= hit.at && now - hit.at < 90000) {
      this.items.set(key, hit)
      return hit.request
    }
    const current = new MemoEntry<T>(now, load())
    this.items.set(key, current)
    if (this.items.size > this.limit) {
      for (const first of this.items.keys()) { this.items.delete(first); break }
    }
    current.request.catch(() => {
      if (this.items.get(key) === current) this.items.delete(key)
    })
    return current.request
  }

  clear(): void { this.items.clear() }
}

export interface StoredPreview {
  key: string
  file: string
  size: number
}

export interface PreviewIndex {
  owner: string
  items: StoredPreview[]
}

export function previewFile(name: string): boolean {
  return /^\d{1,16}-\d{1,6}-\d{1,12}\.img$/.test(name)
}

export function restoredPreviews(text: string, owner: string): StoredPreview[] {
  const result: StoredPreview[] = []
  if (!owner || text.length > 800000) return result
  try {
    const data = JSON.parse(text) as PreviewIndex
    if (data.owner !== owner || !Array.isArray(data.items)) return result
    const seen = new Set<string>()
    const files = new Set<string>()
    let total = 0
    for (const item of data.items.slice(-320)) {
      if (!item || typeof item.file !== 'string' || !previewFile(item.file) || files.has(item.file) ||
        typeof item.key !== 'string' || !/^0:[ps]f?\d+:\d+:[^:\r\n]{1,256}:sm$/.test(item.key) ||
        seen.has(item.key) || !Number.isSafeInteger(item.size) || item.size <= 0 ||
        total + item.size > 120 * 1024 * 1024) continue
      seen.add(item.key)
      files.add(item.file)
      total += item.size
      result.push(item)
    }
  } catch (_) {}
  return result
}
