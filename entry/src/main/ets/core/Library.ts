// Shared by ArkUI and the Node contract tests. Times are the wall clock fields
// exposed by Photos, stored on its UTC-shaped timeline (not the phone offset).
export interface PhotoRow {
  id: number
  filename: string
  time: number
  type: string
  owner_user_id?: number
  indexed_time?: number
  folder_id?: number
  filesize?: number
  additional?: PhotoDetails
}
interface AlbumOwner { name?: string }
interface SharingInfo {
  owner?: AlbumOwner
  passphrase?: string
  privacy_type?: string
  permission?: Object[]
  is_expired?: boolean
}
interface PhotoDetails {
  sharing_info?: SharingInfo
  thumbnail?: Thumbnail
  resolution?: Resolution
  video_meta?: VideoInfo
  exif?: PhotoExif
  address?: PhotoAddress
  tag?: PhotoNamedItem[]
  person?: PhotoNamedItem[]
}
interface PhotoExif {
  gps?: PhotoGps
}
interface PhotoGps {
  latitude?: number
  longitude?: number
}
interface PhotoAddress {
  country?: string
  state?: string
  city?: string
  county?: string
  village?: string
  landmark?: string
  route?: string
}
interface PhotoNamedItem {
  name?: string
}
export interface ItemMetadata {
  lat?: number
  lng?: number
  placeName: string
  people: string[]
  tags: string[]
}
interface Thumbnail {
  unit_id?: number
  cache_key?: string
  sm?: string
  m?: string
  xl?: string
}
interface Resolution { width: number; height: number }
interface VideoInfo { duration?: number; duration_ms?: number }

// Albums are account-wide. Unlike a timeline, one album can include items
// from both spaces. Never infer the item namespace from the active timeline.
interface AlbumRow {
  id: number
  shared?: boolean
  passphrase?: string
  sharing_info?: SharingInfo
  name?: string
  item_count?: number
  additional?: PhotoDetails
}

// Only Photos holds the invitation. UI models, widget data and cache keys
// carry at most the album ID, never the access string.
class Invitation {
  listOffset: number = 0
  phrase: string = ''
  count: number = -1
  version: string = ''
}

function invitationCode(row: AlbumRow): string {
  const value = row.passphrase || row.sharing_info?.passphrase || row.additional?.sharing_info?.passphrase
  if (!value) return ''
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.~-]{1,256}$/.test(value)) {
    throw new Error('共享信息异常，请刷新相册后重试')
  }
  return value
}

function sharingState(row: AlbumRow, info?: SharingInfo): boolean | undefined {
  if (typeof row.shared === 'boolean') return row.shared
  // A private link may still have invited members. Neither a passphrase nor
  // a link alone establishes that the owner has enabled sharing.
  if (info?.privacy_type === 'public-view' || info?.privacy_type === 'public-download' ||
    (Array.isArray(info?.permission) && info.permission.length > 0)) return true
  return undefined
}

export class PhotoAlbum {
  received: boolean = false
  shared?: boolean
  sharedBy: string = ''
  expired: boolean = false
  id: number = 0
  name: string = ''
  count: number = -1
  cover?: Frame

  sharingLabel(): string {
    if (this.expired) return '共享已过期'
    if (this.received) return this.sharedBy ? '来自 ' + this.sharedBy : '共享给我'
    if (this.shared === undefined) return '共享状态未知'
    return this.shared ? '已共享' : '未共享'
  }

  subtitle(): string {
    return (this.count >= 0 ? this.count + ' 项 · ' : '') + this.sharingLabel()
  }
}

export class AlbumPage {
  albums: PhotoAlbum[] = []
  count: number = 0
  more: boolean = false
}

export class Frame {
  albumOffset: number = 0
  itemOffset: number = 0
  sharedAlbum: number = 0
  directItem: boolean = false
  id: number = 0
  name: string = ''
  stamp: number = 0
  addedAt: number = 0
  kind: string = 'photo'
  team: boolean = false
  folder: number = 0
  size: number = 0
  width: number = 0
  height: number = 0
  seconds: number = 0
  unitId: number = 0
  portrait: boolean = false
  cache: string = ''
  sample: number = 0
  key(): string {
    return (this.sample ? 'd' : this.team ? 's' : 'p') + (this.portrait ? 'f' : '') + this.id
  }
  // A received item may have the same numeric ID as a personal photo.
  selectionKey(): string {
    return (this.sharedAlbum ? 'a' + this.sharedAlbum + '_' : '') + this.key()
  }
  video(): boolean { return this.kind === 'video' }
}

export function frameFrom(row: PhotoRow, team: boolean): Frame {
  const f = new Frame()
  f.id = row.id
  f.directItem = typeof row.filename === 'string' && row.filename.length > 0 &&
    (row.type === 'photo' || row.type === 'live')
  f.name = row.filename || ('照片 ' + row.id)
  f.stamp = Number(row.time) || 0
  f.team = team
  f.folder = row.folder_id ?? 0
  f.size = row.filesize ?? 0
  f.kind = row.type === 'live' ? 'live' : (row.type === 'video' ||
    /\.(mov|mp4|m4v|mkv|avi|m2ts|webm|3gp)$/i.test(f.name)) ? 'video' : 'photo'
  const a = row.additional
  f.height = a?.resolution?.height ?? 0
  f.width = a?.resolution?.width ?? 0
  f.cache = a?.thumbnail?.cache_key ?? ''
  f.unitId = Number(a?.thumbnail?.unit_id) || f.id
  const meta = a?.video_meta
  // Both Browse.Item v2 and v7 return video_meta.duration in milliseconds.
  const milliseconds = Number(meta?.duration_ms ?? meta?.duration)
  f.seconds = Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds / 1000 : 0
  return f
}

// A cover, face, demo item, video or invitation is never an original that
// the viewer can delete. The space always comes from the item, not the tab.
export function canDeletePhoto(f: Frame): boolean {
  return f.directItem === true && f.sample === 0 && f.sharedAlbum === 0 && !f.portrait &&
    typeof f.team === 'boolean' && Number.isSafeInteger(f.id) && f.id > 0 &&
    (f.kind === 'photo' || f.kind === 'live') && !!f.name && (f.stamp > 0 || f.size > 0 || !!f.cache)
}

export function samePhoto(a: Frame, b: Frame): boolean {
  return canDeletePhoto(a) && canDeletePhoto(b) && a.id === b.id && a.team === b.team &&
    a.name === b.name && a.stamp === b.stamp && a.kind === b.kind &&
    (!a.folder || a.folder === b.folder) && (!a.size || a.size === b.size) &&
    (!a.cache || a.cache === b.cache)
}

export function withoutPhoto(frames: Frame[], item: Frame): Frame[] {
  const key = item.selectionKey()
  return frames.filter((f: Frame) => f.selectionKey() !== key)
}

export function two(n: number): string { return n < 10 ? '0' + n : String(n) }

export function day(stamp: number): string {
  if (stamp <= 0) return '日期未知'
  const date = new Date(stamp * 1000)
  return date.getUTCFullYear() + '年' + (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日'
}

export function clock(stamp: number): string {
  if (!stamp) return ''
  const date = new Date(stamp * 1000)
  return two(date.getUTCHours()) + ':' + two(date.getUTCMinutes())
}

export function duration(s: number): string {
  const time = Math.floor(Math.max(0, s))
  const hour = Math.floor(time / 3600)
  return (hour ? hour + ':' : '') + two(Math.floor(time / 60) % 60) + ':' + two(time % 60)
}

export function merge(old: Frame[], added: Frame[], keepOrder: boolean = false): Frame[] {
  const seen = new Set<string>()
  const unique = old.concat(added).filter((f: Frame) => {
    if (seen.has(f.key())) return false
    seen.add(f.key())
    return true
  })
  return keepOrder ? unique : unique.sort((a: Frame, b: Frame) => b.stamp - a.stamp || b.id - a.id)
}

// Width in vp follows the current window, including tablet split screen.
export function galleryColumns(width: number): number {
  if (!Number.isFinite(width) || width < 600) return 3
  return Math.min(8, Math.floor(width / 150))
}

export class Strip {
  label: string = ''
  cells: Frame[] = []
  first: number = 0
  paddingSlots: number[] = []
  key(): string { return this.label + this.cells.map((f: Frame) => f.key() + f.cache).join('-') }
}

function addedDay(ms: number): string {
  const when = new Date(ms)
  if (!ms || !Number.isFinite(when.getTime())) return '最近添加'
  return when.getFullYear() + '年' + (when.getMonth() + 1) + '月' + when.getDate() + '日添加'
}

export function strips(frames: Frame[], columns: number = 3, recent: boolean = false, monthly: boolean = false): Strip[] {
  const rows: Strip[] = []
  let date = ''
  frames.forEach((frame: Frame, index: number) => {
    const capture = day(frame.stamp)
    const label = recent ? addedDay(frame.addedAt) : monthly ? capture.replace(/\d+日$/, '') : capture
    if (label !== date || rows[rows.length - 1].cells.length >= columns) {
      const row = new Strip()
      row.first = index
      row.label = label !== date ? label : ''
      date = label
      rows.push(row)
    }
    rows[rows.length - 1].cells.push(frame)
  })
  for (const row of rows) {
    for (let i = row.cells.length; i < columns; i++) row.paddingSlots.push(i)
  }
  return rows
}

// A page can re-sort equal timestamps or insert earlier photos. Retain the
// actual item, including the received album namespace, rather than its offset.
export function frameIndex(frames: Frame[], key: string, hint: number): number {
  if (!key) return -1
  if (frames[hint]?.selectionKey() === key) return hint
  return frames.findIndex((f: Frame) => f.selectionKey() === key)
}

// Dates start new rows even when the previous row was only partially filled.
// The folder mosaic and the media strips share one List.
export function timelineRow(rows: Strip[], folderRows: number, key: string): number {
  if (!key) return -1
  const row = rows.findIndex((s: Strip) => s.cells.some((f: Frame) => f.selectionKey() === key))
  return row < 0 ? -1 : folderRows + row
}

// Never merge or hide a file based on its name. A user must tap to preview
// a unique candidate in the same space, directory, and capture interval.
export function companion(photo: Frame, frames: Frame[]): Frame | undefined {
  if (photo.kind !== 'photo' || !photo.folder || !photo.stamp) return undefined
  const stem = photo.name.replace(/\.[^.]+$/, '').toLowerCase()
  const matches = frames.filter((f: Frame) => f.video() && f.team === photo.team &&
    f.folder === photo.folder && Math.abs(f.stamp - photo.stamp) <= 3 &&
    f.name.toLowerCase() === stem + '.mp4' && f.seconds <= 8 &&
    f.size <= 48 * 1024 * 1024)
  return matches.length === 1 ? matches[0] : undefined
}

// Huawei/Android motion JPEGs may have a complete ISO BMFF file after EOI.
// Require a plausible ftyp + both moov and mdat, not just a text occurrence.
export function movieOffset(bytes: Uint8Array): number {
  const n = bytes.byteLength
  if (n < 40 || bytes[0] !== 255 || bytes[1] !== 216) return -1
  const view = new DataView(bytes.buffer, bytes.byteOffset, n)
  let ended = false
  for (let p = 2; p <= n - 32; p++) {
    if (bytes[p - 2] === 255 && bytes[p - 1] === 217) ended = true
    if (!ended || bytes[p + 4] !== 102 || view.getUint32(p + 4) !== 0x66747970) continue
    const size = view.getUint32(p)
    if (size < 16 || size > 4096 || size + p > n) continue
    let movie = false
    let data = false
    let pos = p + size
    for (let boxes = 0; boxes < 96 && pos + 8 <= n; boxes++) {
      const count = view.getUint32(pos)
      const type = view.getUint32(pos + 4)
      if (count < 8 || pos + count > n) break
      if (type === 0x6d6f6f76) movie = true
      if (type === 0x6d646174) data = true
      if (movie && data) return p
      pos += count
    }
  }
  return -1
}

export interface Selection {
  sharedAlbum?: number
  albumOffset?: number
  itemOffset?: number
  key: string
  stamp: number
  file: string
  id: number
  team: boolean
  sample: number
}

export function validSelection(item: Selection): boolean {
  if (!item || !Number.isSafeInteger(item.id) || item.id < 1 || typeof item.team !== 'boolean' ||
    !Number.isFinite(item.stamp) || typeof item.file !== 'string') return false
  const base = (item.sample ? 'd' : item.team ? 's' : 'p') + item.id
  if (!item.sharedAlbum) return item.key === base
  return !item.sample && Number.isSafeInteger(item.sharedAlbum) && item.sharedAlbum > 0 &&
    Number.isSafeInteger(item.albumOffset) && (item.albumOffset ?? -1) >= 0 &&
    Number.isSafeInteger(item.itemOffset) && (item.itemOffset ?? -1) >= 0 &&
    item.key === 'a' + item.sharedAlbum + '_' + base
}

export function daily(picks: Selection[], today: Date): Selection | undefined {
  const candidates = picks.filter((p: Selection) => {
    const date = new Date(p.stamp * 1000)
    return p.stamp > 0 && date.getUTCFullYear() < today.getFullYear() &&
      date.getUTCMonth() === today.getMonth() && date.getUTCDate() === today.getDate()
  })
  const group = candidates.length ? candidates : picks
  const d = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / 86400000
  return group.length ? group[d % group.length] : undefined
}

export function endpoint(value: string): string {
  let host = value.trim().replace(/\/+$/, '').replace(/^https:\/\//i, '')
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(host) || host.indexOf('..') >= 0) {
    throw new Error('请输入群晖的 HTTPS 域名和端口，不含路径、账号或共享链接')
  }
  if (host.indexOf(':') >= 0) {
    const port = Number(host.split(':')[1])
    if (port < 1 || port > 65535) throw new Error('端口应在 1 到 65535 之间')
  }
  return 'https://' + host.toLowerCase().replace(/:443$/, '')
}

export function form(values: Record<string, string>): string {
  return Object.keys(values).map((name: string) =>
    encodeURIComponent(name) + '=' + encodeURIComponent(values[name])).join('&')
}

export interface Reply {
  success: boolean
  data?: ResultData
  error?: DsmError
}
interface DsmError { code: number }
export interface ResultData {
  sid?: string
  synotoken?: string
  did?: string
  list?: PhotoRow[]
  album?: AlbumRow
  id?: number
}
export interface Transport {
  post(url: string, headers: Record<string, string>, body: string, allowFallback?: boolean): Promise<Reply>
}
export class Batch {
  frames: Frame[] = []
  count: number = 0
  more: boolean = false
}

export function isSpaceDeniedCode(code: number): boolean {
  return code === 105 || (code >= 800 && code <= 804)
}

export function explain(code: number, login: boolean): string {
  if (login && code === 400) return '账号或密码不正确，请核对后再试'
  if (login && code === 401) return '此账号已停用'
  if (login && code === 402) return '群晖拒绝登录，请检查 DSM 应用程序权限（402）'
  if (login && code === 403) return '请输入群晖的两步验证码'
  if (login && code === 404) return '验证码无效，请使用最新的验证码'
  if (login && code === 406) return '需要两步验证，请先在 DSM 确认账号设置'
  if (login && code === 407) return '群晖暂时限制了登录，请稍后再试'
  if (isSpaceDeniedCode(code)) return '账号没有此空间的访问权限'
  if (code === 106 || code === 107 || code === 119) return '会话已失效，请重新登录'
  if (code === 102 || code === 103 || code === 104) return '请确认群晖已安装兼容的 Synology Photos'
  return '群晖未完成请求（' + code + '）'
}

export class AccessDeniedError extends Error {
  constructor(message: string) { super(message) }
}

export function isAccessDenied(err: unknown): boolean {
  return err instanceof AccessDeniedError
}

export class SessionExpiredError extends Error {
  constructor(message: string = '会话已失效，请重新登录') {
    super(message)
  }
}

export function isSessionExpired(err: unknown): boolean {
  return err instanceof SessionExpiredError || (err instanceof Error && err.message.includes('会话已失效'))
}

export class LoginRejectedError extends Error {
  constructor(code: number) { super(explain(code, true)) }
}

export interface LoginSession {
  sid: string
  token: string
}

export const PAGE_SIZE = 72
export class Photos {
  private sid: string = ''
  private token: string = ''
  private url: string
  private invitations: Map<number, Invitation> = new Map<number, Invitation>()
  private wire: Transport
  constructor(base: string, wire: Transport) {
    this.url = endpoint(base) + '/webapi/entry.cgi'
    this.wire = wire
  }

  currentSession(): LoginSession | undefined {
    if (!this.sid) return undefined
    return { sid: this.sid, token: this.token }
  }

  useSession(session: LoginSession): void {
    if (typeof session.sid !== 'string' || !session.sid || typeof session.token !== 'string' ||
      /[\u0000-\u001f\u007f;]/.test(session.sid + session.token)) throw new Error('群晖返回的会话格式异常')
    this.sid = session.sid
    this.token = session.token
  }

  clearSession(): void {
    this.sid = ''
    this.token = ''
    this.invitations.clear()
  }

  headers(): Record<string, string> {
    if (!this.sid) throw new Error('请先连接群晖')
    const h: Record<string, string> = { 'Cookie': 'id=' + this.sid }
    if (this.token) h['X-SYNO-TOKEN'] = this.token
    return h
  }

  async login(account: string, password: string, otp: string, deviceId: string = ''): Promise<string> {
    if (!account.trim() || !password) throw new Error('请输入账号和密码')
    // Use the default DSM session on both login and logout. A custom
    // SynologyPhotos session can return 402 for an authorized local user.
    // device_id is the trusted-device token from an earlier login, so a
    // later sign-in can skip the one-time code. The password is still required.
    const args: Record<string, string> = {
      api: 'SYNO.API.Auth', version: '6', method: 'login', account: account.trim(),
      passwd: password, format: 'sid', enable_syno_token: 'yes',
      enable_device_token: 'yes', device_name: '帧藏'
    }
    const trusted = deviceId.trim()
    if (trusted) args['device_id'] = trusted
    if (otp.trim()) args['otp_code'] = otp.trim()
    const result = await this.wire.post(this.url, {}, form(args))
    const sid = result.data?.sid
    if (!result.success) throw new LoginRejectedError(result.error?.code ?? 0)
    if (!sid) throw new Error('群晖返回的会话格式异常')
    const token = result.data?.synotoken ?? ''
    const did = result.data?.did ?? ''
    if (typeof did !== 'string' || /[\u0000-\u001f\u007f;]/.test(did)) throw new Error('群晖返回的会话格式异常')
    this.useSession({ sid: sid, token: token })
    return did
  }

  async logout(): Promise<void> {
    if (!this.sid) return
    const h = this.headers()
    this.clearSession()
    const body = form({api: 'SYNO.API.Auth', method: 'logout', version: '6'})
    await this.wire.post(this.url, h, body)
  }

  private prefix(team: boolean): string { return team ? 'SYNO.FotoTeam.' : 'SYNO.Foto.' }

  private albumRows(reply: Reply): PhotoRow[] {
    if (!reply.success) {
      const code = reply.error?.code ?? 0
      if ([106, 107, 119].includes(code)) throw new SessionExpiredError(explain(code, false))
      if (code === 609 || isSpaceDeniedCode(code)) throw new AccessDeniedError('没有查看权限，请检查相册是否仍在共享')
      throw new Error(explain(code, false))
    }
    const rows = reply.data?.list
    if (!Array.isArray(rows)) throw new Error('无法识别群晖返回的相册内容')
    return rows
  }

  async albums(shared: boolean, offset: number): Promise<AlbumPage> {
    const args: Record<string, string> = {
      api: 'SYNO.Foto.Browse.Album', version: '2', method: 'list',
      offset: String(offset), limit: String(PAGE_SIZE), additional: '["thumbnail","sharing_info"]'
    }
    if (shared) {
      args['api'] = 'SYNO.Foto.Sharing.Misc'
      args['method'] = 'list_shared_with_me_album'
    }
    let reply = await this.wire.post(this.url, this.headers(), form(args))
    if (!reply.success && [101, 120].includes(reply.error?.code ?? 0)) {
      // Preserve album browsing on servers that reject extra sharing metadata.
      args['additional'] = '["thumbnail"]'
      reply = await this.wire.post(this.url, this.headers(), form(args))
    }
    const rows: AlbumRow[] = this.albumRows(reply)
    const page = new AlbumPage()
    page.count = rows.length
    page.more = rows.length >= PAGE_SIZE
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0) continue
      const album = new PhotoAlbum()
      album.id = row.id
      const info = row.additional?.sharing_info ?? row.sharing_info
      album.received = shared
      album.shared = shared || sharingState(row, info)
      album.expired = album.shared === true && info?.is_expired === true
      const sender = info?.owner?.name
      if (shared && typeof sender === 'string') album.sharedBy = sender.trim().replace(/\s+/g, ' ')
      album.name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : '相册 ' + row.id
      const count = row.item_count ?? -1
      if (Number.isSafeInteger(count) && count >= 0) album.count = count
      if (shared) {
        const invite = new Invitation()
        invite.listOffset = offset
        invite.phrase = invitationCode(row)
        invite.count = album.count
        this.invitations.set(album.id, invite)
      }
      const thumb = row.additional?.thumbnail
      const unit = thumb?.unit_id ?? 0
      if (Number.isSafeInteger(unit) && unit > 0 && typeof thumb?.cache_key === 'string' && thumb.cache_key) {
        const cover = new Frame()
        cover.sharedAlbum = shared ? album.id : 0
        cover.id = unit
        cover.unitId = unit
        cover.cache = thumb.cache_key
        cover.name = album.name
        album.cover = cover
      }
      page.albums.push(album)
    }
    return page
  }

  private async resolveInvitation(albumId: number, invite: Invitation): Promise<void> {
    // Some versions only include sharing_info in the detailed album response.
    const reply = await this.wire.post(this.url, this.headers(), form({
      api: 'SYNO.Foto.Browse.Album', method: 'get', version: '4', id: String(albumId),
      additional: '["sharing_info"]'
    }))
    if (!reply.success) {
      if ([106, 107, 119].includes(reply.error?.code ?? 0)) this.albumRows(reply)
      return
    }
    const detail: AlbumRow | undefined = reply.data?.album ??
      reply.data?.list?.find((row: PhotoRow) => row.id === albumId)
    if (detail && detail.id === albumId) invite.phrase = invitationCode(detail)
  }

  private async itemRows(albumId: number, offset: number, received: boolean): Promise<PhotoRow[]> {
    const invite = received ? this.invitations.get(albumId) : undefined
    if (received && !invite) throw new Error('请返回相册列表刷新共享信息')
    if (invite && !invite.version && !invite.phrase) await this.resolveInvitation(albumId, invite)
    const args: Record<string, string> = {
      api: 'SYNO.Foto.Browse.Item', method: 'list', version: invite ? invite.version || '7' : '2',
      offset: String(offset), limit: String(PAGE_SIZE), sort_by: '"takentime"', sort_direction: '"desc"',
      additional: '["thumbnail","resolution","video_meta"]'
    }
    // The two selectors are mutually exclusive. Never retry without an album scope.
    if (invite?.phrase) args['passphrase'] = JSON.stringify(invite.phrase)
    else args['album_id'] = String(albumId)
    // The user is already logged in. The public-link sharing header would
    // select a different DSM session and make an invited album fail with 101.
    const h = this.headers()
    let result = await this.wire.post(this.url, h, form(args))
    if (invite && !invite.version && offset === 0) {
      const unsupported = !result.success && [104, 120].includes(result.error?.code ?? 0)
      const empty = result.success && result.data?.list?.length === 0 && invite.count > 0
      if (unsupported || empty) {
        args['version'] = '1'
        result = await this.wire.post(this.url, h, form(args))
      }
    }
    const rows = this.albumRows(result)
    if (invite) {
      if (!offset && !rows.length && invite.count > 0) {
        throw new Error('未能读取共享相册里的照片，请返回列表刷新，或请分享者确认权限')
      }
      invite.version = args['version']
    }
    return rows
  }

  async albumItems(albumId: number, offset: number, received: boolean = false): Promise<Batch> {
    if (!Number.isSafeInteger(albumId) || albumId <= 0) throw new Error('无效的相册，请刷新后重试')
    const rows = await this.itemRows(albumId, offset, received)
    const page = new Batch()
    page.count = rows.length
    page.more = rows.length >= PAGE_SIZE
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0) continue
      const item = frameFrom(row, row.owner_user_id === 0)
      // A mixed album cannot infer the target space when ownership is missing.
      if (received || !Number.isSafeInteger(row.owner_user_id) || (row.owner_user_id ?? -1) < 0) item.directItem = false
      if (received) {
        item.sharedAlbum = albumId
        item.albumOffset = this.invitations.get(albumId)?.listOffset ?? 0
        item.itemOffset = offset
      }
      page.frames.push(item)
    }
    if (rows.length && !page.frames.length) throw new Error('无法识别群晖返回的相册内容')
    return page
  }

  async list(team: boolean, videos: boolean, offset: number, id: number = 0): Promise<Batch> {
    const args: Record<string, string> = {
      api: this.prefix(team) + 'Browse.Item', version: '2', method: id ? 'get' : 'list_with_filter',
      additional: '["thumbnail","resolution","video_meta"]'
    }
    if (id) {
      args['id'] = JSON.stringify([id])
    } else {
      args['offset'] = String(offset)
      args['limit'] = String(PAGE_SIZE)
      args['sort_by'] = '"takentime"'
      args['sort_direction'] = '"desc"'
      if (videos) args['item_type'] = '[-2]'
    }
    let result = await this.wire.post(this.url, this.headers(), form(args))
    if (!id && !result.success && [101, 103, 104, 120].includes(result.error?.code ?? 0)) {
      const legacy: Record<string, string> = {
        api: args['api'], method: 'list', version: '2', limit: String(PAGE_SIZE),
        offset: String(offset), additional: args['additional']
      }
      if (videos) legacy['type'] = '"video"'
      result = await this.wire.post(this.url, this.headers(), form(legacy))
    }
    if (!result.success) {
      const code = result.error?.code ?? 0
      if ([106, 107, 119].includes(code)) throw new SessionExpiredError(explain(code, false))
      if (isSpaceDeniedCode(code)) throw new AccessDeniedError(explain(code, false))
      throw new Error(explain(code, false))
    }
    const rows = result.data?.list
    if (!Array.isArray(rows)) throw new Error('无法识别群晖返回的照片列表')
    const page = new Batch()
    page.count = rows.length
    page.more = !id && rows.length >= PAGE_SIZE
    for (const row of rows) {
      if (!Number.isSafeInteger(row.id) || row.id <= 0 || (id && row.id !== id)) continue
      const f = frameFrom(row, team)
      if (!videos || f.video()) page.frames.push(f)
    }
    return page
  }

  // Exactly one user-confirmed Photos item. Read the live record first:
  // the viewer may have opened an old page or a cached desktop selection.
  async deleteNasPhoto(item: Frame, stillSelected: () => boolean): Promise<void> {
    if (!canDeletePhoto(item)) throw new Error('此照片不支持删除')
    const id = item.id
    const team = item.team
    const session = this.sid
    const before = await this.list(team, false, 0, id)
    if (before.count !== 1 || before.frames.length !== 1 || !samePhoto(item, before.frames[0]) ||
      id !== item.id || team !== item.team || session !== this.sid || !stillSelected()) {
      throw new Error('照片或连接已变化，未执行删除，请刷新列表')
    }
    let reply: Reply
    try {
      reply = await this.wire.post(this.url, this.headers(), form({
        api: team ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item',
        version: '2', method: 'delete', id: JSON.stringify([id])
      }), false)
    } catch (_) {
      throw new Error('未能确认删除结果，请刷新列表核对')
    }
    if (reply.success !== true) {
      const code = reply.error?.code ?? 0
      if ([106, 107, 119].includes(code)) throw new SessionExpiredError()
      if (code === 609 || isSpaceDeniedCode(code)) throw new AccessDeniedError('没有删除这张照片的权限')
      throw new Error('群晖未完成删除，请检查权限并刷新列表（' + code + '）')
    }
    // Some servers acknowledge requests even when no item was removed.
    // Never issue the mutation again after an ambiguous response.
    if (session !== this.sid) throw new Error('连接已变化，请刷新列表核对删除结果')
    let after: Batch
    try {
      after = await this.list(team, false, 0, id)
    } catch (_) {
      throw new Error('群晖已受理，未能确认删除结果，请刷新列表')
    }
    if (after.count !== 0) throw new Error('照片仍在群晖，请检查删除权限或稍后刷新')
  }

  thumbnail(f: Frame, size: string): string {
    return this.url + '?' + form({api: this.prefix(f.team) + 'Thumbnail', version: '2', method: 'get',
      id: String(f.portrait ? f.id : f.unitId || f.id), cache_key: f.cache,
      type: f.portrait ? 'face' : 'unit', size: size})
  }

  // Invitations belong in the same authenticated form as the selected media
  // operation. Keep them out of player URLs, cache keys and session headers.
  sharedForm(f: Frame, size: string, alternate: boolean = false): string {
    if (!f.sharedAlbum) return ''
    const invite = this.invitations.get(f.sharedAlbum)
    if (!invite) throw new Error('请返回相册列表刷新共享信息')
    let args: Record<string, string>
    if (size === 'full' || (size === 'movie' && f.video() && !alternate)) {
      args = {api: 'SYNO.Foto.Download', version: '2', method: 'download',
        item_id: JSON.stringify([f.id]), download_type: 'source', force_download: 'true'}
    } else if (size === 'movie') {
      args = {api: this.prefix(false) + 'Streaming', version: '1', method: 'streaming',
        id: String(f.id), type: '"item"', quality: '"high"', use_mov: 'true'}
    } else {
      args = {api: this.prefix(false) + 'Thumbnail', version: '2', method: 'get',
        id: String(f.unitId || f.id), cache_key: f.cache, type: 'unit', size: size}
    }
    if (invite.phrase) args['passphrase'] = JSON.stringify(invite.phrase)
    else args['album_id'] = String(f.sharedAlbum)
    return form(args)
  }

  mediaEndpoint(): string { return this.url }

  original(f: Frame): string {
    if (f.sharedAlbum) return this.url + '?' + form({api: 'SYNO.Foto.Download', version: '2',
      method: 'download', item_id: JSON.stringify([f.id]), album_id: String(f.sharedAlbum),
      download_type: 'source', force_download: 'true'})
    return this.url + '?' + form({api: this.prefix(f.team) + 'Download', version: '1',
      method: 'download', item_id: JSON.stringify([f.id]), force_download: 'true'})
  }

  video(f: Frame, alternate: boolean = false): string {
    if (f.video() && !alternate) return this.original(f)
    const args: Record<string, string> = {api: this.prefix(f.team) + 'Streaming', version: '1',
      method: 'streaming', id: String(f.id), type: '"item"', quality: '"high"', use_mov: 'true'}
    if (f.sharedAlbum) args['album_id'] = String(f.sharedAlbum)
    return this.url + '?' + form(args)
  }

  async itemMetadata(item: Frame): Promise<ItemMetadata> {
    const empty: ItemMetadata = { placeName: '', people: [], tags: [] }
    if (!this.sid || item.sample > 0 || item.sharedAlbum > 0 || item.id <= 0) return empty
    const args: Record<string, string> = {
      api: this.prefix(item.team) + 'Browse.Item',
      version: '2',
      method: 'get',
      id: JSON.stringify([item.id]),
      additional: '["exif","address","tag","person"]'
    }
    let reply = await this.wire.post(this.url, this.headers(), form(args))
    if (!reply.success && [101, 120].includes(reply.error?.code ?? 0)) {
      args['additional'] = '["address","tag"]'
      reply = await this.wire.post(this.url, this.headers(), form(args))
    }
    if (!reply.success) {
      const code = reply.error?.code ?? 0
      if ([106, 107, 119].includes(code)) throw new SessionExpiredError(explain(code, false))
      return empty
    }
    const row = reply.data?.list?.find((entry: PhotoRow) => entry.id === item.id)
    if (!row?.additional) return empty
    const info = row.additional
    const result: ItemMetadata = { placeName: '', people: [], tags: [] }
    const lat = Number(info.exif?.gps?.latitude)
    const lng = Number(info.exif?.gps?.longitude)
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
      (lat !== 0 || lng !== 0)) {
      result.lat = lat
      result.lng = lng
    }
    if (info.address) {
      const rawParts = [
        info.address.city,
        info.address.county,
        info.address.village,
        info.address.route,
        info.address.landmark
      ]
      const cleanParts: string[] = []
      for (let i = 0; i < rawParts.length; i++) {
        const part = typeof rawParts[i] === 'string' ? rawParts[i]!.trim() : ''
        if (part && !cleanParts.includes(part)) cleanParts.push(part)
      }
      if (!cleanParts.length) {
        const fallback = [info.address.country, info.address.state]
        for (let i = 0; i < fallback.length; i++) {
          const part = typeof fallback[i] === 'string' ? fallback[i]!.trim() : ''
          if (part && !cleanParts.includes(part)) cleanParts.push(part)
        }
      }
      result.placeName = cleanParts.slice(0, 3).join(' · ')
    }
    if (Array.isArray(info.person)) {
      for (let i = 0; i < info.person.length; i++) {
        const name = typeof info.person[i]?.name === 'string' ? info.person[i].name!.trim() : ''
        if (name && !result.people.includes(name)) result.people.push(name)
      }
    }
    if (Array.isArray(info.tag)) {
      for (let i = 0; i < info.tag.length; i++) {
        const name = typeof info.tag[i]?.name === 'string' ? info.tag[i].name!.trim() : ''
        if (name && !result.tags.includes(name)) result.tags.push(name)
      }
    }
    return result
  }
}

export function localIp(value: string): string {
  const ip = value.trim()
  if (!ip) return ''
  const parts = ip.split('.').map((v: string) => Number(v))
  if (parts.length !== 4 || parts.some((p: number, i: number) =>
    !Number.isInteger(p) || p < 0 || p > 255 || String(p) !== ip.split('.')[i]) ||
    !(parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31))) {
    throw new Error('请填入家庭网络的内网 IPv4 地址，或留空')
  }
  return ip
}

export function isImage(data: ArrayBuffer): boolean {
  if (data.byteLength < 12) return false
  const v = new DataView(data)
  return v.getUint16(0) === 0xffd8 || v.getUint32(0) === 0x89504e47 ||
    v.getUint32(0) === 0x47494638 || v.getUint32(8) === 0x57454250 ||
    v.getUint32(4) === 0x66747970 || v.getUint16(0) === 0x424d
}

export function sampleFrames(now: Date): Frame[] {
  const names = ['山海之间', '青川', '潮汐', '松影', '晨雾', '日落时分']
  const result: Frame[] = []
  for (let i = 0; i < names.length; i++) {
    const f = new Frame()
    f.id = i + 1
    f.sample = i + 1
    f.name = names[i]
    f.kind = i === 0 ? 'video' : i === 2 ? 'live' : 'photo'
    f.seconds = i === 0 ? 6 : 0
    f.width = 960
    f.height = 720
    f.stamp = Date.UTC(now.getFullYear() - (i > 2 ? 1 : 0), now.getMonth(),
      now.getDate(), 17 - i, 28 - i) / 1000
    result.push(f)
  }
  return result
}

export interface SliceInfo { start: number; total: number }
export function checkedRange(header: string, offset: number, length: number): SliceInfo {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header.trim())
  if (!m || Number(m[1]) !== offset || Number(m[2]) + 1 - offset !== length ||
    !Number.isSafeInteger(Number(m[3])) || Number(m[2]) >= Number(m[3])) {
    throw new Error('服务器返回的视频片段位置不正确')
  }
  return { start: offset, total: Number(m[3]) }
}
