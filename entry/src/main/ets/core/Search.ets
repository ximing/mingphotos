import { AccessDeniedError, Batch, Frame, PAGE_SIZE, PhotoAlbum, Photos, SessionExpiredError, explain, form, frameFrom, isSpaceDeniedCode } from './Library'
import type { Transport } from './Library'
import { browse, dateQuery, inside } from './Discovery'
import type { TimeWindow } from './Discovery'
import { SmartView, smartTitle } from './Smart'
import type { Library } from './Media'

export type SearchScope = 'media' | 'people' | 'places' | 'tags' | 'mine' | 'received'

export class SearchQuery {
  text: string
  keyword: string = ''
  ranges: TimeWindow[] = []
  kind: string

  constructor(value: string, kind: string) {
    this.kind = kind
    this.text = value.trim()
    const words: string[] = []
    for (const word of this.text.split(/\s+/)) {
      const date = dateQuery(word)
      if (date.length) this.ranges.push(date[0])
      else if (word) words.push(word)
    }
    this.keyword = words.join(' ')
  }

  // A NAS keyword hit may come from a tag, place or person, not the filename.
  filter(frames: Frame[], local: boolean): Frame[] {
    const words = local && this.keyword ? this.keyword.toLowerCase().split(' ') : []
    return browse(frames, '', this.kind).filter((f: Frame) =>
      (!this.ranges.length || inside(f.stamp, this.ranges)) &&
      words.every((w: string) => f.name.toLowerCase().includes(w)))
  }
}

export async function keywordPage(api: Photos, wire: Transport, team: boolean, keyword: string,
  offset: number): Promise<Batch> {
  if (!keyword.trim() || !Number.isSafeInteger(offset) || offset < 0) throw new Error('请重新输入关键词')
  const args: Record<string, string> = {}
  args['api'] = team ? 'SYNO.FotoTeam.Search.Search' : 'SYNO.Foto.Search.Search'
  args['method'] = 'list_item'
  args['version'] = '7'
  args['keyword'] = JSON.stringify(keyword)
  args['offset'] = String(offset)
  args['limit'] = String(PAGE_SIZE)
  args['sort_by'] = '"takentime"'
  args['sort_direction'] = '"desc"'
  args['additional'] = '["thumbnail","resolution","video_meta"]'
  let reply = await wire.post(api.mediaEndpoint(), api.headers(), form(args))
  if (!reply.success && [103, 104, 120].includes(reply.error?.code ?? 0)) {
    args['version'] = '1'
    reply = await wire.post(api.mediaEndpoint(), api.headers(), form(args))
  }
  if (!reply.success) {
    const code = reply.error?.code ?? 0
    if ([106, 107, 119].includes(code)) throw new SessionExpiredError()
    if (isSpaceDeniedCode(code)) throw new AccessDeniedError(explain(code, false))
    if ([102, 103, 104, 120].includes(code)) throw new Error('此版本的群晖不支持关键词搜索，请试试按日期查找')
    throw new Error(explain(code, false))
  }
  const rows = reply.data?.list
  if (!Array.isArray(rows)) throw new Error('无法识别群晖返回的搜索结果')
  const page = new Batch()
  page.count = rows.length
  page.more = page.count >= PAGE_SIZE
  for (const row of rows) {
    if (row && Number.isSafeInteger(row.id) && row.id > 0) page.frames.push(frameFrom(row, team))
  }
  return page
}

export class NameHit {
  key: string = ''
  title: string = ''
  subtitle: string = ''
  cover?: Frame
  album?: PhotoAlbum
  view?: SmartView
}

export class NamedPage {
  hits: NameHit[] = []
  count: number = 0
  more: boolean = false
}

export async function searchNames(lib: Library, scope: SearchScope, team: boolean, value: string,
  offset: number): Promise<NamedPage> {
  const words = value.trim().toLowerCase().split(/\s+/)
  const result = new NamedPage()
  if (scope === 'mine' || scope === 'received') {
    const page = await lib.albums(scope === 'received', offset)
    result.count = page.count
    result.more = page.more
    for (const album of page.albums) {
      if (!words.every((word: string) => album.name.toLowerCase().includes(word))) continue
      const hit = new NameHit()
      hit.key = scope + album.id
      hit.title = album.name
      hit.subtitle = album.subtitle()
      hit.cover = album.cover
      hit.album = album
      result.hits.push(hit)
    }
  } else if (scope !== 'media') {
    const page = await lib.smart.groups(new SmartView(scope, team), offset)
    result.count = page.count
    result.more = page.more
    for (const group of page.groups) {
      const name = (group.name + ' ' + group.region).toLowerCase()
      if (!words.every((word: string) => name.includes(word))) continue
      const hit = new NameHit()
      hit.key = scope + group.id
      hit.title = group.name
      hit.subtitle = (group.region || smartTitle(scope)) + (group.count >= 0 ? ' · ' + group.count + ' 项' : '')
      hit.cover = group.cover
      hit.view = new SmartView(scope, team, group)
      result.hits.push(hit)
    }
  }
  return result
}

// Scoped searches only walk the selected collection. Advance by the raw page
// size even if the type or date filter removes every item in this page.
export async function searchMedia(lib: Library, team: boolean, album: PhotoAlbum, smart: SmartView,
  folder: number, query: SearchQuery, offset: number): Promise<Batch> {
  let page: Batch
  let local = true
  if (album.id) {
    page = await lib.albumItems(album.id, offset, album.received)
  } else if (smart.items()) {
    page = await lib.smart.items(smart, offset)
  } else if (folder >= 0) {
    const id = folder || (await lib.gallery.folders(team, 0, 0)).id
    page = await lib.gallery.files(team, id, offset)
  } else if (query.keyword && lib.api && lib.wire) {
    page = await keywordPage(lib.api, lib.wire, team, query.keyword, offset)
    local = false
  } else if (query.ranges.length) {
    page = await lib.dates(team, query.ranges, offset)
  } else {
    page = await lib.page(team, query.kind === 'video', offset)
  }
  const result = new Batch()
  result.count = page.count
  result.more = page.more
  result.frames = query.filter(page.frames, local)
  return result
}
