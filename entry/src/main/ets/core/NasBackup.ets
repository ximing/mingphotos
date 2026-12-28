import { deviceInfo } from '@kit.BasicServicesKit'
import { fileIo as fs, hash } from '@kit.CoreFileKit'
import { rcp } from '@kit.RemoteCommunicationKit'
import { Photos, form } from './Library'
import { Library } from './Media'
import { Wire } from './Wire'
import { storeOriginal, existingCopy, previousOriginal } from './Upload'
import type { VerifiedCopy } from './Sync'
import type { AssetFile } from './Asset'
import type { Station, StationReply, UploadResult } from './Upload'

async function fileDigest(path: string, algorithm: string): Promise<string> {
  try { return (await hash.hash(path, algorithm)).toLowerCase() }
  catch (_) { throw new Error('无法读取本机原件进行校验，请重新选择') }
}

// API 20 lacks MultipartForm.keys. DSM requires the file part to be last and
// a known Content-Length. Build a temporary body beside the app's private
// export, using bounded reads, and send it through the same RCP session.
async function writeBody(out: fs.File, path: string, size: number, boundary: string,
  fields: Record<string, string>, name: string): Promise<void> {
  let head = ''
  for (const key of Object.keys(fields)) {
    head += '--' + boundary + '\r\nContent-Disposition: form-data; name="' + key + '"\r\n\r\n' + fields[key] + '\r\n'
  }
  head += '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + name +
    '"\r\nContent-Type: application/octet-stream\r\n\r\n'
  const tail = '\r\n--' + boundary + '--\r\n'
  let source: fs.File | undefined
  try {
    source = await fs.open(path, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW)
    const invalid = new Error('写入临时文件失败')
    if (await fs.write(out.fd, head) !== encodeURIComponent(head).replace(/%../g, '_').length) throw invalid
    const part = new ArrayBuffer(Math.min(size, 256 * 1024))
    let left = size
    while (left > 0) {
      const read = await fs.read(source.fd, part, { length: Math.min(left, part.byteLength) })
      if (read <= 0 || await fs.write(out.fd, part, { length: read }) !== read) throw invalid
      left -= read
    }
    if (await fs.write(out.fd, tail) !== tail.length) throw invalid
  } catch (_) { throw new Error('无法生成完整的上传文件') }
  finally {
    if (source) { try { await fs.close(source) } catch (_) {} }
  }
}

export class PersonalStation implements Station {
  private api: Photos
  private wire: Wire
  private path: string
  private size: number
  private onProgress?: (sent: number) => void
  private sum: string = ''

  constructor(api: Photos, wire: Wire, path: string, size: number, onProgress?: (sent: number) => void, sum: string = '') {
    this.sum = sum
    this.api = api
    this.wire = wire
    this.path = path
    this.size = size
    this.onProgress = onProgress
  }

  async checksum(): Promise<string> {
    if (!this.sum) this.sum = await fileDigest(this.path, 'md5')
    return this.sum
  }

  async query(params: Record<string, string>): Promise<StationReply> {
    const headers = this.api.headers()
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    return this.wire.stationPost(headers, form(params))
  }

  async send(fields: Record<string, string>, name: string): Promise<StationReply> {
    let high = 0
    const progress: rcp.OnUploadProgress = (total: number, sent: number) => {
      if (!this.onProgress || sent <= 0 || total <= 0) return
      const now = Math.floor(this.size * Math.min(1, sent / total))
      if (now > high) {
        high = now
        this.onProgress(now)
      }
    }
    if (deviceInfo.sdkApiVersion >= 21) {
      const keys = Object.keys(fields)
      const data: rcp.MultipartFormFields = {}
      for (const k of keys) data[k] = fields[k]
      const file: rcp.FormFieldFileValue = {
        contentType: 'application/octet-stream', remoteFileName: name, contentOrPath: this.path
      }
      data['file'] = file
      const body = new rcp.MultipartForm(data)
      body.keys = keys.concat(['file'])
      return this.wire.stationPost(this.api.headers(), body, progress)
    }
    return this.sendLegacy(fields, name, progress)
  }

  private async sendLegacy(fields: Record<string, string>, name: string,
    progress: rcp.OnUploadProgress): Promise<StationReply> {
    const path = this.path + '.multipart'
    const boundary = '----MingPhotos' + Date.now() + Math.random().toString(16).slice(2)
    let created = false
    try {
      let length: number
      try {
        if (fs.accessSync(path)) throw new Error('已有正在处理的文件')
        const out = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.NOFOLLOW)
        created = true
        try { await writeBody(out, this.path, this.size, boundary, fields, name) }
        finally { await fs.close(out) }
        length = (await fs.stat(path)).size
      } catch (_) { throw new Error('准备上传失败，请预留一份额外的原件空间') }
      const headers = this.api.headers()
      headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
      headers['Content-Length'] = String(length)
      return await this.wire.stationPost(headers, new rcp.UploadFromFile(path), progress)
    } finally {
      if (created) {
        try { await fs.unlink(path) } catch (_) {}
      }
    }
  }
}

export async function compareExport(library: Library, file: AssetFile, remote: string): Promise<string> {
  if (!library.api || !library.wire) throw new Error('请重新连接群晖')
  const station = new PersonalStation(library.api, library.wire, file.path, file.size, undefined, file.checksum)
  if (!await existingCopy(station, remote, file.size)) return ''
  file.checksum = await station.checksum()
  return file.checksum
}

export async function previousBackup(library: Library, stamp: number, files: AssetFile[]): Promise<VerifiedCopy | undefined> {
  if (!library.api || !library.wire) throw new Error('请先连接群晖')
  const pair = files.length === 2 ? files[0].hash + files[1].hash : ''
  const result: VerifiedCopy = {targets: [], version: '', checksum: ''}
  for (const file of files) {
    const station = new PersonalStation(library.api, library.wire, file.path, file.size, undefined, file.checksum)
    const path = await previousOriginal(station, file.name, file.size, stamp * 1000, file.hash, pair)
    if (!path) return undefined
    if (!result.targets.length) result.checksum = await station.checksum()
    result.targets.push(path)
  }
  return result
}

export async function compareReceipt(library: Library, path: string, size: number, sum: string): Promise<boolean> {
  if (!library.api || !library.wire || !/^[a-f0-9]{32}$/.test(sum)) return false
  return existingCopy(new PersonalStation(library.api, library.wire, '', size, undefined, sum), path, size)
}

// Only accept an app-owned export. Keep the source intact for both success
// and failure. Ownership and cleanup of this export stay with the queue.
export async function uploadOriginal(library: Library, path: string, name: string, size: number,
  takenMs: number, onProgress?: (sent: number) => void, sha256: string = '',
  pairKey: string = '', checked?: (sum: string) => void, checksum: string = ''): Promise<UploadResult> {
  if (library.demo || !library.api || !library.wire) throw new Error('请先连接群晖再备份原件')
  library.api.headers()
  try {
    if (!path.startsWith('/') || path.includes('/../')) throw new Error()
    const source = await fs.lstat(path)
    if (!source.isFile() || source.size !== size) throw new Error()
  } catch (_) { throw new Error('本机原件不完整，请重新选择') }
  const digest = sha256 || await fileDigest(path, 'sha256')
  const station = new PersonalStation(library.api, library.wire, path, size, onProgress, checksum)
  const result = await storeOriginal(station, name, size, takenMs, digest, pairKey)
  if (checked && result.verified) checked(await station.checksum())
  return result
}
