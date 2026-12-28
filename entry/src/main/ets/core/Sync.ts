import type { AssetFile, AssetRef } from './Asset'
import type { TimeWindow } from './Discovery'
import type { Frame, PhotoRow } from './Library'

// Only the currently authenticated personal Photos space participates.
// Paths returned by the index can be read for comparison, never used as upload destinations.
export interface PhotoSource {
  page(offset: number, ranges: TimeWindow[]): Promise<PhotoRow[]>
  folder(id: number): Promise<string>
}

export interface CandidateStore {
  candidates(names: string[]): PhotoRow[]
  cache(page: PhotoRow[], token: number): void
  finish(ranges: TimeWindow[], token: number): void
}

export interface VerifiedCopy {
  targets: string[]
  checksum: string
  version: string
}

export function safePhotoPath(path: string): boolean {
  if (!path.startsWith('/home/Photos/') || /[\\\x00-\x1f\x7f]/.test(path)) return false
  return path.slice(13).split('/').every((part: string) => !!part && part !== '.' && part !== '..')
}

function personalFile(folder: string, name: string): string {
  const path = '/home/Photos' + (folder === '/' ? '' : folder) + '/' + name
  if (!folder.startsWith('/') || name.includes('/') || !safePhotoPath(path)) {
    throw new Error('群晖照片路径异常，已停止核对')
  }
  return path
}

// Photos reports EXIF wall-clock fields encoded as UTC seconds. A file without
// EXIF may instead carry epoch seconds. Never accept a date alone as a match.
function sameTime(stamp: number, remote: number): boolean {
  const time = new Date(stamp * 1000)
  return remote > 0 && (stamp === remote || stamp - time.getTimezoneOffset() * 60 === remote)
}

// A small incremental batch generally needs only today's index, across all
// directories. For motion photos the still locates the folder. The sibling
// clip is checked by path even if it has a different capture date.
function candidateDays(items: AssetRef[]): TimeWindow[] {
  const days = new Set<number>()
  const ranges: TimeWindow[] = []
  for (const item of items) {
    if (!Number.isSafeInteger(item.stamp) || item.stamp <= 0) return []
    const shifted = item.stamp - new Date(item.stamp * 1000).getTimezoneOffset() * 60
    for (const second of [item.stamp, shifted]) {
      const start = Math.floor(second / 86400) * 86400
      if (days.has(start)) continue
      if (days.size >= 8) return []
      days.add(start)
      ranges.push({start_time: start, end_time: start + 86399})
    }
  }
  return ranges
}

function version(id: number, folder: number, stamp: number, size: number, cache: string): string {
  return id > 0 && folder > 0 && size > 0 && !!cache && cache.length <= 256 ?
    JSON.stringify([id, folder, stamp, size, cache]) : ''
}

function remoteVersion(row: PhotoRow): string {
  return version(row.id, row.folder_id ?? 0, row.time, row.filesize ?? 0, row.additional?.thumbnail?.cache_key ?? '')
}

export class SpaceIndex {
  private source: PhotoSource
  private rows: Map<string, PhotoRow[]> = new Map()
  private folders: Map<number, string> = new Map()
  private ready: boolean = false

  private store?: CandidateStore
  private hints?: SpaceIndex
  private proceed?: (n: number) => boolean
  private cached: Map<string, AssetRef> = new Map()
  private refreshed?: SpaceIndex
  private byDate: boolean = false

  constructor(source: PhotoSource, store?: CandidateStore) {
    this.source = source
    this.store = store
  }

  private add(row: PhotoRow): void {
    const list = this.rows.get(row.filename) ?? []
    list.push(row)
    this.rows.set(row.filename, list)
  }

  private async fromCache(items: AssetRef[], proceed: (n: number) => boolean): Promise<AssetRef[]> {
    if (!this.store || !items.length) return items
    const hints = new SpaceIndex(this.source)
    this.hints = hints
    const names = new Set<string>()
    for (const item of items) {
      names.add(item.name)
      if (item.isMoving) names.add(item.name.slice(0, item.name.lastIndexOf('.')) + '.mp4')
    }
    const all = Array.from(names)
    for (let n = 0; n < all.length; n += 80) {
      if (n && n % 800 === 0) {
        await new Promise<void>((resume: () => void) => { setTimeout(resume, 0) })
        if (!proceed(0)) return items
      }
      for (const row of this.store.candidates(all.slice(n, n + 80))) hints.add(row)
    }
    const missing: AssetRef[] = []
    for (const item of items) {
      const matches = hints.rows.get(item.name)
      if (matches?.some((r: PhotoRow) => sameTime(item.stamp, r.time) && (!item.size || r.filesize === item.size))) {
        this.cached.set(item.key, item)
      } else missing.push(item)
    }
    return missing
  }

  release(): void {
    this.ready = false
    this.hints = undefined
    this.refreshed = undefined
    this.byDate = false
    this.proceed = undefined
    this.cached.clear()
    this.rows.clear()
    this.folders.clear()
  }

  // One paginated pass for the batch, retaining only plausible names. An
  // interrupted or malformed listing is never equivalent to an empty NAS.
  async scan(items: AssetRef[], proceed: (n: number) => boolean): Promise<boolean> {
    this.release()
    this.proceed = proceed
    if (this.store && !proceed(0)) return false
    const missing = await this.fromCache(items, proceed)
    if (!missing.length) {
      this.ready = proceed(0)
      return this.ready
    }
    // Include cached names already covered by the same listing. A full
    // listing covers all of them, including any that have since moved.
    const ranges = candidateDays(missing)
    const covered: AssetRef[] = []
    for (const item of this.cached.values()) {
      const days = candidateDays([item])
      if (!ranges.length || (days.length && days.every((d: TimeWindow) =>
        ranges.some((r: TimeWindow) => r.start_time === d.start_time)))) covered.push(item)
    }
    for (const item of covered) this.cached.delete(item.key)
    return this.refresh(missing.concat(covered), proceed)
  }

  private async refresh(items: AssetRef[], proceed: (n: number) => boolean): Promise<boolean> {
    const token = Date.now() * 1000 + Math.floor(Math.random() * 1000)
    this.rows.clear()
    this.folders.clear()
    const wanted = new Set<string>()
    for (const item of items) {
      wanted.add(item.name)
      if (item.isMoving) wanted.add(item.name.slice(0, item.name.lastIndexOf('.')) + '.mp4')
    }
    const ranges = candidateDays(items)
    this.byDate = ranges.length > 0
    let offset = 0
    const seen = new Set<number>()
    while (wanted.size) {
      if (!proceed(offset)) return false
      const page = await this.source.page(offset, ranges)
      if (!page.length) break
      for (const row of page) {
        if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || !row.filename) {
          throw new Error('群晖返回的照片索引不完整，请重试')
        }
        if (seen.has(row.id)) throw new Error('群晖照片索引分页重复，已停止备份，请重试')
        seen.add(row.id)
        if (!wanted.has(row.filename)) continue
        if (!Number.isSafeInteger(row.folder_id) || !row.folder_id || row.folder_id < 1 ||
          !Number.isFinite(row.time) || !Number.isSafeInteger(row.filesize) || !row.filesize || row.filesize < 0) {
          throw new Error('同名文件缺少目录、时间或大小，暂时无法核对')
        }
        this.add(row)
      }
      if (this.store) {
        if (!proceed(offset + page.length)) return false
        this.store.cache(page, token)
      }
      offset += page.length
    }
    if (!proceed(offset)) return false
    this.store?.finish(ranges, token)
    this.ready = true
    return true
  }

  private async location(row: PhotoRow): Promise<string> {
    const id = row.folder_id ?? 0
    let folder = this.folders.get(id)
    if (!folder) {
      folder = await this.source.folder(id)
      this.folders.set(id, folder)
    }
    return personalFile(folder, row.filename)
  }

  async find(item: AssetRef, files: AssetFile[],
    verify: (file: AssetFile, path: string) => Promise<string>): Promise<VerifiedCopy | undefined> {
    if (!this.ready) throw new Error('尚未完成群晖索引核对')
    if (files.length !== (item.isMoving ? 2 : 1) || files[0].name !== item.name) {
      throw new Error('所选原件与导出文件不一致')
    }
    if (this.hints && this.cached.has(item.key)) {
      // Refresh all outstanding hints once. A moved album must not cause
      // one fresh traversal of the same personal space per stale file.
      if (!this.refreshed) {
        const copy = await this.hints.match(item, files, verify, true)
        if (copy) return copy
        const fresh = new SpaceIndex(this.source, this.store)
        if (!this.proceed || !await fresh.refresh(Array.from(this.cached.values()), this.proceed)) {
          throw new Error('核对已中断，未上传')
        }
        this.refreshed = fresh
      }
      return this.refreshed.match(item, files, verify)
    }
    return this.match(item, files, verify)
  }

  private async match(item: AssetRef, files: AssetFile[],
    verify: (file: AssetFile, path: string) => Promise<string>, hint: boolean = false): Promise<VerifiedCopy | undefined> {
    const first = files[0]
    const clip = files[1]
    for (const row of this.rows.get(first.name) ?? []) {
      if (row.filesize !== first.size || !sameTime(item.stamp, row.time)) continue
      let path: string
      try { path = await this.location(row) }
      catch (err) {
        if (!hint) throw err as Error
        return undefined
      }
      const checksum = await verify(first, path)
      if (!checksum) continue
      const targets = [path]
      if (item.isMoving) {
        // A photo and a clip in different directories are not a pair.
        let checked = false
        for (const video of this.rows.get(clip.name) ?? []) {
          if (video.folder_id !== row.folder_id || video.filesize !== clip.size || video.type !== 'video') continue
          const companion = await this.location(video)
          checked = true
          if (await verify(clip, companion)) { targets.push(companion); break }
        }
        // Synology may expose only the grouped live row in its timeline.
        // The companion must still exist and pass an independent file check.
        if (!checked && (row.type === 'live' || this.byDate)) {
          const sibling = personalFile(path.slice('/home/Photos'.length, path.lastIndexOf('/')) || '/', clip.name)
          if (await verify(clip, sibling)) targets.push(sibling)
        }
        if (targets.length !== 2) continue
      }
      return { targets: targets, checksum: checksum, version: remoteVersion(row) }
    }
    return undefined
  }
}

class LocalCopy {
  ref: AssetRef
  path: string
  checksum: string
  version: string
  constructor(ref: AssetRef, copy: VerifiedCopy) {
    this.ref = ref
    this.path = copy.targets[0]
    this.checksum = copy.checksum
    this.version = copy.version
  }
}

// URI grants live only in the active library. Rebuilding the list from a
// currently authorized scan never revives a picker URI from an earlier run.
export class LocalPhotos {
  private copies: Map<string, Map<string, LocalCopy>> = new Map()
  private recent: Map<string, string> = new Map()
  read?: (ref: AssetRef) => Promise<string>
  folder?: (id: number) => Promise<string>
  verify?: (path: string, size: number, checksum: string) => Promise<boolean>

  remember(ref: AssetRef, copy: VerifiedCopy): void {
    const path = copy.targets[0]
    if (!path || !safePhotoPath(path) || ref.video || !ref.uri.startsWith('file://media/') ||
      !/^[0-9a-f]{32}$/.test(copy.checksum)) return
    const name = path.slice(path.lastIndexOf('/') + 1)
    const entries = this.copies.get(name) ?? new Map<string, LocalCopy>()
    entries.set(path, new LocalCopy(ref, copy))
    this.copies.set(name, entries)
    this.recent.delete(path)
    this.recent.set(path, name)
    if (this.recent.size > 512) {
      const oldest = this.recent.keys().next().value as string
      const label = this.recent.get(oldest)
      this.recent.delete(oldest)
      if (label) {
        const group = this.copies.get(label)
        group?.delete(oldest)
        if (!group?.size) this.copies.delete(label)
      }
    }
  }

  forget(ref: AssetRef, path: string): void {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const entries = this.copies.get(name)
    if (entries?.get(path)?.ref.key !== ref.key) return
    entries.delete(path)
    this.recent.delete(path)
    if (!entries.size) this.copies.delete(name)
  }

  async original(frame: Frame): Promise<string> {
    const entries = this.copies.get(frame.name)
    const key = version(frame.id, frame.folder, frame.stamp, frame.size, frame.cache)
    if (!entries || !key || frame.sharedAlbum || frame.team || frame.sample || frame.portrait ||
      frame.video() || !this.read || !this.folder || !this.verify) return ''
    try {
      for (const known of entries.values()) {
        if (known.version !== key) continue
        const local = await this.read(known.ref)
        return local === known.ref.uri && this.copies.get(frame.name)?.get(known.path) === known ? local : ''
      }
      const path = personalFile(await this.folder(frame.folder), frame.name)
      const link = entries.get(path)
      if (!link) return ''
      // Newly uploaded items might not have been indexed when the receipt
      // was saved. Bind their first visible version only after a full check.
      if (link.version !== key) {
        if (!await this.verify(path, frame.size, link.checksum)) return ''
        link.version = key
      }
      const uri = await this.read(link.ref)
      if (this.copies.get(frame.name)?.get(path) !== link || uri !== link.ref.uri) return ''
      return uri
    } catch (_) { return '' }
  }

  clear(): void { this.copies.clear(); this.recent.clear() }
}
