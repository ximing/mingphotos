// The upload endpoint is the DSM File Station v2 API. Only a photo or movie
// basename is supplied by the caller. Never accept a remote path or overwrite.
export const BACKUP_ROOT = '/home/Photos/MobileBackup/zhencang'
const LEGACY_ROOT = '/home/Photos/MobileBackup/帧藏'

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

// The original name and the conflict suffix are a single getinfo request.
// Resolve both before choosing a free name, even when the first is free.
async function locations(station: Station, paths: string[]): Promise<Map<string, RemoteFile>> {
  const found = new Map<string, RemoteFile>()
  const response = await station.query({
    api: 'SYNO.FileStation.List', version: '2', method: 'getinfo',
    path: JSON.stringify(paths), additional: '["size"]'
  })
  if (!response.success) {
    if (response.error?.code === 408) {
      // A whole-request 408 does not tell us which of several paths is missing.
      if (paths.length > 1) {
        for (const path of paths) {
          const entry = await stat(station, path)
          if (entry) found.set(path, entry)
        }
      }
      return found
    }
    throw problem(response.error?.code ?? 0)
  }
  // DSM 7 can return success=true and report a missing file at row level.
  const files = response.data?.files
  const expected = new Set<string>(paths)
  if (!Array.isArray(files) || files.length !== paths.length) throw new Error('无法确认群晖目标文件，请重试')
  for (const entry of files) {
    if (!entry || !expected.delete(entry.path)) throw new Error('无法确认群晖目标文件，请重试')
    if (entry.code === 408) continue
    if (entry.code) throw problem(entry.code)
    const length = entry.additional?.size
    if (entry.isdir !== true && (entry.isdir !== false || length === undefined || !Number.isSafeInteger(length) || length < 0)) {
      throw new Error('无法确认群晖文件大小，请重试')
    }
    found.set(entry.path, entry)
  }
  return found
}

async function stat(station: Station, remote: string): Promise<RemoteFile | undefined> {
  return (await locations(station, [remote])).get(remote)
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

export interface BackupCandidate {
  station: Station
  name: string
  size: number
  digest: string
}

// Read-only preflight, including uploads missing from the Photos index.
// Query both trees together. A live photo must match in full in one folder.
export async function previousOriginals(files: BackupCandidate[], takenMs: number): Promise<string[]> {
  if (files.length !== 1 && files.length !== 2) throw new Error('未能核对原件，请重新选择')
  const folder = backupFolder(takenMs)
  const folders = [folder, LEGACY_ROOT + folder.slice(BACKUP_ROOT.length)]
  const pair = files.length === 2 ? files[0].digest + files[1].digest : ''
  const names = files.map((file: BackupCandidate) => {
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error('原件为空或大小异常')
    return targetNames(file.name, file.digest, pair)
  })
  const paths: string[] = []
  for (const dir of folders) {
    for (const options of names) {
      for (const name of options) paths.push(dir + '/' + name)
    }
  }
  const candidates = await locations(files[0].station, paths)
  for (const dir of folders) {
    const targets: string[] = []
    for (let i = 0; i < files.length; i++) {
      for (const name of names[i]) {
        const path = dir + '/' + name
        const candidate = candidates.get(path)
        if (candidate && await matches(files[i].station, candidate, files[i].size)) {
          targets.push(path)
          break
        }
      }
      if (targets.length !== i + 1) break
    }
    if (targets.length === files.length) return targets
  }
  return []
}

export async function storeOriginal(station: Station, name: string, size: number, takenMs: number,
  digest: string, pairKey: string = ''): Promise<UploadResult> {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('原件为空或大小异常')
  const folder = backupFolder(takenMs)
  const names = targetNames(name, digest, pairKey)
  const candidates = await locations(station, names.map((target: string) => folder + '/' + target))
  for (const entry of candidates.values()) {
    if (await matches(station, entry, size)) {
      return { remote: entry.path, digest: digest, skipped: true, verified: true }
    }
  }
  for (const target of names) {
    const remote = folder + '/' + target
    if (candidates.has(remote)) continue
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
