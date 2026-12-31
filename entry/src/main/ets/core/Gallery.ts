import { AccessDeniedError, Batch, Frame, PAGE_SIZE, Photos, SessionExpiredError, explain, form, frameFrom, isSpaceDeniedCode } from './Library'
import type { ResultData, Transport } from './Library'
import type { TimeWindow } from './Discovery'

export type PhotoMode = 'year' | 'month' | 'day' | 'folder'

export class PhotoFolder {
  id: number = 0
  name: string = ''
  covers: Frame[] = []
}

export class FolderPage {
  id: number = 0
  folders: PhotoFolder[] = []
  count: number = 0
  more: boolean = false
}

// Tapping a representative picture drills down. The four mode buttons always
// lead to the top of that mode. Back retraces only the drill-down steps.
export class PhotoView {
  mode: PhotoMode
  stamp: number
  folder?: PhotoFolder
  parent?: PhotoView
  constructor(mode: PhotoMode = 'day', stamp: number = 0, folder?: PhotoFolder, parent?: PhotoView) {
    this.mode = mode
    this.stamp = stamp
    this.folder = folder
    this.parent = parent
  }

  zoom(stamp: number): PhotoView {
    return new PhotoView(this.mode === 'year' ? 'month' : 'day', stamp, undefined, this)
  }

  enter(folder: PhotoFolder): PhotoView {
    return new PhotoView('folder', 0, folder, this)
  }

  // Start at the selected month/day and keep scrolling into older pictures.
  ranges(): TimeWindow[] {
    if (!this.stamp || this.stamp < 0 || (this.mode !== 'month' && this.mode !== 'day')) return []
    const date = new Date(this.stamp * 1000)
    const end = this.mode === 'month' ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) :
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
    return [{ start_time: 0, end_time: end / 1000 - 1 }]
  }
}

export class PhotoMonth {
  month: number
  start_time: number
  end_time: number
  count: number = 0
  constructor(year: number, month: number) {
    this.month = month
    this.start_time = Date.UTC(year, month - 1, 1) / 1000
    this.end_time = Date.UTC(year, month, 1) / 1000 - 1
  }
}

export class PhotoYear {
  year: number
  count: number = 0
  months: PhotoMonth[] = []
  constructor(year: number) { this.year = year }
}

// Reserve the final geometry from Timeline.get before fetching any images.
// Each response only fills its own slots. Failed months keep the same height.
export function yearSlots(year: PhotoYear): number[] {
  const stamps: number[] = []
  for (const month of year.months) {
    for (let i = 0; i < Math.min(month.count, 4); i++) stamps.push(month.start_time)
  }
  return stamps
}

interface DateCount { year: number; month: number; day: number; item_count: number }
interface Section { list: DateCount[] }
interface FolderThumb { unit_id?: number; cache_key?: string }
interface FolderExtra { thumbnail?: FolderThumb[] }
interface Directory { id: number; parent?: number; name?: string; additional?: FolderExtra }
interface BrowseData { section?: Section[]; folder?: Directory; list?: Directory[] }

function calendar(sections: Section[]): PhotoYear[] {
  const years = new Map<number, PhotoYear>()
  for (const section of sections) {
    if (!Array.isArray(section?.list)) throw new Error('无法识别群晖日期索引')
    for (const day of section.list) {
      if (!day || !Number.isInteger(day.year) || day.year < 1 || !Number.isInteger(day.month) ||
        day.month < 1 || day.month > 12 || !Number.isSafeInteger(day.item_count) || day.item_count < 1) continue
      let year = years.get(day.year)
      if (!year) {
        year = new PhotoYear(day.year)
        years.set(day.year, year)
      }
      let month = year.months.find((m: PhotoMonth) => m.month === day.month)
      if (!month) {
        month = new PhotoMonth(day.year, day.month)
        year.months.push(month)
      }
      month.count += day.item_count
      year.count += day.item_count
    }
  }
  const sorted = Array.from(years.values()).sort((a: PhotoYear, b: PhotoYear) => b.year - a.year)
  for (const y of sorted) y.months.sort((a: PhotoMonth, b: PhotoMonth) => b.month - a.month)
  return sorted
}

function folderEntry(row: Directory, team: boolean): PhotoFolder {
  const dir = new PhotoFolder()
  dir.id = row.id
  const path = typeof row.name === 'string' ? row.name.replace(/\/+$/, '') : ''
  dir.name = path.slice(path.lastIndexOf('/') + 1) || '未命名文件夹'
  const list = row.additional?.thumbnail
  if (Array.isArray(list)) {
    for (const thumb of list.slice(0, 4)) {
      const id = thumb?.unit_id ?? 0
      if (!Number.isSafeInteger(id) || id < 1) continue
      const frame = new Frame()
      frame.id = id
      frame.unitId = id
      frame.cache = thumb.cache_key ?? ''
      frame.team = team
      dir.covers.push(frame)
    }
  }
  return dir
}

export class Gallery {
  private api?: Photos
  private wire?: Transport
  private samples: Frame[]
  constructor(api?: Photos, wire?: Transport, samples: Frame[] = []) {
    this.api = api
    this.wire = wire
    this.samples = samples
  }

  private async request(args: Record<string, string>, legacy: string = ''): Promise<ResultData | BrowseData> {
    const api = this.api
    const wire = this.wire
    if (!api || !wire) throw new Error('请重新连接')
    let result = await wire.post(api.mediaEndpoint(), api.headers(), form(args))
    if (!result.success && legacy && result.error?.code === 104) {
      args['version'] = legacy
      result = await wire.post(api.mediaEndpoint(), api.headers(), form(args))
    }
    if (!result.success) {
      const code = result.error?.code ?? 0
      if ([106, 107, 119].includes(code)) throw new SessionExpiredError(explain(code, false))
      if (isSpaceDeniedCode(code)) throw new AccessDeniedError('没有此空间或文件夹的读取权限')
      throw new Error(explain(code, false))
    }
    if (!result.data) throw new Error('无法识别群晖返回的内容')
    return result.data
  }

  async years(team: boolean): Promise<PhotoYear[]> {
    if (!this.api) {
      const dates = this.samples.map((f: Frame): DateCount => {
        const d = new Date(f.stamp * 1000)
        return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), item_count: 1 }
      })
      return calendar([{ list: dates }])
    }
    const data = await this.request({
      api: team ? 'SYNO.FotoTeam.Browse.Timeline' : 'SYNO.Foto.Browse.Timeline', version: '6', method: 'get',
      sort_by: '"takentime"', sort_direction: '"desc"'
    }, '1') as BrowseData
    if (!Array.isArray(data.section)) throw new Error('群晖没有返回日期索引，请切换到月或日')
    return calendar(data.section)
  }

  async folders(team: boolean, folder: number, offset: number): Promise<FolderPage> {
    if (!Number.isSafeInteger(folder) || folder < 0 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('请返回上一级重新打开文件夹')
    }
    if (!this.api) return this.demoFolders(folder, offset)
    const api = team ? 'SYNO.FotoTeam.Browse.Folder' : 'SYNO.Foto.Browse.Folder'
    const page = new FolderPage()
    page.id = folder
    if (!folder) {
      // ID 0 addresses the virtual root. Browse.Item requires its actual ID.
      const root = await this.request({ api: api, method: 'get', version: '2', id: '0' }) as BrowseData
      page.id = root.folder?.id ?? 0
      if (!Number.isSafeInteger(page.id) || page.id <= 0) throw new Error('群晖没有返回根文件夹')
    }
    const data = await this.request({ api: api, method: 'list', version: '2', id: String(page.id),
      offset: String(offset), limit: String(PAGE_SIZE), additional: '["thumbnail"]' }) as BrowseData
    if (!Array.isArray(data.list)) throw new Error('无法读取子文件夹')
    page.count = data.list.length
    page.more = page.count >= PAGE_SIZE
    for (const row of data.list) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || row.id === page.id) continue
      if (row.parent !== undefined && row.parent !== page.id) continue
      page.folders.push(folderEntry(row, team))
    }
    return page
  }

  async files(team: boolean, folder: number, offset: number): Promise<Batch> {
    if (!Number.isSafeInteger(folder) || folder <= 0 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('文件夹不可用，请返回重试')
    }
    const page = new Batch()
    if (!this.api) {
      const indices = folder === 2 ? [0, 2] : folder === 3 ? [1, 3] : folder === 4 ? [4, 5] : []
      if (!offset) page.frames = indices.map((i: number) => this.samples[i])
      page.count = page.frames.length
      return page
    }
    const data = await this.request({
      api: team ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item', version: '7', method: 'list',
      folder_id: String(folder), limit: String(PAGE_SIZE), offset: String(offset),
      sort_by: '"takentime"', sort_direction: '"desc"', additional: '["thumbnail","resolution","video_meta"]'
    }, '2') as ResultData
    if (!Array.isArray(data.list)) throw new Error('无法读取文件夹中的照片')
    page.count = data.list.length
    page.more = page.count >= PAGE_SIZE
    for (const row of data.list) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0) continue
      if (row.folder_id !== undefined && row.folder_id !== folder) throw new Error('群晖未按指定文件夹筛选')
      page.frames.push(frameFrom(row, team))
    }
    return page
  }

  private demoFolders(folder: number, offset: number): FolderPage {
    const page = new FolderPage()
    page.id = folder || 1
    if (offset) return page
    const ids = page.id === 1 ? [2, 3] : page.id === 2 ? [4] : []
    for (const id of ids) {
      const dir = new PhotoFolder()
      dir.id = id
      dir.name = id === 2 ? '旅行' : id === 3 ? '随手拍' : '日落'
      const samples = id === 2 ? [0, 2, 4, 5] : id === 3 ? [1, 3] : [4, 5]
      dir.covers = samples.map((i: number) => this.samples[i])
      page.folders.push(dir)
    }
    page.count = page.folders.length
    return page
  }
}
