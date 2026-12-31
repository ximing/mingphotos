import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { BackupQueue, BackupConfig, forOwner } from '../entry/src/main/ets/core/Queue.ts'
import { sanitizeDiag, recordDiag, readDiag, clearDiag } from '../entry/src/main/ets/core/Diag.ts'
import { AccessDeniedError, Photos, SessionExpiredError, explain, isAccessDenied, isSessionExpired, isSpaceDeniedCode } from '../entry/src/main/ets/core/Library.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const item = (i, extra = {}) => ({
  uri: 'picker://private/' + i,
  key: 'k' + i,
  name: i + '.jpg',
  stamp: 1700000000 + i,
  added: 200 - i,
  video: false,
  isMoving: false,
  size: 1024,
  ...extra
})

function makeQueue(source, config = new BackupConfig()) {
  const h = { source, state: null, calls: [], config, persisted: null, failKeys: new Set(), wifi: true }
  h.port = {
    pick: async () => h.source,
    albums: async () => [{ uri: 'library:/all', name: '全部照片与视频', count: h.source.length }],
    scan: async (uri, offset, limit) => h.source.slice(offset, offset + limit),
    prepare: async row => [{ name: row.name, path: '/tmp/' + row.name, size: 32, hash: 'h-' + row.key }],
    release() {},
    wireless: () => h.wifi,
    close() {},
    store(cfg) { h.persisted = structuredClone(cfg) },
    async send(file, stamp, pair, progress, verified) {
      h.calls.push(file.name)
      const key = file.hash.slice(2)
      if (h.failKeys.has(key)) throw new Error('模拟坏文件导出失败')
      progress(file.size)
      if (verified) verified('/home/Photos/MobileBackup/zhencang/2026/05/' + file.name)
      return false
    }
  }
  h.queue = new BackupQueue(h.port, config, v => { h.state = v })
  return h
}

test('Queue.skipFailed in manual mode skips bad item, finishes rest, and keeps failed row status', async () => {
  const src = [item(1), item(2), item(3)]
  const cfg = forOwner(new BackupConfig(), 'owner-a')
  const h = makeQueue(src, cfg)
  h.failKeys.add('k2')

  await h.queue.pick()
  await h.queue.run()
  assert.equal(h.state.phase, 'failed')
  assert.equal(h.state.saved, 1)
  assert.equal(h.state.failed, 1)
  assert.deepEqual(h.state.rows.map(r => r.status), ['saved', 'failed', 'pending'])

  h.queue.skipFailed()
  await tick()
  assert.equal(h.state.phase, 'done')
  assert.equal(h.state.saved, 2)
  assert.equal(h.state.failed, 1)
  assert.equal(h.state.skippedFailed, 1)
  assert.equal(h.state.remaining, 1)
  assert.deepEqual(h.state.rows.map(r => r.status), ['saved', 'failed', 'saved'])
  assert.deepEqual(h.persisted.manual.map(r => r.status), ['saved', 'failed', 'saved'])
  assert.deepEqual(h.calls, ['1.jpg', '2.jpg', '3.jpg'])
})

test('Queue.skipFailed on the last manual item finishes as done and keeps failed status', async () => {
  const src = [item(1), item(2)]
  const cfg = forOwner(new BackupConfig(), 'owner-a')
  const h = makeQueue(src, cfg)
  h.failKeys.add('k2')

  await h.queue.pick()
  await h.queue.run()
  assert.equal(h.state.phase, 'failed')
  assert.equal(h.state.failed, 1)

  h.queue.skipFailed()
  await tick()
  assert.equal(h.state.phase, 'done')
  assert.equal(h.state.saved, 1)
  assert.equal(h.state.failed, 1)
  assert.deepEqual(h.state.rows.map(r => r.status), ['saved', 'failed'])
})

test('Queue.skipFailed in auto mode finishes remaining items but never advances checkpoint or revisions', async () => {
  const src = [item(1), item(2), item(3)]
  const cfg = forOwner({
    owner: 'owner-a',
    album: 'library:/all',
    label: '全部照片与视频',
    automatic: true,
    checkpoint: 'prev-head',
    revisions: ['prev-head'],
    last: 12345
  }, 'owner-a')
  const h = makeQueue(src, cfg)
  h.failKeys.add('k1')

  h.queue.startAlbum()
  await tick()
  assert.equal(h.state.phase, 'failed')
  assert.equal(h.state.failed, 1)
  assert.equal(h.config.checkpoint, 'prev-head')
  assert.deepEqual(h.config.revisions, ['prev-head'])

  h.queue.skipFailed()
  await tick()
  assert.equal(h.state.phase, 'done')
  assert.equal(h.state.saved, 2)
  assert.equal(h.state.failed, 1)
  assert.equal(h.state.skippedFailed, 1)
  assert.equal(h.state.message, '已完成其余文件，仍有失败项未备份，下次会继续核对')
  assert.equal(h.config.checkpoint, 'prev-head')
  assert.deepEqual(h.config.revisions, ['prev-head'])
  assert.equal(h.persisted.checkpoint, 'prev-head')
  assert.deepEqual(h.persisted.revisions, ['prev-head'])
  assert.deepEqual(h.calls, ['1.jpg', '2.jpg', '3.jpg'])

  // Next pass retries the previously skipped item and advances checkpoint once all succeed.
  h.failKeys.clear()
  h.queue.startAlbum()
  await tick()
  assert.equal(h.state.phase, 'done')
  assert.equal(h.state.failed, 0)
  assert.equal(h.config.checkpoint, 'k1')
  assert.deepEqual(h.config.revisions, ['k1', 'k2', 'k3'])
})

test('Diag.sanitizeDiag redacts credentials and tokens, and ring buffer caps at 80 entries', () => {
  clearDiag()
  const raw = 'passwd=myPass123&otp_code=654321&sid=sess_abc&synotoken=tok_xyz Cookie: id=secret_cookie https://nas.local:5001/webapi/entry.cgi?api=SYNO.API.Auth&passwd=abc'
  const clean = sanitizeDiag(raw)
  for (const leak of ['myPass123', '654321', 'sess_abc', 'tok_xyz', 'secret_cookie', 'passwd=abc']) {
    assert.ok(!clean.includes(leak), 'should redact ' + leak + ' in: ' + clean)
  }
  const jsonClean = sanitizeDiag('{"passwd":"p1","otp_code":"999","sid":"s1","synotoken":"t1","Cookie":"id=c1"}')
  for (const leak of ['p1', '999', 's1', 't1', 'c1']) {
    assert.ok(!jsonClean.includes(leak), 'should redact json secret ' + leak + ' in: ' + jsonClean)
  }

  for (let i = 1; i <= 100; i++) {
    recordDiag('Test', 'op', 'entry-' + i)
  }
  const logs = readDiag()
  assert.equal(logs.length, 80)
  assert.ok(logs[0].includes('entry-21'))
  assert.ok(logs[79].includes('entry-100'))
  clearDiag()
  assert.equal(readDiag().length, 0)
})

test('SessionExpiredError and isSessionExpired detect DSM codes 106, 107, and 119', async () => {
  for (const code of [106, 107, 119]) {
    const replies = [
      { success: true, data: { sid: 's', synotoken: 't' } },
      { success: false, error: { code } }
    ]
    const api = new Photos('https://example.test:5001', {
      async post() { return replies.shift() }
    })
    await api.login('user', 'pass', '')
    let caught
    try {
      await api.list(false, false, 0)
    } catch (err) {
      caught = err
    }
    assert.ok(caught instanceof SessionExpiredError, 'code ' + code + ' should throw SessionExpiredError')
    assert.equal(isSessionExpired(caught), true)
    assert.equal(caught.message, '会话已失效，请重新登录')
  }

  assert.equal(isSessionExpired(new Error('会话已失效，请重新登录')), true)
  assert.equal(isSessionExpired(new Error('账号没有此空间的访问权限')), false)
  assert.equal(isSessionExpired(null), false)
})

test('FormKit form_config removes deprecated colorMode and Picks closes FDs deterministically without setTimeout', async t => {
  const config = JSON.parse(fs.readFileSync(new URL('../entry/src/main/resources/base/profile/form_config.json', import.meta.url), 'utf8'))
  for (const form of config.forms) {
    assert.equal('colorMode' in form, false, 'deprecated colorMode should be removed')
  }
  const picksSource = fs.readFileSync(new URL('../entry/src/main/ets/widget/Picks.ets', import.meta.url), 'utf8')
  assert.equal(/\bsetTimeout\b/.test(picksSource), false, 'Picks.ets must not use setTimeout for FD closing')

  const openFds = new Set()
  let closedCount = 0
  let finishUpdate
  const io = {
    accessSync: fs.existsSync, statSync: fs.statSync, mkdirSync: fs.mkdirSync, listFileSync: fs.readdirSync,
    unlinkSync: fs.unlinkSync, renameSync: fs.renameSync, readTextSync: p => fs.readFileSync(p, 'utf8'),
    OpenMode: { READ_ONLY: fs.constants.O_RDONLY },
    openSync: (p, flags) => {
      const fd = fs.openSync(p, flags)
      openFds.add(fd)
      return { fd }
    },
    closeSync: file => {
      assert.ok(openFds.has(file.fd), 'must not double-close fd ' + file.fd)
      openFds.delete(file.fd)
      closedCount++
      fs.closeSync(file.fd)
    }
  }
  globalThis.zhencangEnhancementKit = {
    image: {PixelMapFormat:{RGBA_8888:3}},faceDetector:{},
    fileIo: io,
    FormExtensionAbility: class {},
    formInfo: {FormDimension:{Dimension_2_4:3}, FormParam: { IDENTITY_KEY: 'id', NAME_KEY: 'name', TEMPORARY_KEY: 'temp' } },
    formBindingData: { createFormBindingData: payload => payload },
    formProvider: {
      updateForm: () => new Promise(resolve => { finishUpdate = resolve }),
      getPublishedRunningFormInfoById: async id => ({ formId: id, formName: 'MemoryCard' })
    },
    saveFile: (p, bytes) => fs.writeFileSync(p, typeof bytes === 'string' ? bytes : Buffer.from(bytes)),
    discard: p => { try { fs.unlinkSync(p) } catch {} },
    saveFileAsync: async (p, bytes) => fs.writeFileSync(p, typeof bytes === 'string' ? bytes : Buffer.from(bytes)),
    discardAsync: async p => { try { fs.unlinkSync(p) } catch {} }
  }
  registerHooks({
    resolve(spec, ctx, next) {
      if (spec.startsWith('@kit.') || ['../core/Media','../core/Wire','../core/VaultStore','./Wire'].includes(spec)) return { url: 'mock:enh-widget', shortCircuit: true }
      if (spec.startsWith('.') && !path.extname(spec)) {
        const ext = ['./Picks','./Recommendations','./CardSource','./Focus'].includes(spec) ? '.ets' : '.ts'
        return { url: new URL(spec + ext, ctx.parentURL).href, shortCircuit: true }
      }
      return next(spec, ctx)
    },
    load(url, ctx, next) {
      if (url === 'mock:enh-widget') return {
        format: 'module', shortCircuit: true,
        source: 'export const { image, faceDetector, fileIo, FormExtensionAbility, formInfo, formBindingData, formProvider, saveFile, discard, saveFileAsync, discardAsync } = globalThis.zhencangEnhancementKit; export const Library = {}, Want = {}, Wire = class {}, readLogin = async()=>undefined'
      }
      if (url.endsWith('.ets')) return {
        format: 'module', shortCircuit: true,
        source: stripTypeScriptTypes(fs.readFileSync(new URL(url), 'utf8'))
      }
      return next(url, ctx)
    }
  })

  const { Picks } = await import('../entry/src/main/ets/widget/Picks.ets')
  const { default: MomentForm } = await import('../entry/src/main/ets/widget/MomentForm.ets')
  const { Frame } = await import('../entry/src/main/ets/core/Library.ts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhencang-enh-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const book = new Picks(root)
  book.enter('acct')
  const f = Object.assign(new Frame(), { id: 7, stamp: Math.floor(Date.now() / 1000) })
  const jpeg = fs.readFileSync(new URL('../entry/src/main/resources/rawfile/scene2.jpg', import.meta.url))
  await book.toggle(f, { data: async () => jpeg })

  const form = new MomentForm()
  form.context = { filesDir: root }
  form.onAddForm({ parameters: { id: '50', name: 'HistoryCard' } })
  assert.equal(openFds.size, 1, 'onAddForm should keep FD open until lifecycle closes it')

  form.onUpdateForm('50')
  // Previous onAddForm FD closed; updateForm FD still open until promise settles.
  assert.equal(closedCount, 1)
  assert.equal(openFds.size, 1)
  finishUpdate()
  await tick()
  assert.equal(openFds.size, 0, 'pushForm finally must close FD once updateForm settles')
  assert.equal(closedCount, 2)

  form.onAddForm({ parameters: { id: '51', name: 'HistoryCard' } })
  assert.equal(openFds.size, 1)
  form.onStop()
  assert.equal(openFds.size, 0, 'onStop must close all remaining addFds')
  assert.equal(closedCount, 3)
})

test('shared space permission codes 105 and 800-804 throw AccessDeniedError across photos, videos, timeline, folders, smart and search', async () => {
  const { Gallery } = await import('../entry/src/main/ets/core/Gallery.ts')
  const { SmartAlbums, SmartView } = await import('../entry/src/main/ets/core/Smart.ts')
  const { byDate } = await import('../entry/src/main/ets/core/Dates.ets')
  const { keywordPage } = await import('../entry/src/main/ets/core/Search.ets')
  for (const code of [105, 800, 801, 802, 803, 804]) {
    assert.equal(isSpaceDeniedCode(code), true, 'expected space denied code ' + code)
    assert.equal(explain(code, false), '账号没有此空间的访问权限')
    const wire = {
      async post(_url, _headers, body) {
        const q = new URLSearchParams(body)
        if (q.get('method') === 'login') return { success: true, data: { sid: 's', synotoken: 't' } }
        return { success: false, error: { code } }
      }
    }
    const api = new Photos('https://example.test:5001', wire)
    await api.login('user', 'pass', '')

    for (const videos of [false, true]) {
      await assert.rejects(() => api.list(true, videos, 0), err => err instanceof AccessDeniedError && isAccessDenied(err))
    }
    const gallery = new Gallery(api, wire)
    await assert.rejects(() => gallery.years(true), err => err instanceof AccessDeniedError && isAccessDenied(err))
    await assert.rejects(() => gallery.folders(true, 0, 0), err => err instanceof AccessDeniedError && isAccessDenied(err))
    const smart = new SmartAlbums(api, wire)
    await assert.rejects(() => smart.groups(new SmartView('people', true), 0), err => err instanceof AccessDeniedError && isAccessDenied(err))
    await assert.rejects(() => byDate(api, wire, 'https://example.test:5001', true, [{ start_time: 1, end_time: 2 }], 0), err => err instanceof AccessDeniedError && isAccessDenied(err))
    await assert.rejects(() => keywordPage(api, wire, true, 'cat', 0), err => err instanceof AccessDeniedError && isAccessDenied(err))
  }

  // Video list_with_filter returning 101 falls back to legacy list(type="video")
  const calls = []
  const fallbackWire = {
    async post(_url, _headers, body) {
      const q = new URLSearchParams(body)
      calls.push([q.get('api'), q.get('method'), q.get('item_type'), q.get('type')])
      if (q.get('method') === 'login') return { success: true, data: { sid: 's', synotoken: 't' } }
      if (q.get('method') === 'list_with_filter') return { success: false, error: { code: 101 } }
      return { success: true, data: { list: [] } }
    }
  }
  const fallbackApi = new Photos('https://example.test:5001', fallbackWire)
  await fallbackApi.login('user', 'pass', '')
  const batch = await fallbackApi.list(true, true, 0)
  assert.equal(batch.count, 0)
  assert.deepEqual(calls.slice(1), [
    ['SYNO.FotoTeam.Browse.Item', 'list_with_filter', '[-2]', null],
    ['SYNO.FotoTeam.Browse.Item', 'list', null, '"video"']
  ])
})

test('PhotoSearch filter and album scope builders bind reactive state via this instead of pass-by-value booleans', () => {
  const searchSource = fs.readFileSync(new URL('../entry/src/main/ets/views/PhotoSearch.ets', import.meta.url), 'utf8')
  assert.doesNotMatch(searchSource, /chip\([^)]*active\s*:\s*boolean/, 'must not pass reactive active boolean by value to @Builder')
  assert.match(searchSource, /filter\(label:\s*string,\s*value:\s*string\)[^}]*this\.kind\s*===\s*value/)
  assert.match(searchSource, /albumChip\(label:\s*string,\s*value:\s*SearchScope\)[^}]*this\.scope\s*===\s*value/)
  assert.match(searchSource, /spaceDenied/)
})
