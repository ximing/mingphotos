// The upload endpoint is the DSM File Station v2 API. Only a photo or movie
// basename is supplied by the caller. Never accept a remote path or overwrite.
export const BACKUP_ROOT = '/home/Photos/MobileBackup/映日'

export interface UploadResult {
  remote: string
  digest: string
  skipped: boolean
  verified: boolean
}

interface StationError { code: number }
interface Details { size?: number }
interface RemoteFile {
  path: string
  code?: number
  isdir?: boolean
  additional?: Details
}
interface StationData {
  files?: RemoteFile[]
  taskid?: string
  finished?: boolean
  md5?: string
}

export interface StationReply {
  success: boolean
  data?: StationData
  error?: StationError
}

export interface Station {
  query(params: Record<string, string>): Promise<StationReply>
  send(fields: Record<string, string>, name: string): Promise<StationReply>
  checksum(): Promise<string>
}

export function backupFolder(takenMs: number): string {
  const when = new Date(takenMs)
  const month = when.getMonth() + 1
  if (!Number.isSafeInteger(takenMs) || takenMs <= 0 || !Number.isFinite(month) || when.getFullYear() > 9999) {
    throw new Error('请核对拍摄时间后再备份')
  }
  return BACKUP_ROOT + '/' + when.getFullYear() + '/' + (month < 10 ? '0' : '') + month
}

function targetNames(name: string, digest: string, pairKey: string): string[] {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('无法识别原件校验值')
  if (pairKey && (!/^[0-9a-f]{128}$/.test(pairKey) ||
      (pairKey.slice(0, 64) !== digest && pairKey.slice(64) !== digest))) {
    throw new Error('动态照片配对信息异常，请重新选择')
  }
  const input = name.trim()
  if (/[/\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name) || input.startsWith('.')) {
    throw new Error('原件文件名无效，请重新选择')
  }
  const dot = input.lastIndexOf('.')
  const ext = input.slice(dot)
  if (dot <= 0 || !/^\.(jpe?g|heic|heif|hif|avif|png|webp|gif|bmp|tiff?|dng|raw|mp4|mov|m4v|3gp|mkv|avi|webm|m2ts)$/i.test(ext)) {
    throw new Error('暂不支持此原件格式')
  }
  const base = input.slice(0, dot).replace(/[%"<>:|?*]/g, '_')
  // Leave space for a stable suffix on encrypted shares (143 UTF-8 bytes).
  // Use the same stem budget for JPEG/HEIC and the companion MP4.
  let stem = ''
  let used = 0
  for (const char of base) {
    used += encodeURIComponent(char).replace(/%../g, '_').length
    if (used > 110) break
    stem += char
  }
  if (!stem) throw new Error('原件文件名无效，请重新选择')
  if (pairKey) {
    return [stem + '_' + pairKey.slice(0, 12) + pairKey.slice(64, 76) + ext]
  }
  return [stem + ext, stem + '_' + digest.slice(0, 24) + ext]
}

function problem(code: number): Error {
  if ([105, 403, 407, 411].includes(code)) return new Error('请确认账号有 File Station 和个人 Photos 读写权限')
  if ([106, 107, 119].includes(code)) return new Error('会话已失效，请重新登录')
  if ([102, 103, 104].includes(code)) return new Error('请确认群晖已启用 File Station 和文件校验功能')
  if ([415, 416].includes(code)) return new Error('群晖剩余空间或账号配额不足')
  if ([412, 413, 418, 419, 420].includes(code)) return new Error('群晖不支持此文件名')
  if (code === 1800 || code === 1803) return new Error('传输未完成，请保留原件并重试')
  return new Error('群晖文件操作失败（' + code + '）')
}

async function stat(station: Station, remote: string): Promise<RemoteFile | undefined> {
  const response = await station.query({
    api: 'SYNO.FileStation.List', version: '2', method: 'getinfo',
    path: JSON.stringify([remote]), additional: '["size"]'
  })
  if (!response.success) {
    if (response.error?.code === 408) return undefined
    throw problem(response.error?.code ?? 0)
  }
  // DSM 7 can return success=true and report a missing file at row level.
  const files = response.data?.files
  if (!Array.isArray(files) || files.length !== 1 || files[0]?.path !== remote) {
    throw new Error('无法确认群晖目标文件，请重试')
  }
  const entry = files[0]
  if (entry.code === 408) return undefined
  if (entry.code) throw problem(entry.code)
  const length = entry.additional?.size
  if (entry.isdir === true) return entry
  if (entry.isdir !== false || length === undefined || !Number.isSafeInteger(length) || length < 0) {
    throw new Error('无法确认群晖文件大小，请重试')
  }
  return entry
}

async function remoteChecksum(station: Station, remote: string, size: number): Promise<string> {
  const start = await station.query({
    api: 'SYNO.FileStation.MD5', version: '2', method: 'start', file_path: JSON.stringify(remote)
  })
  if (!start.success) throw problem(start.error?.code ?? 0)
  const task = start.data?.taskid
  if (typeof task !== 'string' || !task || task.length > 256) throw new Error('群晖没有返回校验任务')
  // Let a low-power NAS finish scanning large movies without a tight poll loop.
  const attempts = Math.min(900, 35 + Math.ceil(size / (4 * 1024 * 1024)))
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise<void>((resolve) => { setTimeout(resolve, Math.min(1000, i * 150)) })
    const status = await station.query({
      api: 'SYNO.FileStation.MD5', version: '2', method: 'status', taskid: JSON.stringify(task)
    })
    if (!status.success) throw problem(status.error?.code ?? 0)
    if (status.data?.finished === false) continue
    const value = status.data?.md5
    if (status.data?.finished !== true || typeof value !== 'string' || !/^[a-f0-9]{32}$/i.test(value)) {
      throw new Error('未取得完整的群晖校验结果')
    }
    return value.toLowerCase()
  }
  throw new Error('群晖校验超时，请保留原件并稍后重试')
}

async function matches(station: Station, file: RemoteFile, size: number): Promise<boolean> {
  if (file.isdir || file.additional?.size !== size) return false
  // File Station offers MD5 for transfer integrity. SHA-256 remains the local identity.
  const values = await Promise.all([station.checksum(), remoteChecksum(station, file.path, size)])
  if (!/^[a-f0-9]{32}$/i.test(values[0])) throw new Error('无法校验本机原件')
  return values[0].toLowerCase() === values[1]
}

// Read-only verification for an indexed candidate outside our upload tree.
// No arbitrary path ever reaches the upload call below.
export async function existingCopy(station: Station, remote: string, size: number): Promise<boolean> {
  if (!remote.startsWith('/home/Photos/') || /[\\\x00-\x1f\x7f]/.test(remote) ||
    remote.split('/').slice(3).some((part: string) => !part || part === '..' || part === '.') ||
    !Number.isSafeInteger(size) || size <= 0) throw new Error('无效的个人空间文件')
  const file = await stat(station, remote)
  return !!file && await matches(station, file, size)
}

// A preview must not call storeOriginal, even for a file that was present
// a moment ago. Verify deterministic filenames without invoking send().
export async function previousOriginal(station: Station, name: string, size: number, takenMs: number,
  digest: string, pairKey: string): Promise<string> {
  for (const candidate of targetNames(name, digest, pairKey)) {
    const path = backupFolder(takenMs) + '/' + candidate
    if (await existingCopy(station, path, size)) return path
  }
  return ''
}

export async function storeOriginal(station: Station, name: string, size: number, takenMs: number,
  digest: string, pairKey: string = ''): Promise<UploadResult> {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('原件为空或大小异常')
  const folder = backupFolder(takenMs)
  for (const target of targetNames(name, digest, pairKey)) {
    const remote = folder + '/' + target
    const old = await stat(station, remote)
    if (old) {
      if (await matches(station, old, size)) {
        return { remote: remote, digest: digest, skipped: true, verified: true }
      }
      continue
    }
    const fields: Record<string, string> = {
      api: 'SYNO.FileStation.Upload', version: '2', method: 'upload',
      path: folder, create_parents: 'true', overwrite: 'false', mtime: String(takenMs), crtime: String(takenMs)
    }
    const reply = await station.send(fields, target)
    // A concurrent writer may have won the race. Never trust a successful
    // 'skip' alone. Check the actual bytes at the requested path each time.
    const code = reply.error?.code ?? 0
    if (!reply.success && code !== 414 && code !== 1805) throw problem(code)
    const stored = await stat(station, remote)
    if (!stored || !(await matches(station, stored, size))) {
      throw new Error('群晖文件与原件不一致，请保留原件并重试')
    }
    return { remote: remote, digest: digest, skipped: !reply.success, verified: true }
  }
  throw new Error('同名文件内容不同，未覆盖，请检查群晖中的文件')
}
