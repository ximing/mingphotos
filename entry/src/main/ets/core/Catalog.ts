import { BackupConfig, BackupRow, HistoryBatch, forOwner, verifiedRow } from './Queue'
import type { BackupHistory, HistoryIndex } from './Queue'
import type { Ledger, DeviceLog, RevisionPrint } from './Recovery'
import type { PhotoRow } from './Library'
import type { TimeWindow } from './Discovery'
import type { CandidateStore } from './Sync'

// The platform adapter binds values and closes each result set. No paths,
// filenames or search strings are interpolated into SQL.
export type SqlArg = string | number | Uint8Array | null
export interface CatalogSql {
  run(sql: string, args: SqlArg[]): void
  rows(sql: string, args: SqlArg[]): string[][]
  begin(): void
  commit(): void
  rollback(): void
  close(): Promise<void>
}

const revision = "CASE WHEN typeof(rev)='blob' THEN lower(hex(rev)) ELSE rev END"
const columns = revision + ',name,bytes,moving,status,targets,checked,lower(hex(digest)),version,pass,' +
  "coalesce((SELECT path FROM directories WHERE id=receipts.directory),'')"
const fields = 'rev,name,bytes,moving,status,targets,checked,digest,version,pass,directory'
const visible = "status IN ('saved','skipped')"
const match = ' AND instr(lower(name),lower(?)) > 0'
// Resolve the directory on the writer. A WAL reader cannot see directory
// rows inserted by the migration until the transaction has committed.
const writeReceipt = 'INSERT INTO receipts (' + fields + ') VALUES (?,?,?,?,?,?,?,?,?,?,' +
  'coalesce((SELECT id FROM directories WHERE path=?),0)) ' +
  'ON CONFLICT(rev) DO UPDATE SET name=excluded.name,bytes=excluded.bytes,moving=excluded.moving,' +
  'status=excluded.status,targets=excluded.targets,checked=excluded.checked,digest=excluded.digest,' +
  'version=excluded.version,pass=excluded.pass,directory=excluded.directory'

// Keep raw digests in the database, but preserve non-hash keys from old clients.
function binary(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16)
  return bytes
}

function storedKey(key: string): SqlArg {
  return /^[a-f0-9]{64}$/.test(key) ? binary(key) : key
}

// Use the existing TEXT column so the path and identity commit together.
// Legacy rows contain just the original device directory.
interface LogLocation {
  id: string
  folder?: string
}

function storeLocation(id: string, folder?: string): string {
  if (folder === undefined) return id
  const value: LogLocation = { id: id, folder: folder }
  return JSON.stringify(value)
}

function placeholders(count: number): string {
  return '?,'.repeat(count).slice(0, -1)
}

function receipt(row: string[]): BackupRow {
  const value = new BackupRow()
  value.key = row[0]
  value.name = row[1]
  value.bytes = Number(row[2])
  value.moving = row[3] === '1'
  value.status = row[4]
  if (row[10]) {
    const names: string[] = row[5] ? JSON.parse(row[5]) as string[] : [value.name]
    value.targets = names.map((name: string) => row[10] + '/' + name)
  }
  value.verifiedAt = Number(row[6])
  value.checksum = row[7]
  value.version = row[8]
  value.pass = row[9]
  if (value.status === 'missing') return value
  const valid = verifiedRow(value)
  if (!valid) throw new Error('本机备份记录不完整，无法确认此项目')
  return valid
}

function imported(value: BackupRow): BackupRow | undefined {
  if (value?.status === 'missing' && typeof value.key === 'string' &&
    /^[0-9a-zA-Z_.-]{1,128}$/.test(value.key) && Array.isArray(value.targets) && !value.targets.length) {
    const row = new BackupRow()
    row.key = value.key
    row.status = 'missing'
    return row
  }
  return verifiedRow(value)
}

// One active owner per sandbox, just like the previous owner-scoped stores.
// An account switch is confirmed by selectAddress before replacing any data.
export class BackupCatalog implements BackupHistory, HistoryIndex, CandidateStore, Ledger {
  private db: CatalogSql
  private owner: string = ''
  private lastPath: string = ''
  total: number = 0
  get index(): HistoryIndex { return this }

  constructor(db: CatalogSql) {
    this.db = db
    db.run('CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, config TEXT NOT NULL)', [])
    db.run('CREATE TABLE IF NOT EXISTS directories (id INTEGER PRIMARY KEY,path TEXT NOT NULL UNIQUE)', [])
    db.run('CREATE TABLE IF NOT EXISTS receipts (rev BLOB PRIMARY KEY,name TEXT NOT NULL,bytes INTEGER,moving INTEGER,' +
      'status TEXT NOT NULL,targets TEXT NOT NULL,checked INTEGER,digest BLOB,version TEXT,pass TEXT,directory INTEGER)', [])
    db.run('CREATE INDEX IF NOT EXISTS recent_receipts ON receipts(checked) WHERE ' + visible, [])
    // Only pre-RDB checkpoints and deliberately excluded versions need a separate flag.
    db.run('CREATE TABLE IF NOT EXISTS membership (rev BLOB PRIMARY KEY, excluded INTEGER NOT NULL) WITHOUT ROWID', [])
    db.run('CREATE TABLE IF NOT EXISTS personal (id INTEGER PRIMARY KEY,name TEXT NOT NULL,' +
      'folder INTEGER,stamp INTEGER,bytes INTEGER,kind TEXT,cache TEXT,seen INTEGER)', [])
    db.run('CREATE INDEX IF NOT EXISTS candidate_names ON personal(name)', [])
    db.run('CREATE INDEX IF NOT EXISTS candidate_days ON personal(stamp)', [])
    db.run('CREATE TABLE IF NOT EXISTS log_settings (id INTEGER PRIMARY KEY,device TEXT,enabled INTEGER,updated INTEGER)', [])
    db.run('CREATE TABLE IF NOT EXISTS prints (rev BLOB PRIMARY KEY,body BLOB,dirty INTEGER)', [])
    db.run('CREATE INDEX IF NOT EXISTS by_body ON prints(substr(body,1,8))', [])
    db.run('CREATE INDEX IF NOT EXISTS by_legacy ON prints(length(body)) WHERE length(body)=16', [])
    db.run('CREATE INDEX IF NOT EXISTS by_dirty ON prints(dirty) WHERE dirty=1', [])
    db.run('CREATE TABLE IF NOT EXISTS incoming_prints (rev BLOB PRIMARY KEY,body BLOB) WITHOUT ROWID', [])
  }

  previousOwner(): string {
    return this.db.rows('SELECT owner FROM settings WHERE id=1', [])[0]?.[0] ?? ''
  }

  // The settings row is the migration marker. It commits together with the
  // deduplicated receipts. An interrupted import can restart from the old files.
  async start(owner: string, legacy: BackupConfig, next?: () => string | undefined): Promise<BackupConfig> {
    if (!owner) throw new Error('无法确认本机备份账号')
    this.owner = owner
    const current = this.db.rows('SELECT owner,config FROM settings WHERE id=1', [])[0]
    let config: BackupConfig
    if (current && current[0] === owner) {
      const stored = JSON.parse(current[1]) as BackupConfig
      if (stored.owner !== owner) throw new Error('本机备份设置与账号不符')
      config = forOwner(stored, owner)
    } else {
      config = forOwner(legacy, owner)
      this.db.begin()
      try {
        this.lastPath = ''
        this.db.run('DELETE FROM receipts', [])
        this.db.run('DELETE FROM directories', [])
        this.db.run('DELETE FROM membership', [])
        this.db.run('DELETE FROM personal', [])
        this.db.run('DELETE FROM prints', [])
        this.db.run('DELETE FROM incoming_prints', [])
        this.db.run('DELETE FROM log_settings', [])
        let lines = 0
        while (next) {
          const line = next()
          if (line === undefined) break
          if (!line.trim()) continue
          let value: BackupRow
          // Legacy writes could leave an incomplete line before the next entry.
          try { value = JSON.parse(line) as BackupRow } catch (_) { continue }
          const row = imported(value)
          if (row) this.write(row)
          if (++lines % 200 === 0) await new Promise<void>((resume: () => void) => { setTimeout(resume, 0) })
        }
        this.flags(config.revisions, false)
        this.flags(config.baseline, true)
        this.db.run('DELETE FROM membership WHERE excluded=0 AND rev IN (SELECT rev FROM receipts)', [])
        this.settings(config)
        this.db.commit()
      } catch (err) {
        this.db.rollback()
        throw err as Error
      }
    }
    config.revisions = []
    config.baseline = []
    config.checkpoint = ''
    this.total = Number(this.db.rows('SELECT COUNT(*) FROM receipts WHERE ' + visible, [])[0][0])
    return config
  }

  private flags(keys: string[], excluded: boolean): void {
    for (let i = 0; i < keys.length; i += 200) {
      const part = keys.slice(i, i + 200)
      const group = excluded ? '(?,1),' : '(?,0),'
      this.db.run('INSERT OR REPLACE INTO membership (rev,excluded) VALUES ' +
        group.repeat(part.length).slice(0, -1), part.map(storedKey))
    }
  }

  private settings(cfg: BackupConfig): void {
    const compact = forOwner(cfg, this.owner)
    compact.baseline = []
    compact.revisions = []
    compact.checkpoint = ''
    this.db.run('INSERT OR REPLACE INTO settings (id,owner,config) VALUES (1,?,?)',
      [this.owner, JSON.stringify(compact)])
  }

  save(cfg: BackupConfig, resetAlbum: boolean): void {
    if (cfg.owner !== this.owner) throw new Error('本机备份账号已变更')
    if (!resetAlbum && !cfg.baseline.length) {
      this.settings(cfg)
      return
    }
    this.db.begin()
    try {
      if (resetAlbum) this.db.run('DELETE FROM membership WHERE excluded=1', [])
      this.flags(cfg.baseline, true)
      this.settings(cfg)
      this.db.commit()
    } catch (err) {
      this.db.rollback()
      throw err as Error
    }
  }

  private write(row: BackupRow): void {
    let directory = ''
    let targets = ''
    if (row.targets.length) {
      const path = row.targets[0].slice(0, row.targets[0].lastIndexOf('/'))
      if (path !== this.lastPath) {
        this.db.run('INSERT OR IGNORE INTO directories (path) VALUES (?)', [path])
        this.lastPath = path
      }
      directory = path
      const names = row.targets.map((file: string) => file.slice(path.length + 1))
      if (names.length !== 1 || names[0] !== row.name) targets = JSON.stringify(names)
    }
    this.db.run(writeReceipt, [storedKey(row.key), row.name, row.bytes, row.moving ? 1 : 0, row.status,
      targets, row.verifiedAt, row.checksum ? binary(row.checksum) : null, row.version, row.pass, directory])
  }

  append(row: BackupRow, content?: string): void {
    const valid = imported(row)
    if (!valid) throw new Error('备份校验不完整，进度未更新')
    const old = this.db.rows('SELECT status FROM receipts WHERE rev=?', [storedKey(valid.key)])[0]
    if (content !== undefined && /^[a-f0-9]{64}$/.test(valid.key) && valid.status !== 'missing') {
      this.db.begin()
      try {
        this.write(valid)
        if (content) this.savePrint(valid.key, content)
        else {
          const oldSum = !valid.moving && valid.checksum ? binary(valid.checksum) : null
          this.db.run('INSERT OR IGNORE INTO prints (rev,body,dirty) VALUES (?,?,1)', [binary(valid.key), oldSum])
        }
        this.db.commit()
      } catch (err) {
        this.lastPath = ''
        this.db.rollback()
        throw err as Error
      }
    } else this.write(valid)
    const before = old && old[0] !== 'missing' ? 1 : 0
    this.total += (valid.status === 'missing' ? 0 : 1) - before
  }

  lookup(keys: string[], compact: boolean = false): HistoryBatch {
    const result = new HistoryBatch()
    if (!keys.length) return result
    const args = keys.map(storedKey)
    const clause = ' WHERE rev IN (' + placeholders(keys.length) + ')'
    if (compact) {
      // A revision includes the URI, name, modification time, size and media
      // flags. Even a confirmed absence protects a previously backed-up version.
      for (const key of this.db.rows('SELECT ' + revision + ' FROM receipts' + clause, args)) {
        result.covered.add(key[0])
      }
    } else {
      for (const data of this.db.rows('SELECT ' + columns + ' FROM receipts' + clause, args)) {
        const row = receipt(data)
        if (row.status === 'missing') result.missing.add(row.key)
        else result.records.set(row.key, row)
      }
    }
    const flags = 'SELECT ' + revision + ',excluded FROM membership' + clause +
      ' UNION ALL SELECT lower(hex(rev)),0 FROM prints' + clause
    for (const pair of this.db.rows(flags, args.concat(args))) {
      if (pair[1] === '1') result.excluded.add(pair[0])
      else result.legacy.add(pair[0])
    }
    return result
  }

  // The private device binding and log are scoped to the same owner as
  // receipts. On upgrade, only ordinary photos/videos have a complete old
  // digest. A motion photo with no clip digest can match by revision only.
  deviceLog(): DeviceLog {
    const state = this.db.rows('SELECT device,enabled,updated FROM log_settings WHERE id=1', [])[0]
    if (!state) {
      this.db.begin()
      try {
        this.db.run('INSERT OR IGNORE INTO prints (rev,body,dirty) SELECT rev,' +
          'CASE WHEN moving=0 AND length(digest)=16 THEN digest ELSE NULL END,1 FROM receipts ' +
          "WHERE typeof(rev)='blob' AND length(rev)=32", [])
        this.db.run("INSERT INTO log_settings VALUES (1,'',0,0)", [])
        this.db.commit()
      } catch (err) {
        this.db.rollback()
        throw err as Error
      }
    }
    const count = Number(this.db.rows('SELECT COUNT(*) FROM prints', [])[0][0])
    const pending = !!this.db.rows('SELECT 1 FROM prints WHERE dirty=1 LIMIT 1', [])[0]
    const raw = state?.[0] ?? ''
    const log: DeviceLog = {id: raw, enabled: state?.[1] === '1', updated: Number(state?.[2] ?? '0'), count: count, pending:pending}
    if (raw.startsWith('{')) {
      const location = JSON.parse(raw) as LogLocation
      if (!location.id || !location.folder) throw new Error('本机去重记录目录不完整')
      log.id = location.id
      log.folder = location.folder
    }
    return log
  }

  bindLog(id: string, enabled: boolean, folder?: string): void {
    this.db.run('UPDATE log_settings SET device=?,enabled=? WHERE id=1', [storeLocation(id, folder), enabled ? 1 : 0])
  }

  savePrint(rev: string, body: string): void {
    if (!/^[a-f0-9]{64}$/.test(rev) || !/^([a-f0-9]{64}){1,2}$/.test(body)) throw new Error('备份指纹不完整')
    this.db.run('INSERT INTO prints (rev,body,dirty) VALUES (?,?,1) ON CONFLICT(rev) DO UPDATE SET ' +
      'body=excluded.body,dirty=1 WHERE prints.body IS NOT excluded.body', [binary(rev), binary(body)])
  }

  hasOldPrints(): boolean {
    return !!this.db.rows('SELECT 1 FROM prints WHERE length(body)=16 LIMIT 1', [])[0]
  }

  hasPrint(body: string): boolean {
    const raw = binary(body)
    return !!this.db.rows('SELECT 1 FROM prints WHERE substr(body,1,8)=? AND body=? LIMIT 1', [raw.slice(0,8), raw])[0]
  }

  unsent(limit: number): RevisionPrint[] {
    return this.db.rows('SELECT lower(hex(rev)),lower(hex(body)) FROM prints WHERE dirty=1 ORDER BY rowid LIMIT ?',
      [limit]).map((r: string[]): RevisionPrint => { return {revision:r[0], content:r[1]} })
  }

  sent(count: number, updated: number): void {
    this.db.begin()
    try {
      // The queue serializes uploads and log changes. Only advance the
      // submitted prefix after File Station has acknowledged that part.
      this.db.run('UPDATE prints SET dirty=0 WHERE rowid IN (SELECT rowid FROM prints WHERE dirty=1 ORDER BY rowid LIMIT ?)', [count])
      this.db.run('UPDATE log_settings SET updated=? WHERE id=1', [updated])
      this.db.commit()
    } catch (err) {
      this.db.rollback()
      throw err as Error
    }
  }

  discardPrints(): void {
    this.db.run('DELETE FROM incoming_prints', [])
  }

  stagePrints(rows: RevisionPrint[]): void {
    this.db.begin()
    try {
      for (let i = 0; i < rows.length; i += 200) {
        const args: SqlArg[] = []
        for (const row of rows.slice(i, i + 200)) {
          args.push(binary(row.revision), row.content ? binary(row.content) : null)
        }
        this.db.run('INSERT INTO incoming_prints (rev,body) VALUES ' + '(?,?),'.repeat(args.length / 2).slice(0,-1) +
          ' ON CONFLICT(rev) DO UPDATE SET body=excluded.body WHERE coalesce(length(excluded.body),0) > ' +
          'coalesce(length(incoming_prints.body),0)', args)
      }
      this.db.commit()
    } catch (err) {
      this.db.rollback()
      throw err as Error
    }
  }

  acceptPrints(id: string, updated: number, folder?: string): void {
    this.db.begin()
    try {
      // Prefer a complete fingerprint over an older version-only entry.
      // A matching local entry is already present on this device's NAS log.
      this.db.run('INSERT INTO prints (rev,body,dirty) SELECT rev,body,0 FROM incoming_prints WHERE true ' +
        'ON CONFLICT(rev) DO UPDATE SET body=excluded.body,dirty=0 WHERE prints.body IS excluded.body OR ' +
        'coalesce(length(excluded.body),0)>coalesce(length(prints.body),0)', [])
      this.db.run('UPDATE log_settings SET device=?,enabled=1,updated=? WHERE id=1', [storeLocation(id, folder),updated])
      this.discardPrints()
      this.db.commit()
    } catch (err) {
      this.db.rollback()
      throw err as Error
    }
  }

  count(query: string): number {
    if (!query.trim()) return this.total
    return Number(this.db.rows('SELECT COUNT(*) FROM receipts WHERE ' + visible + match, [query.trim()])[0][0])
  }

  page(query: string, offset: number, limit: number): BackupRow[] {
    const args: SqlArg[] = []
    if (query.trim()) args.push(query.trim())
    args.push(Math.max(1, Math.min(100, limit)), Math.max(0, offset))
    return this.db.rows('SELECT ' + columns + ' FROM receipts WHERE ' + visible + (query.trim() ? match : '') +
      ' ORDER BY checked DESC,rowid DESC LIMIT ? OFFSET ?', args).map(receipt)
  }

  candidates(names: string[]): PhotoRow[] {
    if (!names.length) return []
    const rows = this.db.rows('SELECT id,name,folder,stamp,bytes,kind,cache FROM personal WHERE name IN (' +
      placeholders(names.length) + ')', names)
    return rows.map((r: string[]): PhotoRow => {
      return {id: Number(r[0]), filename: r[1], folder_id: Number(r[2]), time: Number(r[3]),
        filesize: Number(r[4]), type: r[5], additional: {thumbnail: {cache_key: r[6]}}}
    })
  }

  // Only retain fields needed to locate candidates. Stale or incomplete
  // cached results never authorize a skip or decide a file is missing.
  cache(page: PhotoRow[], token: number): void {
    for (let i = 0; i < page.length; i += 80) {
      const args: SqlArg[] = []
      for (const r of page.slice(i, i + 80)) {
        if (!r.folder_id || !r.filesize || !Number.isFinite(r.time)) continue
        const cache = r.additional?.thumbnail?.cache_key ?? ''
        args.push(r.id, r.filename, r.folder_id, r.time, r.filesize, r.type ?? '',
          typeof cache === 'string' && cache.length <= 256 ? cache : '', token)
      }
      if (args.length) this.db.run('INSERT OR REPLACE INTO personal (id,name,folder,stamp,bytes,kind,cache,seen) VALUES ' +
        '(?,?,?,?,?,?,?,?),'.repeat(args.length / 8).slice(0, -1), args)
    }
  }

  finish(ranges: TimeWindow[], token: number): void {
    if (!ranges.length) this.db.run('DELETE FROM personal WHERE seen<>?', [token])
    for (const range of ranges) {
      this.db.run('DELETE FROM personal WHERE stamp BETWEEN ? AND ? AND seen<>?',
        [range.start_time, range.end_time, token])
    }
  }

  close(): Promise<void> { return this.db.close() }
}
