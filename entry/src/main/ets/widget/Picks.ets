import { fileIo as fs } from '@kit.CoreFileKit'
import { formBindingData, formProvider } from '@kit.FormKit'
import { day, Frame } from '../core/Library'
import type { Selection } from '../core/Library'
import { calendarDay, cardQueue, yearsAgo } from '../core/Memories'
import { saveFile, discard, saveFileAsync, discardAsync, Library } from '../core/Media'

export class CardBinding {
  data: formBindingData.FormBindingData
  file?: fs.File
  constructor(data: formBindingData.FormBindingData, file?: fs.File) {
    this.data = data
    this.file = file
  }
}

class Payload {
  pick: string = ''
  caption: string = ''
  title: string = '今日推荐'
  hint: string = '在映日点亮爱心'
  photo: string = ''
  canSkip: string = ''
  formImages: Record<string, number> = {}
}

class Stored {
  owner: string = ''
  items: Selection[] = []
}

// The form extension is a separate process. Persist a cursor per actual
// form ID, independently of the account file written by the main UI.
class CardState {
  history: boolean = false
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
  private dir: string
  private path: string
  private store: Stored = new Stored()
  readonly isolated: boolean

  constructor(root: string, isolatedDemo: boolean = false) {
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
    return this.store.owner !== 'demo' && this.store.items.length > 0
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
    for (const file of this.files()) {
      if (/^card_\d+$/.test(file)) {
        const id = file.slice(5)
        this.track(id, false, this.state(id).history)
      } else discard(this.dir + '/' + file)
    }
    this.notify()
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
    this.notify()
  }

  async toggle(f: Frame, library: Library): Promise<void> {
    const hit = this.store.items.find((p: Selection) => p.key === f.key())
    if (hit) {
      this.remove(hit.key)
      return
    }
    if (f.video()) throw new Error('桌面精选仅支持照片')
    if (this.store.items.length >= 24) throw new Error('可选 24 张，请先移除一张')
    const before = this.store
    let data: ArrayBuffer
    try { data = await library.data(f, 'm') } catch (_) { data = await library.data(f, 'sm') }
    if (data.byteLength > 1500000) data = await library.data(f, 'sm')
    if (data.byteLength > 1500000) throw new Error('预览过大，无法添加到桌面')
    if (!before.owner || this.store !== before) throw new Error('精选已变更，请重新选择')
    const name = f.key() + '_' + Date.now() + '.jpg'
    const pick: Selection = { key: f.key(), id: f.id, team: f.team, stamp: f.stamp, file: name, sample: f.sample }
    if (!validItem(pick)) throw new Error('暂时无法添加此照片')
    const next = new Stored()
    next.owner = before.owner
    next.items = [pick].concat(before.items)
    const imgPath = this.dir + '/' + name
    try {
      await saveFileAsync(imgPath, data)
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
      state.history = saved.history === true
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

  track(id: string, remove: boolean, history?: boolean): void {
    if (!/^\d+$/.test(id) || this.isolated) return
    const file = this.dir + '/card_' + id
    if (remove) { discard(file); return }
    try {
      if (history === undefined && fs.accessSync(file)) return
      const state = new CardState()
      state.history = history === true
      this.writeAtomic(file, JSON.stringify(state))
    } catch (_) {}
  }

  private available(now: Date, history: boolean): Selection[] {
    return cardQueue(this.items(), now, history).filter((p: Selection) => {
      try { return fs.accessSync(this.pathFor(p)) } catch (_) { return false }
    })
  }

  next(id: string, current: string): void {
    if (!/^\d+$/.test(id) || this.isolated) return
    const file = this.dir + '/card_' + id
    try {
      if (!fs.accessSync(file)) return
      const state = this.state(id)
      const now = new Date()
      const items = this.available(now, state.history)
      const index = items.findIndex((p: Selection) => p.key === current)
      state.day = calendarDay(now)
      state.offset = items.length ? (index + 1) % items.length : 0
      this.writeAtomic(file, JSON.stringify(state))
      this.update(id)
    } catch (_) {}
  }

  openBinding(id: string = '', history?: boolean): CardBinding {
    const state = this.state(id)
    const strict = history ?? state.history
    const now = new Date()
    const queue = this.available(now, strict)
    const index = state.day === calendarDay(now) && state.offset < queue.length ? state.offset : 0
    const p = queue[index]
    const payload = new Payload()
    let opened: fs.File | undefined
    if (strict) {
      payload.title = '历史上的今天'
      if (this.store.items.length) payload.hint = '今天没有往年精选'
    }
    if (p) {
      try {
        const fd = fs.openSync(this.pathFor(p), fs.OpenMode.READ_ONLY)
        opened = fd
        payload.formImages[p.file] = fd.fd
        payload.pick = p.key
        payload.photo = p.file
        const years = yearsAgo(p.stamp, now)
        payload.title = strict ? years + ' 年前的今天' : '今日推荐'
        payload.caption = day(p.stamp)
        payload.canSkip = queue.length > 1 ? 'yes' : ''
      } catch (_) {
        if (opened) {
          try { fs.closeSync(opened) } catch (_) {}
          opened = undefined
        }
        payload.hint = '打开映日，重新选择照片'
      }
    }
    try {
      return new CardBinding(formBindingData.createFormBindingData(payload), opened)
    } catch (err) {
      if (opened) { try { fs.closeSync(opened) } catch (_) {} }
      throw new Error((err as Error).message || '创建卡片数据失败')
    }
  }

  binding(id: string = '', history?: boolean): formBindingData.FormBindingData {
    return this.openBinding(id, history).data
  }

  update(id: string, history?: boolean): void {
    if (!/^\d+$/.test(id) || this.isolated) return
    this.pushForm(id, history).catch(() => {})
  }

  private async pushForm(id: string, history?: boolean): Promise<void> {
    let opened: fs.File | undefined
    try {
      const built = this.openBinding(id, history)
      opened = built.file
      await formProvider.updateForm(id, built.data)
    } catch (_) {
    } finally {
      if (opened) { try { fs.closeSync(opened) } catch (_) {} }
    }
  }

  private files(): string[] {
    try { return fs.listFileSync(this.dir) } catch (_) { return [] }
  }

  private notify(): void {
    for (const file of this.files()) {
      if (/^card_\d+$/.test(file)) this.update(file.slice(5))
    }
  }
}
