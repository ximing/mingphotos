import os from 'node:os'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import { Photos } from '../entry/src/main/ets/core/Library.ts'
import { backupFolder, previousOriginals, storeOriginal } from '../entry/src/main/ets/core/Upload.ts'

const when = new Date(2025, 0, 1, 0, 0, 1).getTime()
const folder = '/home/Photos/MobileBackup/zhencang/2025/01'
const sha = data => createHash('sha256').update(data).digest('hex')
const md5 = data => createHash('md5').update(data).digest('hex')
const ok = data => ({ success: true, data })
const fail = code => ({ success: false, error: { code } })
const sample = Buffer.from('first sample')
const other = Buffer.from('other sample')

// File Station contract double. In particular, a successful multipart
// response can also mean that somebody else's file was skipped.
function station(bytes = sample, files = new Map()) {
  const writes = [], lookups = []
  let pending = ''
  return {
    files, writes, lookups,
    async checksum() { return md5(bytes) },
    async query(params) {
      lookups.push(params)
      assert.equal(params.version, '2')
      if (params.method === 'getinfo') {
        assert.equal(params.api, 'SYNO.FileStation.List')
        const paths = JSON.parse(params.path)
        assert.ok([1,2,4].includes(paths.length))
        assert.equal(params.additional, '["size"]')
        return ok({ files: paths.map(p => files.has(p)
          ? { path: p, isdir: false, additional: { size: files.get(p).length } }
          : { code: 408, path: p }).reverse() })
      }
      assert.equal(params.api, 'SYNO.FileStation.MD5')
      if (params.method === 'start') {
        pending = JSON.parse(params.file_path)
        assert.ok(files.has(pending))
        return ok({ taskid: 'T1' })
      }
      assert.equal(params.method, 'status')
      assert.equal(params.taskid, '"T1"')
      return ok({ finished: true, md5: md5(files.get(pending)).toUpperCase() })
    },
    async send(fields, name) {
      assert.deepEqual(fields, {
        api: 'SYNO.FileStation.Upload', version: '2', method: 'upload',
        path: folder, create_parents: 'true', overwrite: 'false', mtime: String(when), crtime: String(when)
      })
      const p = fields.path + '/' + name
      writes.push(p)
      if (!files.has(p)) files.set(p, bytes)
      return ok()
    }
  }
}

const submit = (s, name = 'IMG_01.jpg', bytes = sample, pair = '') =>
  storeOriginal(s, name, bytes.length, when, sha(bytes), pair)

test('personal Photos only, capture month in local time and no untrusted path input', async () => {
  assert.equal(backupFolder(when), folder)
  assert.equal(backupFolder(when - 2000), '/home/Photos/MobileBackup/zhencang/2024/12')
  const s = station()
  for (const ms of [-1, 0, NaN, Infinity, Number.MAX_SAFE_INTEGER]) assert.throws(() => backupFolder(ms))
  for (const n of ['../photo/a.jpg', 'a\\b.jpg', '.hidden.png', 'x\r\npart.mp4', 'root.exe', 'x.jpg\0.jpg']) {
    await assert.rejects(() => submit(s, n))
  }
  await assert.rejects(() => submit(s, 'x.jpg', sample, 'invalid'))
  await assert.rejects(() => submit(s, 'x.jpg', Buffer.alloc(0)))
  assert.equal(s.lookups.length, 0)
  const result = await submit(s, '旅行 #1%2F"09.JPG')
  assert.equal(result.remote, folder + '/旅行 #1_2F_09.JPG')
  assert.equal(result.digest, sha(sample))
  assert.equal(result.verified, true)
  assert.equal(result.skipped, false)
  assert.deepEqual(s.files.get(result.remote), sample)
})

test('preflight finds old unindexed conflicts without writes or a second metadata request', async () => {
  const old = '/home/Photos/MobileBackup/帧藏/2025/01'
  const conflict = old + '/test_' + sha(sample).slice(0,24) + '.jpg'
  const s = station()
  s.files.set(conflict,sample)
  const file = {station:s, name:'test.jpg', size:sample.length, digest:sha(sample)}
  assert.deepEqual(await previousOriginals([file],when),[conflict])
  assert.equal(s.lookups.filter(q=>q.method==='getinfo').length,1)
  s.files.set(folder+'/test.jpg',sample)
  assert.deepEqual(await previousOriginals([file],when),[folder+'/test.jpg'])
  assert.deepEqual(s.writes,[])
})

test('preflight checks both halves of an old live photo and never combines directories', async () => {
  const old = '/home/Photos/MobileBackup/帧藏/2025/01'
  const s = station(), clip = station(other,s.files)
  const files = [
    {station:s,name:'live.jpg',size:sample.length,digest:sha(sample)},
    {station:clip,name:'live.mp4',size:other.length,digest:sha(other)}
  ]
  const stem = '/live_' + sha(sample).slice(0,12) + sha(other).slice(0,12)
  const cover = old + stem + '.jpg', movie = old + stem + '.mp4'
  s.files.set(cover,sample)
  s.files.set(folder + stem + '.mp4',other)
  assert.deepEqual(await previousOriginals(files,when),[])
  s.files.set(movie,sample)
  assert.deepEqual(await previousOriginals(files,when),[])
  s.files.set(movie,other)
  s.lookups.length = clip.lookups.length = 0
  assert.deepEqual(await previousOriginals(files,when),[cover,movie])
  assert.equal([...s.lookups,...clip.lookups].filter(q=>q.method==='getinfo').length,1)
  assert.deepEqual([...s.writes,...clip.writes],[])
})

test('a free original name never hides an existing conflict copy, with one metadata call', async () => {
  const s = station()
  const original = folder + '/IMG_01.jpg'
  s.files.set(original,other)
  const saved = await submit(s)
  s.files.delete(original)
  s.lookups.length = 0
  const again = await submit(s)
  assert.equal(again.remote,saved.remote)
  assert.equal(again.skipped,true)
  assert.deepEqual(s.writes,[saved.remote])
  assert.equal(s.lookups.filter(q=>q.method==='getinfo').length,1)
  assert.deepEqual(JSON.parse(s.lookups[0].path),[original,saved.remote])
})

test('different content at same name and size gets a stable suffix, retry verifies both', async () => {
  assert.equal(sample.length, other.length)
  const original = folder + '/IMG_01.jpg'
  const s = station()
  s.files.set(original, other)
  const first = await submit(s)
  assert.equal(first.remote, folder + '/IMG_01_' + sha(sample).slice(0, 24) + '.jpg')
  const retry = await submit(s)
  assert.equal(retry.skipped, true)
  assert.equal(retry.remote, first.remote)
  assert.deepEqual(s.files.get(original), other)
  s.files.set(first.remote, other)
  await assert.rejects(() => submit(s), /未覆盖/)
  assert.deepEqual(s.writes, [first.remote])
})

test('a timed-out commit is recoverable and a same-size concurrent write is never marked successful', async () => {
  const s = station(), send = s.send
  s.send = async (...args) => { await send(...args); throw new Error('dropped') }
  await assert.rejects(() => submit(s), /dropped/)
  assert.equal((await submit(s)).skipped, true)
  assert.equal(s.writes.length, 1)
  for (const reply of [ok(), fail(414), fail(1805)]) {
    const race = station()
    race.send = async (f, n) => { race.files.set(f.path + '/' + n, other); return reply }
    await assert.rejects(() => submit(race), /不一致/)
  }
})

test('motion-photo companions always share a stable stem, including if the second upload failed', async () => {
  const pair = sha(sample) + sha(other)
  const name = '相片🌄'.repeat(50)
  const photo = station(), movie = station(other, photo.files)
  const a = await submit(photo, name + '.jpeg', sample, pair)
  assert.equal((await submit(photo, name + '.jpeg', sample, pair)).skipped, true)
  const b = await submit(movie, name + '.mp4', other, pair)
  assert.equal(a.remote.slice(0, -5), b.remote.slice(0, -4))
  assert.ok(Buffer.byteLength(path.basename(a.remote)) <= 143)
  assert.equal(photo.files.size, 2)
  const another = await submit(photo, name + '.jpeg', sample, sha(sample) + sha('different video'))
  assert.notEqual(a.remote, another.remote)
})

test('malformed lookups, account errors, quotas and missing checksums cannot produce a success receipt', async () => {
  const remote = folder + '/IMG_01.jpg'
  for (const response of [
    ok(), ok({ files: [] }), ok({ files: [{ path: 'wrong', code: 408 }] }),
    ok({ files: [{ path: remote, code: 407 }] }), ok({ files: [{ path: remote, isdir: false }] }),
    fail(105), fail(119), fail(416)
  ]) {
    const s = station()
    s.query = async () => response
    await assert.rejects(() => submit(s))
    assert.equal(s.writes.length, 0)
  }
  for (const response of [ok({ finished: true }), fail(119), ok({ finished: true, md5: 'bad' })]) {
    const s = station(), query = s.query
    s.query = async p => p.method === 'status' ? response : query(p)
    await assert.rejects(() => submit(s))
    assert.equal(s.writes.length, 1)
  }
  const s = station(), query = s.query
  let attempts = 0
  s.query = async p => p.method === 'status' && !attempts++ ? ok({ finished: false }) : query(p)
  assert.equal((await submit(s)).verified, true)
  assert.equal(attempts, 2)
})

// Exercise the actual ArkTS adapter and Wire offline. The RCP double never
// creates a network socket. Check request ordering, identity, session and bytes.
let receive
const deviceInfo = { sdkApiVersion: 24 }
const rcp = {
  Request: class {
    constructor(url, method, headers, content) { Object.assign(this, { url, method, headers, content }) }
  },
  MultipartForm: class { constructor(fields) { this.fields = fields } },
  UploadFromFile: class { constructor(file) { this.file = file } },
  createSession: () => ({ fetch: request => receive(request), close() {} })
}
const io = {
  OpenMode: { NOFOLLOW: fs.constants.O_NOFOLLOW, READ_ONLY: 0,
    WRITE_ONLY: fs.constants.O_WRONLY, CREATE: fs.constants.O_CREAT },
  accessSync: fs.existsSync, lstat: fs.promises.lstat, stat: fs.promises.stat, unlink: fs.promises.unlink,
  open: async (p, flags) => ({ fd: fs.openSync(p, flags) }),
  read: async (fd, b, opts) => {
    assert.ok(b.byteLength <= 256 * 1024)
    return fs.readSync(fd, Buffer.from(b), 0, Math.min(opts.length, 130001))
  },
  write: async (fd, b, opts) => typeof b === 'string' ? fs.writeSync(fd, b)
    : fs.writeSync(fd, Buffer.from(b), 0, opts.length),
  close: async f => fs.closeSync(f.fd)
}
const hashes = []
globalThis.backupStubs = { rcp, deviceInfo, fileIo: io, hash: { async hash(p, algorithm) {
  hashes.push(algorithm)
  return createHash(algorithm).update(fs.readFileSync(p)).digest('hex').toUpperCase()
} } }
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@kit.')) return { url: 'mock:backup', shortCircuit: true }
    if (spec.startsWith('.') && !path.extname(spec)) {
      for (const suffix of ['.ts', '.ets']) {
        const url = new URL(spec + suffix, ctx.parentURL)
        if (fs.existsSync(url)) return { url: url.href, shortCircuit: true }
      }
    }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url === 'mock:backup') return { format: 'module', shortCircuit: true, source:
      'export const {rcp,deviceInfo,fileIo,hash}=globalThis.backupStubs; export const common={},fileUri={},BusinessError={}' }
    if (url.endsWith('.ets')) return { format: 'module', shortCircuit: true,
      source: stripTypeScriptTypes(fs.readFileSync(new URL(url), 'utf8')) }
    return next(url, ctx)
  }
})
const { Wire } = await import('../entry/src/main/ets/core/Wire.ets')
const { uploadOriginal } = await import('../entry/src/main/ets/core/NasBackup.ets')
const success = result => ({ statusCode: 200, toJSON: () => result })
async function connection() {
  const host = 'example.test:5001'
  const wire = new Wire(host, '192.168.1.2')
  const api = new Photos(host, wire)
  receive = () => success(ok({ sid: 'test-session', synotoken: 'test-csrf' }))
  await api.login('sample', 'test', '')
  return { api, wire, demo: false }
}

for (const version of [20, 21, 24]) {
  test('native API ' + version + ' posts file last with intact bytes, valid session and no redirects', async t => {
    deviceInfo.sdkApiVersion = version
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhencang-upload-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const original = path.join(dir, 'temp-export')
    const bytes = Buffer.alloc(600017, 0x8c)
    bytes[0] = 0
    bytes[bytes.length - 1] = 0xff
    fs.writeFileSync(original, bytes)
    const connectionInfo = await connection()
    const server = station(bytes)
    const progress = []
    hashes.length = 0
    let transferred
    let form
    let request
    receive = async req => {
      if (typeof req.content === 'string') {
        const params = Object.fromEntries(new URLSearchParams(req.content))
        return success(await server.query(params))
      }
      request = req
      if (version < 21) {
        const raw = fs.readFileSync(req.content.file)
        assert.equal(String(raw.length), req.headers['Content-Length'])
        const parsed = await new Response(raw, { headers: req.headers }).formData()
        form = [...parsed.keys()]
        const item = parsed.get('file')
        transferred = Buffer.from(await item.arrayBuffer())
        parsed.delete('file')
        await server.send(Object.fromEntries(parsed), item.name)
      } else {
        form = req.content.keys
        const { file, ...fields } = req.content.fields
        transferred = fs.readFileSync(file.contentOrPath)
        await server.send(fields, file.remoteFileName)
      }
      const notify = req.configuration.tracing.httpEventsHandler.onUploadProgress
      notify(0, 1)
      notify(100, 80)
      notify(100, 20)
      notify(100, 100)
      return success(ok())
    }
    const params = [connectionInfo, original, '青山.jpg', bytes.length, when, v => progress.push(v), sha(bytes)]
    const result = await uploadOriginal(...params)
    assert.equal(result.remote, folder + '/青山.jpg')
    assert.equal(result.verified, true)
    assert.deepEqual(hashes, ['md5'])
    assert.equal(request.url, 'https://example.test:5001/webapi/entry.cgi')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.Cookie, 'id=test-session')
    assert.equal(request.headers['X-SYNO-TOKEN'], 'test-csrf')
    assert.equal(request.configuration.transfer.autoRedirect, false)
    assert.equal(request.configuration.proxy, 'no-proxy')
    assert.equal(request.configuration.dns.dnsRules[0].host, 'example.test')
    assert.deepEqual(form, ['api', 'version', 'method', 'path', 'create_parents', 'overwrite', 'mtime', 'crtime', 'file'])
    assert.deepEqual(transferred, bytes)
    assert.deepEqual(progress, [Math.floor(bytes.length * 0.8), bytes.length])
    assert.deepEqual(fs.readdirSync(dir), ['temp-export'])
    assert.deepEqual(fs.readFileSync(original), bytes)

    receive = req => typeof req.content === 'string' ? success(fail(408)) : { statusCode: 302 }
    await assert.rejects(() => uploadOriginal(...params), /302/)
    assert.deepEqual(fs.readdirSync(dir), ['temp-export'])
    await assert.rejects(() => uploadOriginal(connectionInfo, original, 'x.jpg', bytes.length + 1, when), /不完整/)
    await assert.rejects(() => uploadOriginal({ demo: true }, original, 'x.jpg', bytes.length, when), /连接群晖/)
    await connectionInfo.api.logout()
    await assert.rejects(() => uploadOriginal(...params), /请先连接/)
  })
}
