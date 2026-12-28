import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BackupConfig, BackupQueue, forOwner } from '../entry/src/main/ets/core/Queue.ts'
import { LocalPhotos, SpaceIndex, safePhotoPath } from '../entry/src/main/ets/core/Sync.ts'
import { existingCopy, previousOriginals } from '../entry/src/main/ets/core/Upload.ts'

const stamp = 1768122817
const sum = 'a'.repeat(32)
const tick = () => new Promise(resolve => setImmediate(resolve))
const ref = (key = 'a', extras = {}) => ({
  key, name: key + '.jpg', size: 123, video: false, isMoving: false, uri: 'file://media/Photo/' + key,
  stamp, added: stamp, ...extras
})
const row = (id, extras = {}) => ({
  id, filename: 'a.jpg', folder_id: 31, time: stamp, filesize: 123, type: 'photo',
  additional: { thumbnail: { cache_key: 'revision' } }, ...extras
})
const files = [{ name: 'a.jpg', size: 123, path: '/temp/a.jpg', hash: 'a' }]
const copy = (key = 'a') => ({
  targets: ['/home/Photos/DCIM/' + key + '.jpg'], checksum: sum, version: JSON.stringify([1,31,stamp,123,'revision'])
})
const frame = (extras = {}) => ({
  id: 1, name: 'a.jpg', folder: 31, stamp, size: 123, cache: 'revision', video: () => false, ...extras
})
const source = (rows, folder = '/DCIM') => ({
  page: async offset => rows.slice(offset, offset + 2),
  folder: async () => folder
})

test('personal index follows short pages, limits incremental searches to relevant dates and checks all candidates', async () => {
  const rows = [row(1, {time:stamp-1}), row(2,{filesize:124}), row(3), row(4), row(5,{filename:'b.jpg'})]
  const src = source(rows)
  const calls = [], folders = [], checked = []
  src.folder = async id => { folders.push(id); return '/其他手机/相机' }
  const page = src.page
  src.page = async (offset, ranges) => {
    calls.push(offset)
    assert.ok(ranges.some(r => r.start_time <= stamp && stamp <= r.end_time))
    return page(offset)
  }
  const index = new SpaceIndex(src)
  assert.equal(await index.scan([ref()], () => true), true)
  const result = await index.find(ref(), files, async (file, path) => {
    assert.equal(file, files[0])
    checked.push(path)
    return checked.length === 2 ? sum : ''
  })
  assert.deepEqual(calls,[0,2,4,5])
  assert.deepEqual(folders,[31])
  assert.deepEqual(result.targets,['/home/Photos/其他手机/相机/a.jpg'])
  assert.equal(JSON.parse(result.version)[0],4)
  assert.equal(checked.length,2)
  assert.equal(await index.find(ref(), files, async () => ''), undefined)
  await assert.rejects(index.find(ref(), [], async () => sum), /不一致/)
})

test('incomplete, interrupted or overlapping index pages never permit a negative match', async () => {
  const src = source([row(1)])
  const index = new SpaceIndex(src)
  assert.equal(await index.scan([ref()], n => n === 0), false)
  await assert.rejects(index.find(ref(),files,async () => sum),/尚未/)
  src.page = async offset => offset ? [row(1),row(2)] : [row(1)]
  await assert.rejects(index.scan([ref()], () => true), /重复/)
  src.page = async () => [row(1, {folder_id:undefined})]
  await assert.rejects(index.scan([ref()], () => true),/缺少/)
  src.page = async () => { throw Error('断网') }
  await assert.rejects(index.scan([ref()], () => true),/断网/)
  await assert.rejects(index.find(ref(), files, async () => sum),/尚未/)
})

test('personal paths cannot escape to another space or be used for writes', async () => {
  for (const path of ['/photo/a.jpg','/home/Photos/../a.jpg','/home/Photos//a.jpg','/home/Photos/a\\b.jpg','/home/PhotosX/a.jpg']) {
    assert.equal(safePhotoPath(path),false)
    await assert.rejects(existingCopy({query:assert.fail,send:assert.fail},path,123), /无效/)
  }
  const invalid = new SpaceIndex(source([row(1)],'/../private'))
  await invalid.scan([ref()], () => true)
  await assert.rejects(invalid.find(ref(), files, assert.fail), /路径/)
  const root = new SpaceIndex(source([row(1)],'/'))
  await root.scan([ref()], () => true)
  assert.deepEqual((await root.find(ref(),files, async () => sum)).targets, ['/home/Photos/a.jpg'])
})

test('a motion photo needs two verified resources in the same folder, even when their timestamps differ', async () => {
  const asset = ref('a', {isMoving:true})
  const clip = row(2, {filename:'a.mp4', filesize:90, time:stamp-90000, type:'video'})
  const pair = files.concat({name:'a.mp4',size:90,path:'',hash:'clip'})
  for (const [extra, ok] of [[[],false], [[{...clip, folder_id:99}],false], [[clip],true]]) {
    const src = source([row(1),...extra])
    const page = src.page
    src.page = async (offset, ranges) => {
      assert.ok(ranges.some(d => d.start_time <= stamp && stamp <= d.end_time))
      return (await page(offset)).filter(r=>ranges.some(d=>d.start_time<=r.time && r.time<=d.end_time))
    }
    const index = new SpaceIndex(src)
    await index.scan([asset], () => true)
    const result = await index.find(asset,pair,async (file,path) => {
      if (file === pair[1]) {
        assert.equal(path,'/home/Photos/DCIM/a.mp4')
        return ok ? sum : ''
      }
      return sum
    })
    assert.equal(!!result,ok)
    if (ok) assert.deepEqual(result.targets,['/home/Photos/DCIM/a.jpg','/home/Photos/DCIM/a.mp4'])
    assert.equal(await index.find(asset,pair,async file => file.size === 123 ? sum : ''),undefined)
  }
})

test('read-only checks validate the full digest and never send a file, including fallback in the old tree', async () => {
  let md5 = sum, present = true
  const station = {
    send: assert.fail,
    checksum: async () => sum,
    async query(params) {
      if (params.method === 'getinfo') {
        if (!present) return {success:false,error:{code:408}}
        return {success:true,data:{files:[{path:JSON.parse(params.path)[0],isdir:false,additional:{size:123}}]}}
      }
      if (params.method === 'start') return {success:true,data:{taskid:'check'}}
      assert.equal(params.method,'status')
      return {success:true,data:{finished:true,md5}}
    }
  }
  const path = '/home/Photos/已导入/a.jpg'
  assert.equal(await existingCopy(station,path,123),true)
  md5 = 'b'.repeat(32)
  assert.equal(await existingCopy(station,path,123),false)
  md5 = 'invalid'
  await assert.rejects(existingCopy(station,path,123),/校验/)
  present = false
  assert.deepEqual(await previousOriginals([{station,name:'a.jpg',size:123,digest:'a'.repeat(64)}],stamp*1000),[])
})

test('local display requires a matching personal version and a current grant, including after a cache change', async () => {
  const local = new LocalPhotos()
  let checks = 0
  local.read = async item => item.uri
  local.folder = async () => '/DCIM'
  local.verify = async (path, size, checksum) => {
    checks++
    return path === copy().targets[0] && size === 123 && checksum === sum
  }
  local.remember(ref(),copy())
  for (const flag of ['team','sharedAlbum','sample','portrait']) {
    assert.equal(await local.original(frame({[flag]:true})), '')
  }
  assert.equal(await local.original(frame({video:()=>true})), '')
  assert.equal(await local.original(frame()),ref().uri)
  assert.equal(checks,0)
  assert.equal(await local.original(frame({cache:'changed'})),ref().uri)
  assert.equal(checks,1)
  assert.equal(await local.original(frame({size:333})), '')
  local.read = async () => { throw Error('expired') }
  assert.equal(await local.original(frame()), '')
  local.read = async item => { local.clear(); return item.uri }
  assert.equal(await local.original(frame()), '')
  local.remember(ref(),copy())
  local.forget(ref(),copy().targets[0])
  local.read = async item => item.uri
  assert.equal(await local.original(frame()), '')
})

function device(items = [ref(),ref('b')]) {
  const h = {items, saved:[], sent:[], scans:[], looked:[], links:[], forgotten:[], found:new Set(), wifi:true, released:0}
  h.port = {
    history:{read:()=>structuredClone(h.saved),append:r=>h.saved.push(structuredClone(r))},
    pick:async()=>h.items, albums:async()=>[{uri:'selected',name:'camera',count:h.items.length}],
    scan:async(uri,offset,limit)=>h.items.slice(offset,offset+limit),
    wireless:()=>h.wifi, close(){}, store(cfg){ h.cfg=structuredClone(cfg) },
    prepare:async item=>[{...files[0],name:item.name}],
    release(){h.released++},
    sync:{
      scan:async (refs,proceed)=>{h.scans.push(refs.map(r=>r.key)); return proceed(0) && proceed(refs.length)},
      find:async (item,files,preview=false)=>{
        h.looked.push([item.key,preview])
        if (h.error === item.key) throw Error('中断')
        return h.found.has(item.key) ? copy(item.key) : undefined
      },
      remember:(ref,r)=>h.links.push(ref.key),
      forget:ref=>h.forgotten.push(ref.key)
    },
    send:async (file,stamp,pair,progress,verified)=>{
      h.sent.push(file.name)
      verified('/home/Photos/MobileBackup/zhencang/2026/01/'+file.name,sum)
      return false
    }
  }
  h.open=()=>{
    const cfg = forOwner(h.cfg || new BackupConfig(),'account')
    h.q=new BackupQueue(h.port,cfg,s=>h.state=s)
  }
  h.start=async(mode, videos=false)=>{await h.q.chooseAlbum();h.q.enable(0,videos,mode);await tick()}
  h.open()
  return h
}

test('manual inspection has no upload side effects and explicit confirmation sends only missing versions', async () => {
  const h=device()
  h.found.add('a')
  await h.q.pick()
  await h.q.inspect()
  assert.equal(h.state.phase,'ready')
  assert.equal(h.state.inspected,true)
  assert.equal(h.state.remaining,1)
  assert.equal(h.state.known,1)
  assert.equal(h.state.selectedBytes,123)
  assert.equal(h.sent.length,0)
  assert.equal(h.released,2)
  assert.deepEqual(h.q.tasks('a.', 'done').map(r=>r.key),['a'])
  assert.deepEqual(h.q.tasks('', 'pending').map(r=>r.key),['b'])
  await h.q.run()
  assert.deepEqual(h.sent,['b.jpg'])
  assert.deepEqual(h.scans,[['a','b']])
  assert.deepEqual(h.looked,[['a',true],['b',true]])
  assert.doesNotMatch(JSON.stringify([h.saved,h.cfg]),/file:|\/temp\//)
  h.open()
  await h.q.pick()
  assert.equal(h.state.known,2)
  assert.equal(h.state.remaining,0)
  assert.deepEqual(h.links.slice(-2),['a','b'])
})

test('a deleted copy remains suppressed across restarts unless explicitly restored', async () => {
  const h=device([ref()])
  await h.q.pick()
  await h.q.run()
  await h.q.pick()
  h.error='a'
  await h.q.inspect()
  assert.equal(h.q.history().length,1)
  assert.equal(h.state.inspected,false)
  h.error=''
  await h.q.inspect()
  assert.equal(h.q.history().length,0)
  assert.deepEqual(h.forgotten,['a'])
  h.open()
  assert.equal(h.q.history().length,0)
  assert.equal(h.q.tasks()[0].status,'missing')
  const count=h.scans.length
  await h.q.pick()
  assert.equal(h.state.remaining,0)
  await h.q.run()
  await h.start('all')
  assert.equal(h.scans.length,count)
  assert.deepEqual(h.sent,['a.jpg'])
  await h.q.pick()
  await h.q.inspect()
  assert.equal(h.state.remaining,1)
  assert.deepEqual(h.sent,['a.jpg'])
  await h.q.run()
  assert.deepEqual(h.sent,['a.jpg','a.jpg'])
  h.open()
  assert.equal(h.q.history().length,1)
})

test('cancel during inspection releases the export without uploading or accepting a late result', async () => {
  const h=device()
  await h.q.pick()
  h.port.sync.find=async()=>{h.q.stopInspection();return copy()}
  await h.q.inspect()
  assert.equal(h.released,1)
  assert.equal(h.sent.length,0)
  assert.equal(h.saved.length,0)
  assert.equal(h.state.phase,'ready')
  assert.equal(h.state.remaining,2)
})

test('failure to list the index cannot be skipped as if it were a failed file', async () => {
  const h=device()
  await h.q.pick()
  h.port.sync.scan=async()=>{throw Error('断网')}
  await h.q.run()
  h.q.skipFailed()
  assert.equal(h.state.phase,'failed')
  assert.equal(h.state.itemFailed,false)
  assert.equal(h.q.tasks('', 'pending').length,2)
  assert.equal(h.sent.length,0)
})

test('all, resume and interrupted legacy rescans skip known versions without a single NAS request', async () => {
  const h=device()
  h.found.add('a')
  await h.start('all')
  assert.deepEqual(h.sent,['b.jpg'])
  h.found.clear()
  h.cfg.pass='111-222'
  h.open()
  h.q.check()
  await tick()
  await h.start('all')
  await h.start('resume')
  assert.equal(h.state.phase,'done')
  assert.equal(h.scans.length,1)
  assert.equal(h.looked.length,2)
  assert.equal(h.released,2)
  assert.deepEqual(h.sent,['b.jpg'])
  h.items[0]=ref('edit',{name:'a.jpg'})
  h.items.push(ref('c'))
  h.error='c'
  await h.start('all')
  assert.equal(h.state.phase,'failed')
  assert.deepEqual(h.scans.at(-1),['edit','c'])
  assert.deepEqual(h.q.tasks('', 'failed').map(r=>r.key),['c'])
  h.open()
  h.error=''
  h.q.check()
  await tick()
  assert.deepEqual(h.scans.at(-1),['c'])
  assert.deepEqual(h.sent,['b.jpg','a.jpg','c.jpg'])
  assert.equal(h.cfg.pass,'')
})

test('only-new saves a stable baseline without marking excluded photos as backed up; earlier capture dates still upload', async () => {
  const h=device()
  await h.start('new')
  assert.equal(h.state.excluded,2)
  assert.equal(h.q.history().length,0)
  assert.equal(h.q.tasks('','excluded').length,2)
  assert.equal(h.scans.length,0)
  h.open()
  h.items[0]=ref('edited',{name:'a.jpg'})
  h.items.push(ref('c',{stamp:1}),ref('video',{video:true}))
  await h.start('resume')
  assert.deepEqual(h.sent,['a.jpg','c.jpg'])
  assert.equal(h.state.excluded,2)
  assert.equal(h.q.history().length,2)
  await h.start('all',true)
  assert.deepEqual(h.scans.at(-1),['b','video'])
  assert.equal(h.cfg.newOnly,false)
  assert.deepEqual(h.cfg.baseline,[])
  assert.equal(forOwner(h.cfg,'other').album,'')
})

test('waiting for Wi-Fi at first scan does not exclude new arrivals after confirmation', async () => {
  const h=device([ref()])
  h.wifi=false
  await h.start('new')
  assert.equal(h.state.phase,'paused')
  assert.equal(h.cfg.initializing,false)
  assert.deepEqual(h.cfg.baseline,['a'])
  h.items[0]=ref('edited',{name:'a.jpg',added:1})
  h.items.push(ref('new',{added:1}))
  h.wifi=true
  h.open()
  h.q.check()
  await tick()
  assert.deepEqual(h.sent,['a.jpg','new.jpg'])
  assert.deepEqual(h.cfg.baseline,['a'])
})


test('a grouped live row is accepted only after a separate check of the hidden companion', async () => {
  const index = new SpaceIndex(source([row(1, {type:'live'})]))
  const asset = ref('a',{isMoving:true})
  const pair = files.concat({name:'a.mp4',size:90,path:'',hash:'clip'})
  await index.scan([asset], () => true)
  const verify = async (file,path) => path === '/home/Photos/DCIM/' + file.name ? sum : ''
  assert.deepEqual((await index.find(asset,pair,verify)).targets, ['/home/Photos/DCIM/a.jpg','/home/Photos/DCIM/a.mp4'])
  assert.equal(await index.find(asset,pair,async f => f.size === 90 ? '' : sum),undefined)
})

test('an interrupted verification cannot convert known rows into upload requests',async()=>{
  const h=device()
  await h.q.pick()
  await h.q.run()
  await h.q.pick()
  h.error='b'
  await h.q.inspect()
  assert.equal(h.state.remaining,0)
  assert.equal(h.state.inspected,false)
  await h.q.run()
  assert.deepEqual(h.sent,['a.jpg','b.jpg'])
})

test('an expired preview queries the personal index again before sending',async()=>{
  const h=device([ref()])
  await h.q.pick()
  await h.q.inspect()
  h.found.add('a')
  h.q.inspectedAt=Date.now()-61000
  await h.q.run()
  assert.equal(h.scans.length,2)
  assert.equal(h.sent.length,0)
})
