import { deviceInfo } from '@kit.BasicServicesKit'
import { fileIo as fs, hash } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'
import { Photos, form, explain } from './Library'
import { PersonalStation } from './NasBackup'
import { Wire } from './Wire'
import { deviceLabel, legacyDevice, maxRecordBytes, modelName, readableFolder, recordRoot, validPart } from './Recovery'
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
interface CreatedFolders {
  folders: LogItem[]
}

function folder(directory: string): string {
  if (!legacyDevice(directory) && !readableFolder(directory)) throw new Error('无法确认记录目录')
  return recordRoot + '/' + directory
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
    return util.generateRandomUUID().replace(/-/g, '').toLowerCase()
  }

  // force_parent=false makes creation exclusive. An existing directory is
  // never proof that this device owns it, even if it has no files yet.
  private async create(directory: string, active: () => boolean): Promise<boolean> {
    if (!active()) throw new Error('请保持前台和网络连接后重试')
    if (directory && !readableFolder(directory)) throw new Error('无法确认记录目录')
    const reply = await this.wire.post(this.api.mediaEndpoint(), this.api.headers(), form({
      api: 'SYNO.FileStation.CreateFolder', version: '2', method: 'create',
      folder_path: JSON.stringify([directory ? recordRoot : '/home']),
      name: JSON.stringify([directory || 'zhencang']), force_parent: 'false'
    }))
    if (!reply.success) {
      const code = reply.error?.code ?? 0
      if (code === 414 || code === 1100) return false
      throw new Error(explain(code, false))
    }
    const created = (reply.data as CreatedFolders)?.folders
    if (!Array.isArray(created) || created.length !== 1 || created[0]?.isdir !== true ||
      created[0].path !== (directory ? folder(directory) : recordRoot) ||
      created[0].name !== (directory || 'zhencang')) throw new Error('群晖未确认新记录目录')
    return true
  }

  async reserve(active: () => boolean): Promise<string> {
    const model = modelName(deviceInfo.marketName || deviceInfo.productModel || 'HarmonyOS')
    let conflict = ''
    for (let attempt = 0; attempt < 5; attempt++) {
      const entries = await this.list(recordRoot, active, false, true)
      const used = new Set(entries.map((item: LogItem) => item.name.toLowerCase()))
      // 1100 is also used for other failures. Retry only a confirmed race.
      if (conflict && !used.has(conflict.toLowerCase())) throw new Error('无法创建群晖记录目录')
      let candidate = model
      for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = model + ' (' + n + ')'
      if (await this.create(candidate, active)) return candidate
      conflict = candidate
    }
    throw new Error('群晖记录目录发生变化，请重试')
  }

  private async list(path: string, active: () => boolean, allowEmpty: boolean = false,
    createRoot: boolean = false): Promise<LogItem[]> {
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
        if (!result.length && reply.error?.code === 408) {
          if (path === recordRoot && createRoot) {
            if (await this.create('', active)) return []
            return this.list(recordRoot, active)
          }
          if (allowEmpty) return []
        }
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
    const entries = await this.list(recordRoot, active, true)
    const devices: SavedDevice[] = []
    for (const e of entries) {
      if (e.isdir !== true || (!legacyDevice(e.name) && !readableFolder(e.name))) continue
      const modified = e.additional?.time?.mtime ?? 0
      devices.push({id:e.name, label:deviceLabel(e.name), updated:Number.isSafeInteger(modified) ? modified * 1000 : 0})
    }
    return devices.sort((a: SavedDevice, b: SavedDevice) => b.updated - a.updated)
  }

  async parts(directory: string, active: () => boolean, allowEmpty: boolean = false): Promise<string[]> {
    const names: string[] = []
    for (const item of await this.list(folder(directory), active, allowEmpty)) {
      if (!/^zc[0-9]+-/.test(item.name)) continue
      if (item.isdir !== false || !validPart(item.name) || (item.additional?.size ?? 0) > maxRecordBytes) {
        throw new Error('发现不完整的群晖记录')
      }
      names.push(item.name)
    }
    return names
  }

  async read(directory: string, name: string): Promise<Uint8Array> {
    if (!validPart(name)) throw new Error('无法确认群晖记录文件')
    const data = await this.wire.recordFile(this.api.headers(), form({
      api: 'SYNO.FileStation.Download', version: '2', method: 'download',
      path: JSON.stringify([folder(directory) + '/' + name]), mode: '"open"'
    }), maxRecordBytes)
    if (digest(data) !== name.slice(18,-4)) throw new Error('群晖记录校验失败')
    return data
  }

  async legacyDigest(file: AssetFile): Promise<string> {
    if (!file.checksum) file.checksum = (await hash.hash(file.path, 'md5')).toLowerCase()
    return file.checksum
  }

  async put(directory: string, bytes: Uint8Array, time: number): Promise<void> {
    const path = folder(directory)
    const name = 'zc1-' + time + '-' + digest(bytes) + '.dat'
    if (!validPart(name) || bytes.length > maxRecordBytes) throw new Error('记录文件格式错误')
    const temp = this.cache + '/zc-log-' + util.generateRandomUUID() + '.dat'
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
        'path': path, 'create_parents': legacyDevice(directory) ? 'true' : 'false', 'overwrite': 'false'
      }
      const reply = await station.send(fields, name)
      if (!reply.success) throw new Error(explain(reply.error?.code ?? 0, false))
    } finally {
      try { fs.unlinkSync(temp) } catch (_) {}
    }
  }
}
