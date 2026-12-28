import { fileIo as fs } from '@kit.CoreFileKit'
import { AccessDeniedError, Frame, isImage, validSelection, isSessionExpired } from '../core/Library'
import type { AlbumPage, PhotoAlbum, Batch, Selection } from '../core/Library'
import { alignPool, batchSize, desktopCandidates, poolLimit } from '../core/Memories'
import { discard, saveFile, saveFileAsync } from '../core/Media'

const maxBytes = 512 * 1024
const parallelPreviews = 3
const hour = 3600000
const autoFile = /^auto_(?:a\d+_)?[ps]\d+_\d+_\d+\.jpg$/
const autoTemp = /^auto_(?:a\d+_)?[ps]\d+_\d+_\d+\.jpg\.\d+\.\d+\.tmp$/

export interface CardFeed {
  open: (owner: string) => Promise<boolean>
  list: (offset: number, team?: boolean) => Promise<Batch>
  older: (page: number, now: Date) => Promise<number[]>
  albums: (offset: number) => Promise<AlbumPage>
  albumItems: (id: number) => Promise<Batch>
  cached: (frame: Frame) => boolean
  preview: (frame: Frame) => Promise<string | ArrayBuffer>
  close: () => void
}

interface Preview extends Selection {
  version: string
}

class Pool {
  owner: string = ''
  updated: number = 0
  attempted: number = 0
  partial: boolean = false
  teamOffset: number = 0
  albumOffset: number = 0
  albumIndex: number = 0
  items: Preview[] = []
}

function validSize(path: string): number {
  try {
    const bytes = fs.statSync(path).size
    if (bytes > 0 && bytes <= maxBytes) return bytes
  } catch (_) {}
  return 0
}

function recent(time: number, now: number, hours: number): boolean {
  return time > 0 && time <= now && now - time < hours * hour
}

// The UI owns choices.json. Card refreshes use a separate atomic manifest
// so the extension can never overwrite hearts, account changes or logout.
export class Recommendations {
  private dir: string
  private owner: string
  private path: string

  constructor(dir: string, owner: string) {
    this.dir = dir
    this.owner = owner
    this.path = dir + '/recommendations.json'
  }

  private read(forRefill: boolean = false): Pool {
    const pool = new Pool()
    pool.owner = this.owner
    if (!this.owner || this.owner === 'demo') return pool
    try {
      if (!fs.accessSync(this.path)) return pool
      const saved = JSON.parse(fs.readTextSync(this.path)) as Pool
      if (saved.owner !== this.owner || !Array.isArray(saved.items)) return pool
      // Existing small decks stay visible until the first refill with this policy.
      if (Number.isSafeInteger(saved.updated) && Number.isSafeInteger(saved.teamOffset)) pool.updated = saved.updated
      pool.partial = saved.partial === true
      if (Number.isSafeInteger(saved.attempted)) pool.attempted = saved.attempted
      if (Number.isSafeInteger(saved.teamOffset) && saved.teamOffset > 0) pool.teamOffset = saved.teamOffset
      if (Number.isSafeInteger(saved.albumOffset) && saved.albumOffset > 0) pool.albumOffset = saved.albumOffset
      if (Number.isSafeInteger(saved.albumIndex) && saved.albumIndex > 0) pool.albumIndex = saved.albumIndex
      const keys = new Set<string>()
      for (const p of saved.items.slice(0, poolLimit)) {
        if (!validSelection(p) || p.sample !== 0 || p.stamp <= 0 || keys.has(p.key) ||
          !autoFile.test(p.file) || !p.file.startsWith('auto_' + p.key + '_') || !validSize(this.dir + '/' + p.file)) continue
        // Old shared files may be reused only after a fresh scoped list.
        if ((p.sharedAlbum || p.team) && !forRefill && !recent(pool.updated, Date.now(), 72)) continue
        keys.add(p.key)
        pool.items.push(p)
      }
    } catch (_) {}
    return pool
  }

  items(): Selection[] { return this.read().items }

  private prune(keep: Preview[]): void {
    const names = new Set<string>(keep.map((p: Preview) => p.file))
    try {
      for (const name of fs.listFileSync(this.dir)) {
        if (!names.has(name) && (autoFile.test(name) || autoTemp.test(name))) {
          discard(this.dir + '/' + name)
        }
      }
    } catch (_) {}
  }

  clear(): void {
    discard(this.path)
    discard(this.path + '.tmp')
    discard(this.path + '.lock')
    this.prune([])
  }

  private commit(pool: Pool): void {
    const tmp = this.path + '.tmp'
    try {
      saveFile(tmp, JSON.stringify(pool))
      fs.renameSync(tmp, this.path)
    } finally { discard(tmp) }
  }

  private async store(source: string | ArrayBuffer, path: string): Promise<boolean> {
    if (typeof source === 'string') {
      const size = validSize(source)
      if (!size) return false
      await fs.copyFile(source, path)
      return validSize(path) === size
    }
    if (source.byteLength > maxBytes || !isImage(source)) return false
    await saveFileAsync(path, source)
    return true
  }

  private async personal(source: CardFeed, now: Date, current: () => boolean): Promise<Frame[]> {
    const first = await source.list(0)
    let rows = first.frames
    if (!first.more || first.count <= 0 || !current()) return rows
    let offsets: number[] = []
    try { offsets = await source.older(first.count, now) } catch (err) {
      if (isSessionExpired(err)) throw err as Error
    }
    if (!offsets.length) offsets.push(first.count)
    for (const offset of offsets) {
      if (!current()) break
      try {
        const page = await source.list(offset)
        rows = rows.concat(page.frames)
      } catch (err) {
        if (isSessionExpired(err)) throw err as Error
        break
      }
    }
    return rows
  }

  // Page through Shared Space, and visit at most two received albums per
  // refill. Persist progress only when the new deck actually commits.
  private async candidates(source: CardFeed, previous: Pool, next: Pool,
    now: Date, current: () => boolean): Promise<Frame[]> {
    let personal: Frame[] = []
    try {
      personal = await this.personal(source, now, current)
    } catch (err) {
      if (!(err instanceof AccessDeniedError)) throw err as Error
    }
    if (!current()) return []
    let team: Frame[] = []
    try {
      const page = await source.list(previous.teamOffset, true)
      team = page.frames
      next.teamOffset = page.more && page.count > 0 ? previous.teamOffset + page.count : 0
    } catch (err) {
      if (isSessionExpired(err)) throw err as Error
    }
    if (!current()) return []
    const shared: Frame[] = []
    try {
      const page = await source.albums(previous.albumOffset)
      const albums = page.albums.filter((a: PhotoAlbum) => a.received && !a.expired && a.count !== 0)
      const start = previous.albumIndex < albums.length ? previous.albumIndex : 0
      const chosen = albums.slice(start, start + 2)
      if (start + chosen.length < albums.length) {
        next.albumOffset = previous.albumOffset
        next.albumIndex = start + chosen.length
      } else if (page.more && page.count > 0) {
        next.albumOffset = previous.albumOffset + page.count
      }
      for (const album of chosen) {
        if (!current()) return []
        try {
          const batch = await source.albumItems(album.id)
          for (const f of batch.frames) if (f.sharedAlbum === album.id) shared.push(f)
        } catch (err) {
          if (isSessionExpired(err)) throw err as Error
        }
      }
    } catch (err) {
      if (isSessionExpired(err)) throw err as Error
    }
    return desktopCandidates(personal, now, previous.items, shared, team)
  }

  private async preview(source: CardFeed, frame: Frame, version: string, now: number,
    created: string[]): Promise<Preview | undefined> {
    const file = 'auto_' + frame.selectionKey() + '_' + now + '_' + Math.floor(Math.random() * 1e6) + '.jpg'
    const path = this.dir + '/' + file
    try {
      const image = await source.preview(frame)
      created.push(path)
      if (await this.store(image, path)) {
        return { id: frame.id, key: frame.selectionKey(), stamp: frame.stamp, team: frame.team, sample: 0, file: file,
          sharedAlbum: frame.sharedAlbum, albumOffset: frame.albumOffset, itemOffset: frame.itemOffset, version: version }
      }
    } catch (_) {}
    discard(path)
    return undefined
  }

  private due(pool: Pool, now: number, signedIn: boolean): boolean {
    if (pool.partial) return !recent(pool.attempted, now, 6)
    if (pool.items.length && recent(pool.updated, now, pool.items.length > 1 ? 72 : 24)) return false
    return signedIn || !recent(pool.attempted, now, 6)
  }

  async refill(source: CardFeed, active: () => boolean, signedIn: boolean): Promise<boolean> {
    if (!this.owner || this.owner === 'demo' || !active() || !this.due(this.read(), Date.now(), signedIn)) return false
    // Non-blocking and released by the OS even if it stops the extension.
    let lock: fs.File | undefined
    let acquired = false
    const created: string[] = []
    let expired: Preview[] = []
    let committed = false
    try {
      lock = fs.openSync(this.path + '.lock', fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE)
      lock.tryLock(true)
      acquired = true
      const previous = this.read(true)
      const now = Date.now()
      if (!this.due(previous, now, signedIn) || !active()) return false
      if (!recent(previous.updated, now, 72)) {
        expired = previous.items.filter((p: Preview) => p.team || !!p.sharedAlbum)
      }
      this.prune(previous.items)
      if (!await source.open(this.owner) || !active()) return false
      previous.attempted = now
      this.commit(previous)
      const current = (): boolean => active() && this.readAttempt() === now
      const date = new Date(now)
      const next = new Pool()
      next.owner = this.owner
      next.updated = now
      const frames = await this.candidates(source, previous, next, date, current)
      if (!current()) return false
      let downloads = 0
      // Bound concurrency and keep ranking stable when transfers finish out of
      // order. Never exceed one pool of new requests, even on partial failures.
      let cursor = 0
      while (cursor < frames.length && next.items.length < poolLimit) {
        if (!current()) return false
        const pending: Promise<Preview | undefined>[] = []
        const count = Math.min(parallelPreviews, poolLimit - next.items.length)
        while (cursor < frames.length && pending.length < count) {
          const f = frames[cursor++]
          const version = f.unitId + ':' + f.cache
          const hit = previous.items.find((p: Preview) => p.key === f.selectionKey() && p.stamp === f.stamp &&
            p.version === version && (!f.sharedAlbum || p.albumOffset === f.albumOffset))
          if (hit) {
            pending.push(Promise.resolve(hit))
            continue
          }
          if (!source.cached(f)) {
            if (downloads >= poolLimit) continue
            downloads++
          }
          pending.push(this.preview(source, f, version, now, created))
        }
        const group = await Promise.all(pending)
        for (const item of group) if (item) next.items.push(item)
      }
      // Network/decoding failures must not replace a working carousel with
      // an empty card. A successfully fetched empty timeline is different.
      if (!current() || (frames.length && next.items.length < Math.min(2, frames.length))) return false
      if (next.items.length < Math.min(previous.items.length, frames.length, batchSize * 3)) return false
      next.items = alignPool(next.items, date)
      // A short background window may yield fewer pictures than were
      // available. Keep them playable; at most retry after the backoff.
      next.partial = next.items.length < Math.min(frames.length, batchSize * 3)
      if (!next.items.length || next.partial) next.attempted = now
      this.commit(next)
      committed = true
      this.prune(next.items)
      return true
    } finally {
      if (!committed) {
        for (const path of created) discard(path)
        for (const p of expired) discard(this.dir + '/' + p.file)
      }
      source.close()
      if (lock) {
        if (acquired) { try { lock.unlock() } catch (_) {} }
        try { fs.closeSync(lock) } catch (_) {}
      }
    }
  }

  private readAttempt(): number {
    try { return (JSON.parse(fs.readTextSync(this.path)) as Pool).attempted } catch (_) { return 0 }
  }
}
