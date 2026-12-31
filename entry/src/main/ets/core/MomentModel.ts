import type { Frame } from './Library'

export const MOMENT_MAX_PHOTOS = 9
export const MOMENT_MAX_CONTENT = 5000
export const MOMENT_MAX_TAGS = 20
export const MOMENT_MAX_PERSONS = 20
export const MOMENT_MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MOMENT_MAX_VIDEO_BYTES = 500 * 1024 * 1024
export const MOMENT_MAX_VIDEO_SECONDS = 300
export const MOMENT_MULTIPART_THRESHOLD = 5 * 1024 * 1024
export const MOMENT_PART_SIZE = 8 * 1024 * 1024

export const MOMENT_CHAIN_COLORS: string[] = [
  'coral', 'orange', 'pink', 'mint', 'sky', 'purple', 'cocoa', 'gold'
]
export const MOMENT_CHAIN_ICONS: string[] = [
  '🌱', '👶', '✈️', '🏠', '💛', '📷', '🐾', '🎓', '🎵', '⭐'
]
export const MOMENT_VISIBILITIES: string[] = ['private', 'link', 'public']

export interface MomentConfig {
  origin: string
  preview: string
  userId: string
  nickname: string
  email: string
  lastChainId: string
}

export interface MomentUser {
  id: string
  email: string
  nickname: string
  avatarUrl: string | null
}

export interface MomentChain {
  id: string
  name: string
  description: string | null
  template: string
  myRole: string
  color?: string | null
  icon?: string | null
  memberCount?: number
}

export interface MomentTag {
  id: string
  name: string
  momentCount?: number
}

export interface MomentPerson {
  id: string
  name: string
  userId?: string | null
  source?: string
}

export interface MomentMember {
  userId: string
  nickname: string
  role?: string
}

export interface MomentCoords {
  lat: number
  lng: number
}

export interface MomentPlace {
  name?: string | null
  lat?: number | null
  lng?: number | null
}

export interface MomentField {
  key: string
  label: string
  type: string
  options?: string[]
}

export interface MomentSchemaProperty {
  type?: string
  enum?: string[]
  pattern?: string
  minLength?: number
  maxLength?: number
}

export interface MomentPayloadSchema {
  properties?: Record<string, MomentSchemaProperty>
  required?: string[]
}

export interface MomentPublisherMeta {
  label?: string
}

export interface MomentKind {
  key: string
  label: string
  publisher?: MomentPublisherMeta
  payloadSchema: MomentPayloadSchema
}

export interface MomentMilestone {
  key: string
  label: string
  icon?: string
}

export interface MomentManifest {
  version?: number
  chainPayloadSchema?: MomentPayloadSchema
  momentFields?: MomentField[]
  kinds?: MomentKind[]
  milestoneCatalog?: MomentMilestone[]
}

export interface MomentChainDetail {
  id: string
  name: string
  template: string
  templateManifest: MomentManifest
}

export interface MomentTemplate {
  id?: string
  key: string
  scope?: string
  name: string
  description: string | null
  icon: string
  status?: string
  manifest?: MomentManifest
}

export type MomentPayload = Record<string, Object | null>

export interface CreateChainBody {
  name: string
  description?: string | null
  visibility: string
  template: string
  color?: string
  icon?: string
  payload?: MomentPayload | null
}

export interface MomentCreated {
  id: string
  chainId: string
  type: string
}

export interface MomentGeocodeResult {
  name: string | null
}

export interface MomentSelectionCheck {
  ok: boolean
  reason: string
}

export interface MomentExifHints {
  wall?: number
  coords?: MomentCoords
  placeName?: string
  people: string[]
  tags: string[]
}

export interface MomentChainDraftState {
  kind: string
  payload: MomentPayload
  tagIds: string[]
  people: MomentPerson[]
}

export class MomentRequestError extends Error {
  status: number
  details?: Object

  constructor(status: number, code: string, details?: Object) {
    super(code)
    this.status = status
    if (code === 'VALIDATION_ERROR') this.details = details
  }
}

interface MomentErrorBody {
  code?: string
  message?: string
  details?: Object
}

interface MomentErrorEnvelope {
  error?: MomentErrorBody
}

export function parseMomentResponse(status: number, raw: string): string {
  if (status >= 200 && status < 300) return raw
  let payload: MomentErrorEnvelope = {}
  try {
    payload = JSON.parse(raw) as MomentErrorEnvelope
  } catch (_) {}
  const code = payload?.error?.code
  throw new MomentRequestError(status, typeof code === 'string' && code ? code : 'HTTP_' + status,
    payload?.error?.details)
}

export function normalizeMomentOrigin(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('请输入 Moment 的 HTTPS 地址')
  if (/^http:\/\//i.test(trimmed)) throw new Error('仅支持 HTTPS 地址，请使用 https:// 开头的 Moment 地址')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https:\/\//i.test(trimmed)) {
    throw new Error('仅支持 HTTPS 地址，请检查协议')
  }
  const host = trimmed.replace(/^https:\/\//i, '').replace(/\/+$/, '')
  if (!host || /[/?#@\s\\]/.test(host) || host.indexOf('..') >= 0) {
    throw new Error('请输入 Moment 的 HTTPS 域名和端口，不含路径或查询参数')
  }
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(host)) {
    throw new Error('Moment 地址格式不正确，请填写域名和可选端口')
  }
  if (host.indexOf(':') >= 0) {
    const port = Number(host.split(':')[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('端口应在 1 到 65535 之间')
    }
  }
  return 'https://' + host.toLowerCase().replace(/:443$/, '')
}

export function validateMomentAppKey(raw: string): string {
  const token = raw.trim()
  if (!token) throw new Error('请输入 Moment AppKey（接口令牌）')
  if (/[\u0000-\u001f\u007f\s]/.test(token)) throw new Error('AppKey 不能包含空格或换行')
  if (!token.startsWith('mmt_') || token.length < 20 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('AppKey 格式不正确，请在 Moment 网页「设置 → 接口令牌」生成以 mmt_ 开头的令牌')
  }
  if (token.length > 512) throw new Error('AppKey 长度异常，请重新复制')
  return token
}

export function previewAppKey(token: string): string {
  const clean = token.trim()
  if (!clean) return ''
  if (clean.length <= 14) return clean.slice(0, Math.min(4, clean.length)) + '***'
  return clean.slice(0, 8) + '***' + clean.slice(-4)
}

export function writableChains(all: MomentChain[]): MomentChain[] {
  return all.filter((c: MomentChain) => c.myRole === 'owner' || c.myRole === 'editor')
}

export function sortTemplates(all: MomentTemplate[]): MomentTemplate[] {
  const active = all.filter((t: MomentTemplate) => t.status !== 'archived')
  const order = ['daily', 'baby', 'travel', 'reading', 'career']
  return active.slice().sort((a: MomentTemplate, b: MomentTemplate) => {
    const aOfficial = a.scope === 'official' ? 0 : 1
    const bOfficial = b.scope === 'official' ? 0 : 1
    if (aOfficial !== bOfficial) return aOfficial - bOfficial
    const ia = order.indexOf(a.key)
    const ib = order.indexOf(b.key)
    if (ia >= 0 && ib >= 0) return ia - ib
    if (ia >= 0) return -1
    if (ib >= 0) return 1
    return a.name.localeCompare(b.name)
  })
}

export function canAddToMomentSelection(current: Frame[], candidate: Frame): MomentSelectionCheck {
  if (!candidate || candidate.sample > 0) {
    return { ok: false, reason: '离线演示素材不支持发布到 Moment' }
  }
  const key = candidate.selectionKey()
  if (current.some((f: Frame) => f.selectionKey() === key)) {
    return { ok: true, reason: '' }
  }
  const hasVideo = current.some((f: Frame) => f.video())
  if (hasVideo) {
    return { ok: false, reason: '单条时刻最多选择 1 个视频，且不能与照片混选' }
  }
  if (candidate.video()) {
    if (current.length > 0) {
      return { ok: false, reason: '单条时刻不能同时选择照片和视频，请先取消已选照片' }
    }
    return { ok: true, reason: '' }
  }
  if (current.length >= MOMENT_MAX_PHOTOS) {
    return { ok: false, reason: '单条时刻最多选择 ' + MOMENT_MAX_PHOTOS + ' 张照片' }
  }
  return { ok: true, reason: '' }
}

export function toggleMomentSelection(current: Frame[], candidate: Frame): Frame[] {
  const key = candidate.selectionKey()
  if (current.some((f: Frame) => f.selectionKey() === key)) {
    return current.filter((f: Frame) => f.selectionKey() !== key)
  }
  const check = canAddToMomentSelection(current, candidate)
  if (!check.ok) throw new Error(check.reason)
  return current.concat([candidate])
}

export function moveMomentItem<T>(items: T[], from: number, to: number): T[] {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return items
  const next = items.slice()
  const moved = next.splice(from, 1)[0]
  next.splice(to, 0, moved)
  return next
}

export function selectionMediaKind(items: Frame[], liveAsVideo: boolean = false): string {
  if (items.length === 0) return 'text'
  if (items.length === 1 && (items[0].video() || liveAsVideo)) return 'video'
  return 'media'
}

// Synology Photos frame.stamp encodes local wall-clock time on a UTC-shaped timeline.
// Moment's compose editor stores wall-clock time in the exact same UTC-shaped ms form.
export function asMomentWall(local: Date): number {
  return local.getTime() - local.getTimezoneOffset() * 60000
}

export function asMomentLocal(wall: number): Date {
  const d = new Date(wall)
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds())
}

export function momentWallFromFrame(frame?: Frame, now: Date = new Date()): number {
  if (frame && Number.isFinite(frame.stamp) && frame.stamp > 0) {
    return Math.floor(frame.stamp) * 1000
  }
  return asMomentWall(now)
}

export function exifWall(value: string): number | undefined {
  const m = value.trim().match(/^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d)/)
  if (!m) return undefined
  const result = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
  const expected = m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5]
  return new Date(result).toISOString().slice(0, 16) === expected ? result : undefined
}

export function parseExifCoordinate(value: string, ref: string): number {
  const parts = value.trim().split(/[,°'"\s]+/).filter((s: string) => s !== '')
  if (parts.length < 1 || parts.length > 3) return NaN
  let degrees = 0
  for (let i = 0; i < parts.length; i++) {
    const pair = parts[i].split('/')
    const n = Number(pair[0]) / (pair.length === 1 ? 1 : Number(pair[1]))
    if (!Number.isFinite(n) || (i > 0 && (n < 0 || n >= 60))) return NaN
    degrees += n / Math.pow(60, i)
  }
  return ['S', 'W'].includes(ref.trim().toUpperCase()) ? -Math.abs(degrees) : degrees
}

export function validCoords(point?: MomentCoords): boolean {
  if (!point) return false
  return Number.isFinite(point.lat) && Number.isFinite(point.lng) &&
    Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180 && (point.lat !== 0 || point.lng !== 0)
}

export function validIsoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function momentFieldLabel(key: string): string {
  const labels: Record<string, string> = {
    'metric': '测量项目',
    'height': '身高',
    'weight': '体重',
    'boy': '男宝',
    'girl': '女宝',
    'unknown': '未知',
    'unit': '单位',
    'value': '数值',
    'catalog_key': '里程碑',
    'custom_label': '自定义里程碑',
    'note': '随手记一句',
    'topic': '主题',
    'decision': '决定',
    'next_step': '下一步',
    'baby_name': '宝宝昵称',
    'birthdate': '出生日期',
    'gender': '性别',
    'cm': 'cm',
    'kg': 'kg'
  }
  return labels[key] || key
}

export function momentOptionEmoji(value: string): string {
  const map: Record<string, string> = {
    'mood-joy': '😄',
    'mood-love': '🥰',
    'mood-cry': '😭',
    'mood-angry': '😤',
    'mood-sleepy': '😴',
    'rating-love': '❤️',
    'rating-good': '👍',
    'rating-ok': '👌',
    'rating-pass': '🙈',
    'milestone-first-smile': '😊',
    'milestone-first-roll': '🔄',
    'milestone-first-sit': '🪑',
    'milestone-first-crawl': '🐾',
    'milestone-first-stand': '🧍',
    'milestone-first-steps': '👣',
    'milestone-first-word': '💬',
    'milestone-first-tooth': '🦷',
    'milestone-join': '💼',
    'milestone-promotion': '🚀',
    'milestone-transfer': '🔀',
    'milestone-job-hop': '🧭',
    'milestone-leave': '👋',
    'milestone-award': '🏆',
    'milestone-major-project': '🎯',
    'milestone-certification': '📜',
    'tpl-baby': '👶',
    'tpl-travel': '✈️',
    'tpl-daily': '🏠',
    'tpl-reading': '📚',
    'tpl-career': '💼'
  }
  return map[value] || ''
}

export function momentOptionLabel(value: string): string {
  const map: Record<string, string> = {
    '😄': '开心',
    '🥰': '幸福',
    '😭': '难过',
    '😤': '烦躁',
    '😴': '困倦',
    'mood-joy': '开心',
    'mood-love': '幸福',
    'mood-cry': '难过',
    'mood-angry': '烦躁',
    'mood-sleepy': '困倦',
    'rating-love': '超爱',
    'rating-good': '推荐',
    'rating-ok': '一般',
    'rating-pass': '不推荐',
    'tpl-baby': '宝宝成长',
    'tpl-travel': '旅行',
    'tpl-daily': '日常生活',
    'tpl-reading': '读书笔记',
    'tpl-career': '职业生涯'
  }
  const emoji = momentOptionEmoji(value)
  const label = map[value] || momentFieldLabel(value)
  if (emoji && label !== emoji) return emoji + ' ' + label
  if (map[value] && value !== map[value]) return value + ' ' + map[value]
  return label
}

export function momentTemplateSymbol(icon: string): string {
  const mapped = momentOptionEmoji(icon)
  return mapped || icon || '✨'
}

export function momentVisibilityLabel(value: string): string {
  if (value === 'link') return '链接可见'
  if (value === 'public') return '公开'
  return '仅成员私密'
}

export function momentColorHex(name: string): string {
  const map: Record<string, string> = {
    'coral': '#F26B5B',
    'orange': '#E87E2A',
    'pink': '#E06C9F',
    'mint': '#38A89D',
    'sky': '#3B82C4',
    'purple': '#8B6CD9',
    'cocoa': '#9B6B4F',
    'gold': '#D9A126'
  }
  return map[name] || '#D23C01'
}

export function fieldsForManifest(manifest: MomentManifest, kind: string): MomentField[] {
  if (kind === 'standard') return manifest.momentFields ?? []
  const definition = manifest.kinds?.find((k: MomentKind) => k.key === kind)
  const props: Record<string, MomentSchemaProperty> = definition?.payloadSchema?.properties ?? {}
  const fields: MomentField[] = []
  const keys = Object.keys(props)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const prop = props[key]
    if (key === 'catalog_key' && manifest.milestoneCatalog && manifest.milestoneCatalog.length > 0) {
      fields.push({ key: key, label: momentFieldLabel(key), type: 'catalog' })
    } else {
      fields.push({
        key: key,
        label: momentFieldLabel(key),
        type: prop.enum ? 'enum' : (prop.type ?? 'text'),
        options: prop.enum
      })
    }
  }
  return fields
}

export function chainPayloadFields(manifest?: MomentManifest): MomentField[] {
  const props = manifest?.chainPayloadSchema?.properties
  if (!props) return []
  const fields: MomentField[] = []
  const keys = Object.keys(props)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const prop = props[key]
    // Trips arrays are managed in Moment chain settings; expose scalar setup fields at creation.
    if (prop.type === 'array' || prop.type === 'object') continue
    const fieldType = prop.enum ? 'enum' : prop.pattern === '^\\d{4}-\\d{2}-\\d{2}$' ? 'date' :
      prop.type === 'number' ? 'number' : 'text'
    fields.push({
      key: key,
      label: momentFieldLabel(key),
      type: fieldType,
      options: prop.enum
    })
  }
  return fields
}

export function setMomentPayloadValue(data: MomentPayload, key: string, value?: Object): MomentPayload {
  const next: MomentPayload = {}
  const keys = Object.keys(data)
  for (let i = 0; i < keys.length; i++) {
    const name = keys[i]
    if (name === key) continue
    next[name] = data[name]
  }
  if (value !== undefined) next[key] = value
  return next
}

export function summarizeMomentPayload(manifest: MomentManifest, kind: string, data: MomentPayload): string {
  if (kind === 'standard') return ''
  if (data['catalog_key']) {
    const hit = manifest.milestoneCatalog?.find((m: MomentMilestone) => m.key === String(data['catalog_key']))
    return hit?.label || String(data['custom_label'] || data['catalog_key'])
  }
  if (data['custom_label'] || data['topic']) {
    return String(data['custom_label'] || data['topic'])
  }
  if (data['metric'] && typeof data['value'] === 'number') {
    return momentFieldLabel(String(data['metric'])) + ' ' + String(data['value']) + String(data['unit'] || '')
  }
  return ''
}

export function buildCreateChainBody(
  name: string,
  description: string,
  templateKey: string,
  visibility: string,
  color: string,
  icon: string,
  payload: MomentPayload
): CreateChainBody {
  const cleanName = name.trim()
  if (!cleanName || cleanName.length > 100) {
    throw new Error('时光链名称请填写 1 到 100 个字')
  }
  const cleanDesc = description.trim()
  if (cleanDesc.length > 2000) {
    throw new Error('描述不能超过 2000 字')
  }
  if (!templateKey.trim()) {
    throw new Error('请选择时光链模板')
  }
  const safeVis = MOMENT_VISIBILITIES.includes(visibility) ? visibility : 'private'
  const body: CreateChainBody = {
    name: cleanName,
    description: cleanDesc || null,
    visibility: safeVis,
    template: templateKey.trim()
  }
  if (color && MOMENT_CHAIN_COLORS.includes(color)) body.color = color
  if (icon.trim()) body.icon = icon.trim()
  const keys = Object.keys(payload)
  if (keys.length > 0) {
    const cleaned: MomentPayload = {}
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      const val = payload[k]
      if (val === undefined || val === null || val === '') continue
      if (k === 'birthdate' && !validIsoDay(String(val))) {
        throw new Error('出生日期请按 YYYY-MM-DD 格式填写')
      }
      cleaned[k] = val
    }
    if (Object.keys(cleaned).length > 0) body.payload = cleaned
  }
  return body
}

export function emptyChainDraft(): MomentChainDraftState {
  return { kind: 'standard', payload: {}, tagIds: [], people: [] }
}

export class MomentDraft {
  chainId: string = ''
  content: string = ''
  wall: number = asMomentWall(new Date())
  timeTouched: boolean = false
  placeName: string = ''
  coords?: MomentCoords
  placeTouched: boolean = false
  placeDismissed: boolean = false
  chain: MomentChainDraftState = emptyChainDraft()
  private saved: Map<string, MomentChainDraftState> = new Map<string, MomentChainDraftState>()

  initFromFrame(frame?: Frame, now: Date = new Date()): void {
    this.wall = momentWallFromFrame(frame, now)
    this.timeTouched = false
  }

  switchChain(id: string): void {
    if (!id || id === this.chainId) return
    if (this.chainId) {
      this.saved.set(this.chainId, {
        kind: this.chain.kind,
        payload: this.chain.payload,
        tagIds: this.chain.tagIds.slice(),
        people: this.chain.people.slice()
      })
    }
    this.chainId = id
    const restored = this.saved.get(id)
    this.chain = restored ? {
      kind: restored.kind,
      payload: restored.payload,
      tagIds: restored.tagIds.slice(),
      people: restored.people.slice()
    } : emptyChainDraft()
  }

  setWall(wall: number, manual: boolean): void {
    if (!manual && this.timeTouched) return
    this.wall = wall
    if (manual) this.timeTouched = true
  }

  tzOffset(): number {
    return asMomentLocal(this.wall).getTimezoneOffset()
  }

  happenedAtIso(): string {
    return new Date(this.wall + this.tzOffset() * 60000).toISOString()
  }

  isBackfill(nowMs: number = Date.now()): boolean {
    const actualMs = this.wall + this.tzOffset() * 60000
    return Math.abs(nowMs - actualMs) > 600000
  }

  applyAutoPlace(coords?: MomentCoords, placeName?: string): boolean {
    if (this.placeTouched || this.placeDismissed) return false
    let changed = false
    if (!this.coords && validCoords(coords)) {
      this.coords = { lat: coords!.lat, lng: coords!.lng }
      changed = true
    }
    const clean = (placeName ?? '').trim().slice(0, 255)
    if (!this.placeName.trim() && clean) {
      this.placeName = clean
      changed = true
    }
    return changed
  }

  setPlaceName(name: string): void {
    this.placeName = name
    this.placeTouched = true
  }

  removeCoords(): void {
    this.coords = undefined
    this.placeTouched = true
    this.placeDismissed = true
  }

  placePayload(): MomentPlace | null {
    const name = this.placeName.trim().slice(0, 255)
    if (this.coords && validCoords(this.coords)) {
      const result: MomentPlace = { lat: this.coords.lat, lng: this.coords.lng }
      if (name) result.name = name
      return result
    }
    if (name) return { name: name }
    return null
  }

  buildBody(
    manifest: MomentManifest,
    mediaKind: string,
    mediaIds: string[],
    posterMediaId?: string,
    nowMs: number = Date.now()
  ): MomentPayload {
    if (!this.chainId) throw new Error('请选择要发布的时光链')
    let content = this.content
    if (this.chain.kind !== 'standard' && !content.trim()) {
      content = summarizeMomentPayload(manifest, this.chain.kind, this.chain.payload)
    }
    if (content.length > MOMENT_MAX_CONTENT) {
      throw new Error('正文最多 ' + MOMENT_MAX_CONTENT + ' 字')
    }
    if (this.chain.tagIds.length > MOMENT_MAX_TAGS) {
      throw new Error('每条时刻最多选 ' + MOMENT_MAX_TAGS + ' 个标签')
    }
    if (this.chain.people.length > MOMENT_MAX_PERSONS) {
      throw new Error('每条时刻最多关联 ' + MOMENT_MAX_PERSONS + ' 位人物')
    }
    if (mediaKind === 'text') {
      if (mediaIds.length > 0) throw new Error('文字时刻不能附带媒体')
      if (!content.trim()) {
        throw new Error(this.chain.kind === 'standard' ? '请写一句话，或保留至少一张照片/视频' : '请填写结构化字段或写一句话')
      }
    } else if (mediaKind === 'video') {
      if (mediaIds.length !== 1) throw new Error('视频时刻必须包含 1 个视频')
    } else if (mediaKind === 'media') {
      if (mediaIds.length < 1 || mediaIds.length > MOMENT_MAX_PHOTOS) {
        throw new Error('图文时刻需要 1 到 ' + MOMENT_MAX_PHOTOS + ' 张照片')
      }
    } else {
      throw new Error('不支持的时刻类型')
    }

    const body: MomentPayload = {
      'type': mediaKind,
      'content': content,
      'happenedAt': this.happenedAtIso(),
      'happenedTzOffset': this.tzOffset(),
      'isBackfill': this.isBackfill(nowMs),
      'mediaIds': mediaIds,
      'kind': this.chain.kind,
      'tagIds': this.chain.tagIds.slice(),
      'payload': Object.keys(this.chain.payload).length > 0 ? this.chain.payload : null
    }
    if (this.chain.people.length > 0) {
      body['personIds'] = this.chain.people.map((p: MomentPerson) => p.id)
    }
    const place = this.placePayload()
    if (place) {
      body['place'] = place
    }
    if (mediaKind === 'video' && posterMediaId) {
      body['posterMediaId'] = posterMediaId
    }
    return body
  }
}

const MOMENT_ERROR_COPY: Record<string, string> = {
  UNAUTHORIZED: 'Moment AppKey 无效或已失效，请在设置中重新配置',
  CHAIN_NOT_FOUND: '看不到这条时光链，可能已被删除或无访问权限',
  CHAIN_ROLE_INSUFFICIENT: '你在这条时光链没有发布权限（需要主理人或编辑角色）',
  MEDIA_NOT_FOUND: '上传的媒体已过期或不存在，请重试发布',
  MEDIA_TOO_LARGE: '媒体文件超出 Moment 大小限制',
  MEDIA_INVALID: '媒体格式或状态无效，请重试',
  MEDIA_COUNT_INVALID: '照片或视频数量不符合 Moment 限制',
  MEDIA_NOT_ALLOWED: '当前时刻类型不支持附带该媒体',
  MEDIA_MISMATCH: '媒体上传校验不一致，请重试',
  CONTENT_REQUIRED: '请先写一句话再发布',
  VALIDATION_ERROR: '部分字段不符合要求，请检查后重试',
  MOMENT_PAYLOAD_INVALID: '结构化内容与当前时光链模板不匹配，请检查必填项',
  TEMPLATE_NOT_FOUND: '所选模板不可用，请刷新重试',
  TAG_NOT_IN_CHAIN: '有标签不属于当前时光链，请刷新标签后重试',
  TAG_EXISTS: '该标签已存在',
  TAG_LIMIT_REACHED: '当前时光链标签数已达上限（100 个）',
  PERSON_NOT_IN_CHAIN: '有人物不属于当前时光链，请刷新人物后重试',
  PERSON_NAME_CONFLICT: '已有同名人物',
  PERSON_USER_NOT_IN_CHAIN: '该成员已不在当前时光链',
  RATE_LIMITED: '请求过于频繁，请稍后再试',
  NETWORK_ERROR: '无法连接到 Moment 服务，请检查网络和 HTTPS 地址'
}

const FIELD_HINT: Record<string, string> = {
  content: '正文长度或内容不合规',
  tagIds: '标签选择有误',
  personIds: '人物选择有误',
  place: '地点信息有误',
  kind: '记录类型有误',
  payload: '模板结构化字段缺少必填项或格式有误',
  happenedAt: '发生时间格式有误',
  happenedTzOffset: '时区偏移有误',
  mediaIds: '媒体附件有误',
  posterMediaId: '视频封面有误',
  name: '名称长度不合规',
  template: '模板不可用'
}

interface ValidationIssue {
  message?: string
  path?: (string | number)[]
}

export function momentErrorText(err: Error): string {
  const code = err.message || ''
  if (err instanceof MomentRequestError && code === 'VALIDATION_ERROR' && Array.isArray(err.details)) {
    const hints: string[] = []
    const issues = err.details as ValidationIssue[]
    for (let i = 0; i < issues.length; i++) {
      const issue = issues[i]
      if (!issue || typeof issue !== 'object') continue
      const mapped = typeof issue.message === 'string' ? MOMENT_ERROR_COPY[issue.message] : undefined
      const field = Array.isArray(issue.path) && issue.path.length > 0 ? String(issue.path[0]) : ''
      const hint = mapped || FIELD_HINT[field] || ''
      if (hint && !hints.includes(hint)) hints.push(hint)
    }
    if (hints.length > 0) return hints.join('；')
  }
  if (MOMENT_ERROR_COPY[code]) return MOMENT_ERROR_COPY[code]
  if (err instanceof MomentRequestError) {
    if (err.status === 401) return MOMENT_ERROR_COPY['UNAUTHORIZED']
    if (err.status === 403) return MOMENT_ERROR_COPY['CHAIN_ROLE_INSUFFICIENT']
    if (err.status === 413) return MOMENT_ERROR_COPY['MEDIA_TOO_LARGE']
    if (err.status === 429) return MOMENT_ERROR_COPY['RATE_LIMITED']
  }
  if (code === 'HTTP_401' || code === 'AuthorizationRequiredError') return MOMENT_ERROR_COPY['UNAUTHORIZED']
  if (code === 'HTTP_403') return MOMENT_ERROR_COPY['CHAIN_ROLE_INSUFFICIENT']
  if (code === 'HTTP_413') return MOMENT_ERROR_COPY['MEDIA_TOO_LARGE']
  if (code === 'HTTP_429') return MOMENT_ERROR_COPY['RATE_LIMITED']
  if (/[\u4e00-\u9fa5]/.test(code) && code.length < 120) return code
  return 'Moment 请求未完成，请稍后重试'
}
