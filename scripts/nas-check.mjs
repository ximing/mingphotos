// Local, opt-in integration check. No account argument, arbitrary-file upload or delete operation.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { endpoint, localIp, Photos, form, isImage, companion, checkedRange } from '../entry/src/main/ets/core/Library.ts'
import { BackupConfig, BackupQueue } from '../entry/src/main/ets/core/Queue.ts'
import { backupFolder, storeOriginal } from '../entry/src/main/ets/core/Upload.ts'
import { browse } from '../entry/src/main/ets/core/Discovery.ts'
import { memories } from '../entry/src/main/ets/core/Memories.ts'

const user = 'mingphotos_test'
// Preserve the first NAS acceptance date across reruns, even if Photos has not
// indexed a prior upload yet. Upload.ts derives the destination from this date.
const sampleDay = new Date(2026, 11, 26, 12)
const hash = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex')
class CheckFailure extends Error {}
function check(ok, safeMessage) { if (!ok) throw new CheckFailure(safeMessage) }

export function parseInput(input) {
  const [password, otp = '', ...rest] = input.split(/\r?\n/)
  check(password && !password.includes('\r') && (!otp || /^\d{6}$/.test(otp)) && rest.every(line => !line),
    '未提供临时密码或验证码格式错误')
  return [password, otp]
}

// Only trust complete, locally defined messages. A DSM response can contain
// arbitrary strings even where the TypeScript client expects a numeric code.
const diagnostics = new Set([
  '群晖拒绝登录，请检查 DSM 应用程序权限（402）', '此账号已停用',
  '账号或密码不正确，请核对后再试', '请输入群晖的两步验证码',
  '验证码无效，请使用最新的验证码', '需要两步验证，请先在 DSM 确认账号设置',
  '群晖暂时限制了登录，请稍后再试', '会话已失效，请重新登录',
  '请确认账号有 File Station 和个人 Photos 读写权限', '账号没有此空间的访问权限',
  '无法确认群晖目标文件，请重试', '无法确认群晖文件大小，请重试',
  '群晖文件与原件不一致，请保留原件并重试', '群晖没有返回校验任务',
  '未取得完整的群晖校验结果', '同名文件内容不同，未覆盖，请检查群晖中的文件'
])

function fixture(source, name, digest) {
  const bytes = readFileSync(new URL('../entry/src/main/resources/rawfile/' + source, import.meta.url))
  check(hash(bytes) === digest, '内置样本与审核版本不符，停止')
  return { name, bytes, size: bytes.length, hash: digest }
}

export function samples(day = sampleDay) {
  const year = day.getFullYear(), month = day.getMonth(), date = day.getDate()
  const previous = year - (month === 1 && date === 29 ? 4 : 1)
  const noon = y => new Date(y, month, date, 12).getTime() / 1000
  const still = fixture('scene2.jpg', 'MPQA_history.jpg', '5449682a7094cdc95bc0e1292d2d1bb378f695b9ab78a80dafdbdd9b74fbbb4f')
  const cover = fixture('scene3.jpg', 'MPQA_motion.jpg', 'f022f36df7fc27bb273c1116a201b1f9bfb5b11b33d63e4192a5621b52d3ebeb')
  const clip = fixture('tide.mp4', 'MPQA_motion.mp4', '3f9361e3b4272837ce83a6d437f3eeec64f2b3afb62b3259b762956230c26ce7')
  const movie = fixture('sun.mp4', 'DJI_MPQA_sample.mp4', 'adf5a09ea0fa70b9ae0c772e534ea96f1869f71c661ba48f13bf144808dc6f2b')
  const suffix = cover.hash.slice(0, 12) + clip.hash.slice(0, 12)
  const groups = [[still], [cover, clip], [movie]]
  const refs = groups.map((files, i) => ({
    key: files[0].name, name: files[0].name, stamp: i ? noon(year) : noon(previous),
    video: i === 2, isMoving: i === 1, files
  }))
  for (const item of refs) for (const file of item.files) {
    file.folder = backupFolder(item.stamp * 1000)
    file.target = item.isMoving ? file.name.replace('.', '_' + suffix + '.') : file.name
  }
  return refs
}

export function transport(address, ip, report = console.log) {
  const origin = new URL(endpoint(address))
  const host = origin.hostname
  const lan = localIp(ip)
  check(lan && !/^\d+(\.\d+)*$/.test(host), '必须提供证书主机名和内网地址')
  let announced = false
  async function send(url, headers, payload) {
    const where = new URL(url)
    check(where.origin === origin.origin && ['/webapi/entry.cgi','/webapi/query.cgi'].includes(where.pathname),
      '请求地址不在测试范围')
    const h = { ...headers, Host: origin.host, 'Accept-Encoding': 'identity' }
    if (payload) h['Content-Length'] = String(payload.length)
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: lan, port: origin.port || 443, servername: host, agent: false,
        rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
        method: payload ? 'POST' : 'GET', headers: h, path: where.pathname + where.search,
        signal: AbortSignal.timeout(25000)
      }, res => {
        if (!announced) {
          announced = true
          report('HTTPS 证书有效期至 ' + res.socket.getPeerCertificate().valid_to)
        }
        if (![200,206].includes(res.statusCode)) {
          res.destroy()
          reject(new CheckFailure('群晖返回 HTTP ' + res.statusCode + '，不会跟随跳转'))
          return
        }
        const chunks = []
        let count = 0
        res.on('error', reject)
        res.on('data', buf => {
          count += buf.length
          if (count > 4 * 1024 * 1024) res.destroy(new CheckFailure('响应超过测试上限'))
          else chunks.push(buf)
        })
        res.on('end', () => resolve({ data: Buffer.concat(chunks), status: res.statusCode, headers: res.headers }))
      })
      req.on('error', reject)
      req.end(payload)
    })
  }
  function decode(response) {
    let obj
    try { obj = JSON.parse(response.data.toString('utf8')) } catch {}
    check(typeof obj?.success === 'boolean', '未收到 DSM 接口响应')
    return obj
  }
  const apiUrl = origin.origin + '/webapi/entry.cgi'
  return {
    send,
    async preflight() {
      const expected = {'SYNO.Foto.Browse.Item':2,'SYNO.Foto.Thumbnail':2,'SYNO.Foto.Download':1,
        'SYNO.Foto.Streaming':1,'SYNO.FileStation.List':2,'SYNO.FileStation.Upload':2,'SYNO.FileStation.MD5':2}
      const params = form({api:'SYNO.API.Info',version:'1',method:'query',query:Object.keys(expected).join(',')})
      const result = decode(await send(origin.origin + '/webapi/query.cgi?' + params, {}))
      for (const [key,ver] of Object.entries(expected)) {
        const row = result.data?.[key]
        check(row?.minVersion <= ver && row?.maxVersion >= ver, '服务版本不匹配 ' + key)
      }
      report('七项接口均已公布所需版本。尚未登录或写入。')
    },
    apiUrl,
    async post(url, headers, fields) {
      const reply = decode(await send(url, {...headers, 'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'}, Buffer.from(fields)))
      const q = new URLSearchParams(fields)
      if (!reply.success && Number.isInteger(reply.error?.code) && reply.error.code !== 408) {
        report(q.get('api') + ' ' + q.get('method') + ' 返回码 ' + reply.error.code)
      }
      if (q.get('method') === 'logout') check(reply.success, '未能确认注销')
      return reply
    },
    async upload(headers, fields, file) {
      const boundary = '----MPQA' + randomUUID()
      const parts = Object.entries(fields).map(([key,value]) =>
        '--' + boundary + '\r\nContent-Disposition: form-data; name="' + key + '"\r\n\r\n' + value + '\r\n')
      parts.push('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' +
        file.target + '"\r\nContent-Type: application/octet-stream\r\n\r\n')
      const payload = Buffer.concat([Buffer.from(parts.join('')), file.bytes, Buffer.from('\r\n--' + boundary + '--\r\n')])
      return decode(await send(apiUrl, {...headers, 'Content-Type':'multipart/form-data; boundary=' + boundary}, payload))
    }
  }
}

export async function runCheck(wire, password, otp = '', report = console.log, tries = 21, today = new Date()) {
  const api = new Photos(new URL(wire.apiUrl).origin, wire)
  const refs = samples()
  const files = refs.flatMap(x => x.files)
  const allowed = new Set(files.map(f => f.target))
  const sent = new Set()
  let stage = '登录'
  let lastError, view, authenticated = false
  const list = async (video = false) => {
    const page = await api.list(false, video, 0)
    check(!page.more && page.count <= files.length && (video || page.count === page.frames.length) &&
      new Set(page.frames.map(f => f.name)).size === page.frames.length &&
      page.frames.every(f => allowed.has(f.name) && !f.team), '检测到非测试内容或无法识别的条目，停止')
    return page.frames
  }
  // Reuse the app's getinfo and checksum logic for a read-only pass. Reaching
  // send means the exact target was absent. Never synthesize a successful write.
  const absent = new Error()
  async function transfer(file, stamp, pair, inspectOnly) {
    const target = file.folder + '/' + file.target
    const sibling = target.replace(/(\.[^/.]+)$/, '_' + file.hash.slice(0,24) + '$1')
    const station = {
      checksum: async () => hash(file.bytes, 'md5'),
      query: params => {
        const valid = (params.api === 'SYNO.FileStation.List' && params.method === 'getinfo' &&
          (params.path === JSON.stringify([target]) || (!pair && params.path === JSON.stringify([target,sibling])))) ||
          (params.api === 'SYNO.FileStation.MD5' &&
          (params.method === 'status' || (params.method === 'start' && params.file_path === JSON.stringify(target))))
        check(valid, '目标路径冲突，已阻止新增副本')
        return wire.post(wire.apiUrl, api.headers(), form(params))
      },
      send: (fields, name) => {
        check(name === file.target, '目标路径冲突，已阻止新增副本')
        check(fields.api === 'SYNO.FileStation.Upload' && fields.method === 'upload' && fields.overwrite === 'false' &&
          fields.path === file.folder && name === file.target && !sent.has(name),
          '阻止了非预期的写入')
        if (inspectOnly) throw absent
        check(stage === '首次上传与校验', '阻止了非预期的写入')
        sent.add(name)
        return wire.upload(api.headers(), fields, file)
      }
    }
    try {
      const result = await storeOriginal(station, file.name, file.size, stamp * 1000, file.hash, pair)
      check(result.verified && result.remote === target, '远端校验未通过')
      return result.skipped
    } catch (err) {
      if (inspectOnly && err === absent) return false
      throw err
    }
  }
  const queue = new BackupQueue({
    pick: async () => refs, prepare: async item => item.files,
    release() {}, close() {}, store() {}, wireless: () => true,
    async send(file, stamp, pair) {
      try { return await transfer(file, stamp, pair, false) }
      catch (err) { lastError = err; throw err }
    }
  }, new BackupConfig(), state => {view = state})
  try {
    await api.login(user, password, otp)
    authenticated = true
    stage = '检查测试账号个人空间'
    const indexed = await list()
    stage = '只读核对备份目标'
    for (const item of refs) {
      const pair = item.isMoving ? item.files.map(f => f.hash).join('') : ''
      for (const file of item.files) {
        const exists = await transfer(file, item.stamp, pair, true)
        const frame = indexed.find(f => f.name === file.target)
        check(!frame || exists, '索引中存在同名条目，但预期路径缺少对应样本，停止')
      }
    }
    report('已登录测试用户，个人空间和四个目标路径检查通过。样本日期固定为首次验收日 2026-12-26 及其往年同日。')
    for (const second of [false,true]) {
      stage = second ? '重复备份校验' : '首次上传与校验'
      await queue.pick()
      check(view.phase === 'ready' && view.total === 3, '样本清单异常')
      await queue.run()
      if (lastError) throw lastError
      check(view.phase === 'done' && view.saved + view.skipped === 3, '队列未全部完成')
      check(!second || view.skipped === 3, '重复提交并非零新增')
      report(stage + '完成。新增 ' + view.saved + ' 项，已存在 ' + view.skipped + ' 项，已核对 4 个文件。')
    }
    stage = '等待 Photos 建立索引'
    let frames, still, video, motion, paired
    for (let i=0; i<tries; i++) {
      if (i) await delay(3000)
      frames = await list()
      still = frames.find(f => f.name === files[0].target)
      video = frames.find(f => f.name === files[3].target)
      motion = frames.find(f => f.name === files[1].target)
      paired = motion && companion(motion, frames)
      if (still && video && motion && (motion.kind === 'live' || paired?.name === files[2].target)) break
    }
    check(still && video && motion, '索引尚不完整，稍后可再检查')
    stage = '视频分类与 DJI 文件名筛选'
    const videos = await list(true)
    check(video.video() && browse(videos,'','dji').some(f => f.id === video.id), '找不到示例视频')
    report('时间线和视频筛选通过。Photos 索引了 ' + frames.length + ' 项。')
    stage = '缩略图与原图回读'
    const thumb = await wire.send(api.thumbnail(still,'sm'),api.headers())
    check(isImage(Uint8Array.from(thumb.data).buffer), '缩略图尚不可用')
    const original = await wire.send(api.original(still),api.headers())
    check(original.data.equals(files[0].bytes), '原图回读与样本不同')
    report('缩略图可用，原图逐字节一致。')
    stage = '视频取流'
    const stream = await wire.send(api.video(video), {...api.headers(),Range:'bytes=0-4095'})
    if (stream.status === 206) {
      const info = checkedRange(stream.headers['content-range'],0,stream.data.length)
      check(info.total === files[3].size && stream.data.equals(files[3].bytes.subarray(0,stream.data.length)), '分段内容异常')
    } else check(stream.data.equals(files[3].bytes), '完整短片回读不一致')
    report('视频取流通过，HTTP ' + stream.status + '。')
    stage = '动态照片配对'
    check(motion.kind === 'live' || paired?.name === files[2].target, '未识别为动态照片或未匹配到样本短片，请检查索引')
    report(motion.kind === 'live' ? '群晖识别为动态照片。' : '匹配到同名短片。')
    const matchesHistory = day => memories(frames, [], false, day).history.some(f=>f.id===still.id)
    report(matchesHistory(sampleDay) ?
      '按模拟日期 2026-12-26，往年同日的样本已匹配。' : '群晖未按模拟拍摄日期索引，历史回忆需另测。')
    report(matchesHistory(today) ? '真实当天也命中历史样本。' : '真实当天未命中历史样本，复测会保留原拍摄日期。')
    report('仅完成 Mac 接口验证。设备播放、拍摄、系统选择器和桌面卡片需在鸿蒙端另验。')
  } catch (error) {
    // Never include request data, HTTP headers, credentials or server-supplied strings.
    const known = error instanceof CheckFailure || diagnostics.has(error?.message)
    throw new CheckFailure(stage + '失败。' + (known ? error.message : '请检查网络、临时账户权限或接口兼容性。'))
  } finally {
    queue.close()
    if (authenticated) {
      try { await api.logout(); report('已请求退出临时会话。') }
      catch { report('未确认退出，请在 DSM 停用测试用户。') }
    }
  }
}

if (import.meta.main) {
  try {
    const [mode, host, ip] = process.argv.slice(2)
    check(process.argv.length === 5 && ['--preflight','--run'].includes(mode), '需要模式、证书地址和内网 IP')
    const wire = transport(host, ip)
    await wire.preflight()
    if (mode === '--run') {
      check(!process.stdin.isTTY, '凭据只经标准输入管道传递，不接受命令行密码')
      let input = ''
      process.stdin.setEncoding('utf8')
      for await (const chunk of process.stdin) { input += chunk; check(input.length <= 1024, '输入过长') }
      const [password, otp] = parseInput(input)
      await runCheck(wire, password, otp)
    }
  } catch (err) {
    console.error(err instanceof CheckFailure ? err.message : '连接失败，请检查群晖地址、HTTPS 证书和网络。')
    process.exitCode = 1
  }
}
