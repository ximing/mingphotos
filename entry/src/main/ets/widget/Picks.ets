import { fileIo as fs } from '@kit.CoreFileKit'
import { formBindingData, formInfo, formProvider } from '@kit.FormKit'
import { Recommendations } from './Recommendations'
import type { CardFeed } from './Recommendations'
import { day, Frame } from '../core/Library'
import type { Selection } from '../core/Library'
import { calendarDay, momentQueue } from '../core/Memories'
import { saveFile, discard, saveFileAsync, discardAsync, Library } from '../core/Media'

// Five local previews stay below Form Kit's 10 MB shared-memory limit.
// Each image gets its own route and caption, including while the app is closed.
const maxSlides = 5
const previewLimit = 1500000

class Slide {
  pick: string = ''
  caption: string = ''
  title: string = '精彩时刻'
  photo: string = ''
}

class Payload extends Slide {
  hint: string = '登录帧藏后自动选片'
  canSkip: string = ''
  slides: string = ''
  more: string = ''
  formImages: Record<string, number> = {}
}

function closeFiles(files: fs.File[]): void {
  for (const file of files) {
    try { fs.closeSync(file) } catch (_) {}
  }
  files.length = 0
}

export class CardBinding {
  data: formBindingData.FormBindingData
  private files: fs.File[]
  constructor(data: formBindingData.FormBindingData, files: fs.File[]) {
    this.data = data
    this.files = files
  }

  close(): void { closeFiles(this.files) }
}

class Stored {
  owner: string = ''
  items: Selection[] = []
}

// The form extension is a separate process. Persist a cursor per actual
// form ID, independently of the account file written by the main UI.
// Keep the published form names so upgrades retain existing launcher slots.
// HistoryCard is now 精选. MemoryCard is now 精彩时刻.
class CardState {
  history?: boolean
  manual: boolean = false
  day: number = 0
  offset: number = 0
}

function validItem(item: Selection): boolean {
  if (!item || !Number.isSafeInteger(item.id) || item.id <= 0) return false
  const key = (item.sample ? 'd' : item.team ? 's' : 'p') + item.id
  return item.key === key && typeof item.file === 'string' && item.file.startsWith(key + '_') &&
    /^[dsp]\d+_\d+\.jpg$/.test(item.file) && Number.isFinite(item.stamp)
}

export class Picks {
  private root: string
  private dir: string
  private path: string
  private store: Stored = new Stored()
  readonly isolated: boolean

  constructor(root: string, isolatedDemo: boolean = false) {
    this.root = root
    this.isolated = isolatedDemo
    this.dir = root + (isolatedDemo ? '/demo-desk' : '/desk')
    this.path = this.dir + '/choices.json'
    if (!fs.accessSync(this.dir)) fs.mkdirSync(this.dir)
    if (fs.accessSync(this.path)) {
      try {
        const saved = JSON.parse(fs.readTextSync(this.path)) as Stored
        if (Array.isArray(saved.items) && typeof saved.owner === 'string' && saved.owner) {
          this.store.owner = saved.owner
          this.store.items = saved.items.filter((item: Selection) => validItem(item)).slice(0, 24)
        }
      } catch (_) {}
    }
  }

  items(): Selection[] { return this.store.items.slice() }

  holdsPrivatePicks(): boolean {
    return !!this.store.owner && this.store.owner !== 'demo'
  }

  private pool(): Recommendations {
    return new Recommendations(this.dir, this.store.owner)
  }

  recommendations(): Selection[] {
    if (this.isolated || !this.store.owner || this.store.owner === 'demo') return []
    return this.pool().items()
  }

  private current(owner: string): boolean {
    if (owner !== this.store.owner) return false
    try {
      if (!fs.accessSync(this.path)) return !owner
      return (JSON.parse(fs.readTextSync(this.path)) as Stored).owner === owner
    } catch (_) { return false }
  }

  // The launcher may still host a card even if local registrations were lost.
  // Do not prefetch on the strength of a stale registration alone.
  async syncPublished(): Promise<boolean> {
    if (this.isolated) return false
    const owner = this.store.owner
    try {
      const published = await formProvider.getPublishedRunningFormInfos()
      if (!this.current(owner)) return false
      let moments = false
      for (const info of published) {
        if (info.formLocation !== undefined && info.formLocation !== formInfo.FormLocation.DESKTOP) continue
        const manual = info.formName === 'HistoryCard'
        if (!manual && info.formName !== 'MemoryCard') continue
        if (!manual) moments = true
        if (this.registered(info.formId) && this.state(info.formId).manual === manual) continue
        this.track(info.formId, false, manual)
        this.update(info.formId, manual)
      }
      return moments
    } catch (_) { return false }
  }

  private momentIds(): string[] {
    return this.files().filter((f: string) => /^card_\d+$/.test(f) && !this.state(f.slice(5)).manual)
      .map((f: string) => f.slice(5))
  }

  momentCard(id: string): boolean {
    return this.registered(id) && !this.state(id).manual
  }

  async refresh(source: CardFeed, online: () => boolean, signedIn: boolean = false): Promise<void> {
    if (this.isolated) return
    const owner = this.store.owner
    const active = (): boolean => online() && this.current(owner) && this.momentIds().length > 0
    try {
      if (!await this.pool().refill(source, active, signedIn) || !active()) return
      // The other process may have changed the manual selection meanwhile.
      const latest = new Picks(this.root)
      for (const id of latest.momentIds()) latest.update(id, false)
    } catch (_) {
      // A locked device, expired session or offline NAS leaves the last group intact.
    }
  }

  enter(owner: string): void {
    if (owner === this.store.owner) return
    this.clear()
    const next = new Stored()
    next.owner = owner
    this.commit(next)
  }

  clear(): void {
    this.store = new Stored()
    discard(this.path)
    for (const file of this.files()) {
      if (/^card_\d+$/.test(file)) {
        const id = file.slice(5)
        this.track(id, false, this.state(id).manual)
      } else discard(this.dir + '/' + file)
    }
    this.notify()
    this.syncPublished()
  }

  private writeAtomic(filePath: string, text: string): void {
    const tmp = filePath + '.' + Date.now() + '.' + Math.floor(Math.random() * 1e6) + '.tmp'
    try {
      saveFile(tmp, text)
      fs.renameSync(tmp, filePath)
    } finally {
      discard(tmp)
    }
  }

  private commit(next: Stored): void {
    try {
      this.writeAtomic(this.path, JSON.stringify(next))
    } catch (_) {
      throw new Error('保存精选失败')
    }
    this.store = next
    this.notify(true)
  }

  private async saveSelection(f: Frame, library: Library, target: string): Promise<void> {
    // Reuse the visible tile or a matched card preview. Make an independent
    // copy so evicting or rotating the automatic pool cannot remove a heart.
    const auto = this.recommendations().find((p: Selection) => p.key === f.key() && p.stamp === f.stamp)
    let source = auto ? this.pathFor(auto) : ''
    if (!source && !f.sample) {
      try {
        const size = library.peekPicture(f, 'm') ? 'm' : 'sm'
        if (library.peekPicture(f, size)) source = await library.obtain(f, size)
      } catch (_) {}
    }
    if (source) {
      try {
        const bytes = fs.statSync(source).size
        if (bytes > 0 && bytes <= previewLimit) {
          await fs.copyFile(source, target)
          if (fs.statSync(target).size === bytes) return
        }
      } catch (_) {}
      discard(target)
    }
    let data: ArrayBuffer
    try { data = await library.data(f, 'm') } catch (_) { data = await library.data(f, 'sm') }
    if (data.byteLength > previewLimit) data = await library.data(f, 'sm')
    if (data.byteLength > previewLimit) throw new Error('预览过大，无法添加到桌面')
    await saveFileAsync(target, data)
  }

  async toggle(f: Frame, library: Library): Promise<void> {
    const hit = this.store.items.find((p: Selection) => p.key === f.key())
    if (hit) {
      this.remove(hit.key)
      return
    }
    if (f.video()) throw new Error('精选仅支持照片')
    if (this.store.items.length >= 24) throw new Error('可选 24 张，请先移除一张')
    const before = this.store
    const name = f.key() + '_' + Date.now() + '.jpg'
    const pick: Selection = { key: f.key(), id: f.id, team: f.team, stamp: f.stamp, file: name, sample: f.sample }
    if (!validItem(pick)) throw new Error('暂时无法添加此照片')
    const next = new Stored()
    next.owner = before.owner
    next.items = [pick].concat(before.items)
    const imgPath = this.dir + '/' + name
    try {
      await this.saveSelection(f, library, imgPath)
      if (!before.owner || this.store !== before) throw new Error('精选已变更，请重新选择')
      this.commit(next)
    } catch (err) {
      await discardAsync(imgPath)
      throw new Error((err as Error).message || '保存精选失败')
    }
  }

  remove(key: string): void {
    const hit = this.store.items.find((p: Selection) => p.key === key)
    if (!hit) return
    const next = new Stored()
    next.owner = this.store.owner
    next.items = this.store.items.filter((p: Selection) => p.key !== key)
    this.commit(next)
    discard(this.dir + '/' + hit.file)
  }

  pathFor(p: Selection): string { return this.dir + '/' + p.file }

  private state(id: string): CardState {
    const state = new CardState()
    if (!/^\d+$/.test(id)) return state
    try {
      // Version 0.1.1 used a file containing just the numeric ID.
      const saved = JSON.parse(fs.readTextSync(this.dir + '/card_' + id)) as CardState
      state.manual = saved.manual === true || saved.history === true
      if (Number.isInteger(saved.offset) && saved.offset >= 0 && saved.offset < 24 && Number.isInteger(saved.day)) {
        state.offset = saved.offset
        state.day = saved.day
      }
    } catch (_) {}
    return state
  }

  registered(id: string): boolean {
    if (!/^\d+$/.test(id) || this.isolated) return false
    try { return fs.accessSync(this.dir + '/card_' + id) } catch (_) { return false }
  }

  track(id: string, remove: boolean, manual?: boolean): void {
    if (!/^\d+$/.test(id) || this.isolated) return
    const file = this.dir + '/card_' + id
    if (remove) {
      const moments = this.momentCard(id)
      discard(file)
      if (moments && !this.momentIds().length) this.pool().clear()
      return
    }
    try {
      if (manual === undefined && fs.accessSync(file)) return
      const state = new CardState()
      state.manual = manual === true
      this.writeAtomic(file, JSON.stringify(state))
    } catch (_) {}
  }

  private available(now: Date, manual: boolean, published: boolean = true): Selection[] {
    const seen = new Set<string>()
    const queue = manual ? this.items() : published ? momentQueue(this.recommendations(), now) : []
    return queue.filter((p: Selection) => {
      if (seen.has(p.key)) return false
      try {
        const size = fs.statSync(this.pathFor(p)).size
        if (size <= 0 || size > previewLimit) return false
        seen.add(p.key)
        return true
      } catch (_) { return false }
    })
  }

  next(id: string, current: string, extend: boolean = false): void {
    if (!/^\d+$/.test(id) || this.isolated) return
    const file = this.dir + '/card_' + id
    try {
      if (!fs.accessSync(file)) return
      const state = this.state(id)
      const now = new Date()
      const items = this.available(now, state.manual)
      const index = items.findIndex((p: Selection) => p.key === current)
      if (index < 0 || (extend && (!state.manual || items.length <= maxSlides))) return
      state.day = calendarDay(now)
      state.offset = (index + (extend ? 0 : 1)) % items.length
      this.writeAtomic(file, JSON.stringify(state))
      this.update(id)
    } catch (_) {}
  }

  openBinding(id: string = '', manual?: boolean): CardBinding {
    const state = this.state(id)
    const curated = manual ?? state.manual
    const now = new Date()
    const queue = this.available(now, curated, this.registered(id))
    const index = state.day === calendarDay(now) && state.offset < queue.length ? state.offset : 0
    const payload = new Payload()
    const opened: fs.File[] = []
    const slides: Slide[] = []
    if (curated) {
      payload.title = '精选'
      payload.hint = '点此选择轮播照片'
      payload.pick = 'curate'
    } else if (this.store.owner && this.store.owner !== 'demo') {
      payload.hint = '暂无推荐，点此查看回忆'
    }
    try {
      for (let i = 0; i < queue.length && slides.length < maxSlides; i++) {
        const p = queue[(index + i) % queue.length]
        let file: fs.File
        try { file = fs.openSync(this.pathFor(p), fs.OpenMode.READ_ONLY) }
        catch (_) { continue }
        opened.push(file)
        payload.formImages[p.file] = file.fd
        const slide = new Slide()
        slide.pick = p.key
        slide.photo = p.file
        slide.title = payload.title
        slide.caption = day(p.stamp)
        slides.push(slide)
      }
      if (slides.length) {
        // Retain the old flat fields for single photos and existing card instances.
        payload.pick = slides[0].pick
        payload.photo = slides[0].photo
        payload.title = slides[0].title
        payload.caption = slides[0].caption
        if (slides.length > 1) {
          payload.canSkip = 'yes'
          payload.slides = JSON.stringify(slides)
          if (curated && queue.length > maxSlides && slides.length === maxSlides) {
            payload.more = slides[maxSlides - 1].pick
          }
        }
      } else if (queue.length) {
        payload.hint = '预览暂不可用，点此查看回忆'
      }
      return new CardBinding(formBindingData.createFormBindingData(payload), opened)
    } catch (err) {
      closeFiles(opened)
      throw new Error((err as Error).message || '创建卡片数据失败')
    }
  }

  update(id: string, manual?: boolean): void {
    if (!/^\d+$/.test(id) || this.isolated) return
    this.pushForm(id, manual).catch(() => {})
  }

  private async pushForm(id: string, manual?: boolean): Promise<void> {
    const built = this.openBinding(id, manual)
    try {
      await formProvider.updateForm(id, built.data)
    } finally {
      built.close()
    }
  }

  private files(): string[] {
    try { return fs.listFileSync(this.dir) } catch (_) { return [] }
  }

  private notify(manualOnly: boolean = false): void {
    for (const file of this.files()) {
      if (/^card_\d+$/.test(file) && (!manualOnly || this.state(file.slice(5)).manual)) this.update(file.slice(5))
    }
  }
}
