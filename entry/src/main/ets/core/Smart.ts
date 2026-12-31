import { AccessDeniedError, Batch, Frame, Photos, PAGE_SIZE, SessionExpiredError, explain, form, frameFrom, isSpaceDeniedCode, sampleFrames } from './Library'
import type { PhotoRow, Transport } from './Library'

export type SmartKind = '' | 'recent' | 'people' | 'places' | 'tags'

export function smartTitle(kind: SmartKind): string {
  if (kind === 'recent') return '最近添加'
  if (kind === 'people') return '人物'
  if (kind === 'places') return '位置'
  return kind === 'tags' ? '标签' : ''
}

export class SmartGroup {
  id: number = 0
  name: string = ''
  region: string = ''
  count: number = -1
  cover?: Frame
}

export class SmartPage {
  groups: SmartGroup[] = []
  count: number = 0
  more: boolean = false
}

// Keep the space and category together when opening a group and returning.
export class SmartView {
  kind: SmartKind
  team: boolean
  group?: SmartGroup
  constructor(kind: SmartKind = '', team: boolean = false, group?: SmartGroup) {
    this.kind = kind
    this.team = team
    this.group = group
  }

  items(): boolean { return this.kind === 'recent' || !!this.group }
  title(): string { return this.group?.name || smartTitle(this.kind) }
  subtitle(): string {
    const space = this.team ? '共享空间' : '个人空间'
    if (this.kind === 'recent') return space + ' · 近 30 天'
    if (!this.group) return space
    return smartTitle(this.kind) + ' · ' + space + (this.group.count >= 0 ? ' · ' + this.group.count + ' 项' : '')
  }

  back(): SmartView {
    return this.group ? new SmartView(this.kind, this.team) : new SmartView()
  }
}

interface GroupRow {
  id: number
  name?: string
  show?: boolean
  cover?: number
  item_count?: number
  country?: string
  first_level?: string
  second_level?: string
  additional?: GroupDetails
}
interface GroupDetails { thumbnail?: GroupThumb }
interface GroupThumb { unit_id?: number; face_id?: number; cache_key?: string }

function clean(value?: string): string {
  return typeof value === 'string' ? value.trim() : ''
}

function groupFrom(row: GroupRow, view: SmartView): SmartGroup {
  const group = new SmartGroup()
  group.id = row.id
  group.name = clean(row.name)
  const count = row.item_count ?? -1
  if (Number.isSafeInteger(count) && count >= 0) group.count = count
  if (view.kind === 'places') {
    const parts = [clean(row.country), clean(row.first_level), clean(row.second_level)]
    group.name = group.name || parts[2] || parts[1] || parts[0]
    group.region = parts.filter((part: string, index: number) =>
      !!part && part !== group.name && parts.indexOf(part) === index).join(' · ')
  }
  if (!group.name) group.name = '未命名' + smartTitle(view.kind) + ' ' + row.id
  const thumb = row.additional?.thumbnail
  // Browse.Person.cover identifies a cropped face. Its ID is independent
  // of both the group ID used for filtering and a regular photo unit ID.
  const face = view.kind === 'people' ? row.cover || thumb?.face_id || 0 : 0
  const portrait = Number.isSafeInteger(face) && face > 0
  const id = portrait ? face : thumb?.unit_id ?? 0
  if (Number.isSafeInteger(id) && id > 0) {
    const cover = new Frame()
    cover.portrait = portrait
    cover.id = id
    cover.unitId = portrait ? 0 : id
    cover.cache = clean(thumb?.cache_key)
    cover.team = view.team
    cover.name = group.name
    group.cover = cover
  }
  return group
}

function checkOffset(offset: number): void {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('请刷新智能相册')
}

export class SmartAlbums {
  private api?: Photos
  private wire?: Transport
  constructor(api?: Photos, wire?: Transport) {
    this.api = api
    this.wire = wire
  }

  private async rows(args: Record<string, string>, kind: SmartKind): Promise<PhotoRow[]> {
    const api = this.api
    const wire = this.wire
    if (!api || !wire) throw new Error('请重新连接群晖')
    let reply = await wire.post(api.mediaEndpoint(), api.headers(), form(args))
    // Only retry the same scoped request. In particular, never turn an
    // unsupported people/tag filter into a plain item listing.
    const personItems = kind === 'people' && !!args['person_id']
    if (!reply.success && reply.error?.code === 104 && (kind === 'recent' || personItems)) {
      args['version'] = personItems ? '2' : '1'
      reply = await wire.post(api.mediaEndpoint(), api.headers(), form(args))
    }
    if (!reply.success) {
      const code = reply.error?.code ?? 0
      if ([106,107,119].includes(code)) throw new SessionExpiredError(explain(code, false))
      if (isSpaceDeniedCode(code)) throw new AccessDeniedError('当前账号没有查看此空间的权限')
      if ([101,102,103,104,120].includes(code)) throw new Error('当前群晖不支持此分类，请检查 Photos 版本和设置')
      throw new Error(explain(code, false))
    }
    const rows = reply.data?.list
    if (!Array.isArray(rows)) throw new Error('无法识别群晖返回的智能相册')
    return rows
  }

  // Only fetch enough metadata to fill the four cells. Some Photos versions
  // supply no unit thumbnail for a tag or place. Ask that group for one item.
  async covers(view: SmartView, active: () => boolean = () => true): Promise<Frame[]> {
    if (view.group || !view.kind) return []
    if (view.kind === 'recent') return (await this.items(view, 0, 4)).frames.slice(0, 4)
    const groups = (await this.groups(view, 0, 4)).groups.slice(0, 4)
    const covers: Frame[] = []
    const seen = new Set<string>()
    for (const group of groups) {
      if (!active()) return []
      let cover = group.cover
      if (!cover && view.kind !== 'people' && group.count !== 0) {
        try {
          const groupView = new SmartView(view.kind, view.team, group)
          cover = (await this.items(groupView, 0, 1)).frames[0]
        } catch (e) {
          if (e instanceof SessionExpiredError) throw e
          continue
        }
      }
      if (!cover || seen.has(cover.key())) continue
      seen.add(cover.key())
      covers.push(cover)
    }
    return covers
  }

  async groups(view: SmartView, offset: number, limit: number = PAGE_SIZE): Promise<SmartPage> {
    checkOffset(offset)
    if (view.items() || !view.kind) throw new Error('请选择人物、位置或标签')
    const args: Record<string, string> = {method: 'list', version: '1',
      limit: String(limit), offset: String(offset), additional: '["thumbnail"]'}
    if (view.kind === 'people') {
      args['api'] = view.team ? 'SYNO.FotoTeam.Browse.Person' : 'SYNO.Foto.Browse.Person'
      args['show_more'] = 'false'
      args['show_hidden'] = 'false'
    } else if (view.kind === 'places') {
      args['api'] = view.team ? 'SYNO.FotoTeam.Browse.Geocoding' : 'SYNO.Foto.Browse.Geocoding'
    } else if (view.kind === 'tags') {
      args['api'] = view.team ? 'SYNO.FotoTeam.Browse.GeneralTag' : 'SYNO.Foto.Browse.GeneralTag'
    } else throw new Error('无效的分类')
    if (!this.api) return demoGroups(view, offset)
    const rows: GroupRow[] = await this.rows(args, view.kind)
    const page = new SmartPage()
    page.count = rows.length
    page.more = page.count >= limit
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || row.show === false) continue
      page.groups.push(groupFrom(row, view))
    }
    return page
  }

  async items(view: SmartView, offset: number, limit: number = PAGE_SIZE): Promise<Batch> {
    checkOffset(offset)
    const args: Record<string, string> = {
      api: view.team ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item',
      method: 'list', version: '2', offset: String(offset), limit: String(limit),
      additional: limit < PAGE_SIZE ? '["thumbnail"]' : '["thumbnail","resolution","video_meta"]',
      sort_direction: '"desc"'
    }
    if (view.kind === 'recent') {
      args['api'] = view.team ? 'SYNO.FotoTeam.Browse.RecentlyAdded' : 'SYNO.Foto.Browse.RecentlyAdded'
      args['version'] = '6'
    } else {
      const id = view.group?.id ?? 0
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请选择有效的分组')
      args['sort_by'] = '"takentime"'
      if (view.kind === 'places') {
        // Geocoding.list returns place IDs, distinct from the search tree IDs.
        args['geocoding_id'] = String(id)
      } else if (view.kind === 'people') {
        // A single person is a collection. Its key is the Browse.Person ID,
        // not the face used for the portrait or a search filter array.
        args['version'] = '7'
        args['person_id'] = String(id)
      } else if (view.kind === 'tags') {
        args['method'] = 'list_with_filter'
        args['general_tag'] = JSON.stringify([id])
        args['general_tag_policy'] = '"or"'
      } else throw new Error('无效的分类')
    }
    if (!this.api) return demoItems(view, offset)
    const rows = await this.rows(args, view.kind)
    if (view.kind === 'people' && offset === 0 && !rows.length && (view.group?.count ?? 0) > 0) {
      throw new Error('群晖显示此人物有照片，但没有返回内容。请重新载入或返回刷新人物列表。')
    }
    const page = new Batch()
    page.count = rows.length
    page.more = page.count >= limit
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || row.id < 1) continue
      const frame = frameFrom(row, view.team)
      if (view.kind === 'recent') {
        const value = Number(row.indexed_time)
        if (Number.isFinite(value) && value > 0) frame.addedAt = value < 1e11 ? value * 1000 : value
      }
      page.frames.push(frame)
    }
    if (page.count && !page.frames.length) throw new Error('无法识别此分类的照片')
    return page
  }
}

// Offline covers use the bundled scenes and illustrated avatars only.
function demoGroups(view: SmartView, offset: number): SmartPage {
  const page = new SmartPage()
  if (offset) return page
  const names = view.kind === 'people' ? ['小夏', '阿远', '安安', '小林'] :
    view.kind === 'places' ? ['青岛', '大理', '千岛湖', '霞浦'] : ['日落', '旅行', '山林', '海边']
  for (let i = 0; i < names.length; i++) {
    const group = new SmartGroup()
    group.id = i + 1
    group.name = names[i]
    const samples = demoItems(new SmartView(view.kind, false, group), 0).frames
    group.count = samples.length
    if (view.kind === 'people') {
      const portrait = new Frame()
      portrait.id = group.id
      portrait.name = group.name
      portrait.sample = i + 1
      portrait.portrait = true
      group.cover = portrait
    } else {
      group.cover = samples[0]
    }
    page.groups.push(group)
  }
  page.count = page.groups.length
  return page
}

function demoItems(view: SmartView, offset: number): Batch {
  const page = new Batch()
  if (offset) return page
  const now = new Date()
  const sample = sampleFrames(now)
  if (view.kind === 'recent') {
    page.frames = [sample[5], sample[0], sample[3], sample[2], sample[4], sample[1]]
    page.frames.forEach((f: Frame, i: number) => { f.addedAt = now.getTime() - Math.floor(i / 3) * 86400000 })
  } else {
    const lists = view.kind === 'people' ? [[1,3,4],[0,2,3],[2,5],[0,1]] :
      view.kind === 'places' ? [[0,2],[3,4],[1],[5]] : [[5,0],[2,1,5],[4,3],[0,3]]
    const indices = lists[(view.group?.id ?? 0) - 1] ?? []
    page.frames = indices.map((i: number) => sample[i])
  }
  page.count = page.frames.length
  return page
}
