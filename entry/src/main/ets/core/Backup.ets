import { common, bundleManager } from '@kit.AbilityKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { connection } from '@kit.NetworkKit'
import { Phone } from './Phone'
import { Library, saveFile, discard } from './Media'
import type { AssetAlbum, AssetFile, AssetRef } from './Asset'
import { uploadOriginal } from './NasBackup'
import type { BackupPort } from './Queue'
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
  discard(root + '/mobile-backup.json')
  discard(root + '/mobile-backup.json.tmp')
}

class Handset implements BackupPort {
  private phone: Phone
  private library: Library
  private file: string
  constructor(ctx: common.UIAbilityContext, library: Library) {
    this.phone = new Phone(ctx)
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
  close(): void { this.phone.close() }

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
    verified?: (path: string) => void): Promise<boolean> {
    try {
      const result = await uploadOriginal(this.library, f.path, f.name, f.size, stamp * 1000, progress, f.hash, pair)
      if (!result.verified) throw new Error('远端文件尚未通过校验，请重试')
      if (verified) verified(result.remote)
      return result.skipped
    } catch (err) {
      recordDiag('Backup', 'send', errCode(err as BusinessError))
      throw err as Error
    }
  }
}

// No Phone instance, picker, Wi-Fi check, file I/O or network calls in the practice flow.
class Practice implements BackupPort {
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
  async send(f: AssetFile, stamp: number, pair: string, progress: (sent: number) => void): Promise<boolean> {
    for (let i = 1; i <= 3; i++) {
      await new Promise<void>((resolve: () => void) => { setTimeout(resolve, 260) })
      progress(i)
    }
    return f.hash === 'three'
  }
}

export function backupFor(ctx: common.UIAbilityContext, library: Library, owner: string,
  report: (v: TransferView) => void): BackupQueue {
  if (library.demo) return new BackupQueue(new Practice(), new BackupConfig(), report)
  const port = new Handset(ctx, library)
  return new BackupQueue(port, port.start(owner), report)
}
