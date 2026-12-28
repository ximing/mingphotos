import { deviceInfo } from '@kit.BasicServicesKit'
import { fileIo as fs, hash } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'
import { Photos, form, explain } from './Library'
import { PersonalStation } from './NasBackup'
import { Wire } from './Wire'
import { deviceLabel, maxRecordBytes, recordRoot, validDevice, validPart } from './Recovery'
import type { RecordFiles, SavedDevice } from './Recovery'
import type { AssetFile } from './Asset'

interface Modified {
  mtime?: number
}
interface Attributes {
  time?: Modified
  size?: number
}
interface LogItem {
  name: string
  isdir: boolean
  path: string
  additional?: Attributes
}
interface LogPage {
  total: number
  offset: number
  files: LogItem[]
}

function folder(id: string): string {
  if (!validDevice(id)) throw new Error('无法确认记录目录')
  return recordRoot + '/' + id
}

function digest(data: Uint8Array): string {
  const sha = hash.createHash('sha256')
  sha.update(data.slice().buffer as ArrayBuffer)
  return sha.digest().toLowerCase()
}

export class PersonalRecords implements RecordFiles {
  private api: Photos
  private wire: Wire
  private cache: string

  constructor(api: Photos, wire: Wire, cache: string) {
    this.api = api
    this.wire = wire
    this.cache = cache
  }

  newId(): string {
    const model = (deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS')
      .replace(/[^a-zA-Z0-9]+/g, '_').slice(0,32).replace(/^_+|_+$/g, '') || 'HarmonyOS'
    return 'yr-' + model + '-' + util.generateRandomUUID().replace(/-/g, '').toLowerCase()
  }

  private async list(path: string, active: () => boolean, allowEmpty: boolean = false): Promise<LogItem[]> {
    const result: LogItem[] = []
    const seen = new Set<string>()
    let total = -1
    while (true) {
      if (!active()) throw new Error('请保持前台和网络连接后重试')
      const reply = await this.wire.post(this.api.mediaEndpoint(), this.api.headers(), form({
        api: 'SYNO.FileStation.List', version: '2', method: 'list', folder_path: JSON.stringify(path),
        offset: String(result.length), limit: '200', sort_by: '"name"', sort_direction: '"asc"',
        additional: '["time","size"]'
      }))
      if (!reply.success) {
        if ((path === recordRoot || allowEmpty) && !result.length && reply.error?.code === 408) return []
        throw new Error(explain(reply.error?.code ?? 0, false))
      }
      const page = reply.data as LogPage
      if (!page || !Array.isArray(page.files) || page.offset !== result.length ||
        !Number.isSafeInteger(page.total) || page.total < result.length + page.files.length ||
        (total >= 0 && total !== page.total)) throw new Error('群晖记录列表不完整，请重试')
      total = page.total
      for (const item of page.files) {
        if (!item || !item.name || item.path !== path + '/' + item.name || seen.has(item.name)) {
          throw new Error('群晖记录列表发生变化，请重试')
        }
        seen.add(item.name)
        result.push(item)
      }
      if (result.length === total) return result
      if (!page.files.length) throw new Error('未读完群晖记录列表')
    }
  }

  async devices(active: () => boolean): Promise<SavedDevice[]> {
    const entries = await this.list(recordRoot, active)
    const devices: SavedDevice[] = []
    for (const e of entries) {
      if (e.isdir !== true || !validDevice(e.name)) continue
      const modified = e.additional?.time?.mtime ?? 0
      devices.push({id:e.name, label:deviceLabel(e.name), updated:Number.isSafeInteger(modified) ? modified * 1000 : 0})
    }
    return devices.sort((a: SavedDevice, b: SavedDevice) => b.updated - a.updated)
  }

  async parts(id: string, active: () => boolean, allowEmpty: boolean = false): Promise<string[]> {
    const names: string[] = []
    for (const item of await this.list(folder(id), active, allowEmpty)) {
      if (!/^yr[0-9]+-/.test(item.name)) continue
      if (item.isdir !== false || !validPart(item.name) || (item.additional?.size ?? 0) > maxRecordBytes) {
        throw new Error('发现不完整的群晖记录')
      }
      names.push(item.name)
    }
    return names
  }

  async read(id: string, name: string): Promise<Uint8Array> {
    if (!validPart(name)) throw new Error('无法确认群晖记录文件')
    const data = await this.wire.recordFile(this.api.headers(), form({
      api: 'SYNO.FileStation.Download', version: '2', method: 'download',
      path: JSON.stringify([folder(id) + '/' + name]), mode: '"open"'
    }), maxRecordBytes)
    if (digest(data) !== name.slice(18,-4)) throw new Error('群晖记录校验失败')
    return data
  }

  async legacyDigest(file: AssetFile): Promise<string> {
    if (!file.checksum) file.checksum = (await hash.hash(file.path, 'md5')).toLowerCase()
    return file.checksum
  }

  async put(id: string, bytes: Uint8Array, time: number): Promise<void> {
    const path = folder(id)
    const name = 'yr1-' + time + '-' + digest(bytes) + '.dat'
    if (!validPart(name) || bytes.length > maxRecordBytes) throw new Error('记录文件格式错误')
    const temp = this.cache + '/yr-log-' + util.generateRandomUUID() + '.dat'
    const out = fs.openSync(temp, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.NOFOLLOW)
    try {
      try {
        if (fs.writeSync(out.fd, bytes.slice().buffer as ArrayBuffer) !== bytes.length) {
          throw new Error('无法在本机准备记录文件')
        }
      } finally { fs.closeSync(out) }
      const station = new PersonalStation(this.api, this.wire, temp, bytes.length)
      const fields: Record<string, string> = {
        'api': 'SYNO.FileStation.Upload', 'version': '2', 'method': 'upload',
        'path': path, 'create_parents': 'true', 'overwrite': 'false'
      }
      const reply = await station.send(fields, name)
      if (!reply.success) throw new Error(explain(reply.error?.code ?? 0, false))
    } finally {
      try { fs.unlinkSync(temp) } catch (_) {}
    }
  }
}
