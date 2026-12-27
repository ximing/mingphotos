import { common, bundleManager } from '@kit.AbilityKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'
import { fileIo as fs } from '@kit.CoreFileKit'
import { connection } from '@kit.NetworkKit'
import { Phone } from './Phone'
import { Library, saveFile, discard } from './Media'
import type { AssetAlbum, AssetFile, AssetRef } from './Asset'
import { PersonalPhotos } from './Personal'
import { SpaceIndex } from './Sync'
import type { VerifiedCopy } from './Sync'
import { compareExport, compareReceipt, previousBackup, uploadOriginal } from './NasBackup'
import type { BackupPort, BackupHistory, BackupRow, Reconciler } from './Queue'
import { BackupConfig, BackupQueue, forOwner, TransferView } from './Queue'
import { recordDiag } from './Diag'

function errCode(err: BusinessError): string {
  const code = err?.code
  return code !== undefined && code !== null ? 'code=' + String(code) : 'err'
}

// The standard signed build uses the system picker only. Album indexing is
// offered solely when this app has a matching ACL and permission declaration.
export function albumCapable(): boolean {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_REQUESTED_PERMISSION)
    for (const permission of info.reqPermissionDetails) {
      if (permission.name === 'ohos.permission.READ_IMAGEVIDEO') return true
    }
  } catch (err) {
    recordDiag('Backup', 'albumCapable', errCode(err as BusinessError))
  }
  return false
}

export function forgetBackup(root: string): void {
  discard(root + '/mobile-history.jsonl')
  discard(root + '/mobile-history.jsonl.tmp')
  discard(root + '/mobile-backup.json')
  discard(root + '/mobile-backup.json.tmp')
}

// One record per verified asset, independent of the last hand-picked batch
// and album checkpoint. Append instead of rewriting the entire library on every photo.
class FileHistory implements BackupHistory {
  private file: string
  private header: string
  private initialized: boolean = false

  constructor(root: string, owner: string) {
    this.file = root + '/mobile-history.jsonl'
    this.header = JSON.stringify(owner)
  }

  read(): BackupRow[] {
    let lines: string[]
    try {
      if (!fs.accessSync(this.file)) return []
      lines = fs.readTextSync(this.file).split('\n')
    } catch (err) {
      recordDiag('Backup', 'history.read', errCode(err as BusinessError))
      throw new Error('无法读取备份记录')
    }
    if (lines[0] !== this.header) {
      discard(this.file)
      return []
    }
    this.initialized = true
    const rows: BackupRow[] = []
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue
      try { rows.push(JSON.parse(lines[i]) as BackupRow) }
      catch (_) { recordDiag('Backup', 'history', 'incomplete entry') }
    }
    return rows
  }

  append(row: BackupRow): void {
    try {
      if (!this.initialized) {
        if (fs.accessSync(this.file)) throw new Error('旧记录无法读取')
        const tmp = this.file + '.tmp'
        saveFile(tmp, this.header)
        if (fs.readTextSync(tmp) !== this.header) throw new Error('写入失败')
        fs.renameSync(tmp, this.file)
        this.initialized = true
      }
      // A leading newline isolates any incomplete write left by an interrupted session.
      const data = new util.TextEncoder().encodeInto('\n' + JSON.stringify(row))
      const file = fs.openSync(this.file, fs.OpenMode.WRITE_ONLY | fs.OpenMode.APPEND)
      try {
        if (fs.writeSync(file.fd, data.buffer as ArrayBuffer) !== data.byteLength) throw new Error('写入未完成')
        fs.fsyncSync(file.fd)
      } finally { fs.closeSync(file) }
    } catch (err) {
      discard(this.file + '.tmp')
      recordDiag('Backup', 'history.append', errCode(err as BusinessError))
      throw new Error('无法写入备份记录')
    }
  }
}

class PersonalSync implements Reconciler {
  private index: SpaceIndex
  private library: Library

  constructor(library: Library, phone: Phone) {
    if (!library.api || !library.wire) throw new Error('请先连接群晖')
    const source = new PersonalPhotos(library.api, library.wire)
    this.library = library
    this.index = new SpaceIndex(source)
    library.local.read = (item: AssetRef) => phone.current(item)
    library.local.folder = (id: number) => source.folder(id)
    library.local.verify = (path: string, size: number, sum: string) => compareReceipt(library, path, size, sum)
  }

  scan(items: AssetRef[], proceed: (count: number) => boolean): Promise<boolean> {
    return this.index.scan(items, proceed)
  }

  async find(item: AssetRef, files: AssetFile[], preview: boolean = false): Promise<VerifiedCopy | undefined> {
    const copy = await this.index.find(item, files, (file: AssetFile, path: string) =>
      compareExport(this.library, file, path))
    if (copy || !preview) return copy
    return previousBackup(this.library, item.stamp, files)
  }

  remember(item: AssetRef, copy: VerifiedCopy): void {
    this.library.local.remember(item, copy)
  }

  forget(item: AssetRef, path: string): void {
    this.library.local.forget(item, path)
  }
}

class Handset implements BackupPort {
  sync: Reconciler
  history: BackupHistory
  private phone: Phone
  private library: Library
  private file: string
  constructor(ctx: common.UIAbilityContext, library: Library, owner: string) {
    this.history = new FileHistory(ctx.filesDir, owner)
    this.phone = new Phone(ctx)
    this.sync = new PersonalSync(library, this.phone)
    this.library = library
    this.file = ctx.filesDir + '/mobile-backup.json'
  }

  start(owner: string): BackupConfig {
    let previous = new BackupConfig()
    try {
      const saved = JSON.parse(fs.readTextSync(this.file)) as BackupConfig
      if (saved && saved.owner === owner) previous = saved
      else discard(this.file)
    } catch (err) {
      recordDiag('Backup', 'start.read', errCode(err as BusinessError))
    }
    const cfg = forOwner(previous, owner)
    if (!albumCapable()) cfg.automatic = false
    return cfg
  }

  async pick(moving: boolean): Promise<AssetRef[]> { return this.phone.pick(moving) }

  async albums(): Promise<AssetAlbum[]> {
    if (!albumCapable()) throw new Error('此版本仅支持系统选择器')
    if (!await this.phone.authorize()) throw new Error('未获图库授权。仍可用上方的手动选择，仅访问选中的照片。')
    return this.phone.albums()
  }

  async scan(uri: string, offset: number, limit: number): Promise<AssetRef[]> {
    if (!uri || !await this.phone.authorized()) throw new Error('相册权限已失效，请取消任务并重新选择相册')
    return this.phone.scan(uri, offset, limit)
  }

  async prepare(ref: AssetRef): Promise<AssetFile[]> { return this.phone.prepare(ref) }
  release(files: AssetFile[]): void { this.phone.release(files) }
  close(): void { this.library.local.clear(); this.phone.close() }

  wireless(): boolean {
    try {
      const net = connection.getDefaultNetSync()
      return connection.getNetCapabilitiesSync(net).bearerTypes.includes(connection.NetBearType.BEARER_WIFI)
    } catch (err) {
      recordDiag('Backup', 'wireless', errCode(err as BusinessError))
      return false
    }
  }

  store(cfg: BackupConfig): void {
    const tmp = this.file + '.tmp'
    const payload = JSON.stringify(cfg)
    try {
      saveFile(tmp, payload)
      if (fs.readTextSync(tmp) !== payload) throw new Error('备份进度写入不完整')
      fs.renameSync(tmp, this.file)
    } catch (err) {
      recordDiag('Backup', 'store', errCode(err as BusinessError))
      throw err as Error
    }
  }

  async send(f: AssetFile, stamp: number, pair: string, progress: (sent: number) => void,
    verified?: (path: string, checksum?: string) => void): Promise<boolean> {
    try {
      let checksum = ''
      const result = await uploadOriginal(this.library, f.path, f.name, f.size, stamp * 1000, progress, f.hash, pair,
        (value: string) => { checksum = value })
      if (!result.verified) throw new Error('远端文件尚未通过校验，请重试')
      if (verified) verified(result.remote, checksum)
      return result.skipped
    } catch (err) {
      recordDiag('Backup', 'send', errCode(err as BusinessError))
      throw err as Error
    }
  }
}

// No Phone instance, picker, Wi-Fi check, file I/O or network calls in the practice flow.
class PracticeSync implements Reconciler {
  async scan(items: AssetRef[], proceed: (count: number) => boolean): Promise<boolean> {
    return proceed(items.length)
  }
  async find(item: AssetRef, files: AssetFile[], preview: boolean = false): Promise<VerifiedCopy | undefined> {
    if (item.key !== 'three') return undefined
    return {targets: ['/home/Photos/演示相册/' + item.name], checksum: '0'.repeat(32), version: ''}
  }
  remember(item: AssetRef, copy: VerifiedCopy): void {}
  forget(item: AssetRef, path: string): void {}
}

class Practice implements BackupPort {
  sync: Reconciler = new PracticeSync()
  async pick(moving: boolean): Promise<AssetRef[]> {
    const samples: AssetRef[] = [
      {uri: '', key: 'one', name: '青川.jpg', stamp: 1, isMoving: false, video: false},
      {uri: '', key: 'two', name: '潮汐.jpg', stamp: 2, isMoving: true, video: false},
      {uri: '', key: 'three', name: '晨雾.jpg', stamp: 3, isMoving: false, video: false}
    ]
    return moving ? samples.slice(1, 2) : samples
  }
  async albums(): Promise<AssetAlbum[]> { return [{uri: 'local', name: '演示相册', count: 3}] }
  async scan(uri: string, offset: number, limit: number): Promise<AssetRef[]> {
    return (await this.pick(false)).slice(offset, offset + limit)
  }
  async prepare(ref: AssetRef): Promise<AssetFile[]> {
    const files: AssetFile[] = [{path: '', name: ref.name, size: 3, hash: ref.key}]
    if (ref.isMoving) files.push({path: '', name: '潮汐.mp4', size: 3, hash: 'video'})
    return files
  }
  release(files: AssetFile[]): void {}
  close(): void {}
  wireless(): boolean { return true }
  store(cfg: BackupConfig): void {}
  async send(f: AssetFile, stamp: number, pair: string, progress: (sent: number) => void,
    verified?: (path: string) => void): Promise<boolean> {
    for (let i = 1; i <= 3; i++) {
      await new Promise<void>((resolve: () => void) => { setTimeout(resolve, 260) })
      progress(i)
    }
    if (verified) verified('/home/Photos/MobileBackup/映日/2026/01/' + f.name)
    return f.hash === 'three'
  }
}

export function backupFor(ctx: common.UIAbilityContext, library: Library, owner: string,
  report: (v: TransferView) => void): BackupQueue {
  if (library.demo) return new BackupQueue(new Practice(), new BackupConfig(), report)
  const port = new Handset(ctx, library, owner)
  return new BackupQueue(port, port.start(owner), report)
}
