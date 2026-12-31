// Source-level regression checks for the app's current ArkTS conventions.
// These do not prove the behavior of dynamic code, a compiled HAP or a real NAS.
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const main = fileURLToPath(new URL('../entry/src/main/', import.meta.url))
const permissions = new Set(['ohos.permission.INTERNET', 'ohos.permission.GET_NETWORK_INFO', 'ohos.permission.STORE_PERSISTENT_DATA', 'ohos.permission.READ_IMAGEVIDEO'])
const endpoints = new Set([
  'SYNO.API.Auth', 'SYNO.Foto.', 'SYNO.FotoTeam.',
  'SYNO.Foto.Browse.Album', 'SYNO.Foto.Sharing.Misc', 'SYNO.Foto.Download',
  'SYNO.Foto.Search.Search', 'SYNO.FotoTeam.Search.Search',
  'SYNO.Foto.Browse.Item', 'SYNO.FotoTeam.Browse.Item',
  'SYNO.Foto.Browse.Timeline', 'SYNO.FotoTeam.Browse.Timeline',
  'SYNO.Foto.Browse.Folder', 'SYNO.FotoTeam.Browse.Folder',
  'SYNO.Foto.Browse.RecentlyAdded', 'SYNO.FotoTeam.Browse.RecentlyAdded',
  'SYNO.Foto.Browse.Person', 'SYNO.FotoTeam.Browse.Person',
  'SYNO.Foto.Browse.Geocoding', 'SYNO.FotoTeam.Browse.Geocoding',
  'SYNO.Foto.Browse.GeneralTag', 'SYNO.FotoTeam.Browse.GeneralTag',
  'SYNO.FileStation.List', 'SYNO.FileStation.MD5', 'SYNO.FileStation.Upload', 'SYNO.FileStation.Download'
])
const readMethods = new Set([
  'login', 'logout', 'get', 'list', 'list_with_filter', 'download', 'streaming',
  'list_item', 'getinfo', 'start', 'status', 'list_shared_with_me_album'
])

// Keep quoted strings (including file://media/ URIs) while skipping comments.
function uncomment(text) {
  return text.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    token => token.startsWith('/') ? ' ' : token)
}

export function checkSource(file, text) {
  let code = uncomment(text)
  const reject = reason => { throw new Error(file + ' — ' + reason) }
  if (file === 'module.json5') {
    for (const { name } of JSON.parse(text).module.requestPermissions) {
      if (!permissions.has(name)) reject('未审核的应用权限 ' + name)
    }
    return
  }
  for (const [name] of code.matchAll(/\bohos\.permission\.\w+/g)) {
    if (!permissions.has(name)) reject('未审核的应用权限 ' + name)
  }

  if (/\bIS_PERSISTENT\b/.test(code) && file !== 'core/DeviceBinding.ets') reject('仅接续编号可以跨卸载保留')
  if (file === 'core/DeviceBinding.ets' && (!code.includes('attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)') ||
    !code.includes('attrs.set(asset.Tag.IS_PERSISTENT, true)'))) reject('请核对本机接续编号的存储范围')
  const upload = file === 'core/Upload.ts'
  const records = file === 'core/RecordFiles.ets'
  if (records) {
    // Permit just this one exclusive mkdir for the log root or one checked
    // model name. Leave any second call for the normal deny-by-default check.
    const create = "api: 'SYNO.FileStation.CreateFolder', version: '2', method: 'create',\n" +
      "      folder_path: JSON.stringify([directory ? recordRoot : '/home']),\n" +
      "      name: JSON.stringify([directory || 'zhencang']), force_parent: 'false'"
    if (!code.includes('if (directory && !readableFolder(directory)) throw') || !code.includes('form({\n      ' + create + '\n    })')) {
      reject('设备记录目录创建范围已改变')
    }
    code = code.replace(create, '')
  }
  if (file === 'core/Recovery.ts' && !/^export const recordRoot = '\/home\/zhencang'\s*$/m.test(code)) {
    reject('设备记录目录已改变')
  }
  if (file === 'core/Library.ts') {
    // Only the reviewed single-photo request is exempt. Every other delete
    // method, path-based API, batch or extra field still fails below.
    const request = "reply = await this.wire.post(this.url, this.headers(), form({\n" +
      "        api: team ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item',\n" +
      "        version: '2', method: 'delete', id: JSON.stringify([id])\n      }), false)"
    const start = code.indexOf('async deleteNasPhoto(item: Frame, stillSelected: () => boolean)')
    const end = code.indexOf('\n  }', start)
    const removal = code.slice(start, end)
    if (!removal.includes(request) || !removal.includes('if (!canDeletePhoto(item)) throw') ||
        !removal.includes('const id = item.id') || !removal.includes('const team = item.team') ||
        !removal.includes('!samePhoto(item, before.frames[0])') || !removal.includes('!stillSelected()') ||
        !removal.includes('if (after.count !== 0) throw')) reject('单张照片删除范围或核对条件已改变')
    code = code.slice(0, start) + removal.replace(request, '') + code.slice(end)
  }
  for (const [api] of code.matchAll(/\bSYNO\.[\w.]+/gi)) {
    if (!endpoints.has(api) || (!upload && !records && api === 'SYNO.FileStation.Upload') ||
      (!records && api === 'SYNO.FileStation.Download')) reject('未审核的 NAS 接口 ' + api)
  }
  // Object literals, bracket/dot assignments and query strings. The item
  // browser currently has exactly one conditional method selection.
  let requests = code.replace(/\bid\s*\?\s*'get'\s*:\s*'list_with_filter'/g, "'get'")
  if (file === 'core/MomentTransfer.ts') {
    if (/\bSYNO\./i.test(code)) reject('Moment 传输模块不允许访问 NAS 接口')
    requests = requests.replace(/export interface UploadTicket \{\s*mediaId: string\s*method: string/g,
      'export interface UploadTicket { mediaId: string')
  }
  if (file === 'core/MomentApi.ets') {
    if (/\bSYNO\./i.test(code)) reject('Moment 客户端不允许访问 NAS 接口')
    const presignPut = "if (!url.startsWith('https://')) throw new Error('Moment 返回的对象存储上传地址必须为 HTTPS')"
    const putMethod = 'method: http.RequestMethod.PUT,'
    const ticketPut = "ticket.method === 'put'"
    const ticketMulti = "ticket.method === 'multipart'"
    if (!code.includes(presignPut) || !code.includes(putMethod) ||
      !code.includes(ticketPut) || !code.includes(ticketMulti) ||
      !code.includes("const headers: Record<string, string> = { 'Content-Type': mime }")) {
      reject('Moment 预签名上传校验范围已改变')
    }
    requests = requests.replace(putMethod, '').replace(ticketPut, '').replace(ticketMulti, '')
    code = code.replace(ticketPut, '')
  }
  for (const match of requests.matchAll(/\bmethod\b(?:['"`]\s*\]?)?\s*[:=]\s*/gi)) {
    const value = requests.slice(match.index + match[0].length)
    const method = /^(['"`])(\w+)\1(?!\s*\+)/.exec(value)?.[2]
    if (!readMethods.has(method) && !((upload || records) && method === 'upload')) reject('未审核的 NAS 请求方法')
  }
  if (/['"`](?:DELETE|PUT|PATCH|MOVE|COPY)['"`]|\b(?:session|wire|client|http)\s*\.\s*(?:delete|put|patch|move)\s*\(/i.test(code)) {
    reject('不允许修改原件的 HTTP 请求')
  }

  // Keep the reviewed fields together and pass them directly to send().
  // Ignore whitespace between tokens, preserving literal values.
  // Only the local Asset Store writers may replace their own entry.
  if ((file === 'core/VaultStore.ets' || file === 'core/MomentStore.ets') &&
    !code.includes('attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)')) {
    reject('登录凭据仅限本机使用')
  }
  let rest = file === 'core/DeviceBinding.ets' || file === 'core/VaultStore.ets' || file === 'core/MomentStore.ets' ?
    code.replace('attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)', '') : code
  if (upload) {
    const form = /const\s+fields\s*:[^={]+=\s*\{([^{}]+)\}\s*const\s+reply\s*=\s*await\s+station\.send\(\s*fields\s*,\s*target\s*\)/
    const args = form.exec(code)?.[1].replace(/'[^']*'|\s+/g, token => token.trim())
    const allowed = "api:'SYNO.FileStation.Upload',version:'2',method:'upload'," +
      "path:folder,create_parents:'true',overwrite:'false',mtime:String(takenMs),crtime:String(takenMs)"
    if (args !== allowed || !/\bBACKUP_ROOT\s*=\s*'\/home\/Photos\/MobileBackup\/zhencang'(?!\s*\+)/.test(code)) {
      reject('原件上传目录或防覆盖参数已改变')
    }
    rest = code.replace(form, '')
  }
  if (records) {
    const form = /const\s+fields\s*:[^={]+=\s*\{([^{}]+)\}\s*const\s+reply\s*=\s*await\s+station\.send\(\s*fields\s*,\s*name\s*\)/
    const args = form.exec(code)?.[1].replace(/'[^']*'|\s+/g, token => token.trim())
    if (args !== "'api':'SYNO.FileStation.Upload','version':'2','method':'upload','path':path,'create_parents':legacyDevice(directory)?'true':'false','overwrite':'false'" ||
      !/^    const path = folder\(directory\)$/m.test(code) ||
      !/^  if \(!legacyDevice\(directory\) && !readableFolder\(directory\)\) throw new Error\([^\n]+\)\s+return recordRoot \+ '\/' \+ directory$/m.test(code) ||
      !code.includes('if (!validPart(name) || bytes.length > maxRecordBytes) throw') ||
      !code.includes("path: JSON.stringify([folder(directory) + '/' + name])")) {
      reject('设备记录上传目录或防覆盖参数已改变')
    }
    rest = code.replace(form, '')
  }
  if (/\b(?:overwrite|create_parents)\b|SYNO\.FileStation\.Upload|\bfields(?:\.\w+|\[[^\]]+\])\s*=(?!=)/i.test(rest)) {
    reject('额外的上传参数可能覆盖原件')
  }

  if (/\b(?:MediaAssetChangeRequest|MediaAlbumChangeRequest|applyChanges|commitModify|createAssets?|deleteAssets?|trashAssets?|removeAssets?|addAssets?|modifyAsset|deleteAlbums?|deletePhotos?|saveGallery)\b/.test(code)) {
    reject('不允许写入或删除系统图库')
  }
  // Map.delete and private file cleanup are valid. Check media URIs separately.
  if (/\b(?:asset|photoAsset)\.open(?:Sync)?\s*\(\s*['"][^'"]*[wa+]/i.test(code)) reject('图库原件禁止写入')
  const media = /\b(?:\w*Uri|photoUris)\b|file:\/\/media\/|\b(?:asset|source)\.fd\b/i
  for (const [, operation, args] of code.matchAll(/\b(open|unlink|rename|moveFile|truncate|write|writeFile|copyFile|discard|removeTemp|saveFile)(?:Sync)?\s*\(([^)]*)\)/g)) {
    const target = operation === 'copyFile' ? args.slice(args.indexOf(',') + 1) : args
    if (!media.test(target)) continue
    if (operation === 'open' && /,\s*fs\.OpenMode\.READ_ONLY\s*$/.test(args)) continue
    reject('图库 URI 只能只读打开')
  }
  if (file === 'core/Phone.ets' && !/fs\.open\(\s*uri\s*,\s*fs\.OpenMode\.READ_ONLY\s*\)/.test(code)) {
    reject('图库原件的只读打开方式已改变')
  }
}

export function checkOriginals() {
  checkSource('module.json5', readFileSync(join(main, 'module.json5'), 'utf8'))
  const dir = join(main, 'ets')
  const files = readdirSync(dir, { recursive: true }).filter(file => /\.(?:ets|ts|m?js)$/.test(file))
  for (const required of ['core/Library.ts', 'core/Upload.ts', 'core/Phone.ets', 'core/RecordFiles.ets', 'core/Recovery.ts', 'core/DeviceBinding.ets']) {
    if (!files.includes(required)) throw new Error('缺少原件检查目标 ' + required)
  }
  for (const file of files) checkSource(file, readFileSync(join(dir, file), 'utf8'))
}

if (import.meta.main) {
  checkOriginals()
  console.log('原件保护源码检查通过')
}
