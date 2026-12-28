import { common } from '@kit.AbilityKit'
import { fileIo as fs, fileUri } from '@kit.CoreFileKit'
import { Frame, Photos, isImage, movieOffset, sampleFrames, Batch, AlbumPage, PhotoAlbum, PAGE_SIZE,
  SessionExpiredError } from './Library'
import type { LoginSession } from './Library'
import { LocalPhotos } from './Sync'
import { SmartAlbums } from './Smart'
import { Wire, RequestCanceledError } from './Wire'
import type { Cancelable } from './Wire'
import { Gallery, PhotoYear } from './Gallery'
import { BrowseCache, previewFile, previewKey, restoredPreviews } from './BrowseCache'
import type { PreviewIndex, StoredPreview } from './BrowseCache'
import { byDate } from './Dates'
import type { TimeWindow } from './Discovery'
import { inside } from './Discovery'

export function saveFile(path: string, bytes: ArrayBuffer | string): void {
  let file: fs.File | undefined
  try {
    file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
    const written = fs.writeSync(file.fd, bytes)
    if (typeof bytes !== 'string' && written !== bytes.byteLength) throw new Error('写入未完成')
  } catch (_) { throw new Error('无法保存本机数据，请检查可用空间') }
  finally { if (file) { try { fs.closeSync(file) } catch (_) {} } }
}

export async function saveFileAsync(path: string, bytes: ArrayBuffer | string): Promise<void> {
  const tmp = path + '.' + String(Date.now()) + '.' + String(Math.floor(Math.random() * 1e6)) + '.tmp'
  let file: fs.File | undefined
  try {
    try {
      file = await fs.open(tmp, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
      const written = await fs.write(file.fd, bytes)
      if (typeof bytes !== 'string' && written !== bytes.byteLength) throw new Error('写入未完成')
    } finally {
      if (file) {
        const opened = file
        file = undefined
        try { await fs.close(opened) } catch (_) {}
      }
    }
    await fs.rename(tmp, path)
  } catch (_) {
    await discardAsync(tmp)
    throw new Error('无法保存本机数据，请检查可用空间')
  }
}

export function exists(path: string): boolean {
  try { return fs.accessSync(path) } catch (_) { return false }
}

export function discard(path: string): void {
  try { fs.unlinkSync(path) } catch (_) {}
}

export async function discardAsync(path: string): Promise<void> {
  if (!path) return
  try { await fs.unlink(path) } catch (_) {}
}

interface Cue { key: string; second: number }
interface CueFile { owner: string; items: Cue[] }

const THUMB_CONCURRENCY = 4

class Flight {
  key: string
  frame: Frame
  size: string
  throttled: boolean
  refs: number = 0
  canceled: boolean = false
  settled: boolean = false
  queued: boolean = false
  prev?: Flight
  next?: Flight
  cancelWire?: () => void
  promise: Promise<string>
  resolve: (filePath: string) => void = (_filePath: string): void => {}
  reject: (err: Object) => void = (_err: Object): void => {}

  constructor(key: string, frame: Frame, size: string, throttled: boolean) {
    this.key = key
    this.frame = frame
    this.size = size
    this.throttled = throttled
    this.promise = new Promise<string>((res: (v: string) => void, rej: (e: Object) => void) => {
      this.resolve = res
      this.reject = rej
    })
  }
}

export class Library {
  private cues: Cue[] = []
  private user: string = ''

  setOwner(owner: string): void {
    if (!this.demo && owner !== this.user) {
      this.local.clear()
      if (this.user) this.clearPreviews()
      this.restorePreviews(owner)
    }
    this.user = owner
    this.cues = []
    if (this.demo) return
    const file = this.ctx.filesDir + '/highlights.json'
    try {
      const saved = JSON.parse(fs.readTextSync(file)) as CueFile
      if (saved.owner === owner && Array.isArray(saved.items)) this.cues = saved.items.slice(0, 500)
      else discard(file)
    } catch (_) {}
  }

  private cueKey(f: Frame): string { return f.key() + '-' + f.stamp + '-' + f.size }

  moments(f: Frame): number[] {
    const key = this.cueKey(f)
    return this.cues.filter((m: Cue) => m.key === key).map((m: Cue) => m.second)
      .sort((a: number, b: number) => a - b)
  }

  mark(f: Frame, second: number, remove: boolean): number[] {
    if (!f.video() || this.closed || !this.user || !Number.isSafeInteger(second) || second < 0) return []
    const key = this.cueKey(f)
    const next = this.cues.filter((m: Cue) => m.key !== key || m.second !== second)
    if (!remove) {
      if (next.length >= 500) throw new Error('本机已保存 500 个标记，请先移除旧标记')
      next.unshift({ key: key, second: second })
    }
    if (!this.demo) {
      const file = this.ctx.filesDir + '/highlights.json'
      const payload: CueFile = { owner: this.user, items: next }
      try {
        saveFile(file + '.tmp', JSON.stringify(payload))
        fs.renameSync(file + '.tmp', file)
      } catch (_) { throw new Error('无法保存时间标记') }
    }
    this.cues = next
    return this.moments(f)
  }

  private ctx: common.UIAbilityContext
  private origin: string
  readonly wire?: Wire
  readonly local: LocalPhotos = new LocalPhotos()
  readonly smart: SmartAlbums
  readonly gallery: Gallery
  readonly api?: Photos
  readonly demo: boolean
  searches: string[] = []

  rememberSearch(value: string): void {
    const text = value.trim()
    if (text) this.searches = [text].concat(this.searches.filter((old: string) => old !== text)).slice(0, 8)
  }

  private cacheDir: string
  private previewDir: string
  private flushTimer: number = -1
  private cacheEpoch: number = 0
  private pages: BrowseCache<Batch> = new BrowseCache<Batch>(24)
  private samplesByMonth: BrowseCache<Batch> = new BrowseCache<Batch>(120)
  private yearIndex: BrowseCache<PhotoYear[]> = new BrowseCache<PhotoYear[]>(2)
  private closed: boolean = false
  keepSession: boolean = false
  private readonly unique: string = String(Date.now()) + '-' + String(Math.floor(Math.random() * 1e5))
  private serial: number = 0
  private cache: Map<string, string> = new Map()
  private pending: Map<string, Flight> = new Map()
  private thumbHead?: Flight
  private thumbTail?: Flight
  private activeThumbs: number = 0
  private sample: Frame[] = []
  private weights: Map<string, number> = new Map()
  private used: number = 0

  constructor(ctx: common.UIAbilityContext, host: string = '', ip: string = '') {
    this.ctx = ctx
    this.origin = host
    this.cacheDir = ctx.cacheDir + '/previews'
    this.previewDir = ctx.cacheDir + '/thumbs-v1'
    this.demo = !host
    if (this.demo) {
      this.sample = sampleFrames(new Date())
    } else {
      this.wire = new Wire(host, ip)
      this.api = new Photos(host, this.wire)
    }
    this.smart = new SmartAlbums(this.api, this.wire)
    this.gallery = new Gallery(this.api, this.wire, this.sample)
    try {
      if (!exists(this.cacheDir)) fs.mkdirSync(this.cacheDir)
    } catch (_) { throw new Error('无法访问浏览缓存，请检查设备可用空间') }
    this.cleanStaleCache()
  }

  // Only a successful sign-in calls setOwner. The index contains opaque
  // cache keys and app-generated filenames, never URLs or session credentials.
  private restorePreviews(owner: string): void {
    const root = this.previewDir
    try {
      if (!exists(root)) fs.mkdirSync(root)
      const path = root + '/index.json'
      const saved = restoredPreviews(exists(path) ? fs.readTextSync(path) : '', owner)
      const keep = new Set<string>()
      for (const entry of saved) {
        this.cache.set(entry.key, root + '/' + entry.file)
        this.weights.set(entry.key, entry.size)
        this.used += entry.size
        keep.add(entry.file)
      }
      if (!saved.length) discard(path)
      // The system may evict any cache file. Validate existence lazily on hit.
      const prefix = this.unique + '-'
      fs.listFile(root).then((names: string[]) => {
        if (this.closed || this.user !== owner) return
        for (const name of names) {
          if (name.startsWith(prefix) || keep.has(name)) continue
          if (previewFile(name) || /^\d+-\d+-\d+\.img\.\d+\.\d+\.tmp$/.test(name)) discardAsync(root + '/' + name)
        }
      }).catch(() => {})
    } catch (_) {}
  }

  private writeIndex(): void {
    if (this.flushTimer >= 0) clearTimeout(this.flushTimer)
    this.flushTimer = -1
    if (!this.user || this.demo) return
    const items: StoredPreview[] = []
    const root = this.previewDir + '/'
    this.cache.forEach((path: string, key: string) => {
      if (path.startsWith(root)) items.push({ key: key, file: path.slice(root.length), size: this.weights.get(key) ?? 0 })
    })
    const path = root + 'index.json'
    const index: PreviewIndex = { owner: this.user, items: items }
    try {
      if (!items.length) { discard(path); return }
      saveFile(path + '.tmp', JSON.stringify(index))
      fs.renameSync(path + '.tmp', path)
    } catch (_) { discard(path + '.tmp') }
  }

  private scheduleIndex(): void {
    if (this.flushTimer >= 0 || this.closed || !this.user || this.demo) return
    this.flushTimer = setTimeout(() => this.writeIndex(), 500)
  }

  invalidatePages(): void {
    this.pages.clear()
    this.samplesByMonth.clear()
    this.yearIndex.clear()
  }

  forgetPhoto(item: Frame): void {
    // Drop every cached size/version of this one photo, preserving the rest
    // of the browsing cache and the independent backup history.
    this.invalidatePages()
    const prefix = '0:' + item.key() + ':'
    for (const flight of Array.from(this.pending.values())) {
      if (flight.key.startsWith(prefix)) this.cancelFlight(flight)
    }
    for (const key of Array.from(this.cache.keys())) {
      if (!key.startsWith(prefix)) continue
      discardAsync(this.cache.get(key) ?? '')
      this.used = Math.max(0, this.used - (this.weights.get(key) ?? 0))
      this.weights.delete(key)
      this.cache.delete(key)
    }
    this.scheduleIndex()
  }

  clearPreviews(): void {
    this.searches = []
    this.cacheEpoch++
    // Queued work must not populate a cleared cache or cross an account change.
    for (const flight of Array.from(this.pending.values())) this.cancelFlight(flight)
    this.invalidatePages()
    if (this.flushTimer >= 0) clearTimeout(this.flushTimer)
    this.flushTimer = -1
    if (this.user && !this.demo) {
      const root = this.previewDir + '/'
      discard(root + 'index.json')
      discard(root + 'index.json.tmp')
      try {
        for (const name of fs.listFileSync(this.previewDir)) {
          if (previewFile(name)) discardAsync(root + name)
        }
      } catch (_) {}
    }
    for (const path of this.cache.values()) {
      if (!path.startsWith(this.previewDir + '/')) discardAsync(path)
    }
    this.cache.clear()
    this.weights.clear()
    this.used = 0
  }

  private cleanStaleCache(): void {
    const dir = this.cacheDir
    const prefix = this.unique + '-'
    fs.listFile(dir).then(async (names: string[]): Promise<void> => {
      for (let i = 0; i < names.length; i++) {
        const name = names[i]
        if (!name.startsWith(prefix)) {
          await discardAsync(dir + '/' + name)
        }
      }
    }).catch(() => {})
  }

  private enqueueThumb(flight: Flight): void {
    if (flight.queued) return
    flight.queued = true
    flight.prev = this.thumbTail
    flight.next = undefined
    if (this.thumbTail) this.thumbTail.next = flight
    else this.thumbHead = flight
    this.thumbTail = flight
  }

  private removeThumb(flight: Flight): void {
    if (!flight.queued) return
    flight.queued = false
    if (flight.prev) flight.prev.next = flight.next
    else this.thumbHead = flight.next
    if (flight.next) flight.next.prev = flight.prev
    else this.thumbTail = flight.prev
    flight.prev = undefined
    flight.next = undefined
  }

  private popThumb(): Flight | undefined {
    const item = this.thumbTail
    if (!item) return undefined
    this.removeThumb(item)
    return item
  }

  private pumpThumbs(): void {
    while (!this.closed && this.activeThumbs < THUMB_CONCURRENCY) {
      const next = this.popThumb()
      if (!next) break
      if (next.canceled || next.settled) continue
      this.activeThumbs++
      this.startFlight(next)
    }
  }

  private releaseFlight(flight: Flight): void {
    if (flight.settled || flight.canceled) return
    flight.refs = Math.max(0, flight.refs - 1)
    if (flight.refs > 0) return
    this.cancelFlight(flight)
  }

  private cancelFlight(flight: Flight): void {
    flight.canceled = true
    if (this.pending.get(flight.key) === flight) this.pending.delete(flight.key)
    if (flight.queued) {
      this.removeThumb(flight)
    }
    const cancelFn = flight.cancelWire
    flight.cancelWire = undefined
    if (cancelFn) {
      try { cancelFn() } catch (_) {}
    }
    flight.settled = true
    flight.reject(new RequestCanceledError())
  }

  private startFlight(flight: Flight): void {
    this.load(flight).then((filePath: string): void => {
      if (this.pending.get(flight.key) === flight) this.pending.delete(flight.key)
      if (!flight.settled) {
        flight.settled = true
        flight.resolve(filePath)
      }
    }).catch((err: Object): void => {
      if (this.pending.get(flight.key) === flight) this.pending.delete(flight.key)
      if (!flight.settled) {
        flight.settled = true
        flight.reject(err instanceof Error ? err : new Error('媒体暂不可用'))
      }
    }).finally((): void => {
      flight.cancelWire = undefined
      if (flight.throttled) {
        this.activeThumbs = Math.max(0, this.activeThumbs - 1)
        this.pumpThumbs()
      }
    })
  }

  // The first page is both the live DSM check and the timeline's initial data.
  // Never open the gallery or its local previews on a cache hit from another login.
  async resume(session: LoginSession): Promise<boolean> {
    if (!this.api || this.closed || this.user) throw new Error('无法恢复连接')
    this.invalidatePages()
    this.api.useSession(session)
    try {
      await this.page(false, false, 0)
      this.keepSession = true
      return true
    } catch (err) {
      this.api.clearSession()
      if (err instanceof SessionExpiredError) return false
      throw err as Error
    }
  }

  close(forget: boolean = false): void {
    if (this.closed) return
    if (forget) this.clearPreviews()
    else this.writeIndex()
    this.invalidatePages()
    this.searches = []
    this.local.clear()
    this.closed = true
    while (this.thumbTail) {
      const queued = this.popThumb()
      if (!queued) break
      queued.canceled = true
      if (!queued.settled) {
        queued.settled = true
        queued.reject(new Error('连接已关闭'))
      }
    }
    for (const flight of this.pending.values()) {
      flight.canceled = true
      const cancelFn = flight.cancelWire
      flight.cancelWire = undefined
      if (cancelFn) {
        try { cancelFn() } catch (_) {}
      }
      if (!flight.settled) {
        flight.settled = true
        flight.reject(new Error('连接已关闭'))
      }
    }
    this.pending.clear()
    const files = Array.from(this.cache.values())
    this.cache.clear()
    this.weights.clear()
    this.used = 0
    for (let i = 0; i < files.length; i++) {
      if (!files[i].startsWith(this.previewDir + '/')) discardAsync(files[i])
    }
    const session = this.wire
    if (this.api && (forget || !this.keepSession)) {
      this.api.logout().catch(() => {}).finally(() => session?.close())
    } else {
      this.api?.clearSession()
      session?.close()
    }
  }

  async page(team: boolean, videos: boolean, offset: number, id: number = 0): Promise<Batch> {
    if (this.api) {
      const api = this.api
      if (id || offset >= 3 * PAGE_SIZE) return api.list(team, videos, offset, id)
      return this.pages.get('page:' + team + ':' + videos + ':' + offset, () => api.list(team, videos, offset))
    }
    const b = new Batch()
    b.frames = this.sample.filter((f: Frame) => (!videos || f.video()) && (!id || f.id === id))
      .slice(offset, offset + PAGE_SIZE)
    b.count = b.frames.length
    return b
  }

  private sampleAlbum(id: number): Frame[] {
    if (id === 1) return this.sample.slice(0, 3)
    if (id === 2) return this.sample.slice(3)
    if (id === 4) return this.sample.slice(4)
    return id === 3 ? this.sample.slice() : []
  }

  async albums(shared: boolean, offset: number): Promise<AlbumPage> {
    if (this.api) return this.api.albums(shared, offset)
    const page = new AlbumPage()
    if (offset) return page
    for (const id of shared ? [1, 2] : [3, 4]) {
      const album = new PhotoAlbum()
      const frames = this.sampleAlbum(id)
      album.id = id
      album.received = shared
      album.shared = shared || id === 4
      album.sharedBy = shared ? (id === 1 ? '小夏' : '阿远') : ''
      album.name = ['海边假日', '林间漫步', '一年四季', '日落时分'][id - 1]
      album.count = frames.length
      album.cover = id === 4 ? frames[0] : frames[frames.length - 1]
      page.albums.push(album)
    }
    page.count = page.albums.length
    return page
  }

  async albumItems(id: number, offset: number, received: boolean = false): Promise<Batch> {
    if (this.api) return this.api.albumItems(id, offset, received)
    const page = new Batch()
    page.frames = this.sampleAlbum(id).slice(offset, offset + PAGE_SIZE)
    page.count = page.frames.length
    return page
  }

  years(team: boolean): Promise<PhotoYear[]> {
    return this.yearIndex.get(String(team), () => this.gallery.years(team))
  }

  async dates(team: boolean, ranges: TimeWindow[], offset: number = 0, limit: number = PAGE_SIZE): Promise<Batch> {
    if (this.closed || !ranges.length) throw new Error('无法查询此日期')
    if (this.api && this.wire) {
      const api = this.api
      const wire = this.wire
      const query = () => byDate(api, wire, this.origin, team, ranges, offset, limit)
      if (offset !== 0 || ranges.length !== 1) return query()
      const key = 'date:' + team + ':' + JSON.stringify(ranges) + ':' + limit
      return (limit === 4 ? this.samplesByMonth : this.pages).get(key, query)
    }
    const b = new Batch()
    b.frames = this.sample.filter((f: Frame) => inside(f.stamp, ranges)).slice(offset, offset + limit)
    b.count = b.frames.length
    return b
  }

  peekPicture(f: Frame, size: string = 'sm'): string {
    if (this.closed) return ''
    const k = previewKey(f, size)
    const file = this.cache.get(k)
    if (!file) return ''
    if (!exists(file)) {
      this.used = Math.max(0, this.used - (this.weights.get(k) ?? 0))
      this.cache.delete(k)
      this.weights.delete(k)
      return ''
    }
    this.cache.delete(k)
    this.cache.set(k, file)
    return fileUri.getUriFromPath(file)
  }

  acquirePicture(f: Frame, size: string = 'sm'): Cancelable<string> {
    const handle = this.acquireObtain(f, size)
    return {
      promise: handle.promise.then((filePath: string): string => fileUri.getUriFromPath(filePath)),
      cancel: handle.cancel
    }
  }

  async picture(f: Frame, size: string = 'sm'): Promise<string> {
    return this.acquirePicture(f, size).promise
  }

  private async fetchBytes(f: Frame, size: string, onCancel?: (fn?: () => void) => void): Promise<ArrayBuffer> {
    if (this.closed) throw new Error('连接已关闭')
    if (f.sample && this.demo) {
      const path = size === 'movie' ? (f.kind === 'live' ? 'tide.mp4' : 'sun.mp4') : 'scene' + f.sample + '.jpg'
      try {
        const raw = await this.ctx.resourceManager.getRawFileContent(path)
        return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
      } catch (_) { throw new Error('演示资源暂不可用') }
    }
    if (!this.api || !this.wire || f.sample) throw new Error('请重新连接')
    if (size === 'full' && f.size > 45 * 1024 * 1024) throw new Error('原图超过 45 MB，请查看高清预览')
    const body = this.api.sharedForm(f, size)
    const url = body ? this.api.mediaEndpoint() : size === 'movie' ? this.api.video(f) :
      size === 'full' ? this.api.original(f) : this.api.thumbnail(f, size)
    const task = this.wire.bytesWithCancel(url, this.api.headers(), body)
    onCancel?.(task.cancel)
    let data: ArrayBuffer
    try { data = await task.promise } finally { onCancel?.(undefined) }
    if (size !== 'movie' && !isImage(data)) throw new Error('未取得图片，可能缺少预览或会话已过期')
    return data
  }

  async data(f: Frame, size: string): Promise<ArrayBuffer> {
    return this.fetchBytes(f, size)
  }

  private acquireObtain(f: Frame, size: string): Cancelable<string> {
    if (this.closed) {
      return {
        promise: Promise.reject(new Error('连接已关闭')),
        cancel: (): void => {}
      }
    }
    const k = previewKey(f, size)
    const file = this.cache.get(k)
    if (file && exists(file)) {
      this.cache.delete(k)
      this.cache.set(k, file)
      return {
        promise: Promise.resolve(file),
        cancel: (): void => {}
      }
    }
    let flight = this.pending.get(k)
    if (!flight || flight.canceled || flight.settled) {
      const throttled = size === 'sm' || size === 'm'
      flight = new Flight(k, f, size, throttled)
      flight.refs = 1
      this.pending.set(k, flight)
      if (throttled) {
        this.enqueueThumb(flight)
        this.pumpThumbs()
      } else {
        this.startFlight(flight)
      }
    } else {
      flight.refs++
      if (flight.queued) {
        this.removeThumb(flight)
        this.enqueueThumb(flight)
      }
    }
    const activeFlight = flight
    let released = false
    return {
      promise: activeFlight.promise,
      cancel: (): void => {
        if (released) return
        released = true
        this.releaseFlight(activeFlight)
      }
    }
  }

  async obtain(f: Frame, size: string): Promise<string> {
    return this.acquireObtain(f, size).promise
  }

  private async load(flight: Flight): Promise<string> {
    const epoch = this.cacheEpoch
    const f = flight.frame
    const k = flight.key
    const size = flight.size
    const bindCancel = (fn?: () => void): void => {
      flight.cancelWire = fn
      if (flight.canceled && fn) {
        flight.cancelWire = undefined
        try { fn() } catch (_) {}
      }
    }
    let data: ArrayBuffer
    if (size === 'embedded') {
      const jpeg = await this.fetchBytes(f, 'full', bindCancel)
      const offset = movieOffset(new Uint8Array(jpeg))
      if (offset < 0) throw new Error('没有找到内嵌短片。若另有配套视频，请保留两份文件')
      data = jpeg.slice(offset)
    } else {
      data = await this.fetchBytes(f, size, bindCancel)
    }
    if (this.closed) throw new Error('连接已关闭')
    if (flight.canceled) throw new RequestCanceledError()
    const movie = size === 'movie' || size === 'embedded'
    const keep = !!this.user && !this.demo && size === 'sm' && !f.sharedAlbum &&
      typeof f.cache === 'string' && /^[^:\r\n]{1,256}$/.test(f.cache) && exists(this.previewDir)
    const dir = keep ? this.previewDir : this.cacheDir
    const filePath = dir + '/' + this.unique + '-' + String(++this.serial) + (movie ? '.mp4' : '.img')
    await saveFileAsync(filePath, data)
    if (this.closed || epoch !== this.cacheEpoch || flight.canceled) {
      discardAsync(filePath)
      throw new RequestCanceledError()
    }
    const prevPath = this.cache.get(k)
    if (prevPath && prevPath !== filePath) discardAsync(prevPath)
    this.cache.delete(k)
    this.cache.set(k, filePath)
    this.used += data.byteLength - (this.weights.get(k) ?? 0)
    this.weights.set(k, data.byteLength)
    this.scheduleIndex()
    while (this.cache.size > 320 || this.used > 120 * 1024 * 1024) {
      let first = ''
      for (const key of this.cache.keys()) {
        first = key
        break
      }
      if (!first) break
      discardAsync(this.cache.get(first) ?? '')
      this.used = Math.max(0, this.used - (this.weights.get(first) ?? 0))
      this.cache.delete(first)
      this.weights.delete(first)
    }
    return filePath
  }
}
