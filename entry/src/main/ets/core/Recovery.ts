import type { AssetFile } from './Asset'

// Only fingerprints of previously completed revisions can enter this log.
// A restored match is a skip decision, never proof of a current remote path.
export interface RevisionPrint {
  revision: string
  content: string
}

export interface DeviceLog {
  id: string
  folder?: string
  enabled: boolean
  updated: number
  count: number
  pending: boolean
}

export interface SavedDevice {
  // The selected child of recordRoot, never a supplied full path.
  id: string
  label: string
  updated: number
}

export interface SavedBinding {
  id: string
  folder?: string
  enabled: boolean
  synced: boolean
}

export interface BindingStore {
  read(): Promise<SavedBinding | undefined>
  write(value: SavedBinding): Promise<void>
  clear(): Promise<void>
}

export interface Ledger {
  deviceLog(): DeviceLog
  bindLog(id: string, enabled: boolean, folder?: string): void
  unsent(limit: number): RevisionPrint[]
  sent(count: number, updated: number): void
  stagePrints(rows: RevisionPrint[]): void
  discardPrints(): void
  acceptPrints(id: string, updated: number, folder?: string): void
  hasPrint(body: string): boolean
  hasOldPrints(): boolean
  savePrint(rev: string, body: string): void
}

export interface RecordFiles {
  newId(): string
  reserve(active: () => boolean): Promise<string>
  devices(active: () => boolean): Promise<SavedDevice[]>
  parts(folder: string, active: () => boolean, allowEmpty?: boolean): Promise<string[]>
  put(folder: string, bytes: Uint8Array, time: number): Promise<void>
  read(folder: string, part: string): Promise<Uint8Array>
  legacyDigest(file: AssetFile): Promise<string>
}

export const recordRoot = '/home/zhencang'
export const recordsPerFile = 4096
const header = 22
const recordMagic: number[] = [90, 67, 48, 49] // ZC01
export const maxRecordBytes = header + recordsPerFile * 97

// Before readable names, the entire directory name was stored as the ID.
// Keep those paths and their 16-byte ZC01 headers unchanged on upgrade.
export function legacyDevice(id: string): boolean {
  return typeof id === 'string' && /^zc-[A-Za-z0-9_]{1,32}-[0-9a-f]{32}$/.test(id)
}

export function validDevice(id: string): boolean {
  return typeof id === 'string' && (legacyDevice(id) || /^[0-9a-f]{32}$/.test(id))
}

export function modelName(model: string): string {
  const name = model.replace(/[^a-zA-Z0-9+\u4e00-\u9fff-]+/g, ' ').trim().slice(0, 56).trim()
    .replace(/^[+-]+/, '').trim()
  return readableFolder(name) ? name : 'HarmonyOS'
}

export function readableFolder(name: string): boolean {
  return typeof name === 'string' && !/(^|-)[0-9a-f]{32}$/i.test(name) &&
    /^[a-zA-Z0-9\u4e00-\u9fff][a-zA-Z0-9+ \u4e00-\u9fff-]{0,55}(?: \((?:[2-9]|[1-9][0-9]{1,4})\))?$/.test(name) &&
    name.trim() === name && !name.includes('  ')
}

export function validLocation(id: string, folder: string | undefined, synced: boolean): boolean {
  if (!validDevice(id)) return false
  if (legacyDevice(id)) return folder === undefined
  return folder === undefined ? !synced : readableFolder(folder)
}

export function deviceLabel(id: string): string {
  if (legacyDevice(id)) return id.slice(3, -33).replace(/_/g, ' ') + ' · ' + id.slice(-8)
  return readableFolder(id) ? id : ''
}

export function validPart(name: string): boolean {
  return /^zc1-[0-9]{13}-[0-9a-f]{64}\.dat$/.test(name)
}

export function contentPrint(files: AssetFile[], moving: boolean): string {
  if (files.length !== (moving ? 2 : 1) || files.some((f: AssetFile) => !/^[0-9a-f]{64}$/.test(f.hash))) return ''
  return files[0].hash + (moving ? files[1].hash : '')
}

function putHex(out: Uint8Array, start: number, hex: string): number {
  for (let i = 0; i < hex.length; i += 2) out[start++] = parseInt(hex.slice(i, i + 2), 16)
  return start
}

function hexAt(data: Uint8Array, start: number, length: number): string {
  let value = ''
  for (let i = start; i < start + length; i++) value += data[i].toString(16).padStart(2, '0')
  return value
}

function invalid(): Error { return new Error('群晖记录不完整或设备不匹配，本机记录未改变') }

// Header ZC01, device UUID, big-endian count. A body is absent (old
// receipt), a legacy whole-file digest, SHA-256, or two ordered SHA-256s.
export function encodePrints(id: string, rows: RevisionPrint[]): Uint8Array {
  if (!validDevice(id) || rows.length < 1 || rows.length > recordsPerFile) throw invalid()
  const out = new Uint8Array(header + 97 * rows.length)
  out.set(recordMagic)
  putHex(out, 4, id.slice(-32))
  out[20] = rows.length >>> 8
  out[21] = rows.length & 255
  let offset = header
  for (const row of rows) {
    if (!/^[0-9a-f]{64}$/.test(row.revision) || ![0,32,64,128].includes(row.content.length) ||
      !/^[0-9a-f]*$/.test(row.content)) throw invalid()
    out[offset++] = row.content.length / 2
    offset = putHex(out, offset, row.revision)
    offset = putHex(out, offset, row.content)
  }
  return out.slice(0, offset)
}

export function decodePrints(id: string, bytes: Uint8Array): RevisionPrint[] {
  if (!validDevice(id) || bytes.length < header || bytes.length > maxRecordBytes ||
    recordMagic.some((b: number, i: number) => bytes[i] !== b) || hexAt(bytes, 4, 16) !== id.slice(-32)) throw invalid()
  const n = bytes[20] * 256 + bytes[21]
  if (!n || n > recordsPerFile) throw invalid()
  const rows: RevisionPrint[] = []
  let offset = header
  for (let i = 0; i < n; i++) {
    const len = bytes[offset++]
    if (![0,16,32,64].includes(len) || offset + 32 + len > bytes.length) throw invalid()
    rows.push({ revision: hexAt(bytes, offset, 32), content: hexAt(bytes, offset + 32, len) })
    offset += 32 + len
  }
  if (offset !== bytes.length) throw invalid()
  return rows
}

export class Recovery {
  private local: Ledger
  private files: RecordFiles
  log: DeviceLog
  choices: SavedDevice[] = []
  notice: string = ''
  private old: boolean = false

  private binding?: BindingStore
  private retained?: SavedBinding
  waiting?: SavedBinding
  bindingWarning: string = ''

  constructor(local: Ledger, files: RecordFiles, binding?: BindingStore) {
    this.binding = binding
    this.local = local
    this.files = files
    this.log = local.deviceLog()
    this.old = local.hasOldPrints()
    if (this.log.enabled && this.log.pending) this.notice = '有记录尚未同步，请在卸载前点「立即同步记录」。'
  }

  // Startup reads a local system entry only. The queue decides when the
  // authenticated session is in the foreground and permitted to use Wi-Fi.
  async loadBinding(): Promise<void> {
    if (!this.binding) return
    try {
      this.retained = await this.binding.read()
    } catch (_) {
      this.bindingWarning = '暂时无法读取接续设置。重装后可手动找回，或重新打开帧藏再试。'
      return
    }
    if (this.log.id) {
      // Upgrade a previously enabled database in place. Never create a
      // different log just because the ASSET slot is missing.
      await this.rememberBinding()
    } else if (this.retained) {
      this.waiting = this.retained
      this.notice = this.retained.enabled ? '检测到本机的群晖记录，等待接续。' :
        '这台设备曾暂停保存。确认接续后再读取群晖记录。'
    }
  }

  async rememberBinding(): Promise<void> {
    if (!this.binding || !this.log.id) return
    const current: SavedBinding = { id:this.log.id, enabled:this.log.enabled, synced:this.log.updated > 0 }
    if (this.log.folder !== undefined) current.folder = this.log.folder
    const prior = this.retained
    if (prior && prior.id === current.id && prior.folder === current.folder &&
      prior.enabled === current.enabled && prior.synced === current.synced) return
    try {
      await this.binding.write(current)
      this.retained = current
      this.bindingWarning = ''
    } catch (_) {
      this.bindingWarning = '系统未保存接续设置。重装后请手动找回旧设备记录。'
      if (!current.enabled && prior?.enabled) {
        try {
          await this.binding.clear()
          this.retained = undefined
        } catch (_) {
          this.bindingWarning = '系统未能更新接续设置，重装后可能仍会尝试接续。'
        }
      }
    }
  }

  async abandonBinding(): Promise<void> {
    if (!this.waiting || this.log.id) return
    await this.binding?.clear()
    this.waiting = undefined
    this.retained = undefined
    this.bindingWarning = ''
    this.notice = '已取消自动接续。群晖文件保留，你仍可手动找回。'
  }

  refresh(): void {
    this.log = this.local.deviceLog()
    this.old = this.local.hasOldPrints()
  }

  label(): string {
    const current = this.waiting ?? this.log
    if (!current.id) return ''
    return deviceLabel(current.folder ?? current.id) || '本机 · 等待首次同步'
  }

  fingerprint(files: AssetFile[], moving: boolean): string { return contentPrint(files, moving) }

  async match(revision: string, files: AssetFile[], moving: boolean, active: () => boolean): Promise<boolean> {
    const body = contentPrint(files, moving)
    if (!body || !/^[a-f0-9]{64}$/.test(revision)) return false
    let found = this.local.hasPrint(body)
    if (!found && !moving && this.old) {
      const legacy = await this.files.legacyDigest(files[0])
      if (!active()) return false
      found = /^[a-f0-9]{32}$/.test(legacy) && this.local.hasPrint(legacy)
    }
    if (!found) return false
    this.local.savePrint(revision, body)
    return true
  }

  private check(active: () => boolean): void {
    if (!active()) throw new Error('请保持前台和网络连接后重试')
  }

  async discover(active: () => boolean): Promise<void> {
    if (this.log.id || this.waiting) return
    this.check(active)
    this.choices = []
    const found = await this.files.devices(active)
    this.check(active)
    this.choices = found
    this.notice = found.length ? '请核对目录名和更新时间，再选择要接续的设备。' : '没有找到设备记录，可为本机新建。'
  }

  enable(value: boolean): void {
    if (this.waiting || (!value && !this.log.id)) return
    const id = this.log.id || this.files.newId()
    if (!validLocation(id, this.log.folder, this.log.updated > 0)) throw invalid()
    this.local.bindLog(id, value, this.log.folder)
    this.log = this.local.deviceLog()
    this.choices = []
    this.notice = value ? '已开启。有新记录时会在备份结束后保存。' : '已暂停保存，群晖上的记录会保留。'
  }

  async flush(active: () => boolean): Promise<void> {
    if (!this.log.enabled) return
    const id = this.log.id
    if (!validLocation(id, this.log.folder, this.log.updated > 0)) throw invalid()
    let directory = legacyDevice(id) ? id : this.log.folder
    let saved = 0
    while (true) {
      const rows = this.local.unsent(recordsPerFile)
      if (!rows.length) break
      this.check(active)
      const bytes = encodePrints(id, rows)
      if (!directory) {
        // Claim a fresh directory once, only when the first batch is ready.
        directory = await this.files.reserve(active)
        this.check(active)
        if (!readableFolder(directory)) throw invalid()
        this.local.bindLog(id, true, directory)
        this.refresh()
        await this.rememberBinding()
        this.check(active)
      }
      const time = Date.now()
      await this.files.put(directory, bytes, time)
      this.check(active)
      this.local.sent(rows.length, time)
      saved += rows.length
      if (rows.length < recordsPerFile) break
    }
    if (saved) this.log = this.local.deviceLog()
    if (saved) this.notice = '已向群晖保存 ' + saved + ' 条记录'
    else this.notice = this.log.count ? '记录已同步' : '完成首次备份后会建立记录目录'
  }

  async restore(id: string, active: () => boolean): Promise<void> {
    const choice = this.choices.find((entry: SavedDevice) => entry.id === id)
    if (!choice || this.waiting) throw invalid()
    await this.importDevice(choice.id, active)
  }

  async resumeBinding(active: () => boolean): Promise<void> {
    const retained = this.waiting
    if (!retained) return
    if (!validLocation(retained.id, retained.folder, retained.synced)) throw invalid()
    if (!legacyDevice(retained.id) && !retained.folder) {
      // Never had any data to upload. There is no directory to look up.
      this.check(active)
      this.local.bindLog(retained.id, true)
      this.refresh()
      this.waiting = undefined
      this.notice = '已恢复保存设置，完成首次备份后会建立记录目录。'
      return
    }
    await this.importDevice(retained.folder ?? retained.id, active, retained)
  }

  private async importDevice(directory: string, active: () => boolean, retained?: SavedBinding): Promise<void> {
    const legacy = legacyDevice(directory)
    if ((!legacy && !readableFolder(directory)) || this.log.id) throw invalid()
    const folder = legacy ? undefined : directory
    let id = retained?.id ?? (legacy ? directory : '')
    const allowEmpty = !!retained && !retained.synced
    this.check(active)
    // Read only the retained or explicitly selected directory.
    const parts = await this.files.parts(directory, active, legacy && allowEmpty)
    this.check(active)
    if (!parts.length) {
      if (!allowEmpty) throw invalid()
      this.local.bindLog(id, true, folder)
      this.refresh()
      this.waiting = undefined
      this.notice = '已沿用原记录目录，完成首次备份后会保存记录。'
      return
    }
    let updated = 0
    for (const name of parts) {
      if (!validPart(name)) throw invalid()
      updated = Math.max(updated, Number(name.slice(4,17)))
    }
    this.local.discardPrints()
    try {
      for (const part of parts) {
        this.check(active)
        const bytes = await this.files.read(directory, part)
        this.check(active)
        // Manual recovery has no local binding. Only the first selected
        // part may supply the ID. Every part must pass the same check.
        if (!id && bytes.length >= header) id = hexAt(bytes, 4, 16)
        this.local.stagePrints(decodePrints(id, bytes))
      }
      this.local.acceptPrints(id, updated, folder)
    } catch (err) {
      if (active()) this.local.discardPrints()
      throw err as Error
    }
    this.refresh()
    this.waiting = undefined
    this.choices = []
    this.notice = '已接续 ' + this.label() + (this.log.pending ?
      '。另有本机记录待保存，可点「立即同步记录」。' : '。下次备份会先比对本机记录。')
  }
}
