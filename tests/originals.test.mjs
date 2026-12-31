import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { checkOriginals, checkSource } from '../scripts/check-originals.mjs'
import { storeOriginal } from '../entry/src/main/ets/core/Upload.ts'

const source = file => readFileSync(new URL('../entry/src/main/ets/' + file, import.meta.url), 'utf8')

test('current application passes and cleanup of private files and caches remains possible', () => {
  checkOriginals()
  checkSource('core/Cache.ets', `
    // Never use SYNO.FileStation.Delete
    /* helper.deleteAssets(uris) */
    this.pending.delete(id)
    fs.unlinkSync(this.cacheDir + '/thumb')
    fs.renameSync(tmp, this.file)
    await fs.open(asset.uri, fs.OpenMode.READ_ONLY)
  `)
})

test('reject destructive or unreviewed NAS operations, including bracket and URL forms', () => {
  for (const snippet of [
    "station.query({api: 'SYNO.FileStation.Delete', method: 'start'})",
    "station.query({api: 'SYNO.FileStation.CopyMove', method: 'start'})",
    "station.query({api: 'SYNO.FileStation.Rename', method: 'rename'})",
    "station.query({api: 'SYNO.FileStation.Upload', method: 'upload'})",
    "form({api: 'SYNO.FotoTeam.Browse.Item', method: 'delete'})",
    "args['method'] = 'move'", 'params.method = operation', 'form({"method":"remove"})',
    "const url = '?api=SYNO.Foto.Browse.Item&method=delete'",
    "new rcp.Request(url, 'DELETE', headers)", "fields['overwrite'] = 'true'"
  ]) assert.throws(() => checkSource('core/New.ets', snippet), /NAS|HTTP|覆盖/, snippet)
})

test('reject changed or missing non-overwriting personal upload parameters', () => {
  const file = 'core/Upload.ts'
  const code = source(file)
  for (const [before, after] of [
    ["overwrite: 'false'", "overwrite: 'true'"], ["overwrite: 'false'", 'overwrite: flag'],
    ["overwrite: 'false',", ''], ["create_parents: 'true'", "create_parents: 'false'"],
    ["method: 'upload'", "method: 'get'"], ['path: folder', 'path: remote'],
    ['/home/Photos/MobileBackup/zhencang', '/home/Photos/MobileBackup/帧藏'],
    ['/home/Photos/MobileBackup', '/photo'], ['station.send(fields', 'station.send({ ...fields, overwrite: "true" }'],
    ['mtime: String(takenMs)', 'mtime: String(Date.now())'],
    ['const reply = await station.send', "fields.path = '/photo'; const reply = await station.send"]
  ]) assert.throws(() => checkSource(file, code.replace(before, after)), /覆盖|上传/, after)
})

test('only the device log adapter can add a non-overwriting record in the personal log directory', () => {
  const file = 'core/RecordFiles.ets'
  for (const [before, after] of [
    ["'overwrite': 'false'", "'overwrite': 'true'"], ["'path': path", "'path': remote"],
    ['const path = folder(directory)', "const path = '/photo'"], ['!legacyDevice(directory)', 'false'],
    ['!validPart(name) ||', 'false ||'], ["recordRoot + '/' + directory", 'directory'],
    ['const reply = await station.send', "fields.path = '/photo'; const reply = await station.send"]
  ]) assert.throws(() => checkSource(file, source(file).replace(before, after)), /覆盖|上传/, after)
  const config = 'core/Recovery.ts'
  for (const [before, after] of [
    ["force_parent: 'false'", "force_parent: 'true'"], ["directory ? recordRoot : '/home'", "'/photo'"],
    ["directory || 'zhencang'", "directory || 'Photos'"], ["directory && !readableFolder(directory)", "false"]
  ]) assert.throws(() => checkSource(file, source(file).replace(before, after)), /目录/)
  assert.throws(() => checkSource('core/New.ets', "api: 'SYNO.FileStation.CreateFolder'"), /NAS/)
  assert.throws(() => checkSource(file, source(file) + "\nconst r = {api:'SYNO.FileStation.CreateFolder',method:'create'}"), /NAS/)
  assert.throws(() => checkSource(config, source(config).replace('/home/zhencang', '/photo')), /目录/)
  assert.throws(() => checkSource('core/New.ets', "api: 'SYNO.FileStation.Download'"), /NAS/)
})

test('only the local backup identifier can set persistence and its storage must stay device-only',()=>{
  const file='core/DeviceBinding.ets'
  const code=source(file)
  checkSource(file,code)
  assert.throws(()=>checkSource(file,code.replace('SyncType.NEVER','SyncType.THIS_DEVICE')),/接续编号/)
  assert.throws(()=>checkSource(file,code.replace('IS_PERSISTENT, true','IS_PERSISTENT, false')),/接续编号/)
  assert.throws(()=>checkSource('core/VaultStore.ets','attrs.set(asset.Tag.IS_PERSISTENT,true)'),/接续编号/)
  assert.throws(()=>checkSource(file,code+"\nconst args = {overwrite: 'true'}"),/覆盖/)
})

test('reject gallery writes, deletion, media URI mutations and extra permissions', () => {
  for (const snippet of [
    "const write = 'ohos.permission.WRITE_IMAGEVIDEO'", 'helper.deleteAssets(uris)',
    'ph.MediaAssetChangeRequest.deleteAssets(ctx, assets)', 'helper.applyChanges(request)',
    'asset.commitModify()', 'helper.createAsset(type, ext)', 'fs.unlinkSync(asset.uri)',
    'discard(ref.uri)', 'fs.rename(uri, path)', "fs.unlink('file://media/Photo/1')",
    'fs.writeSync(source.fd, bytes)', "asset.open('rw')", 'fs.copyFile(path, asset.uri)',
    'fs.open(asset.uri, fs.OpenMode.READ_WRITE)', 'fs.openSync(uri, fs.OpenMode.WRITE_ONLY)'
  ]) assert.throws(() => checkSource('core/New.ets', snippet), /图库|权限/, snippet)
  const manifest = name => JSON.stringify({ module: { requestPermissions: [{ name: 'ohos.permission.' + name }] } })
  checkSource('module.json5', manifest('READ_IMAGEVIDEO'))
  assert.throws(() => checkSource('module.json5', manifest('WRITE_IMAGEVIDEO')), /权限/)
})

const hash = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex')
const when = new Date(2026, 10, 19, 12).getTime()
const folder = '/home/Photos/MobileBackup/zhencang/2026/11'

// 100 names, 10 distinct byte sequences per name, all of equal length.
// The station has no overwrite path and keeps its copy separate from the input.
test('1000 synthetic originals survive name collisions and reverse-order retry byte for byte', async () => {
  const originals = Array.from({ length: 1000 }, (_, i) => {
    const bytes = Buffer.from('sample-' + String(i).padStart(4, '0'))
    const name = 'IMG_' + (i % 100) + (i % 2 ? '.mp4' : '.jpg')
    return { bytes, name, digest: hash(bytes) }
  })
  const existing = folder + '/IMG_0.jpg'
  const files = new Map([[existing, Buffer.from('sample-kept')]])
  const receipts = []
  let writes = 0
  const checked = new Set()
  async function backup({ bytes, name, digest }) {
    const station = {
      async checksum() { return hash(bytes, 'md5') },
      async query(q) {
        if (q.method === 'getinfo') {
          assert.equal(q.api, 'SYNO.FileStation.List')
          return { success: true, data: { files: JSON.parse(q.path).map(path => {
            const file = files.get(path)
            return file ? { path, isdir: false, additional: { size: file.length } } : { path, code: 408 }
          }) } }
        }
        assert.equal(q.api, 'SYNO.FileStation.MD5')
        if (q.method === 'start') return { success: true, data: { taskid: JSON.parse(q.file_path) } }
        assert.equal(q.method, 'status')
        const path = JSON.parse(q.taskid)
        checked.add(path)
        const md5 = hash(files.get(path), 'md5')
        return { success: true, data: { finished: true, md5 } }
      },
      async send(fields, target) {
        assert.equal(fields.path, folder)
        assert.equal(fields.overwrite, 'false')
        const path = fields.path + '/' + target
        assert.equal(files.has(path), false, 'attempted replacement of ' + path)
        writes++
        files.set(path, Buffer.from(bytes))
        return { success: true }
      }
    }
    return storeOriginal(station, name, bytes.length, when, digest)
  }
  for (const item of originals) {
    const receipt = await backup(item)
    assert.equal(receipt.skipped, false)
    assert.equal(receipt.verified, true)
    receipts.push(receipt.remote)
  }
  assert.equal(new Set(receipts).size, originals.length)
  assert.equal(files.size, originals.length + 1)
  assert.ok(receipts.every(path => checked.has(path)))
  checked.clear()
  for (let i = originals.length - 1; i >= 0; i--) {
    const item = originals[i]
    const again = await backup(item)
    assert.deepEqual(again, { remote: receipts[i], digest: item.digest, skipped: true, verified: true })
    assert.equal(hash(item.bytes), item.digest)
    assert.deepEqual(files.get(again.remote), item.bytes)
  }
  assert.equal(writes, originals.length)
  assert.ok(receipts.every(path => checked.has(path)))
  assert.deepEqual(files.get(existing), Buffer.from('sample-kept'))
})

test('the one confirmed photo request cannot become a batch, path delete or retry', () => {
  const file = 'core/Library.ts'
  const current = source(file)
  for (const [from, to] of [
    ["method: 'delete', id: JSON.stringify([id])", "method: 'delete', id: JSON.stringify([id, 2])"],
    ["method: 'delete', id:", "method: 'delete', path:"],
    ['}), false)', '}), true)'], ['!stillSelected()', 'false'],
    ['!samePhoto(item, before.frames[0])','false'], ['after.count !== 0','false']
  ]) {
    const changed = current.replace(from, to)
    assert.notEqual(changed, current)
    assert.throws(() => checkSource(file, changed), /删除|NAS/)
  }
  assert.throws(() => checkSource(file, current + "\nform({method: 'delete', id: ids})"), /NAS/)
})

test('Moment modules stay isolated from NAS APIs, enforce HTTPS presigned PUT and device-only AppKey storage', () => {
  const apiFile = 'core/MomentApi.ets'
  const apiCode = source(apiFile)
  checkSource(apiFile, apiCode)
  assert.throws(() => checkSource(apiFile, apiCode + "\nconst x = 'SYNO.Foto.Browse.Item'"), /NAS/)
  assert.throws(() => checkSource(apiFile, apiCode.replace("if (!url.startsWith('https://'))", "if (!url.startsWith('http://'))")), /Moment/)
  assert.throws(() => checkSource(apiFile, apiCode.replace("const headers: Record<string, string> = { 'Content-Type': mime }", "const headers: Record<string, string> = { 'authorization': 'x' }")), /Moment/)

  const storeFile = 'core/MomentStore.ets'
  const storeCode = source(storeFile)
  checkSource(storeFile, storeCode)
  assert.throws(() => checkSource(storeFile, storeCode.replace('SyncType.NEVER', 'SyncType.THIS_DEVICE')), /仅限本机/)
  assert.throws(() => checkSource(storeFile, storeCode + '\nattrs.set(asset.Tag.IS_PERSISTENT, true)'), /接续编号/)
})
