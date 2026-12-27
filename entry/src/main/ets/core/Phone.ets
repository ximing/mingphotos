import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit'
import { dataSharePredicates } from '@kit.ArkData'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { fileIo as fs, fileUri, hash, statfs } from '@kit.CoreFileKit'
import { photoAccessHelper as ph } from '@kit.MediaLibraryKit'
import { util } from '@kit.ArkTS'
import { companionName, fileExtension, photoStamp } from './Asset'
import type { AssetAlbum, AssetFile, AssetRef } from './Asset'
import { recordDiag } from './Diag'

const READ: Permissions = 'ohos.permission.READ_IMAGEVIDEO'
const CAMERA: string = 'camera:/DCIM/Camera'
const ALL_LIBRARY: string = 'library:/all'
const COLUMNS: string[] = [ph.PhotoKeys.PHOTO_SUBTYPE, ph.PhotoKeys.SIZE, ph.PhotoKeys.DATE_TAKEN, ph.PhotoKeys.DATE_ADDED, ph.PhotoKeys.DATE_MODIFIED]
const ACTIVE = new Set<string>()
let serial: number = 0

function errCode(err: BusinessError): string {
  const code = err?.code
  return code !== undefined && code !== null ? 'code=' + String(code) : 'err'
}

function removeTemp(path: string): void {
  try { fs.unlinkSync(path) } catch (_) {}
}

// Keep a revision fingerprint in the backup index, never the temporary picker grant.
function fingerprint(text: string): string {
  const digest = hash.createHash('sha256')
  digest.update(new util.TextEncoder().encodeInto(text).buffer as ArrayBuffer)
  return digest.digest().toLowerCase()
}

function numeric(asset: ph.PhotoAsset, field: ph.PhotoKeys): number {
  try {
    const value = asset.get(field)
    if (typeof value === 'number' && Number.isFinite(value)) return value
  } catch (_) {}
  return -1
}

function cameraColumn(): ph.PhotoKeys {
  if (deviceInfo.sdkApiVersion >= 22) return ph.PhotoKeys.OWNER_ALBUM_ID
  throw new Error('此设备当前无法读取相机相册，请手动选择')
}

function describe(asset: ph.PhotoAsset, badge: number = -1): AssetRef {
  const video = asset.photoType === ph.PhotoType.VIDEO
  const subtype = numeric(asset, ph.PhotoKeys.PHOTO_SUBTYPE)
  if (!video && subtype < 0 && badge < 0) throw new Error('无法确认动态照片类型，请专选动态照片或授权读取相册')
  if (badge === 2) throw new Error('选中的动态照片已关闭动态效果，请在选择器中开启后再备份')
  const moving = !video && (subtype === ph.PhotoSubtype.MOVING_PHOTO || badge === 1)
  const added = numeric(asset, ph.PhotoKeys.DATE_ADDED)
  const modified = numeric(asset, ph.PhotoKeys.DATE_MODIFIED)
  const stamp = photoStamp(numeric(asset, ph.PhotoKeys.DATE_TAKEN), added, modified)
  const size = Math.max(0, numeric(asset, ph.PhotoKeys.SIZE))
  const key = fingerprint(JSON.stringify([asset.uri, asset.displayName, stamp, modified, size, video, moving]))
  return {uri: asset.uri, key: key, name: asset.displayName, stamp: stamp, video: video, isMoving: moving,
    size: size, added: added > 0 ? photoStamp(added, 0, 0) : 0}
}

async function staged(path: string, name: string): Promise<AssetFile> {
  const size = (await fs.stat(path)).size
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('导出的文件为空')
  const digest = (await hash.hash(path, 'sha256')).toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('导出文件校验失败')
  return {path: path, name: name, size: size, hash: digest}
}

/** A single foreground source per backup queue. It never changes the media library. */
export class Phone {
  private ctx: common.UIAbilityContext
  private dir: string
  private helper?: ph.PhotoAccessHelper
  private cachedAlbums = new Map<string, ph.Album>()
  private busy: boolean = false
  private closed: boolean = false
  private cancelMoving?: () => void
  private held = new Set<string>()

  constructor(ctx: common.UIAbilityContext) {
    this.ctx = ctx
    this.dir = ctx.cacheDir + '/backup-stage'
    // Clean interrupted exports on next launch, without touching any live queue.
    try {
      if (fs.accessSync(this.dir)) {
        for (const name of fs.listFileSync(this.dir)) {
          if (!/^export-\d+-\d+\.[a-z0-9]{1,10}(\.multipart)?$/.test(name)) continue
          const path = this.dir + '/' + name
          if (!ACTIVE.has(path.replace(/\.multipart$/, ''))) removeTemp(path)
        }
      }
    } catch (_) {}
  }

  private check(): void {
    if (this.closed) throw new Error('已关闭本机相册')
  }

  private gallery(): ph.PhotoAccessHelper {
    this.check()
    if (!this.helper) this.helper = ph.getPhotoAccessHelper(this.ctx)
    return this.helper
  }

  async authorized(): Promise<boolean> {
    if (this.closed) return false
    try {
      const token = this.ctx.applicationInfo.accessTokenId
      const status = await abilityAccessCtrl.createAtManager().checkAccessToken(token, READ)
      return !this.closed && status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED
    } catch (err) {
      recordDiag('Phone', 'authorized', errCode(err as BusinessError))
      return false
    }
  }

  // Call only in direct response to the explicit request to enable album scanning.
  async authorize(): Promise<boolean> {
    if (await this.authorized()) return true
    this.check()
    try {
      await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(this.ctx, [READ])
      return await this.authorized()
    } catch (err) {
      recordDiag('Phone', 'authorize', errCode(err as BusinessError))
      return false
    }
  }

  private async one(uri: string): Promise<ph.PhotoAsset> {
    if (!uri.startsWith('file://media/')) throw new Error('请从系统图库重新选择')
    const query = new dataSharePredicates.DataSharePredicates()
    query.equalTo(ph.PhotoKeys.URI, uri)
    const opts: ph.FetchOptions = {fetchColumns: COLUMNS.slice(), predicates: query}
    try {
      const result = await this.gallery().getAssets(opts)
      try {
        if (result.getCount() === 1) {
          const asset = await result.getFirstObject()
          if (asset && asset.uri === uri) return asset
        }
      } finally { result.close() }
    } catch (err) {
      recordDiag('Phone', 'one', errCode(err as BusinessError))
    }
    throw new Error('照片已移除或临时授权已失效，请重新选择')
  }

  async current(ref: AssetRef): Promise<string> {
    this.check()
    const asset = await this.one(ref.uri)
    const now = describe(asset, ref.isMoving ? 1 : 0)
    this.check()
    return now.key === ref.key && now.name === ref.name && now.isMoving === ref.isMoving &&
      now.stamp === ref.stamp && now.size === ref.size && !now.video ? now.uri : ''
  }

  async pick(movingOnly: boolean = false): Promise<AssetRef[]> {
    this.check()
    const options = new ph.PhotoSelectOptions()
    options.MIMEType = movingOnly ? ph.PhotoViewMIMETypes.MOVING_PHOTO_IMAGE_TYPE : ph.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE
    options.maxSelectNumber = 50
    options.isEditSupported = false
    if (deviceInfo.sdkApiVersion >= 22) options.isMovingPhotoBadgeShown = true
    const selected = await new ph.PhotoViewPicker().select(options)
    const refs: AssetRef[] = []
    const seen = new Set<string>()
    let badges: number[] = []
    if (deviceInfo.sdkApiVersion >= 22) badges = selected.movingPhotoBadgeStates ?? []
    for (let i = 0; i < selected.photoUris.length; i++) {
      const uri = selected.photoUris[i]
      if (seen.has(uri)) continue
      seen.add(uri)
      const asset = await this.one(uri)
      const badge = badges[i] ?? (movingOnly ? 1 : -1)
      refs.push(describe(asset, badge))
    }
    this.check()
    return refs
  }

  private async queryAlbums(type: ph.AlbumType, sub: ph.AlbumSubtype): Promise<ph.Album[]> {
    const result = await this.gallery().getAlbums(type, sub)
    try { return result.getCount() > 0 ? await result.getAllObjects() : [] }
    finally { result.close() }
  }

  private async cameraId(): Promise<number> {
    if (deviceInfo.sdkApiVersion >= 22) {
      const id = await this.gallery().getAlbumIdByLpath('/DCIM/Camera')
      if (Number.isSafeInteger(id) && id > 0) return id
    }
    throw new Error('此设备当前无法读取相机相册，请手动选择')
  }

  async albums(): Promise<AssetAlbum[]> {
    if (!(await this.authorized())) throw new Error('没有相册读取权限，可改用手动选择')
    const output: AssetAlbum[] = []
    const seen = new Set<string>()
    this.cachedAlbums.clear()
    if (deviceInfo.sdkApiVersion >= 22) {
      try {
        const camera = await this.cameraId()
        const where = new dataSharePredicates.DataSharePredicates()
        where.equalTo(cameraColumn(), camera)
        const result = await this.gallery().getAssets({fetchColumns: [cameraColumn()], predicates: where})
        try {
          const count = result.getCount()
          if (count === 0 || numeric(await result.getFirstObject(), cameraColumn()) === camera) {
            output.push({uri: CAMERA, name: '相机', count: count})
            seen.add(CAMERA)
          }
        } finally { result.close() }
      } catch (err) {
        recordDiag('Phone', 'albums.camera', errCode(err as BusinessError))
      }
    }
    try {
      const all = await this.gallery().getAssets({fetchColumns: [], predicates: new dataSharePredicates.DataSharePredicates()})
      try {
        output.push({uri: ALL_LIBRARY, name: '全部照片与视频', count: all.getCount()})
        seen.add(ALL_LIBRARY)
      } finally { all.close() }
    } catch (err) {
      recordDiag('Phone', 'albums.all', errCode(err as BusinessError))
    }
    const systemSubs: ph.AlbumSubtype[] = [ph.AlbumSubtype.IMAGE, ph.AlbumSubtype.VIDEO]
    for (const sub of systemSubs) {
      if (sub === undefined) continue
      const label = sub === ph.AlbumSubtype.IMAGE ? '全部图片' : '全部视频'
      try {
        for (const album of await this.queryAlbums(ph.AlbumType.SYSTEM, sub)) {
          if (!album.albumUri || seen.has(album.albumUri)) continue
          seen.add(album.albumUri)
          this.cachedAlbums.set(album.albumUri, album)
          output.push({uri: album.albumUri, name: label, count: album.count})
        }
      } catch (err) {
        recordDiag('Phone', 'albums.system', errCode(err as BusinessError))
      }
    }
    for (const favorite of [false, true]) {
      try {
        const type = favorite ? ph.AlbumType.SYSTEM : ph.AlbumType.USER
        const sub = favorite ? ph.AlbumSubtype.FAVORITE : ph.AlbumSubtype.USER_GENERIC
        for (const album of await this.queryAlbums(type, sub)) {
          if (!album.albumUri || seen.has(album.albumUri)) continue
          seen.add(album.albumUri)
          this.cachedAlbums.set(album.albumUri, album)
          output.push({uri: album.albumUri, name: favorite ? '我的收藏' : album.albumName, count: album.count})
        }
      } catch (err) {
        recordDiag('Phone', favorite ? 'albums.favorite' : 'albums.user', errCode(err as BusinessError))
      }
    }
    this.check()
    return output
  }

  private async resolve(uri: string): Promise<ph.Album> {
    const cached = this.cachedAlbums.get(uri)
    if (cached) return cached
    try {
      const album = (await this.queryAlbums(ph.AlbumType.USER, ph.AlbumSubtype.USER_GENERIC))
        .find((a: ph.Album) => a.albumUri === uri)
      if (album) {
        this.cachedAlbums.set(uri, album)
        return album
      }
    } catch (err) {
      recordDiag('Phone', 'resolve.user', errCode(err as BusinessError))
    }
    const systemSubs: ph.AlbumSubtype[] = [ph.AlbumSubtype.IMAGE, ph.AlbumSubtype.VIDEO, ph.AlbumSubtype.FAVORITE]
    for (const sub of systemSubs) {
      if (sub === undefined) continue
      try {
        const album = (await this.queryAlbums(ph.AlbumType.SYSTEM, sub))
          .find((a: ph.Album) => a.albumUri === uri)
        if (album) {
          this.cachedAlbums.set(uri, album)
          return album
        }
      } catch (err) {
        recordDiag('Phone', 'resolve.system', errCode(err as BusinessError))
      }
    }
    throw new Error('选定的相册不可用，请重新选择')
  }

  /** Empty URI or ALL_LIBRARY is reserved for an explicitly selected whole library. Never broaden a failed query. */
  async scan(albumUri: string, offset: number = 0, limit: number = 60): Promise<AssetRef[]> {
    if (!(await this.authorized())) throw new Error('请先授权读取相册，或使用手动选择')
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('扫描范围无效')
    }
    const where = new dataSharePredicates.DataSharePredicates()
    const columns = COLUMNS.slice()
    columns.push(ph.PhotoKeys.PHOTO_SUBTYPE)
    let camera = 0
    let chosen: ph.Album | undefined
    if (albumUri === CAMERA) {
      camera = await this.cameraId()
      columns.push(cameraColumn())
      where.equalTo(cameraColumn(), camera)
    } else if (albumUri !== '' && albumUri !== ALL_LIBRARY) {
      chosen = await this.resolve(albumUri)
    }
    where.orderByDesc(ph.PhotoKeys.DATE_ADDED).orderByDesc(ph.PhotoKeys.DISPLAY_NAME).limit(limit, offset)
    const opts: ph.FetchOptions = {fetchColumns: columns, predicates: where}
    this.check()
    const result = chosen ? await chosen.getAssets(opts) : await this.gallery().getAssets(opts)
    try {
      const count = result.getCount()
      if (count < 0 || count > limit) throw new Error('图库暂不支持分页，请手动选择')
      const assets: ph.PhotoAsset[] = count ? await result.getAllObjects() : []
      if (assets.length !== count) throw new Error('相册已变化，请重新扫描')
      this.check()
      return assets.map((a: ph.PhotoAsset) => {
        if (camera && numeric(a, cameraColumn()) !== camera) throw new Error('相机相册筛选异常，已取消')
        return describe(a)
      })
    } finally { result.close() }
  }

  private async moving(asset: ph.PhotoAsset): Promise<ph.MovingPhoto> {
    this.check()
    return new Promise<ph.MovingPhoto>((resolve, reject) => {
      let done = false
      let id = ''
      const cancel = (): void => {
        if (id) ph.MediaAssetManager.cancelRequest(this.ctx, id).catch(() => {})
      }
      const finish = (data?: ph.MovingPhoto): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.cancelMoving = undefined
        if (data) resolve(data)
        else {
          cancel()
          reject(new Error('未能取得动态片段'))
        }
      }
      const timer = setTimeout(() => finish(), 120000)
      this.cancelMoving = () => finish()
      const handler: ph.MediaAssetDataHandler<ph.MovingPhoto> = {onDataPrepared: (data: ph.MovingPhoto) => finish(data)}
      const options: ph.RequestOptions = {
        deliveryMode: ph.DeliveryMode.HIGH_QUALITY_MODE,
        compatibleMode: ph.CompatibleMode.ORIGINAL_FORMAT_MODE
      }
      try {
        ph.MediaAssetManager.requestMovingPhoto(this.ctx, asset, options, handler).then((request: string) => {
          id = request
          if (done && this.closed) cancel()
        }).catch(() => finish())
      } catch (_) { finish() }
    })
  }

  private forget(path: string): void {
    if (!this.held.has(path)) return
    removeTemp(path)
    this.held.delete(path)
    ACTIVE.delete(path)
  }

  private async checkSpace(size: number): Promise<void> {
    const extraCopy = deviceInfo.sdkApiVersion < 21 ? 2 : 1
    const required = size * extraCopy + 64 * 1024 * 1024
    if (await statfs.getFreeSize(this.dir) < required) throw new Error('临时空间不足，请先腾出本机空间')
  }

  private async copy(uri: string, path: string): Promise<void> {
    const source = await fs.open(uri, fs.OpenMode.READ_ONLY)
    try {
      const size = (await fs.stat(source.fd)).size
      if (size <= 0) throw new Error('文件为空')
      await this.checkSpace(size)
      this.check()
      await fs.copyFile(source.fd, path)
      if ((await fs.stat(path)).size !== size) throw new Error('文件未完整导出')
    } finally { await fs.close(source) }
  }

  /** Process one selection at a time. Both moving-photo files must be ready before either can upload. */
  async prepare(ref: AssetRef): Promise<AssetFile[]> {
    this.check()
    if (this.busy || this.held.size) throw new Error('上一个文件尚未释放')
    this.busy = true
    const files: AssetFile[] = []
    const paths: string[] = []
    try {
      const asset = await this.one(ref.uri)
      const current = describe(asset, ref.isMoving ? 1 : 0)
      if (current.key !== ref.key || current.name !== ref.name || current.isMoving !== ref.isMoving ||
        current.video !== ref.video || current.stamp !== ref.stamp) throw new Error('照片已变化，请重新选择或扫描')
      const base = this.dir + '/export-' + Date.now() + '-' + (++serial)
      const primary = base + '.' + fileExtension(current.name)
      const clip = base + '.mp4'
      const videoName = current.isMoving ? companionName(current.name) : ''
      if (!fs.accessSync(this.dir)) fs.mkdirSync(this.dir)
      await this.checkSpace(current.size ?? 0)
      this.check()
      paths.push(primary)
      if (current.isMoving) paths.push(clip)
      for (const path of paths) {
        this.held.add(path)
        ACTIVE.add(path)
      }
      try {
        if (current.isMoving) {
          const motion = await this.moving(asset)
          this.check()
          await motion.requestContent(fileUri.getUriFromPath(primary), fileUri.getUriFromPath(clip))
        } else {
          await this.copy(asset.uri, primary)
        }
        this.check()
        files.push(await staged(primary, current.name))
        if (current.isMoving) files.push(await staged(clip, videoName))
      } catch (err) {
        recordDiag('Phone', current.isMoving ? 'prepare.moving' : 'prepare.copy', errCode(err as BusinessError))
        throw new Error(current.isMoving ? '动态照片导出失败，未同时取得照片与短片，请在图库下载原片后再试' :
          '原片导出或校验失败，请检查空间、授权及原片是否已下载')
      }
      this.check()
      return files
    } catch (err) {
      for (const path of paths) this.forget(path)
      throw new Error((err as Error).message || '无法准备本机文件')
    } finally { this.busy = false }
  }

  release(files: AssetFile[]): void {
    for (const file of files) this.forget(file.path)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.cachedAlbums.clear()
    this.cancelMoving?.()
    if (!this.busy) for (const path of Array.from(this.held)) this.forget(path)
    if (this.helper) this.helper.release().catch(() => {})
  }
}
