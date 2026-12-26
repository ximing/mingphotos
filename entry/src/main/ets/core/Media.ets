import { common } from '@kit.AbilityKit'
import { fileIo as fs, fileUri } from '@kit.CoreFileKit'
import { Frame, Photos, isImage, movieOffset, sampleFrames, Batch, PAGE_SIZE } from './Library'
import { Wire } from './Wire'
import { byDate } from './Dates'
import type { TimeWindow } from './Discovery'
import { yearsAgo, inside } from './Discovery'

export function saveFile(path: string, bytes: ArrayBuffer | string): void {
  let file: fs.File | undefined
  try {
    file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
    const written = fs.writeSync(file.fd, bytes)
    if (typeof bytes !== 'string' && written !== bytes.byteLength) throw new Error('写入未完成')
  } catch (_) { throw new Error('无法保存本机数据，请检查可用空间') }
  finally { if (file) { try { fs.closeSync(file) } catch (_) {} } }
}

export function exists(path: string): boolean {
  try { return fs.accessSync(path) } catch (_) { return false }
}

export function discard(path: string): void {
  try { fs.unlinkSync(path) } catch (_) {}
}

interface Cue { key: string; second: number }
interface CueFile { owner: string; items: Cue[] }

export class Library {
  private cues: Cue[] = []
  private user: string = ''

  setOwner(owner: string): void {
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
      next.unshift({key: key, second: second})
    }
    if (!this.demo) {
      const file = this.ctx.filesDir + '/highlights.json'
      const payload: CueFile = {owner: this.user, items: next}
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
  readonly api?: Photos
  readonly demo: boolean
  private cacheDir: string
  private closed: boolean = false
  private readonly unique: string = String(Date.now())
  private serial: number = 0
  private cache: Map<string, string> = new Map()
  private pending: Map<string, Promise<string>> = new Map()
  private sample: Frame[] = []
  private weights: Map<string, number> = new Map()
  private used: number = 0

  constructor(ctx: common.UIAbilityContext, host: string = '', ip: string = '') {
    this.ctx = ctx
    this.origin = host
    this.cacheDir = ctx.cacheDir + '/previews'
    this.demo = !host
    if (this.demo) {
      this.sample = sampleFrames(new Date())
    } else {
      this.wire = new Wire(host, ip)
      this.api = new Photos(host, this.wire)
    }
    try {
      if (!exists(this.cacheDir)) fs.mkdirSync(this.cacheDir)
      for (const f of fs.listFileSync(this.cacheDir)) discard(this.cacheDir + '/' + f)
    } catch (_) { throw new Error('无法访问浏览缓存，请检查设备可用空间') }
  }

  close(): void {
    this.closed = true
    for (const path of this.cache.values()) discard(path)
    this.cache.clear()
    this.pending.clear()
    const session = this.wire
    if (this.api) {
      this.api.logout().catch(() => {}).finally(() => session?.close())
    } else session?.close()
  }

  async page(team: boolean, videos: boolean, offset: number, id: number = 0): Promise<Batch> {
    if (this.api) return this.api.list(team, videos, offset, id)
    const b = new Batch()
    b.frames = this.sample.filter((f: Frame) => (!videos || f.video()) && (!id || f.id === id))
      .slice(offset, offset + PAGE_SIZE)
    b.count = b.frames.length
    return b
  }

  async dates(team: boolean, ranges: TimeWindow[], offset: number = 0): Promise<Batch> {
    if (this.closed || !ranges.length) throw new Error('无法查询此日期')
    if (this.api && this.wire) return byDate(this.api, this.wire, this.origin, team, ranges, offset)
    const b = new Batch()
    b.frames = this.sample.filter((f: Frame) => inside(f.stamp, ranges)).slice(offset, offset + PAGE_SIZE)
    b.count = b.frames.length
    return b
  }

  async history(team: boolean): Promise<Frame[]> {
    const ranges = yearsAgo(new Date())
    const page = await this.dates(team, ranges)
    return page.frames
  }

  async picture(f: Frame, size: string = 'sm'): Promise<string> {
    const path = await this.obtain(f, size)
    return fileUri.getUriFromPath(path)
  }

  async data(f: Frame, size: string): Promise<ArrayBuffer> {
    if (this.closed) throw new Error('连接已关闭')
    if (f.sample && this.demo) {
      const path = size === 'movie' ? (f.kind === 'live' ? 'tide.mp4' : 'sun.mp4') : 'scene' + f.sample + '.jpg'
      try {
        const raw = await this.ctx.resourceManager.getRawFileContent(path)
        return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
      } catch (_) { throw new Error('演示资源暂不可用') }
    }
    if (!this.api || !this.wire || f.sample) throw new Error('请重新连接')
    if (size === 'movie') {
      return this.wire.bytes(this.api.video(f), this.api.headers())
    }
    if (size === 'full' && f.size > 45 * 1024 * 1024) throw new Error('原图超过 45 MB，请查看高清预览')
    const url = size === 'full' ? this.api.original(f) : this.api.thumbnail(f, size)
    const data = await this.wire.bytes(url, this.api.headers())
    if (!isImage(data)) throw new Error('未取得图片，可能缺少预览或会话已过期')
    return data
  }

  async obtain(f: Frame, size: string): Promise<string> {
    if (this.closed) throw new Error('连接已关闭')
    const k = f.key() + ':' + f.cache + ':' + size
    const file = this.cache.get(k)
    if (file && exists(file)) {
      this.cache.delete(k)
      this.cache.set(k, file)
      return file
    }
    const flight = this.pending.get(k)
    if (flight) return flight
    const p = this.load(f, k, size)
    this.pending.set(k, p)
    try { return await p } finally { this.pending.delete(k) }
  }

  private async load(f: Frame, k: string, size: string): Promise<string> {
    let data: ArrayBuffer
    if (size === 'embedded') {
      const jpeg = await this.data(f, 'full')
      const offset = movieOffset(new Uint8Array(jpeg))
      if (offset < 0) throw new Error('没有找到内嵌短片。若另有配套视频，请保留两份文件')
      data = jpeg.slice(offset)
    } else {
      data = await this.data(f, size)
    }
    if (this.closed) throw new Error('连接已关闭')
    const movie = size === 'movie' || size === 'embedded'
    const path = this.cacheDir + '/' + this.unique + '-' + (++this.serial) + (movie ? '.mp4' : '.img')
    saveFile(path, data)
    this.cache.set(k, path)
    this.used += data.byteLength - (this.weights.get(k) ?? 0)
    this.weights.set(k, data.byteLength)
    while (this.cache.size > 320 || this.used > 120 * 1024 * 1024) {
      const first = Array.from(this.cache.keys())[0]
      discard(this.cache.get(first) ?? '')
      this.used -= this.weights.get(first) ?? 0
      this.cache.delete(first)
      this.weights.delete(first)
    }
    return path
  }
}
