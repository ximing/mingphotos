import { fileIo as fs } from '@kit.CoreFileKit'
import { Frame, isImage } from '../core/Library'
import type { Batch, Selection } from '../core/Library'
import { desktopCandidates } from '../core/Memories'
import { discard, saveFile, saveFileAsync } from '../core/Media'

const capacity = 10
const maxBytes = 512 * 1024
const maxDownloads = 5
const hour = 3600000
const autoFile = /^auto_p\d+_\d+_\d+\.jpg$/

export interface CardFeed {
  open: (owner: string) => Promise<boolean>
  list: (offset: number) => Promise<Batch>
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

  private read(): Pool {
    const pool = new Pool()
    pool.owner = this.owner
    if (!this.owner || this.owner === 'demo') return pool
    try {
      if (!fs.accessSync(this.path)) return pool
      const saved = JSON.parse(fs.readTextSync(this.path)) as Pool
      if (saved.owner !== this.owner || !Array.isArray(saved.items)) return pool
      if (Number.isSafeInteger(saved.updated)) pool.updated = saved.updated
      if (Number.isSafeInteger(saved.attempted)) pool.attempted = saved.attempted
      const keys = new Set<string>()
      for (const p of saved.items.slice(0, capacity)) {
        if (!p || p.team !== false || p.sample !== 0 || !Number.isSafeInteger(p.id) || p.id <= 0 ||
          p.key !== 'p' + p.id || !Number.isFinite(p.stamp) || p.stamp <= 0 || keys.has(p.key) ||
          typeof p.file !== 'string' || !autoFile.test(p.file) || !p.file.startsWith('auto_' + p.key + '_') ||
          !validSize(this.dir + '/' + p.file)) continue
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
        if (!names.has(name) && (autoFile.test(name) || /^auto_p\d+_\d+_\d+\.jpg\.\d+\.\d+\.tmp$/.test(name))) {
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

  private due(pool: Pool, now: number, signedIn: boolean): boolean {
    if (pool.items.length && recent(pool.updated, now, pool.items.length > 1 ? 72 : 24)) return false
    return signedIn || !recent(pool.attempted, now, 6)
  }

  async refill(source: CardFeed, active: () => boolean, signedIn: boolean): Promise<boolean> {
    if (!this.owner || this.owner === 'demo' || !active() || !this.due(this.read(), Date.now(), signedIn)) return false
    // Non-blocking and released by the OS even if it stops the extension.
    let lock: fs.File | undefined
    let acquired = false
    const created: string[] = []
    let committed = false
    try {
      lock = fs.openSync(this.path + '.lock', fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE)
      lock.tryLock(true)
      acquired = true
      const previous = this.read()
      const now = Date.now()
      if (!this.due(previous, now, signedIn) || !active()) return false
      this.prune(previous.items)
      if (!await source.open(this.owner) || !active()) return false
      previous.attempted = now
      this.commit(previous)
      const current = (): boolean => active() && this.readAttempt() === now
      const first = await source.list(0)
      if (!current()) return false
      let frames = desktopCandidates(first.frames, new Date(now), previous.items)
      if (frames.length < 2 && first.more && first.count > 0) {
        const second = await source.list(first.count)
        if (!current()) return false
        frames = desktopCandidates(first.frames.concat(second.frames), new Date(now), previous.items)
      }
      const next = new Pool()
      next.owner = this.owner
      next.updated = now
      let downloads = 0
      for (const f of frames) {
        if (next.items.length === capacity) break
        const version = f.unitId + ':' + f.cache
        const hit = previous.items.find((p: Preview) => p.key === f.key() && p.stamp === f.stamp && p.version === version)
        if (hit) {
          next.items.push(hit)
          continue
        }
        if (!source.cached(f)) {
          if (downloads >= maxDownloads) continue
          downloads++
        }
        if (!current()) return false
        const file = 'auto_' + f.key() + '_' + now + '_' + Math.floor(Math.random() * 1e6) + '.jpg'
        const path = this.dir + '/' + file
        try {
          const image = await source.preview(f)
          if (!current()) return false
          created.push(path)
          if (!await this.store(image, path)) continue
          next.items.push({ id: f.id, key: f.key(), stamp: f.stamp, team: false, sample: 0, file: file, version: version })
        } catch (_) {}
      }
      // Network/decoding failures must not replace a working carousel with
      // an empty card. A successfully fetched empty timeline is different.
      if (!current() || (frames.length && next.items.length < Math.min(2, frames.length))) return false
      if (!next.items.length) next.attempted = now
      this.commit(next)
      committed = true
      this.prune(next.items)
      return true
    } finally {
      if (!committed) {
        for (const path of created) discard(path)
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
