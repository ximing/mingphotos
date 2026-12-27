import { Photos, form, explain, SessionExpiredError } from './Library'
import type { PhotoRow, Transport, ResultData } from './Library'
import type { TimeWindow } from './Discovery'
import type { PhotoSource } from './Sync'

interface Directory {
  id: number
  name: string
}
interface DirectoryData {
  folder?: Directory
}

// The mobile viewer may be showing Shared Space or an invitation. Backup
// always uses this account's personal space, independent of the visible tab.
export class PersonalPhotos implements PhotoSource {
  private api: Photos
  private wire: Transport
  constructor(api: Photos, wire: Transport) {
    this.api = api
    this.wire = wire
  }

  private async read(args: Record<string, string>): Promise<ResultData> {
    let reply = await this.wire.post(this.api.mediaEndpoint(), this.api.headers(), form(args))
    if (!reply.success && args['version'] === '7' && [103, 104, 120].includes(reply.error?.code ?? 0)) {
      args['version'] = '2'
      reply = await this.wire.post(this.api.mediaEndpoint(), this.api.headers(), form(args))
    }
    if (!reply.success) {
      const code = reply.error?.code ?? 0
      if ([106, 107, 119].includes(code)) throw new SessionExpiredError()
      throw new Error(explain(code, false))
    }
    if (!reply.data) throw new Error('无法确认群晖照片索引')
    return reply.data
  }

  async page(offset: number, ranges: TimeWindow[] = []): Promise<PhotoRow[]> {
    const args: Record<string, string> = {
      api: 'SYNO.Foto.Browse.Item', version: '7', method: 'list_with_filter',
      offset: String(offset), limit: '500', sort_by: '"takentime"', sort_direction: '"desc"',
      additional: '["thumbnail"]'
    }
    if (ranges.length) args['time'] = JSON.stringify(ranges)
    const data = await this.read(args)
    if (!Array.isArray(data.list)) throw new Error('无法读取个人空间照片列表')
    return data.list
  }

  async folder(id: number): Promise<string> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无法确认群晖文件夹')
    const data = await this.read({
      api: 'SYNO.Foto.Browse.Folder', version: '2', method: 'get', id: String(id)
    }) as DirectoryData
    if (!data.folder || data.folder.id !== id || typeof data.folder.name !== 'string') {
      throw new Error('无法确认群晖文件夹路径')
    }
    return data.folder.name
  }
}
