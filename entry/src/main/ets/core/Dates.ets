import type { TimeWindow } from './Discovery'
import { inside } from './Discovery'
import { AccessDeniedError, Batch, Photos, form, frameFrom, explain, PAGE_SIZE, SessionExpiredError, isSpaceDeniedCode } from './Library'
import { Wire } from './Wire'

export async function byDate(api: Photos, wire: Wire, origin: string,
  team: boolean, ranges: TimeWindow[], offset: number, limit: number = PAGE_SIZE): Promise<Batch> {
  const args: Record<string, string> = {}
  args['api'] = team ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item'
  args['version'] = '7'
  args['method'] = 'list_with_filter'
  args['time'] = JSON.stringify(ranges)
  args['sort_by'] = '"takentime"'
  args['sort_direction'] = '"desc"'
  args['limit'] = String(limit)
  args['offset'] = String(offset)
  args['additional'] = limit < PAGE_SIZE ? '["thumbnail"]' : '["thumbnail","resolution","video_meta"]'
  const url = origin + '/webapi/entry.cgi'
  let result = await wire.post(url, api.headers(), form(args))
  if (!result.success && [103, 104, 120].includes(result.error?.code ?? 0)) {
    args['version'] = '2'
    result = await wire.post(url, api.headers(), form(args))
  }
  if (!result.success) {
    const code = result.error?.code ?? 0
    if ([106, 107, 119].includes(code)) throw new SessionExpiredError(explain(code, false))
    if (isSpaceDeniedCode(code)) throw new AccessDeniedError(explain(code, false))
    throw new Error(explain(code, false))
  }
  const rows = result.data?.list
  if (!Array.isArray(rows)) throw new Error('当前相册暂不支持按日期查找')
  const page = new Batch()
  page.count = rows.length
  page.more = rows.length >= limit
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || row.id < 1) continue
    if (!inside(row.time, ranges)) throw new Error('此版本群晖未按指定日期筛选')
    page.frames.push(frameFrom(row, team))
  }
  return page
}
