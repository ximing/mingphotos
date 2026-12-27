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

function safeBatch(rows: BackupRow[]): BackupRow[] {
  if (!Array.isArray(rows) || rows.length > 50) return []
  const result: BackupRow[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    if (!r || typeof r.key !== 'string' || !/^[0-9a-zA-Z_.-]{1,128}$/.test(r.key) || seen.has(r.key) ||
      typeof r.name !== 'string' || !r.name || /[\/\\\x00-\x1f]/.test(r.name) ||
      typeof r.moving !== 'boolean' || !Number.isSafeInteger(r.bytes) || r.bytes < 0 ||
      !['pending','failed','saved','skipped'].includes(r.status) || !Array.isArray(r.targets) ||
      r.targets.length > (r.moving ? 2 : 1) || r.targets.some((p: string) =>
        typeof p !== 'string' || !p.startsWith('/home/Photos/MobileBackup/映日/') || p.includes('/../'))) return []
    seen.add(r.key)
    const row = new BackupRow()
    row.key = r.key
    row.name = r.name
    row.bytes = r.bytes
    row.moving = r.moving
    row.status = r.status
    row.targets = r.targets.slice()
    row.verifiedAt = Number.isSafeInteger(r.verifiedAt) && r.verifiedAt > 0 ? r.verifiedAt : 0
    result.push(row)
  }
  return result
}

function verifiedRow(value: BackupRow): BackupRow | undefined {
  const row = safeBatch([value])[0]
  if (!row || pending(row) || row.targets.length !== (row.moving ? 2 : 1)) return undefined
  for (const target of row.targets) {
    if (!/^\/home\/Photos\/MobileBackup\/映日\/\d{4}\/(0[1-9]|1[0-2])\/[^/\\\x00-\x1f]+$/.test(target)) return undefined
  }
  if (row.moving && (row.targets[0] === row.targets[1] || !/\.mp4$/i.test(row.targets[1]))) return undefined
  return row
}

export interface BackupHistory {
  read(): BackupRow[]
  append(row: BackupRow): void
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
  last: number = 0
  manual: BackupRow[] = []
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

export interface BackupPort {
  history?: BackupHistory
  pick(moving: boolean): Promise<AssetRef[]>
  albums(): Promise<AssetAlbum[]>
  scan(uri: string, offset: number, limit: number): Promise<AssetRef[]>
  prepare(item: AssetRef): Promise<AssetFile[]>
  release(files: AssetFile[]): void
  send(file: AssetFile, stamp: number, group: string, progress: (sent: number) => void,
    verified?: (path: string) => void): Promise<boolean>
  wireless(): boolean
  store(config: BackupConfig): void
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
  private confirmed: boolean = false
  private pausing: boolean = false
  private blocked: boolean = false
  private scanning: boolean = false
  private page: AssetRef[] = []
  private seen: Set<string> = new Set()
  private records: Map<string, BackupRow> = new Map()
  private rechecking: boolean = false
  private verified: Set<string> = new Set()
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
    try {
      const saved = port.history?.read() ?? []
      for (const value of saved) {
        const row = verifiedRow(value)
        if (row) {
          this.records.delete(row.key)
          this.records.set(row.key, row)
        }
      }
      // Upgrade the last legacy receipt. A pending row or a partial live
      // pair is never evidence that a revision reached the NAS.
      for (const value of config.manual) {
        const row = verifiedRow(value)
        if (row && !this.records.has(row.key)) this.record(row)
      }
    } catch (_) {
      this.view.message = '本机备份记录读取不完整，未确认的文件将重新核对。'
    }
    this.show()
  }

  history(query: string = ''): BackupRow[] {
    const term = query.trim().toLowerCase()
    return Array.from(this.records.values()).reverse().filter((row: BackupRow) =>
      !term || row.name.toLowerCase().includes(term))
  }

  private record(row: BackupRow): void {
    try {
      this.port.history?.append(row)
    } catch (_) {
      throw new Error('群晖已校验，本机无法保存备份记录。请检查存储空间后重试。')
    }
    this.records.delete(row.key)
    this.records.set(row.key, row)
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
    snap.message = s.message
    snap.current = s.current
    snap.status = s.status
    snap.albums = s.albums.slice()
    snap.albumName = this.cfg.label
    snap.automatic = this.cfg.automatic
    snap.wifi = this.cfg.wifi
    snap.videos = this.cfg.videos
    snap.total = s.total
    snap.saved = s.saved
    snap.skipped = s.skipped
    snap.known = s.known
    snap.historyCount = this.records.size
    snap.failed = s.failed
    snap.skippedFailed = this.skippedFailed
    snap.percent = s.percent
    snap.last = this.cfg.last
    snap.recent = s.recent.slice()
    snap.manual = !this.scanning && s.rows.length > 0
    snap.prior = !snap.manual && this.free() && this.cfg.manual.length > 0
    snap.rows = snap.prior ? this.cfg.manual.slice() : s.rows.slice()
    snap.remaining = snap.rows.filter(pending).length
    snap.selectedBytes = s.selectedBytes
    snap.unknownSize = s.unknownSize
    this.report(snap)
  }

  private persist(): boolean {
    try {
      this.port.store(this.cfg)
      return true
    } catch (_) {
      this.view.message = '本机未能保存进度，请检查存储空间。下次会重新核对。'
      this.show()
      return false
    }
  }

  private free(): boolean {
    return this.alive && ['idle', 'done', 'cancelled'].includes(this.view.phase)
  }

  // Automatic checks never open a permission dialog.
  check(): void {
    if (this.free() && this.visible && this.cfg.automatic && this.cfg.album &&
      (!this.cfg.wifi || this.port.wireless())) this.startAlbum()
    else if (this.alive && this.blocked && this.visible && this.view.phase === 'paused' &&
      (!this.cfg.wifi || this.port.wireless())) this.run()
    else if (this.free() && this.cfg.automatic && this.cfg.wifi && !this.port.wireless()) {
      this.view.message = '等待 Wi-Fi，连接后回到映日即可继续'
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
    if (!this.free() && this.view.phase !== 'paused') return
    this.cfg.wifi = value
    this.view.message = ''
    this.persist()
    this.show()
  }

  disable(): void {
    if (!this.alive || !this.cfg.automatic) return
    this.cfg.automatic = false
    if (this.scanning) {
      this.blocked = false
      this.pause()
    }
    this.view.message = '已关闭自动备份，现有原片会保留'
    this.persist()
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
    this.rechecking = false
    this.verified.clear()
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
    return this.skippedFailed + (this.view.phase === 'failed' ? 1 : 0)
  }

  async pick(moving: boolean = false, recover: boolean = false): Promise<void> {
    if (!this.free()) return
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
        const checked = safeBatch(rows)
        if (checked.length !== rows.length) throw new Error('无法核对所选文件，请检查名称和数量')
        if (recover) {
          // Allow selecting the whole interrupted batch again. Every outstanding
          // revision must match, and extras must be verified members of that batch.
          const waiting = this.cfg.manual.filter(pending)
          if (!waiting.every((w: BackupRow) => this.seen.has(w.key)) ||
            !rows.every((r: BackupRow, i: number) => this.cfg.manual.some((w: BackupRow) =>
              w.key === r.key && w.name === r.name && w.moving === r.moving && w.bytes === r.bytes &&
              (pending(w) || !!this.completed(this.page[i]))))) {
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
    this.view.rows = rows
    this.view.total = rows.length
    this.view.known = 0
    this.view.selectedBytes = 0
    this.view.unknownSize = false
    let moving = 0
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const previous = recheck ? undefined : this.completed(this.page[i])
      if (previous) {
        row.status = 'skipped'
        row.targets = previous.targets.slice()
        row.verifiedAt = previous.verifiedAt
        this.view.known++
      } else {
        if (row.moving) moving++
        this.view.selectedBytes += row.bytes
        if (!row.bytes || row.moving) this.view.unknownSize = true
      }
    }
    this.view.skipped = this.view.known
    this.view.status = this.view.known === rows.length ? '本机已有这 ' + rows.length + ' 项的校验记录，无需重复上传。' :
      this.view.known ? '已备份 ' + this.view.known + ' 项，本次只处理其余 ' + (rows.length - this.view.known) + ' 项' :
      recheck ? '将重新核对所选原件，补传缺失的文件' : moving ? '含 ' + moving + ' 张动态照片' : ''
  }

  recheckSelection(): void {
    if (!this.alive || this.scanning || this.confirmed || this.view.phase !== 'ready' || !this.view.known) return
    this.planSelection(this.page.map(describeRow), true)
    this.show()
  }

  async chooseAlbum(): Promise<void> {
    if (!this.free()) return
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

  enable(index: number, videos: boolean): void {
    if (!this.alive || this.view.phase !== 'albums') return
    const opt = this.view.albums[index]
    if (!opt || !opt.uri) return
    if (this.cfg.album !== opt.uri || this.cfg.videos !== videos) this.clearCursor()
    this.cfg.album = opt.uri
    this.cfg.label = opt.name
    this.cfg.videos = videos
    this.cfg.automatic = true
    this.view.phase = 'idle'
    if (this.persist()) this.startAlbum()
    else { this.cfg.automatic = false; this.show() }
  }

  private clearCursor(): void {
    this.cfg.checkpoint = ''
    this.cfg.revisions = []
  }

  startAlbum(recheck: boolean = false): void {
    if (!this.free() || !this.cfg.album || !this.cfg.automatic) return
    this.reset()
    this.rechecking = recheck
    if (!recheck) this.verified = new Set<string>(this.cfg.revisions)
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
    if (!this.alive || ['running','picking'].includes(this.view.phase)) return
    if (this.scanning && this.cfg.automatic && this.view.phase !== 'done') {
      this.cfg.automatic = false
      this.persist()
    }
    if (this.confirmed && !this.scanning) {
      this.cfg.manual = this.cfg.manual.filter((row: BackupRow) => !pending(row))
      this.persist()
    }
    this.reset()
    this.view.phase = 'cancelled'
    this.view.message = '已取消当前任务。已写入的文件会保留。'
    this.show()
  }

  private wait(): boolean {
    if (!this.alive) return true
    if (this.pausing || !this.visible || (this.cfg.wifi && !this.port.wireless())) {
      this.blocked = !this.pausing
      this.view.phase = 'paused'
      this.view.message = this.pausing ? '备份已暂停' :
        !this.visible ? '已切到后台，回到映日继续' : '等待 Wi-Fi'
      this.show()
      return true
    }
    return false
  }

  private albumChanged(): void {
    this.changes++
    if (this.changes >= 3) {
      this.snapshot = undefined
      this.changes = 0
      throw new Error('相册持续变化或重复返回同一页，进度未更新，请稍后重试')
    }
  }

  // Never carry an offset across exports. Read only metadata, compare membership
  // independent of tie ordering, then verify once more after the last transfer.
  private async scanAlbum(): Promise<void> {
    this.view.current = ''
    this.view.status = this.snapshot ? '正在核对相册' : '正在检查新增内容'
    this.show()
    const keys = new Set<string>()
    const uris = new Set<string>()
    const pending: AssetRef[] = []
    while (true) {
      if (this.wait()) return
      const batch = await this.port.scan(this.cfg.album, keys.size, this.limit)
      if (!this.alive) return
      if (batch.length > this.limit) throw new Error('图库暂不支持分页，请手动选择')
      for (const item of batch) {
        if (!item.key) throw new Error('读取相册失败，请重新授权')
        if (keys.has(item.key) || (item.uri && uris.has(item.uri))) {
          this.snapshot = undefined
          this.albumChanged()
          return
        }
        keys.add(item.key)
        uris.add(item.uri)
        if (!this.verified.has(item.key) && !this.skippedKeys.has(item.key) &&
          (this.rechecking || !this.completed(item)) &&
          (this.cfg.videos || !item.video || item.isMoving)) pending.push(item)
      }
      if (batch.length < this.limit) break
    }
    if (this.wait()) return
    const previous = this.snapshot
    this.snapshot = keys
    if (!previous) return
    if (previous.size !== keys.size || Array.from(keys).some((key: string) => !previous.has(key))) {
      this.albumChanged()
      return
    }
    this.page = pending
    this.view.total += pending.length
    this.complete = pending.length === 0
  }

  private async transfer(item: AssetRef): Promise<boolean> {
    this.view.current = item.name
    this.view.status = item.isMoving ? '正在读取动态照片' : '正在读取原件'
    this.view.percent = 0
    this.show()
    const row = this.scanning ? describeRow(item) : this.view.rows.find((r: BackupRow) => r.key === item.key)
    if (!row) throw new Error('未找到备份项目，请重新选择')
    row.status = 'pending'
    row.targets = []
    const files = await this.port.prepare(item)
    try {
      if (!this.alive) return false
      if (files.length < 1 || (item.isMoving && files.length < 2)) throw new Error('动态照片缺少配套文件，未写入')
      const pair = files.length === 2 ? files[0].hash + files[1].hash : ''
      let skipped = true
      for (let i = 0; i < files.length; i++) {
        if (this.wait()) return false
        const file = files[i]
        this.view.status = (pair ? '动态照片 ' + (i + 1) + '/2  ·  ' : '') + '上传与校验'
        this.view.percent = Math.floor(i * 100 / files.length)
        this.show()
        const existing = await this.port.send(file, item.stamp, pair, (bytes: number) => {
          if (!this.alive || this.view.phase !== 'running' || file.size < 1) return
          const progress = Math.min(99, Math.floor(100 * (i + Math.min(bytes / file.size, 1)) / files.length))
          if (progress > this.view.percent) { this.view.percent = progress; this.show() }
        }, (target: string) => {
          if (this.alive) row.targets[i] = target
        })
        if (!this.alive) return false
        skipped = skipped && existing
      }
      row.status = skipped ? 'skipped' : 'saved'
      row.verifiedAt = Date.now()
      const receipt = verifiedRow(row)
      if (receipt) this.record(receipt)
      else if (this.port.history) throw new Error('未能记录全部已校验的目标文件，请重试')
      if (skipped) this.view.skipped++
      else this.view.saved++
      this.view.recent = [(skipped ? '已存在  ·  ' : '已校验  ·  ') + item.name].concat(this.view.recent).slice(0, 5)
      this.view.percent = 100
      return true
    } finally { this.port.release(files) }
  }

  skipFailed(): void {
    if (!this.alive || this.view.phase !== 'failed' || !this.page.length) return
    const dropped = this.page.shift()
    if (!dropped) return
    this.skippedFailed++
    if (this.scanning) {
      this.hadSkippedError = true
      this.skippedKeys.add(dropped.key)
    }
    if (this.page.length > 0 || (this.scanning && !this.complete)) {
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
    if (!this.alive || !['ready', 'paused', 'failed'].includes(this.view.phase)) return
    const keepQueue = this.resumeAfterSkip
    this.resumeAfterSkip = false
    const single = onlyFailedItem && !this.scanning && this.view.phase === 'failed'
    if (!this.scanning && !this.confirmed) {
      if (this.view.known && this.view.known === this.view.total) {
        // Do not replace a previous interrupted batch with a no-op.
        this.page = []
        this.view.phase = 'done'
        this.view.status = ''
        this.view.message = '所选文件均已备份，无需重复上传'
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
      this.view.total -= this.page.length
      this.page = []
      this.snapshot = undefined
      if (this.view.phase === 'failed') this.changes = 0
    }
    this.view.phase = 'running'
    this.view.message = ''
    this.view.failed = this.failedCount()
    this.pausing = false
    this.blocked = false

    this.show()
    try {
      while (this.alive && (!this.complete || this.page.length)) {
        if (this.wait()) return
        if (!this.page.length) {
          await this.scanAlbum()
          if (this.view.phase !== 'running') return
          continue
        }
        if (!await this.transfer(this.page[0])) return
        if (this.scanning) this.verified.add(this.page[0].key)
        this.page.shift()
        this.view.failed = this.failedCount()
        if (!this.scanning && this.page.length && !this.persist()) {
          this.view.phase = 'paused'
          this.view.message = '进度未保存，已暂停。请检查本机存储后继续。'
          this.show()
          return
        }
        if (single && this.page.length) {
          this.view.phase = 'paused'
          this.view.message = '本项已核对，剩余 ' + this.page.length + ' 项等待继续'
          this.show()
          return
        }
        this.show()
      }
      if (!this.alive) return
      if (this.scanning && this.snapshot && !this.hadSkippedError) {
        this.cfg.revisions = Array.from(this.snapshot)
        this.cfg.checkpoint = this.cfg.revisions[0] ?? ''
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
        this.view.message = this.view.total ? '本次备份完成' : '没有新增内容'
      }
      if (!this.persist()) this.view.message = '已完成核对，本机未能保存结果。下次备份将重新核对。'
    } catch (e) {
      if (!this.alive) return
      if (!this.scanning && this.page.length) {
        const key = this.page[0].key
        const row = this.view.rows.find((r: BackupRow) => r.key === key)
        if (row) row.status = 'failed'
        this.persist()
      }
      this.view.phase = 'failed'
      this.view.failed = this.failedCount()
      this.view.message = (e as Error).message || '备份未完成，稍后重试'
    }
    this.show()
  }
}
