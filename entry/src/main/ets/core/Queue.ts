import type { Recovery, SavedDevice } from './Recovery'
import type { VerifiedCopy } from './Sync'
import type { AssetAlbum, AssetFile, AssetRef } from './Asset'

// The current batch tracks retries. The independent history contains only
// verified revisions. Neither may contain a picker URI or a staging path.
export class BackupRow {
  key: string = ''
  name: string = ''
  bytes: number = 0
  moving: boolean = false
  status: string = 'pending'
  targets: string[] = []
  verifiedAt: number = 0
  checksum: string = ''
  version: string = ''
  pass: string = ''
}

function pending(row: BackupRow): boolean {
  return row.status === 'pending' || row.status === 'failed'
}

function describeRow(item: AssetRef): BackupRow {
  const row = new BackupRow()
  row.key = item.key
  row.name = item.name
  row.moving = item.isMoving
  row.bytes = item.size ?? 0
  return row
}

function safeTarget(path: string): boolean {
  return typeof path === 'string' && path.startsWith('/home/Photos/') && !/[\\\x00-\x1f\x7f]/.test(path) &&
    path.slice(13).split('/').every((part: string) => !!part && part !== '.' && part !== '..')
}

function safeBatch(rows: BackupRow[]): BackupRow[] {
  if (!Array.isArray(rows) || rows.length > 50) return []
  const result: BackupRow[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    if (!r || typeof r.key !== 'string' || !/^[0-9a-zA-Z_.-]{1,128}$/.test(r.key) || seen.has(r.key) ||
      typeof r.name !== 'string' || !r.name || /[\/\\\x00-\x1f]/.test(r.name) ||
      typeof r.moving !== 'boolean' || !Number.isSafeInteger(r.bytes) || r.bytes < 0 ||
      !['pending','failed','saved','skipped','missing'].includes(r.status) || !Array.isArray(r.targets) ||
      r.targets.length > (r.moving ? 2 : 1) || r.targets.some((p: string) => !safeTarget(p))) return []
    seen.add(r.key)
    const row = new BackupRow()
    row.key = r.key
    row.name = r.name
    row.bytes = r.bytes
    row.moving = r.moving
    row.status = r.status
    row.targets = r.targets.slice()
    row.verifiedAt = Number.isSafeInteger(r.verifiedAt) && r.verifiedAt > 0 ? r.verifiedAt : 0
    if (typeof r.checksum === 'string' && /^[a-f0-9]{32}$/.test(r.checksum)) row.checksum = r.checksum
    if (typeof r.version === 'string' && r.version.length <= 512 && !r.version.includes('file:')) row.version = r.version
    if (typeof r.pass === 'string' && /^[0-9-]{1,48}$/.test(r.pass)) row.pass = r.pass
    result.push(row)
  }
  return result
}

export function verifiedRow(value: BackupRow): BackupRow | undefined {
  const row = safeBatch([value])[0]
  if (!row || pending(row) || row.status === 'missing' || row.targets.length !== (row.moving ? 2 : 1)) return undefined
  for (const target of row.targets) {
    // Older receipts may lack a checksum. Trust only a complete path in a known export tree.
    if ((!row.checksum || !row.verifiedAt) &&
      !/^\/home\/Photos\/MobileBackup\/(?:zhencang|帧藏)\/\d{4}\/(0[1-9]|1[0-2])\/[^/\\\x00-\x1f]+$/.test(target)) return undefined
  }
  if (row.moving && row.targets[0].slice(0, row.targets[0].lastIndexOf('/')) !==
    row.targets[1].slice(0, row.targets[1].lastIndexOf('/'))) return undefined
  if (row.moving && (row.targets[0] === row.targets[1] || !/\.mp4$/i.test(row.targets[1]))) return undefined
  return row
}

// Disk-backed stores read just the revisions on the current picker/album page.
export class HistoryBatch {
  covered: Set<string> = new Set()
  records: Map<string, BackupRow> = new Map()
  missing: Set<string> = new Set()
  excluded: Set<string> = new Set()
  legacy: Set<string> = new Set()
}

export interface HistoryIndex {
  total: number
  lookup(keys: string[], compact?: boolean): HistoryBatch
  count(query: string): number
  page(query: string, offset: number, limit: number): BackupRow[]
}

export interface BackupHistory {
  index?: HistoryIndex
  read?(): BackupRow[]
  append(row: BackupRow, content?: string): void
}

// Only a completed album pass advances the checkpoint. Temporary picker URIs
// remain in memory and never enter the saved configuration.
export class BackupConfig {
  owner: string = ''
  album: string = ''
  label: string = ''
  automatic: boolean = false
  videos: boolean = false
  wifi: boolean = true
  checkpoint: string = ''
  revisions: string[] = []
  // Deliberately excluded versions are never evidence of a successful upload.
  baseline: string[] = []
  initializing: boolean = false
  newOnly: boolean = false
  since: number = 0
  pass: string = ''
  last: number = 0
  manual: BackupRow[] = []
}

export class TaskPage {
  count: number = 0
  rows: BackupRow[] = []
}

export class TransferView {
  phase: string = 'idle'
  message: string = ''
  current: string = ''
  status: string = ''
  albums: AssetAlbum[] = []
  albumName: string = ''
  automatic: boolean = false
  videos: boolean = false
  wifi: boolean = true
  saved: number = 0
  skipped: number = 0
  known: number = 0
  historyCount: number = 0
  logBusy: boolean = false
  logWaiting: boolean = false
  logPaused: boolean = false
  bindingWarning: string = ''
  logName: string = ''
  logFolder: string = ''
  logUpdated: number = 0
  logCount: number = 0
  logEnabled: boolean = false
  logMessage: string = ''
  devices: SavedDevice[] = []
  albumUri: string = ''
  rule: string = 'resume'
  currentKey: string = ''
  activity: string = ''
  inspected: boolean = false
  itemFailed: boolean = false
  recognized: number = 0
  excluded: number = 0
  taskCount: number = 0
  revision: number = 0
  failed: number = 0
  skippedFailed: number = 0
  total: number = 0
  percent: number = 0
  last: number = 0
  recent: string[] = []
  rows: BackupRow[] = []
  prior: boolean = false
  remaining: number = 0
  manual: boolean = false
  selectedBytes: number = 0
  unknownSize: boolean = false
}

export type SyncMode = 'resume' | 'all' | 'new'

export interface Reconciler {
  finish?(): void
  scan(items: AssetRef[], proceed: (count: number) => boolean): Promise<boolean>
  find(item: AssetRef, files: AssetFile[], preview?: boolean): Promise<VerifiedCopy | undefined>
  remember(item: AssetRef, copy: VerifiedCopy): void
  forget(item: AssetRef, path: string): void
}

export interface BackupPort {
  sync?: Reconciler
  history?: BackupHistory
  recovery?: Recovery
  pick(moving: boolean): Promise<AssetRef[]>
  albums(): Promise<AssetAlbum[]>
  scan(uri: string, offset: number, limit: number): Promise<AssetRef[]>
  prepare(item: AssetRef): Promise<AssetFile[]>
  release(files: AssetFile[]): void
  send(file: AssetFile, stamp: number, group: string, progress: (sent: number) => void,
    verified?: (path: string, checksum?: string) => void): Promise<boolean>
  wireless(): boolean
  store(config: BackupConfig, resetAlbum?: boolean): void
  close(): void
}

export function forOwner(value: BackupConfig, owner: string): BackupConfig {
  const cfg = new BackupConfig()
  cfg.owner = owner
  if (!owner || owner !== value.owner) return cfg
  cfg.manual = safeBatch(value.manual)
  cfg.wifi = value.wifi !== false
  cfg.videos = value.videos === true
  if (typeof value.album === 'string' && value.album && typeof value.label === 'string' && value.label) {
    cfg.album = value.album
    cfg.label = value.label
    cfg.automatic = value.automatic === true
    cfg.initializing = value.initializing === true
    cfg.newOnly = value.newOnly === true
    if (Number.isSafeInteger(value.since) && value.since > 0) cfg.since = value.since
    if (Array.isArray(value.baseline) && value.baseline.every((s: string) =>
      typeof s === 'string' && /^[0-9a-zA-Z_.-]{1,128}$/.test(s))) cfg.baseline = value.baseline.slice()
    if (typeof value.pass === 'string' && /^[0-9-]{1,48}$/.test(value.pass)) cfg.pass = value.pass
    // Legacy newest/marked checkpoints cannot prove coverage below the old head.
    // Without a full revision index, verify the album once on the next pass.
    if (Array.isArray(value.revisions) && value.revisions.length > 0 && value.checkpoint === value.revisions[0] &&
      value.revisions.every((key: string) => typeof key === 'string' && key.length > 0)) {
      cfg.revisions = value.revisions.slice()
      cfg.checkpoint = value.checkpoint
    }
  }
  cfg.last = Number.isFinite(value.last) ? value.last : 0
  return cfg
}

export class BackupQueue {
  private port: BackupPort
  private cfg: BackupConfig
  private report: (view: TransferView) => void
  private view: TransferView = new TransferView()
  private alive: boolean = true
  private visible: boolean = true
  private logBusy: boolean = false
  private attemptedBinding: boolean = false
  private confirmed: boolean = false
  private pausing: boolean = false
  private blocked: boolean = false
  private scanning: boolean = false
  private page: AssetRef[] = []
  private seen: Set<string> = new Set()
  private catalog?: HistoryIndex
  private batch: HistoryBatch = new HistoryBatch()
  private resetAlbum: boolean = false
  private records: Map<string, BackupRow> = new Map()
  private missing: Set<string> = new Set()
  private warmedAlbum: string = ''
  private closingAuto: boolean = false
  private startingBaseline: boolean = false
  private inspectedAt: number = 0
  private verified: Set<string> = new Set()
  private baseline: Set<string> = new Set()
  private task: Map<string, BackupRow> = new Map()
  private revision: number = 0
  private indexed: boolean = false
  private cursor: number = 0
  private stopCheck: boolean = false
  private snapshot?: Set<string>
  private changes: number = 0
  private complete: boolean = true
  private hadSkippedError: boolean = false
  private skippedKeys: Set<string> = new Set()
  private skippedFailed: number = 0
  private resumeAfterSkip: boolean = false

  private readonly limit: number = 60

  constructor(port: BackupPort, config: BackupConfig, report: (view: TransferView) => void) {
    this.port = port
    this.cfg = config
    this.report = report
    this.catalog = port.history?.index
    try {
      this.prefetch(config.manual.map((r: BackupRow) => r.key))
      const saved = port.history?.read?.() ?? []
      for (const value of saved) {
        if (value?.status === 'missing' && typeof value.key === 'string' &&
          /^[0-9a-zA-Z_.-]{1,128}$/.test(value.key) && Array.isArray(value.targets) && !value.targets.length) {
          this.records.delete(value.key)
          this.missing.add(value.key)
          continue
        }
        const row = verifiedRow(value)
        if (row) {
          this.missing.delete(row.key)
          this.records.delete(row.key)
          this.records.set(row.key, row)
        }
      }
      let importedReceipt = false
      // Upgrade the last legacy receipt. A pending row or a partial live
      // pair is never evidence that a revision reached the NAS.
      for (const value of config.manual) {
        if (this.missing.has(value.key)) {
          this.markAbsent(value)
          continue
        }
        const confirmed = this.records.get(value.key)
        if (confirmed) this.reconcile(value, confirmed)
        else {
          const row = verifiedRow(value)
          if (row) { this.record(row); importedReceipt = true }
          else if (value.status === 'missing') this.clearReceipt(value)
        }
      }
      if (importedReceipt) this.port.recovery?.refresh()
    } catch (_) {
      if (this.catalog) throw new Error('未能读取备份记录，请检查本机存储后重试')
      this.view.message = '本机备份记录读取不完整，未确认的文件将重新核对。'
    }
    this.show()
  }

  private prefetch(keys: string[], compact: boolean = false): void {
    if (!this.catalog) return
    this.batch = this.catalog.lookup(keys, compact)
    this.records = this.batch.records
    this.missing = this.batch.missing
  }

  historyCount(query: string = ''): number {
    return this.catalog ? this.catalog.count(query) : this.history(query, 0, this.records.size).length
  }

  history(query: string = '', offset: number = 0, limit: number = 100): BackupRow[] {
    if (!this.alive) return []
    if (this.catalog) return this.catalog.page(query, offset, limit)
    const term = query.trim().toLowerCase()
    return Array.from(this.records.values()).reverse().filter((row: BackupRow) =>
      !term || row.name.toLowerCase().includes(term)).slice(offset, offset + limit)
  }

  taskPage(query: string, filter: string, offset: number, limit: number): TaskPage {
    const term = query.trim().toLowerCase()
    const result = new TaskPage()
    const rows = this.view.rows.length ? this.view.rows : this.cfg.manual
    const all = !term && !filter
    if (all) result.count = this.scanning ? this.task.size : rows.length
    let index = 0
    const collect = (row: BackupRow): boolean => {
      if (term && !row.name.toLowerCase().includes(term)) return false
      if (filter === 'done' ? row.status !== 'saved' && row.status !== 'skipped' :
        !!filter && row.status !== filter) return false
      if (!all) result.count++
      if (index++ >= offset && result.rows.length < limit) result.rows.push(row)
      return all && result.rows.length >= limit
    }
    if (this.scanning) {
      for (const row of this.task.values()) {
        if (collect(row)) break
      }
    } else {
      for (const row of rows) {
        if (collect(row)) break
      }
    }
    return result
  }

  tasks(query: string = '', filter: string = ''): BackupRow[] {
    return this.taskPage(query, filter, 0, Number.MAX_SAFE_INTEGER).rows
  }

  private remember(item: AssetRef, row: BackupRow): void {
    if (row.checksum) this.port.sync?.remember(item, row)
  }

  private clearReceipt(row: BackupRow): void {
    row.status = 'pending'
    row.targets = []
    row.verifiedAt = 0
    row.version = ''
    row.checksum = ''
    row.pass = ''
  }

  private reconcile(row: BackupRow, receipt: BackupRow): void {
    if (row.key !== receipt.key || row.name !== receipt.name ||
      row.moving !== receipt.moving || row.bytes !== receipt.bytes) return
    row.status = receipt.status
    row.targets = receipt.targets.slice()
    row.verifiedAt = receipt.verifiedAt
    row.checksum = receipt.checksum
    row.version = receipt.version
    row.pass = receipt.pass
  }

  private markAbsent(row: BackupRow): void {
    this.clearReceipt(row)
    row.status = 'missing'
  }

  // A negative manual inspection clears the link but keeps the revision
  // protected. Only the current explicit restore can upload it again.
  private invalidate(item: AssetRef): void {
    const known = this.completed(item)
    if (this.missing.has(item.key) || (!known && !this.batch.legacy.has(item.key) && !this.cfg.revisions.includes(item.key))) return
    const row = describeRow(item)
    row.status = 'missing'
    try { this.port.history?.append(row) }
    catch (_) { throw new Error('无法更新本机记录，请检查存储空间后重试') }
    this.missing.add(item.key)
    this.records.delete(item.key)
    if (known) this.port.sync?.forget(item, known.targets[0])
    for (const old of this.cfg.manual) {
      if (old.key === item.key) this.markAbsent(old)
    }
    this.revision++
  }

  private record(row: BackupRow, files: AssetFile[] = []): void {
    try {
      this.port.history?.append(row, this.port.recovery?.fingerprint(files, row.moving))
    } catch (_) {
      throw new Error('群晖已校验，本机无法保存备份记录。请检查存储空间后重试。')
    }
    this.missing.delete(row.key)
    for (const old of this.cfg.manual) {
      if (old !== row && old.key === row.key) this.reconcile(old, row)
    }
    if (!this.catalog || !this.scanning) {
      this.records.delete(row.key)
      this.records.set(row.key, row)
    }
    this.revision++
  }

  private completed(item: AssetRef): BackupRow | undefined {
    const known = this.records.get(item.key)
    return known && known.name === item.name && known.moving === item.isMoving &&
      known.bytes === (item.size ?? 0) ? known : undefined
  }

  private show(): void {
    if (!this.alive) return
    const s = this.view
    const snap = new TransferView()
    snap.phase = s.phase
    const log = this.port.recovery
    if (log) {
      snap.logBusy = this.logBusy
      snap.logWaiting = !!log.waiting
      snap.logPaused = log.waiting?.enabled === false
      snap.bindingWarning = log.bindingWarning
      snap.logName = log.label()
      snap.logFolder = log.waiting?.folder ?? log.log.folder ?? ''
      snap.logEnabled = log.log.enabled
      snap.logUpdated = log.log.updated
      snap.logCount = log.log.count
      snap.logMessage = log.notice
      snap.devices = log.choices.slice()
    }
    snap.itemFailed = s.phase === 'failed' && !!s.currentKey
    snap.message = s.message
    snap.current = s.current
    snap.status = s.status
    snap.albums = s.albums.slice()
    snap.albumName = this.cfg.label
    snap.albumUri = this.cfg.initializing ? '' : this.cfg.album
    snap.rule = this.cfg.initializing || this.cfg.newOnly ? 'new' : 'resume'
    snap.currentKey = s.currentKey
    snap.activity = s.activity
    snap.inspected = s.inspected
    snap.recognized = s.recognized
    snap.excluded = s.excluded
    snap.revision = this.revision
    snap.automatic = this.cfg.automatic
    snap.wifi = this.cfg.wifi
    snap.videos = this.cfg.videos
    snap.total = s.total
    snap.saved = s.saved
    snap.skipped = s.skipped
    snap.known = s.known
    snap.historyCount = this.catalog?.total ?? this.records.size
    snap.failed = s.failed
    snap.skippedFailed = this.skippedFailed
    snap.percent = s.percent
    snap.last = this.cfg.last
    snap.recent = s.recent.slice()
    snap.manual = !this.scanning && s.rows.length > 0
    snap.prior = !snap.manual && this.free() && this.cfg.manual.length > 0 &&
      (!this.scanning || this.cfg.manual.some(pending))
    snap.rows = snap.prior ? this.cfg.manual.slice() : s.rows.slice()
    snap.taskCount = this.scanning ? this.task.size : snap.rows.length
    snap.remaining = this.scanning && !snap.prior ? this.page.length - this.cursor : snap.rows.filter(pending).length
    snap.selectedBytes = s.selectedBytes
    snap.unknownSize = s.unknownSize
    this.report(snap)
  }

  private persist(): boolean {
    try {
      this.port.store(this.cfg, this.resetAlbum)
      if (this.catalog) this.cfg.baseline = []
      this.resetAlbum = false
      return true
    } catch (_) {
      this.view.message = '本机未能保存进度，请检查存储空间。下次会重新核对。'
      this.show()
      return false
    }
  }

  private free(): boolean {
    return !this.port.recovery?.waiting && this.available()
  }

  private available(): boolean {
    return this.alive && !this.logBusy && ['idle', 'done', 'cancelled'].includes(this.view.phase)
  }

  private mayLog(): boolean {
    return this.alive && this.visible && (!this.cfg.wifi || this.port.wireless())
  }

  private async flushLog(): Promise<void> {
    const log = this.port.recovery
    if (!log?.log.enabled || !this.alive) return
    try {
      await log.flush(() => this.mayLog())
      if (this.alive) await log.rememberBinding()
    } catch (_) {
      if (this.alive) {
        // Some chunks may already be acknowledged when the tail fails.
        try {
          log.refresh()
          if (log.log.updated) await log.rememberBinding()
        } catch (_) {}
      }
      log.notice = '记录未同步到群晖，本机进度已保留。请检查网络和 File Station 权限后重试。'
    }
  }

  async manageLog(action: string, id: string = ''): Promise<void> {
    const log = this.port.recovery
    if (!log || !this.available()) return
    if (log.waiting && action !== 'resume' && action !== 'abandon') return
    this.logBusy = true
    this.show()
    try {
      if (action === 'abandon') {
        await log.abandonBinding()
      } else if (action === 'enable' || action === 'disable') {
        log.enable(action === 'enable')
        await log.rememberBinding()
        if (action === 'enable') await this.flushLog()
      } else if (action === 'save') {
        await this.flushLog()
      } else if (action === 'list' || action === 'restore' || action === 'resume') {
        if (!this.mayLog()) throw new Error('请连接 Wi-Fi 或调整网络设置后重试')
        if (action === 'list') await log.discover(() => this.mayLog())
        else {
          if (action === 'resume') {
            this.attemptedBinding = true
            await log.resumeBinding(() => this.mayLog())
          } else await log.restore(id, () => this.mayLog())
          if (this.alive) await log.rememberBinding()
          this.revision++
        }
      }
    } catch (err) {
      if (action === 'resume' && !this.mayLog()) this.attemptedBinding = false
      log.notice = action === 'resume' ?
        '接续未完成。请检查 Wi-Fi、原设备目录和 File Station 权限后重试。' :
        (err as Error).message || '无法处理群晖记录，请稍后重试'
    } finally {
      this.logBusy = false
      this.show()
    }
  }

  private async saveAfterBatch(): Promise<void> {
    if (!this.alive || !this.port.recovery?.log.enabled) return
    this.logBusy = true
    this.show()
    try { await this.flushLog() }
    finally { this.logBusy = false }
  }

  // Automatic checks never open a permission dialog.
  check(): void {
    if (this.closingAuto || this.logBusy) return
    const log = this.port.recovery
    if (log?.waiting) {
      if (log.waiting.enabled && !this.attemptedBinding && this.visible) {
        if (this.mayLog()) this.manageLog('resume')
        else {
          log.notice = '等待 Wi-Fi，连接后回到帧藏即可接续。'
          this.show()
        }
      }
      return
    }
    if (this.cfg.initializing && !this.startingBaseline && this.cfg.automatic) {
      this.view.message = '上次未能记录新增起点，请重新选择相册和备份方式。'
      this.show()
      return
    }
    if (this.free() && this.visible && this.cfg.automatic && this.cfg.album &&
      (!this.cfg.wifi || this.port.wireless())) this.startAlbum()
    else if (this.alive && this.blocked && this.visible && this.view.phase === 'paused' &&
      (!this.cfg.wifi || this.port.wireless())) this.run()
    else if (this.free() && this.cfg.automatic && this.cfg.wifi && !this.port.wireless()) {
      this.view.message = '等待 Wi-Fi，连接后回到帧藏即可继续'
      this.show()
    }
  }

  foreground(value: boolean): void {
    this.visible = value
    if (value) this.check()
  }

  close(): void {
    this.alive = false
    this.page = []
    this.port.close()
  }

  setWifi(value: boolean): void {
    if (this.closingAuto || (!this.available() && this.view.phase !== 'paused')) return
    this.cfg.wifi = value
    this.view.message = ''
    this.persist()
    this.show()
    if (this.port.recovery?.waiting) this.check()
  }

  private stopAutomatic(): boolean {
    this.closingAuto = true
    this.blocked = false
    this.cfg.automatic = false
    if (!this.persist()) {
      this.cfg.automatic = true
      this.view.message = '关闭设置未保存，重新打开后仍可能备份。请检查存储空间，再次关闭。'
      this.show()
      return false
    }
    this.closingAuto = false
    this.startingBaseline = false
    return true
  }

  disable(): void {
    if (!this.alive || !this.cfg.automatic) return
    if (this.scanning) this.pause()
    if (!this.stopAutomatic()) return
    this.view.message = '已关闭自动备份，现有原片会保留'
    this.show()
  }

  private reset(): void {
    this.view = new TransferView()
    this.confirmed = false
    this.page = []
    this.seen.clear()
    this.scanning = false
    this.pausing = false
    this.blocked = false
    this.inspectedAt = 0
    this.cursor = 0
    this.verified.clear()
    this.baseline.clear()
    this.task.clear()
    this.indexed = false
    this.revision++
    this.snapshot = undefined
    this.changes = 0
    this.complete = true
    this.hadSkippedError = false
    this.skippedKeys.clear()
    this.skippedFailed = 0
    this.resumeAfterSkip = false
  }

  private failedCount(): number {
    if (!this.scanning && this.view.rows.length > 0) {
      return this.view.rows.filter((r: BackupRow) => r.status === 'failed').length
    }
    return this.skippedFailed + (this.view.phase === 'failed' && this.view.currentKey ? 1 : 0)
  }

  async pick(moving: boolean = false, recover: boolean = false): Promise<void> {
    if (!this.free() || this.closingAuto) return
    this.reset()
    this.view.phase = 'picking'
    this.show()
    try {
      const refs = await this.port.pick(moving)
      if (!this.alive) return
      if (refs.some((item: AssetRef) => !item.key)) throw new Error('无法核对文件，请重新选择')
      this.page = refs.filter((item: AssetRef) => {
        if (!item.key || this.seen.has(item.key)) return false
        this.seen.add(item.key)
        return true
      })
      if (!this.page.length) {
        this.view.phase = 'idle'
      } else {
        const rows = this.page.map(describeRow)
        this.prefetch(rows.map((row: BackupRow) => row.key))
        const checked = safeBatch(rows)
        if (checked.length !== rows.length) throw new Error('无法核对所选文件，请检查名称和数量')
        if (recover) {
          // Allow selecting the whole interrupted batch again. Every outstanding
          // revision must match, and extras must be verified members of that batch.
          const waiting = this.cfg.manual.filter(pending)
          if (!waiting.every((w: BackupRow) => this.seen.has(w.key)) ||
            !rows.every((r: BackupRow, i: number) => this.cfg.manual.some((w: BackupRow) =>
              w.key === r.key && w.name === r.name && w.moving === r.moving && w.bytes === r.bytes &&
              (pending(w) || !!this.completed(this.page[i]) || this.batch.legacy.has(r.key))))) {
            throw new Error('与上次未完成清单不一致，未上传。请按明细重选，或另建一批备份。')
          }
        }
        this.view.phase = 'ready'
        this.planSelection(checked, false)
      }
    } catch (e) {
      this.view.phase = 'idle'
      this.page = []
      this.view.message = (e as Error).message || '选择失败，请重试'
    }
    this.show()
  }

  private planSelection(rows: BackupRow[], recheck: boolean): void {
    this.view.inspected = false
    this.inspectedAt = 0
    this.view.rows = rows
    this.view.total = rows.length
    this.view.known = 0
    this.view.recognized = 0
    this.view.selectedBytes = 0
    this.view.unknownSize = false
    let moving = 0
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const previous = recheck ? undefined : this.completed(this.page[i])
      if (!recheck && (this.missing.has(row.key) || (!previous && this.batch.legacy.has(row.key)))) {
        row.status = this.missing.has(row.key) ? 'missing' : 'skipped'
        this.view.known++
      } else if (previous) {
        this.remember(this.page[i], previous)
        row.status = 'skipped'
        row.checksum = previous.checksum
        row.version = previous.version
        row.targets = previous.targets.slice()
        row.verifiedAt = previous.verifiedAt
        this.view.known++
      } else {
        if (row.moving) moving++
        this.view.selectedBytes += row.bytes
        if (!row.bytes || row.moving) this.view.unknownSize = true
      }
    }
    this.revision++
    this.view.skipped = this.view.known
    this.view.status = this.view.known === rows.length ? '这 ' + rows.length + ' 项已有本机记录，不会自动补传。' :
      this.view.known ? '按记录跳过 ' + this.view.known + ' 项，本次只处理其余 ' + (rows.length - this.view.known) + ' 项' :
      recheck ? '将重新核对所选原件，补传缺失的文件' : moving ? '含 ' + moving + ' 张动态照片' : ''
  }

  recheckSelection(): void {
    if (!this.alive || this.scanning || this.confirmed || this.view.phase !== 'ready' || !this.view.known) return
    this.planSelection(this.page.map(describeRow), true)
    this.show()
  }

  stopInspection(): void {
    if (this.view.phase === 'checking') this.stopCheck = true
  }

  private canInspect(): boolean {
    return this.alive && !this.stopCheck && this.visible && (!this.cfg.wifi || this.port.wireless())
  }

  // The manual preflight has no upload path. Only verified matches are
  // journalled, and the last confirmed batch stays intact until confirmation.
  async inspect(): Promise<void> {
    if (!this.alive || this.confirmed || this.scanning || !this.port.sync || this.view.phase !== 'ready') return
    const sync = this.port.sync
    const state = this.view
    this.stopCheck = false
    state.phase = 'checking'
    state.message = ''
    state.recognized = 0
    state.skipped = 0
    this.planSelection(this.page.map(describeRow), true)
    const stopped = '核对中止，未上传。请保持前台和网络连接后重新核对。'
    try {
      const finished = await sync.scan(this.page, (count: number) => {
        if (!this.canInspect()) return false
        state.status = '正在读取个人空间索引  ·  ' + count + ' 项'
        this.show()
        return true
      })
      if (!finished) throw new Error(stopped)
      for (let i = 0; i < this.page.length; i++) {
        if (!this.canInspect()) throw new Error(stopped)
        const item = this.page[i]
        state.currentKey = item.key
        state.activity = '核对中'
        state.status = '仅核对，不上传  ·  ' + (i + 1) + ' / ' + this.page.length
        state.current = item.name
        this.revision++
        this.show()
        const files = await this.port.prepare(item)
        try {
          if (!this.canInspect()) throw new Error(stopped)
          const copy = await sync.find(item, files, true)
          if (!this.canInspect()) throw new Error(stopped)
          if (copy) {
            const row = describeRow(item)
            row.targets = copy.targets.slice()
            row.checksum = copy.checksum
            row.version = copy.version
            row.verifiedAt = Date.now()
            row.status = 'skipped'
            const receipt = verifiedRow(row)
            if (!receipt) throw new Error('未能核对全部资源，请重试')
            this.record(receipt, files)
            this.remember(item, receipt)
            state.rows[i] = row
            state.known++
            state.recognized++
            state.skipped++
          } else {
            // If a new URI points to a previously protected original, retain
            // the protection even if the user cancels this explicit repair.
            if (!this.completed(item) && !this.batch.legacy.has(item.key) && !this.missing.has(item.key) &&
              await this.port.recovery?.match(item.key, files, item.isMoving, () => this.alive)) {
              this.batch.legacy.add(item.key)
            }
            if (!this.canInspect()) throw new Error(stopped)
            this.invalidate(item)
          }
        } finally { this.port.release(files) }
      }
      if (!this.canInspect()) throw new Error(stopped)
      state.inspected = true
      this.inspectedAt = Date.now()
      state.message = '已核对 ' + state.total + ' 项，群晖已有 ' + state.known + ' 项，待备份 ' +
        (state.total - state.known) + ' 项。尚未上传。'
    } catch (e) {
      if (!this.alive) return
      // An interrupted preview must not leave previously protected rows pending.
      this.planSelection(this.page.map(describeRow), false)
      state.message = (e as Error).message || stopped
    } finally {
      sync.finish?.()
      if (this.alive) {
        const log = this.port.recovery
        if (log?.log.enabled) {
          try {
            log.refresh()
            if (log.log.pending) log.notice = '本机有待同步记录，确认完成后保存到群晖。'
          } catch (_) { log.notice = '暂时无法读取同步状态' }
        }
        state.selectedBytes = 0
        state.unknownSize = false
        for (const row of state.rows) {
          if (!pending(row)) continue
          state.selectedBytes += row.bytes
          if (row.moving || !row.bytes) state.unknownSize = true
        }
        state.phase = 'ready'
        state.status = ''
        state.activity = ''
        state.currentKey = ''
        state.current = ''
        this.revision++
        this.show()
      }
    }
  }

  async chooseAlbum(): Promise<void> {
    if (!this.free() || this.closingAuto) return
    this.reset()
    this.view.phase = 'picking'
    this.show()
    try {
      const options = await this.port.albums()
      if (!this.alive) return
      this.view.albums = options.filter((a: AssetAlbum) => !!a.uri && !!a.name)
      this.view.phase = this.view.albums.length ? 'albums' : 'idle'
      if (!this.view.albums.length) this.view.message = '未找到可备份的相册，可改用手动选择'
    } catch (e) {
      this.view.phase = 'idle'
      this.view.message = (e as Error).message || '无法读取相册，可改用手动选择'
    }
    this.show()
  }

  enable(index: number, videos: boolean, mode: SyncMode = 'resume'): void {
    if (!this.alive || this.view.phase !== 'albums') return
    const opt = this.view.albums[index]
    if (!opt || !opt.uri) return
    const changed = this.cfg.album !== opt.uri || this.cfg.videos !== videos
    if (this.closingAuto) return
    if (this.cfg.initializing && mode === 'resume') {
      this.view.message = '请重新选择备份方式以确定新增起点。'
      this.show()
      return
    }
    if (changed || mode !== 'resume') {
      this.clearCursor()
      this.cfg.baseline = []
      this.cfg.newOnly = mode === 'new'
      this.cfg.initializing = this.cfg.newOnly
      this.cfg.since = 0
      this.cfg.pass = ''
    }
    this.cfg.album = opt.uri
    this.cfg.label = opt.name
    this.cfg.videos = videos
    this.cfg.automatic = true
    this.view.phase = 'idle'
    this.startingBaseline = this.cfg.initializing
    if (this.persist()) this.startAlbum()
    else { this.cfg.automatic = false; this.show() }
  }

  private clearCursor(): void {
    this.resetAlbum = true
    this.cfg.checkpoint = ''
    this.cfg.revisions = []
  }

  startAlbum(recheck: boolean = false): void {
    if (!this.free() || !this.cfg.album || !this.cfg.automatic || this.closingAuto) return
    if (this.cfg.initializing && !this.startingBaseline) {
      this.view.message = '上次未能记录新增起点，请重新选择相册和备份方式。'
      this.show()
      return
    }
    this.reset()
    // "All" widens the local scope, including previously excluded items.
    // It never revokes successful transfers or replays a legacy repair pass.
    if (recheck) {
      this.resetAlbum = true
      this.cfg.initializing = false
      this.cfg.newOnly = false
      this.cfg.baseline = []
      if (!this.persist()) return
    }
    this.cfg.pass = ''
    this.baseline = new Set<string>(this.cfg.baseline)
    this.verified = new Set<string>(recheck && !this.port.history ? [] : this.cfg.revisions)
    this.scanning = true
    this.complete = false
    this.view.phase = 'ready'
    this.run()
  }

  pause(): void {
    if (this.view.phase !== 'running') return
    this.pausing = true
    this.blocked = false
    this.view.message = '正在暂停，已经开始的文件会先完成校验'
    this.show()
  }

  cancel(): void {
    if (this.logBusy || !this.alive || ['running','picking','checking'].includes(this.view.phase)) return
    if (this.scanning && this.cfg.automatic && this.view.phase !== 'done') {
      if (!this.stopAutomatic()) return
    }
    if (this.confirmed && !this.scanning) {
      const prior = this.cfg.manual
      this.cfg.manual = prior.filter((row: BackupRow) => !pending(row))
      if (!this.persist()) { this.cfg.manual = prior; return }
    }
    this.reset()
    this.view.phase = 'cancelled'
    this.view.message = '已取消当前任务。已写入的文件会保留。'
    this.show()
  }

  private wait(): boolean {
    if (!this.alive) return true
    const localOnly = this.scanning && this.cfg.initializing && this.startingBaseline
    if (this.pausing || !this.visible || (!localOnly && this.cfg.wifi && !this.port.wireless())) {
      this.blocked = !this.pausing
      this.view.phase = 'paused'
      this.view.message = this.closingAuto ? '关闭设置未保存，请检查存储空间，再次关闭。' :
        this.pausing ? '备份已暂停' :
        !this.visible ? '已切到后台，回到帧藏继续' : '等待 Wi-Fi'
      this.show()
      return true
    }
    return false
  }

  private albumChanged(): void {
    this.changes++
    if (this.cfg.initializing || this.changes >= 3) {
      this.snapshot = undefined
      this.changes = 0
      throw new Error('相册持续变化或重复返回同一页，进度未更新，请稍后重试')
    }
  }

  // A pass with no work has no side effects on the NAS. Before exporting
  // anything, require two equal sets so pagination shifts cannot skip a file.
  private async scanAlbum(): Promise<void> {
    this.view.current = ''
    this.view.currentKey = ''
    this.view.activity = ''
    this.view.status = this.cfg.initializing ? '正在记录当前相册，已有项目不会上传' : this.snapshot ? '正在核对相册' : '正在检查新增内容'
    this.show()
    const previous = this.snapshot
    const keys = new Set<string>()
    const uris = new Set<string>()
    const pending: AssetRef[] = []
    const tasks = new Map<string, BackupRow>()
    const warm = this.warmedAlbum !== this.cfg.album
    let needsConfirmation = !this.catalog || this.cfg.initializing
    let excluded = 0
    while (true) {
      if (this.wait()) return
      const batch = await this.port.scan(this.cfg.album, keys.size, this.limit)
      if (!this.alive) return
      if (batch.length > this.limit) throw new Error('图库暂不支持分页，请手动选择')
      // Load complete receipts only for the most recent photos once per
      // session. Subsequent scans need just revision keys, never the paths.
      const classify = !this.cfg.initializing && (!!previous || !needsConfirmation)
      if (classify && this.catalog) {
        this.prefetch(batch.map((ref: AssetRef) => ref.key), !warm || keys.size >= 240)
      }
      for (const item of batch) {
        if (!item.key) throw new Error('读取相册失败，请重新授权')
        if (keys.has(item.key) || (item.uri && uris.has(item.uri))) {
          this.snapshot = undefined
          this.albumChanged()
          return
        }
        keys.add(item.key)
        if (item.uri) uris.add(item.uri)
        if (!classify || (!previous && needsConfirmation)) continue
        const known = this.completed(item)
        if (this.skippedKeys.has(item.key)) {
          const failed = describeRow(item)
          failed.status = 'failed'
          tasks.set(item.key, failed)
        } else if (this.baseline.has(item.key) || this.batch.excluded.has(item.key) ||
          (!this.cfg.videos && item.video && !item.isMoving)) {
          excluded++
          if (!this.catalog) {
            const skipped = describeRow(item)
            skipped.status = 'excluded'
            tasks.set(item.key, skipped)
          }
        } else if (known || this.verified.has(item.key) || this.batch.covered.has(item.key) ||
          this.batch.legacy.has(item.key) || this.missing.has(item.key)) {
          if (known && (!this.catalog || warm)) this.remember(item, known)
          const active = this.task.get(item.key)
          if (active && (active.status === 'saved' || active.status === 'skipped')) tasks.set(item.key, active)
          else if (!this.catalog) {
            const done = describeRow(item)
            done.status = known?.status ?? 'skipped'
            if (known) this.reconcile(done, known)
            tasks.set(item.key, done)
          }
        } else if (previous) {
          pending.push(item)
          tasks.set(item.key, describeRow(item))
        } else needsConfirmation = true
      }
      if (batch.length < this.limit) break
    }
    if (this.wait()) return
    this.snapshot = keys
    if (!previous && needsConfirmation) return
    if (previous) {
      if (previous.size !== keys.size) { this.albumChanged(); return }
      for (const key of keys) {
        if (!previous.has(key)) { this.albumChanged(); return }
      }
    }
    if (this.cfg.initializing) {
      // DATE_ADDED is library-wide. Album additions and edits to old photos
      // keep that date, so capture exact revisions even when Wi-Fi is absent.
      this.baseline = keys
      this.cfg.baseline = Array.from(keys)
      this.cfg.initializing = false
      if (!this.persist()) {
        this.cfg.initializing = true
        throw new Error('本机未能保存新增项目起点，已暂停备份')
      }
      this.startingBaseline = false
      excluded = keys.size
      if (!this.catalog) {
        // In-memory/demo ports do not have a membership index.
        this.view.excluded = excluded
        return
      }
    }
    this.warmedAlbum = this.cfg.album
    this.view.excluded = excluded
    this.task = tasks
    this.revision++
    this.indexed = false
    this.cursor = 0
    this.page = pending
    this.view.total += pending.length
    this.complete = pending.length === 0
  }

  private async prepareIndex(): Promise<boolean> {
    if (!this.port.sync || this.indexed) return true
    this.view.current = ''
    this.view.currentKey = ''
    this.view.activity = ''
    this.view.percent = 0
    this.indexed = await this.port.sync.scan(this.cursor ? this.page.slice(this.cursor) : this.page, (n: number) => {
      if (this.wait()) return false
      this.view.status = '正在核对群晖个人空间  ·  已扫描 ' + n + ' 项'
      this.show()
      return true
    })
    if (this.wait()) return false
    if (!this.indexed) throw new Error('群晖索引核对中断，请重试')
    return true
  }

  private async transfer(item: AssetRef, usePreview: boolean): Promise<boolean> {
    this.view.current = item.name
    this.view.currentKey = item.key
    this.view.activity = '核对中'
    this.revision++
    this.view.status = item.isMoving ? '正在读取动态照片' : '正在读取原件'
    this.view.percent = 0
    this.show()
    const row = this.scanning ? this.task.get(item.key) : this.view.rows.find((r: BackupRow) => r.key === item.key)
    if (!row) throw new Error('未找到备份项目，请重新选择')
    this.clearReceipt(row)
    const files = await this.port.prepare(item)
    try {
      if (!this.alive) return false
      if (files.length < 1 || (item.isMoving && files.length < 2)) throw new Error('动态照片缺少配套文件，未写入')
      const pair = files.length === 2 ? files[0].hash + files[1].hash : ''
      if (this.wait()) return false
      const log = this.port.recovery
      if (log && !this.view.inspected && await log.match(item.key, files, item.isMoving, () => this.alive)) {
        if (!this.alive) return false
        row.status = 'skipped'
        this.view.skipped++
        this.view.currentKey = ''
        this.view.activity = ''
        this.view.percent = 100
        this.view.recent = ['按内容跳过  ·  ' + item.name].concat(this.view.recent).slice(0, 5)
        this.revision++
        return true
      }
      if (this.wait() || !await this.prepareIndex()) return false
      this.view.current = item.name
      this.view.currentKey = item.key
      this.view.activity = '核对中'
      const copy = usePreview ? undefined : await this.port.sync?.find(item, files)
      if (this.wait()) return false
      let skipped = true
      if (copy) {
        row.targets = copy.targets.slice()
        row.checksum = copy.checksum
        row.version = copy.version
      }
      for (let i = 0; !copy && i < files.length; i++) {
        if (this.wait()) return false
        const file = files[i]
        this.view.activity = '上传与校验'
        this.revision++
        this.view.status = (pair ? '动态照片 ' + (i + 1) + '/2  ·  ' : '') + '上传与校验'
        this.view.percent = Math.floor(i * 100 / files.length)
        this.show()
        const existing = await this.port.send(file, item.stamp, pair, (bytes: number) => {
          if (!this.alive || this.view.phase !== 'running' || file.size < 1) return
          const progress = Math.min(99, Math.floor(100 * (i + Math.min(bytes / file.size, 1)) / files.length))
          if (progress > this.view.percent) { this.view.percent = progress; this.show() }
        }, (target: string, checksum?: string) => {
          if (this.alive) {
            row.targets[i] = target
            if (!i && checksum) row.checksum = checksum
          }
        })
        if (!this.alive) return false
        skipped = skipped && existing
      }
      row.status = skipped ? 'skipped' : 'saved'
      row.verifiedAt = Date.now()
      row.pass = this.scanning ? this.cfg.pass : ''
      const receipt = verifiedRow(row)
      if (receipt) {
        this.record(receipt, files)
        this.remember(item, receipt)
      }
      else if (this.port.history) throw new Error('未能记录全部已校验的目标文件，请重试')
      this.view.currentKey = ''
      this.view.activity = ''
      if (copy) this.view.recognized++
      if (skipped) this.view.skipped++
      else this.view.saved++
      this.view.recent = [(skipped ? '已存在  ·  ' : '已校验  ·  ') + item.name].concat(this.view.recent).slice(0, 5)
      this.view.percent = 100
      return true
    } finally { this.port.release(files) }
  }

  skipFailed(): void {
    if (this.logBusy || !this.alive || this.view.phase !== 'failed' || this.cursor >= this.page.length || !this.view.currentKey) return
    const dropped = this.page[this.cursor]
    if (!dropped) return
    this.cursor++
    this.skippedFailed++
    if (this.scanning) {
      this.hadSkippedError = true
      this.skippedKeys.add(dropped.key)
    }
    if (this.cursor < this.page.length || (this.scanning && !this.complete)) {
      this.resumeAfterSkip = true
      this.run()
      return
    }
    this.view.phase = 'done'
    this.view.current = ''
    this.view.status = ''
    this.view.failed = this.failedCount()
    this.view.message = this.scanning
      ? '已完成其余文件，仍有失败项未备份，下次会继续核对'
      : '已完成其余文件，仍有失败项未备份，可重新选择未完成的文件重试'
    if (!this.persist()) this.view.message = '已完成核对，本机未能保存结果。下次备份将重新核对。'
    this.show()
  }

  async run(onlyFailedItem: boolean = false): Promise<void> {
    if (this.logBusy || !this.alive || this.closingAuto || !['ready', 'paused', 'failed'].includes(this.view.phase)) return
    const capturing = this.scanning && this.cfg.initializing
    const keepQueue = this.resumeAfterSkip
    this.resumeAfterSkip = false
    const single = onlyFailedItem && !this.scanning && this.view.phase === 'failed'
    if (!this.scanning && !this.confirmed) {
      if (this.view.known && this.view.known === this.view.total) {
        // Do not replace a previous interrupted batch with a no-op.
        this.page = []
        this.view.phase = 'done'
        this.view.status = ''
        this.view.message = '已按本机记录跳过所选版本，未上传'
        await this.saveAfterBatch()
        this.show()
        return
      }
      // A crash after DSM committed a file is safe: its pending item is
      // re-selected by the user and checked against the remote on retry.
      const previous = this.cfg.manual
      this.cfg.manual = this.view.rows
      if (!this.persist()) {
        this.cfg.manual = previous
        this.view.message = '无法保存本批清单，尚未上传。请检查本机存储后重新确认。'
        this.show()
        return
      }
      this.page = this.page.filter((_: AssetRef, i: number) => pending(this.view.rows[i]))
      this.confirmed = true
    } else if (!this.scanning && !this.persist()) {
      this.view.message = '进度未保存，仍在暂停。请检查本机存储后继续。'
      this.show()
      return
    }
    if (this.scanning && this.view.phase !== 'ready' && !keepQueue) {
      // A queued revision may have disappeared or changed while the job was stopped.
      this.view.total -= this.page.length - this.cursor
      this.page = []
      this.cursor = 0
      this.snapshot = undefined
      if (this.view.phase === 'failed') this.changes = 0
    }
    // Reuse a just-completed, explicitly confirmed preview. The destination
    // is still checked for conflicts and the uploaded bytes verified on write.
    const elapsed = Date.now() - this.inspectedAt
    const usePreview = !this.scanning && this.view.inspected && this.view.phase === 'ready' &&
      this.inspectedAt > 0 && elapsed >= 0 && elapsed < 60000
    this.inspectedAt = 0
    this.indexed = usePreview
    this.view.phase = 'running'
    this.view.message = ''
    this.view.failed = this.failedCount()
    this.pausing = false
    this.blocked = false

    this.show()
    try {
      while (this.alive && (!this.complete || this.cursor < this.page.length)) {
        if (this.wait()) return
        if (this.cursor >= this.page.length) {
          this.page = []
          this.cursor = 0
          await this.scanAlbum()
          if (this.view.phase !== 'running') return
          continue
        }
        // Local fingerprints must get first refusal before listing Photos.
        if (!this.port.recovery && !await this.prepareIndex()) return
        const next = this.page[this.cursor]
        if (!await this.transfer(next, usePreview)) return
        if (this.scanning && !this.catalog) this.verified.add(next.key)
        this.cursor++
        this.view.failed = this.failedCount()
        if (!this.scanning && this.cursor < this.page.length && !this.persist()) {
          this.view.phase = 'paused'
          this.view.message = '进度未保存，已暂停。请检查本机存储后继续。'
          this.show()
          return
        }
        if (single && this.cursor < this.page.length) {
          this.view.phase = 'paused'
          this.view.message = '本项已核对，剩余 ' + (this.page.length - this.cursor) + ' 项等待继续'
          this.show()
          return
        }
        this.show()
      }
      if (!this.alive) return
      if (this.scanning && this.snapshot && !this.hadSkippedError) {
        this.cfg.pass = ''
        // A verified receipt is already a per-version checkpoint in RDB.
        // Keep the legacy snapshot only on ports without indexed history.
        if (!this.catalog) {
          this.cfg.revisions = Array.from(this.snapshot)
          this.cfg.checkpoint = this.cfg.revisions[0] ?? ''
        }
      }
      if (!this.hadSkippedError) this.cfg.last = Date.now()
      this.view.phase = 'done'
      this.view.current = ''
      this.view.status = ''
      this.view.failed = this.failedCount()
      if (this.hadSkippedError) {
        this.view.message = '已完成其余文件，仍有失败项未备份，下次会继续核对'
      } else if (this.view.failed > 0) {
        this.view.message = '已完成其余文件，仍有失败项未备份，可重新选择未完成的文件重试'
      } else {
        this.view.message = capturing ? '已记录相册起点，之后只备份新增和修改的版本' :
          this.view.total ? '本次备份完成' : '没有新增内容'
      }
      // A no-op indexed scan changed no durable state. The baseline, if
      // requested, already committed together with its exclusions.
      if ((!this.scanning || !this.catalog || this.view.total > 0) && !this.persist()) {
        this.view.message = '已完成核对，本机未能保存结果。下次备份将重新核对。'
      }
    } catch (e) {
      if (!this.alive || (this.view.phase as string) === 'paused') return
      this.view.activity = ''
      this.revision++
      if (this.scanning && this.cursor < this.page.length && this.view.currentKey) {
        const row = this.task.get(this.page[this.cursor].key)
        if (row) row.status = 'failed'
      }
      if (!this.scanning && this.cursor < this.page.length && this.view.currentKey) {
        const key = this.page[this.cursor].key
        const row = this.view.rows.find((r: BackupRow) => r.key === key)
        if (row) row.status = 'failed'
        this.persist()
      }
      this.view.phase = 'failed'
      this.view.failed = this.failedCount()
      this.view.message = (e as Error).message || '备份未完成，稍后重试'
    } finally {
      this.port.sync?.finish?.()
      if (this.alive && capturing && this.cfg.initializing) {
        // A delayed restart cannot reconstruct album membership at confirmation.
        // Require a fresh choice rather than silently excluding intervening edits.
        this.startingBaseline = false
        this.blocked = false
        this.snapshot = undefined
        this.baseline.clear()
        this.cfg.baseline = []
        this.view.phase = 'cancelled'
        this.view.message = '新增起点未记录，自动备份已暂停。请重新选择相册和备份方式。'
        this.show()
      }
      if (this.view.phase === 'done') {
        this.page = []
        this.cursor = 0
      }
      if (this.scanning && this.complete && !this.page.length) {
        if (this.catalog && this.task.size > 240) {
          for (const key of this.task.keys()) {
            if (!this.skippedKeys.has(key)) this.task.delete(key)
          }
          this.revision++
        }
        this.snapshot = undefined
        this.verified.clear()
        this.baseline.clear()
      }
      if (!capturing && (this.view.phase === 'done' || this.view.phase === 'failed')) await this.saveAfterBatch()
      else if (this.alive && this.port.recovery?.log.enabled && this.view.phase === 'paused') {
        this.port.recovery.notice = '任务暂停，已完成的记录将在继续备份后同步。'
      }
    }
    this.show()
  }
}
