import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { relationalStore, savedRows } from './rdb-fixture.mjs'
import { companionName, fileExtension, photoStamp } from '../entry/src/main/ets/core/Asset.ts'

// Test the actual non-UI ArkTS class with synthetic camera, picker, and file APIs.
const digest = b => createHash('sha256').update(b).digest('hex')
const keys = {
  PHOTO_SUBTYPE: 'subtype', URI: 'uri', OWNER_ALBUM_ID: 'album', SIZE: 'size',
  DATE_TAKEN: 'taken', DATE_ADDED: 'added', DATE_MODIFIED: 'modified', DISPLAY_NAME: 'displayName'
}
class Query {
  filters = {}
  order = []
  equalTo(field, value) { this.filters[field] = value; return this }
  orderByDesc(field) { this.order.push(field); return this }
  limit(total, offset) { this.total = total; this.offset = offset; return this }
}
const deviceInfo = {sdkApiVersion:24,marketName:'Mate 80'}
let state
function result(rows) {
  state.open++
  return { getCount: () => rows.length, getFirstObject: async () => rows[0],
    getAllObjects: async () => rows, close: () => { state.open-- } }
}
function query(pool, {predicates: q}) {
  state.queries.push(q)
  const matches = pool.filter(row => Object.entries(q.filters).every(([key, value]) =>
    (key === 'album' && state.ignoreAlbum) || row[key] === value))
  if (q.total && !state.ignoreLimit) return result(matches.slice(q.offset, q.offset + q.total))
  return result(matches)
}
const ph = {
  PhotoKeys: keys, PhotoType: {IMAGE:1, VIDEO:2}, PhotoSubtype: {MOVING_PHOTO:3},
  PhotoSelectOptions: class {},
  PhotoViewMIMETypes: {IMAGE_VIDEO_TYPE:'*/*', MOVING_PHOTO_IMAGE_TYPE:'image/movingPhoto'},
  AlbumType: {USER:'USER', SYSTEM:'SYSTEM'}, AlbumSubtype: {VIDEO:1024, FAVORITE:1025, IMAGE:1026, USER_GENERIC:1},
  PhotoViewPicker: class {
    async select(options) { state.options = options; return state.picked }
  },
  DeliveryMode: {HIGH_QUALITY_MODE:1}, CompatibleMode: {ORIGINAL_FORMAT_MODE:0},
  getPhotoAccessHelper: () => ({
    getAssets: async opts => query(state.assets, opts),
    getAlbums: async (which, sub) => {
      state.albumQueries++
      if (which === 'USER') return result(state.albums)
      return result((state.systemAlbums && state.systemAlbums[sub]) || [])
    },
    getAlbumIdByLpath: async p => { assert.equal(p,'/DCIM/Camera'); return 17 },
    release: async () => {}
  }),
  MediaAssetManager: {
    requestMovingPhoto: async (ctx, asset, opts, handler) => {
      assert.deepEqual(opts,{deliveryMode:1,compatibleMode:0})
      const photo = { requestContent: async (image, movie) => {
        fs.writeFileSync(fileURLToPath(image), asset.bytes)
        if (!state.noMovie) fs.writeFileSync(fileURLToPath(movie), state.clip)
      } }
      if (state.pending) state.pending(handler)
      else handler.onDataPrepared(photo)
      return 'request-1'
    },
    cancelRequest: async (_, id) => { state.cancelled = id }
  }
}
const io = {
  readLinesSync:p=>fs.readFileSync(p,'utf8').split('\n').values(),
  OpenMode: {READ_ONLY:0, APPEND:fs.constants.O_APPEND, CREATE:fs.constants.O_CREAT, WRITE_ONLY:fs.constants.O_WRONLY, TRUNC:fs.constants.O_TRUNC},
  openSync:(p,flags)=>({fd:fs.openSync(p,flags)}), closeSync:f=>fs.closeSync(f.fd),
  writeSync:(fd,data)=>fs.writeSync(fd,data instanceof ArrayBuffer ? new Uint8Array(data) : data),
  fsyncSync:fs.fsyncSync, readTextSync:p=>fs.readFileSync(p,'utf8'), renameSync:fs.renameSync,
  lstat:async p=>fs.lstatSync(p),
  accessSync: fs.existsSync, mkdirSync: fs.mkdirSync, listFileSync: fs.readdirSync, unlinkSync: fs.unlinkSync,
  open: async (uri, mode) => {
    assert.equal(mode, 0)
    return {fd:state.assets.find(row => row.uri === uri).bytes}
  },
  stat: async f => Buffer.isBuffer(f) ? {size:f.length} : fs.statSync(f),
  close: async () => { state.fdClosed++ },
  copyFile: async (fd, file) => fs.writeFileSync(file, state.short ? fd.subarray(1) : fd)
}
// The system asset store outlives the simulated app sandbox.
const persistent = new Map()
const asset = {
  Tag:{ALIAS:1,SECRET:2,RETURN_TYPE:3,ACCESSIBILITY:4,SYNC_TYPE:5,IS_PERSISTENT:6,CONFLICT_RESOLUTION:7},
  ReturnType:{ALL:1},Accessibility:{DEVICE_FIRST_UNLOCKED:1},SyncType:{NEVER:0},
  ConflictResolution:{OVERWRITE:0},ErrorCode:{NOT_FOUND:24000002},
  async query(attrs) {
    const key=Buffer.from(attrs.get(this.Tag.ALIAS)).toString()
    assert.equal(attrs.get(this.Tag.RETURN_TYPE),this.ReturnType.ALL)
    if (!persistent.has(key)) throw {code:this.ErrorCode.NOT_FOUND}
    return [new Map(persistent.get(key))]
  },
  async add(attrs) {
    const key=Buffer.from(attrs.get(this.Tag.ALIAS)).toString()
    if (key.startsWith('zc1\n')) {
      assert.equal(attrs.has(this.Tag.IS_PERSISTENT),false)
      assert.ok(attrs.get(this.Tag.SECRET).byteLength<=1024)
    } else {
      assert.equal(key,'zhencang.backup.device.v1')
      assert.equal(attrs.get(this.Tag.IS_PERSISTENT),true)
    }
    assert.equal(attrs.get(this.Tag.SYNC_TYPE),this.SyncType.NEVER)
    assert.equal(attrs.get(this.Tag.CONFLICT_RESOLUTION),this.ConflictResolution.OVERWRITE)
    persistent.set(key,new Map(attrs))
  },
  async remove(attrs) {
    const key=Buffer.from(attrs.get(this.Tag.ALIAS)).toString()
    if (!persistent.delete(key)) throw {code:this.ErrorCode.NOT_FOUND}
  }
}
globalThis.zhencangAssetKit = {
  asset, relationalStore,
  bundleManager: {BundleFlag:{GET_BUNDLE_INFO_WITH_REQUESTED_PERMISSION:16},
    getBundleInfoForSelfSync:()=>({reqPermissionDetails:state.acl?[{name:'ohos.permission.READ_IMAGEVIDEO'}]:[]})},
  connection: {getDefaultNetSync:()=>1,NetBearType:{BEARER_WIFI:1},getNetCapabilitiesSync:()=>({bearerTypes:[1]})},
  rcp:{MultipartForm:class {constructor(fields){this.fields=fields}}},
  deviceInfo, fileIo:io, fileUri:{getUriFromPath:p=>pathToFileURL(p).href},
  dataSharePredicates:{DataSharePredicates:Query}, statfs:{getFreeSize:async()=>state.free},
  hash: {createHash: algorithm => {
    const hash = createHash(algorithm)
    return {update:bytes=>hash.update(Buffer.from(bytes)),digest:()=>hash.digest('hex').toUpperCase()}
  }, hash:async (p,algo)=>createHash(algo).update(fs.readFileSync(p)).digest('hex').toUpperCase()},
  util:{generateRandomUUID:randomUUID,TextDecoder:class {decodeToString(value){return new TextDecoder().decode(value)}},
    TextEncoder:class { encodeInto(t) {return new TextEncoder().encode(t)} }},
  photoAccessHelper:ph,
  abilityAccessCtrl: {
    createAtManager: () => ({
      checkAccessToken: async () => state.granted ? 0 : -1,
      requestPermissionsFromUser: async (_, p) => {
        assert.deepEqual(p,['ohos.permission.READ_IMAGEVIDEO'])
        state.requests++
        state.granted=state.willGrant
      }
    }),
    GrantStatus: {PERMISSION_GRANTED:0}
  }
}
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@kit.')) return {url:'mock:asset-kit',shortCircuit:true}
    if (spec.startsWith('.') && !path.extname(spec)) {
      for (const ext of ['.ts','.ets']) {
        const url=new URL(spec+ext,ctx.parentURL)
        if(fs.existsSync(url))return {url:url.href,shortCircuit:true}
      }
    }
    return next(spec,ctx)
  },
  load(url, ctx, next) {
    if(url==='mock:asset-kit') return {format:'module',shortCircuit:true,source:
      'export const {asset,relationalStore,connection,bundleManager,rcp,deviceInfo,abilityAccessCtrl,dataSharePredicates,fileIo,fileUri,hash,statfs,photoAccessHelper,util}=globalThis.zhencangAssetKit; export const common={},Permissions={},BusinessError={}'}
    if(url.endsWith('.ets')) return {format:'module',shortCircuit:true,
      source:stripTypeScriptTypes(fs.readFileSync(new URL(url),'utf8'))}
    return next(url,ctx)
  }
})
const {Phone}=await import('../entry/src/main/ets/core/Phone.ets')

function sample(n,name,album,kind='photo') {
  const bytes=Buffer.from('entry-'+n)
  return {uri:'file://media/Photo/'+n+'/'+encodeURIComponent(name),displayName:name,album,bytes,
    size:bytes.length,added:1710001000-n,modified:1710001000-n,taken:1700010000-n,
    photoType:kind==='video'?2:1,subtype:kind==='motion'?3:0,
    get(field){if(!(field in this))throw Error('unsupported');return this[field]}}
}
function setup(t) {
  persistent.clear()
  deviceInfo.sdkApiVersion=24
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-assets-'))
  const ctx={cacheDir:root,applicationInfo:{accessTokenId:5}}
  const assets=[sample(1,'春日 合照.HEIC',17,'motion'),sample(2,'clip.mp4',17,'video'),sample(3,'other.jpg',21)]
  state={ctx,assets,clip:Buffer.from('clip bytes'),queries:[],open:0,albumQueries:0,fdClosed:0,requests:0,
    free:1e9,granted:false,willGrant:false,
    picked:{photoUris:assets.map(a=>a.uri),movingPhotoBadgeStates:[1,0,0]},
    albums:[{albumUri:'album:21',albumName:'旅行',count:1,getAssets:async o=>query(assets.slice(2),o)}]}
  const phone=new Phone(ctx)
  t.after(()=>{
    phone.close()
    fs.rmSync(root,{recursive:true,force:true})
    assert.equal(state.open,0,'all gallery cursors closed')
  })
  return {phone,assets,root,stage:path.join(root,'backup-stage')}
}

test('capture timestamp wins, pair names preserve Unicode and temporary paths reject separators',()=>{
  assert.equal(photoStamp(1700000100,1711111000,1777777000),1700000100)
  assert.equal(photoStamp(0,1711111000123,1777777000),1711111000)
  assert.equal(photoStamp(NaN,0,1777777000),1777777000)
  assert.throws(()=>photoStamp(0,-1,Infinity))
  assert.equal(companionName('春日.合照.HEIC'),'春日.合照.mp4')
  for(const name of ['../image.jpg','bad\\name.jpg','bad\n.jpg','image','file.q?','one.']) {
    assert.throws(()=>fileExtension(name))
  }
  assert.throws(()=>companionName('clip.mp4'))
})

test('picker needs no whole-gallery permission and exports a complete live pair, regular images and videos',async t=>{
  const {phone,assets,stage}=setup(t)
  state.picked.photoUris.push(assets[0].uri)
  delete assets[0].subtype // Picker grants can expose just the motion badge.
  const refs=await phone.pick()
  assert.equal(state.requests,0)
  assert.equal(state.options.maxSelectNumber,50)
  assert.equal(state.options.isMovingPhotoBadgeShown,true)
  assert.equal(refs.length,3)
  assert.equal(refs[0].stamp,assets[0].taken)
  assert.equal(refs[0].added,assets[0].added)
  assert.equal(refs[0].size,assets[0].size)
  assert.equal(refs[1].video,true)
  assert.equal(refs[0].isMoving,true)
  const files=await phone.prepare(refs[0])
  assert.deepEqual(files.map(f=>f.name),['春日 合照.HEIC','春日 合照.mp4'])
  assert.deepEqual(files.map(f=>f.hash),[digest(assets[0].bytes),digest(state.clip)])
  assert.deepEqual(files.map(f=>fs.readFileSync(f.path)),[assets[0].bytes,state.clip])
  await assert.rejects(phone.prepare(refs[1]),/尚未释放/)
  phone.release(files)
  for(const ref of refs.slice(1)){
    const copy=await phone.prepare(ref)
    assert.equal(copy.length,1)
    assert.equal(copy[0].hash,digest(assets.find(a=>a.uri===ref.uri).bytes))
    phone.release(copy)
  }
  assert.equal(state.fdClosed,2)
  assert.deepEqual(fs.readdirSync(stage),[])
})

test('missing clips, disabled motion, truncated copies and low space never produce a partial backup',async t=>{
  const {phone,stage}=setup(t)
  const refs=await phone.pick()
  state.noMovie=true
  await assert.rejects(phone.prepare(refs[0]),/动态照片导出失败/)
  state.short=true
  await assert.rejects(phone.prepare(refs[2]),/校验失败/)
  state.free=1
  await assert.rejects(phone.prepare(refs[1]),/空间不足/)
  assert.deepEqual(fs.readdirSync(stage),[])
  state.picked.movingPhotoBadgeStates=[2]
  await assert.rejects(phone.pick(),/开启/)
})

test('authorization is explicit, revocation prevents scans and missing albums never select the whole library',async t=>{
  const {phone}=setup(t)
  await assert.rejects(phone.scan(''),/授权/)
  assert.equal(state.requests,0)
  assert.equal(await phone.authorize(),false)
  assert.equal(state.requests,1)
  state.willGrant=true
  assert.equal(await phone.authorize(),true)
  const albums=await phone.albums()
  assert.deepEqual(albums.map(a=>a.name),['相机','全部照片与视频','旅行'])
  const n=state.albumQueries
  const personal=await phone.scan(albums[2].uri)
  await phone.scan(albums[2].uri,1)
  assert.equal(state.albumQueries,n)
  assert.deepEqual(personal.map(r=>r.name),['other.jpg'])
  const before=state.queries.length
  await assert.rejects(phone.scan('album:expired'),/不可用/)
  assert.equal(state.queries.length,before)
  state.granted=false
  await assert.rejects(phone.scan(albums[0].uri),/授权/)
  assert.equal(state.queries.length,before)
})

test('bounded scans use added time, stable revision keys and strict camera isolation',async t=>{
  const {phone,assets}=setup(t)
  state.granted=true
  const uri=(await phone.albums())[0].uri
  const first=await phone.scan(uri,0,1)
  const next=await phone.scan(uri,1,1)
  assert.equal(first[0].uri,assets[0].uri)
  assert.equal(next[0].uri,assets[1].uri)
  assert.deepEqual(state.queries.at(-1).order,['added','displayName'])
  const another=new Phone(state.ctx)
  assert.equal((await another.scan(uri))[0].key,first[0].key)
  assert.equal((await another.pick())[0].key,first[0].key)
  another.close()
  assets[0].modified++
  await assert.rejects(phone.prepare(first[0]),/已变化/)
  state.ignoreAlbum=true
  await assert.rejects(phone.scan(uri),/筛选异常/)
  state.ignoreLimit=true
  await assert.rejects(phone.scan('',0,1),/分页/)
})

test('API 20 user albums and native motion subtypes work without API 22 badges',async t=>{
  const {phone,assets}=setup(t)
  deviceInfo.sdkApiVersion=20
  state.granted=true
  state.systemAlbums={
    1026:[{albumUri:'sys:img',albumName:'Images',count:2,getAssets:async o=>query(assets.filter(a=>a.photoType===1),o)}],
    1024:[{albumUri:'sys:vid',albumName:'Videos',count:1,getAssets:async o=>query(assets.filter(a=>a.photoType===2),o)}]
  }
  const albums=await phone.albums()
  assert.deepEqual(albums.map(a=>a.name),['全部照片与视频','全部图片','全部视频','旅行'])
  assert.equal((await phone.scan(albums[0].uri)).length,3)
  assert.equal((await phone.scan(albums[1].uri)).length,2)
  assert.equal((await phone.scan(albums[2].uri)).length,1)
  const selected=await phone.pick()
  assert.equal(state.options.isMovingPhotoBadgeShown,undefined)
  assert.equal(selected[0].isMoving,true)
  delete assets[0].subtype
  await assert.rejects(phone.pick(),/动态照片类型/)
  state.picked.photoUris=[assets[0].uri]
  assert.equal((await phone.pick(true))[0].isMoving,true)
  assert.equal(state.options.MIMEType,'image/movingPhoto')
  state.picked.photoUris=[]
  assert.deepEqual(await phone.pick(),[])
})

test('closing an in-flight motion request cancels it and releases temporary data',async t=>{
  const {phone,stage}=setup(t)
  const [ref]=await phone.pick()
  const ready=new Promise(resolve=>{state.pending=resolve})
  const work=phone.prepare(ref)
  await ready
  phone.close()
  await assert.rejects(work)
  assert.equal(state.cancelled,'request-1')
  assert.deepEqual(fs.readdirSync(stage),[])
  await assert.rejects(phone.pick(),/关闭/)
})

test('cleanup excludes unrelated files and active transfers, and expired grants fail closed',async t=>{
  const {phone,stage,root}=setup(t)
  const refs=await phone.pick()
  const files=await phone.prepare(refs[1])
  const safe=path.join(root,'untouched.jpg')
  fs.writeFileSync(safe,'keep')
  fs.writeFileSync(path.join(stage,'export-123-3.jpg.multipart'),'old')
  const another=new Phone(state.ctx)
  another.release([{path:safe}])
  assert.deepEqual(fs.readdirSync(stage),[path.basename(files[0].path)])
  assert.equal(fs.readFileSync(safe,'utf8'),'keep')
  state.assets.splice(0,1)
  await assert.rejects(another.prepare(refs[0]),/授权已失效/)
  another.close()
  phone.release(files)
})

const {backupFor,albumCapable}=await import('../entry/src/main/ets/core/Backup.ets')
test('personal records use scoped File Station paths, bounded validated downloads and clean private staging',async t=>{
  const {root}=setup(t)
  const {PersonalRecords}=await import('../entry/src/main/ets/core/RecordFiles.ets')
  const {encodePrints,validDevice,maxRecordBytes,validPart}=await import('../entry/src/main/ets/core/Recovery.ts')
  const api={mediaEndpoint:()=>'https://example.test/webapi/entry.cgi',headers:()=>({})}
  const base='/home/zhencang'
  let remoteName,stored,id,failure=408
  const calls=[]
  const wire={
    async stationPost(headers,body){
      const f=body.fields
      calls.push('upload')
      assert.equal(f.api,'SYNO.FileStation.Upload')
      assert.equal(f.method,'upload')
      assert.equal(f.path,base+'/'+id)
      assert.equal(f.create_parents,'true')
      assert.equal(f.overwrite,'false')
      remoteName=f.file.remoteFileName
      assert.equal(validPart(remoteName),true)
      stored=new Uint8Array(fs.readFileSync(f.file.contentOrPath))
      assert.equal(remoteName.slice(18,-4),digest(stored))
      return {success:true}
    },
    async post(url,headers,body){
      const p=Object.fromEntries(new URLSearchParams(body))
      assert.equal(p.api,'SYNO.FileStation.List')
      const path=JSON.parse(p.folder_path)
      calls.push(path)
      if(failure) return {success:false,error:{code:failure}}
      const names=path===base?['.unrelated',id]:[remoteName]
      const name=names[Number(p.offset)]
      return {success:true,data:{total:names.length,offset:Number(p.offset),files:[{
        isdir:path===base,name,path:path+'/'+name,additional:{time:{mtime:1798300000},size:stored.length}
      }]}}
    },
    async recordFile(headers,body,limit){
      assert.equal(limit,maxRecordBytes)
      const p=Object.fromEntries(new URLSearchParams(body))
      assert.equal(p.api,'SYNO.FileStation.Download')
      assert.equal(p.method,'download')
      assert.deepEqual(JSON.parse(p.path),[base+'/'+id+'/'+remoteName])
      assert.equal(JSON.parse(p.mode),'open')
      calls.push('download')
      return stored
    }
  }
  const records=new PersonalRecords(api,wire,root)
  const internal=records.newId()
  assert.equal(validDevice(internal),true)
  assert.notEqual(records.newId(),internal)
  assert.match(internal,/^[0-9a-f]{32}$/)
  id='zc-Mate_80-'+internal // Still read and append existing v1 folders.
  assert.deepEqual(await records.devices(()=>true),[])
  failure=403
  await assert.rejects(records.devices(()=>true))
  failure=0
  const payload=encodePrints(id,[{revision:'b'.repeat(64),content:'c'.repeat(64)}])
  await records.put(id,payload,1798300000000)
  assert.deepEqual(stored,payload)
  assert.equal(fs.readdirSync(root).some(f=>f.startsWith('zc-log-')),false)
  let pages=0
  await assert.rejects(records.devices(()=>++pages<2),/前台/)
  assert.deepEqual(await records.devices(()=>true),[{id,label:'Mate 80 · '+id.slice(-8),updated:1798300000000}])
  assert.deepEqual(await records.parts(id,()=>true),[remoteName])
  assert.deepEqual(await records.read(id,remoteName),payload)
  stored[22]^=1
  await assert.rejects(records.read(id,remoteName),/校验/)
  await assert.rejects(records.put(id+'/..',payload,1798300000000))
  await assert.rejects(records.read(id,'../'+remoteName))
  assert.deepEqual(calls,[base,base,'upload',base,base,base,base+'/'+id,'download','download'])
})

test('first writes from identical phones reserve separate readable folders, even in a race',async t=>{
  const {root}=setup(t)
  const {PersonalRecords}=await import('../entry/src/main/ets/core/RecordFiles.ets')
  const base='/home/zhencang'
  const api={mediaEndpoint:()=>'https://example.test',headers:()=>({})}
  const dirs=new Set()
  const created=[]
  let lists=0
  const wire={async post(url,headers,body){
    const p=Object.fromEntries(new URLSearchParams(body))
    if(p.api==='SYNO.FileStation.List'){
      assert.equal(JSON.parse(p.folder_path),base)
      lists++
      if(!dirs.has(base))return {success:false,error:{code:408}}
      const files=Array.from(dirs).filter(d=>d!==base).map(path=>({path,isdir:true,name:path.split('/').pop()}))
      return {success:true,data:{files,offset:0,total:files.length}}
    }
    assert.equal(p.api,'SYNO.FileStation.CreateFolder')
    assert.equal(p.method,'create')
    assert.equal(p.force_parent,'false')
    const [parent]=JSON.parse(p.folder_path),[name]=JSON.parse(p.name)
    const path=parent+'/'+name
    assert.ok(path===base||parent===base)
    if(dirs.has(path))return {success:false,error:{code:1100}}
    dirs.add(path)
    created.push(path)
    return {success:true,data:{folders:[{name,isdir:true,path}]}}
  }}
  const live=()=>true
  const a=new PersonalRecords(api,wire,root), b=new PersonalRecords(api,wire,root)
  assert.deepEqual(await a.devices(live),[],'manual lookup never creates anything')
  assert.equal(created.length,0)
  assert.equal(await a.reserve(live),'Mate 80')
  const twin=await Promise.all([a.reserve(live),b.reserve(live)])
  assert.deepEqual(twin.sort(),['Mate 80 (2)','Mate 80 (3)'])
  assert.deepEqual(created,[base,base+'/Mate 80',base+'/Mate 80 (2)',base+'/Mate 80 (3)'])
  const before=lists
  const choices=await b.devices(live)
  assert.equal(lists,before+1)
  assert.deepEqual(choices.map(d=>d.label),['Mate 80','Mate 80 (2)','Mate 80 (3)'])
  dirs.add(base+'/MATE 80 (4)')
  assert.equal(await b.reserve(live),'Mate 80 (5)')
})

test('failed, cancelled or mismatched folder creation never authorizes an upload',async t=>{
  const {root}=setup(t)
  const {PersonalRecords}=await import('../entry/src/main/ets/core/RecordFiles.ets')
  const api={mediaEndpoint:()=>'https://example.test',headers:()=>({})}
  let creates=0,reply
  const wire={async post(url,headers,body){
    const p=Object.fromEntries(new URLSearchParams(body))
    if(p.api==='SYNO.FileStation.List')return {success:true,data:{total:0,offset:0,files:[]}}
    creates++
    return reply
  }}
  const records=new PersonalRecords(api,wire,root)
  let checks=0
  await assert.rejects(records.reserve(()=>++checks===1),/前台/)
  assert.equal(creates,0)
  for(reply of [{success:false,error:{code:403}},{success:false,error:{code:1100}},
    {success:true,data:{folders:[{name:'Mate 80',path:'/home/Mate 80',isdir:true}]}}]){
    await assert.rejects(records.reserve(()=>true))
  }
  assert.equal(creates,3)
  for(const bad of ['..','../phone','Mate 80/Photos','/home/Photos','C:\\folder','a'.repeat(32)]){
    await assert.rejects(records.parts(bad,()=>true),/目录/)
  }
})

test('picker to queue to NAS transfer: verifies both live resources, cleans staging and skips exact repeats', async t=>{
  const {assets,root,stage}=setup(t)
  state.ctx.filesDir=root
  assert.equal(albumCapable(),false)
  const files=new Map()
  let current='', writes=0, snapshot
  const wire={
    async post(url,headers,body){
      const p=Object.fromEntries(new URLSearchParams(body))
      assert.equal(p.api,'SYNO.Foto.Browse.Item')
      assert.equal(p.method,'list_with_filter')
      return {success:true,data:{list:[]}}
    },
    async stationPost(headers,body){
      if(typeof body!=='string'){
        const fields=body.fields
        assert.equal(fields.overwrite,'false')
        assert.equal(fields.api,'SYNO.FileStation.Upload')
        assert.match(fields.path,/^\/home\/Photos\/MobileBackup\/zhencang\/\d{4}\/\d\d$/)
        const key=fields.path+'/'+fields.file.remoteFileName
        assert.equal(files.has(key),false)
        files.set(key,fs.readFileSync(fields.file.contentOrPath))
        writes++
        return {success:true}
      }
      const p=Object.fromEntries(new URLSearchParams(body))
      if(p.method==='getinfo'){
        return {success:true,data:{files:JSON.parse(p.path).map(path=>
          files.has(path)?{isdir:false,path,additional:{size:files.get(path).length}}:{path,code:408})}}
      }
      if(p.method==='start'){current=JSON.parse(p.file_path);return {success:true,data:{taskid:'dummy'}}}
      assert.equal(p.method,'status')
      const md5=createHash('md5').update(files.get(current)).digest('hex')
      return {success:true,data:{finished:true,md5}}
    }
  }
  const {LocalPhotos}=await import('../entry/src/main/ets/core/Sync.ts')
  const client={demo:false,wire,local:new LocalPhotos(),api:{headers:()=>({}),mediaEndpoint:()=>'https://example.test/webapi/entry.cgi'}}
  const queue=await backupFor(state.ctx,client,'my-account',s=>snapshot=s)
  await queue.chooseAlbum()
  assert.equal(state.requests,0)
  assert.equal(snapshot.phase,'idle')
  await queue.pick()
  assert.equal(snapshot.phase,'ready')
  assert.equal(files.size,0)
  await queue.run()
  assert.equal(snapshot.phase,'done',snapshot.message)
  assert.equal(snapshot.saved,3)
  assert.equal(writes,4)
  assert.deepEqual([...files.values()],[assets[0].bytes,state.clip,assets[1].bytes,assets[2].bytes])
  const [photo,video]=[...files.keys()]
  assert.deepEqual(snapshot.rows[0].targets,[photo,video])
  assert.equal(snapshot.remaining,0)
  assert.deepEqual(snapshot.rows.map(r=>r.status),['saved','saved','saved'])
  assert.equal(photo.split('.')[0],video.split('.')[0])
  assert.deepEqual(fs.readdirSync(stage),[])
  const journal=path.join(root,'mobile-history.jsonl')
  const [configs,receipts]=savedRows(root)
  assert.equal(receipts.length,3)
  assert.equal(fs.existsSync(journal),false)
  assert.equal(fs.existsSync(path.join(root,'mobile-backup.json')),false)
  assert.doesNotMatch(JSON.stringify([configs,receipts]),/file:|backup-stage|picker:|export-/)
  // A leftover file after the database commit cannot override durable state.
  fs.writeFileSync(journal,JSON.stringify('my-account')+'\n{"broken":')
  queue.close()
  const reopened=await backupFor(state.ctx,client,'my-account',s=>snapshot=s)
  assert.equal(snapshot.historyCount,3)
  assert.equal(reopened.history('合照')[0].targets.length,2)
  const opened=state.fdClosed
  await reopened.pick()
  assert.equal(snapshot.known,3)
  await reopened.run()
  assert.equal(state.fdClosed,opened)
  assert.equal(snapshot.skipped,3)
  assert.deepEqual(snapshot.rows.flatMap(r=>r.targets),[...files.keys()])
  assert.deepEqual(snapshot.rows.map(r=>r.status),['skipped','skipped','skipped'])
  assert.equal(writes,4)
  assert.equal(state.requests,0)
  assets[1].modified++
  await reopened.pick()
  assert.equal(snapshot.known,2)
  assert.equal(snapshot.remaining,1)
  await reopened.run()
  assert.equal(writes,4)
  reopened.close()
  const afterEdit=await backupFor(state.ctx,client,'my-account',s=>snapshot=s)
  // Only the modified timestamp changed. A content match protects the new
  // revision without inventing a fourth freshly verified remote path.
  assert.equal(snapshot.historyCount,3)
  await afterEdit.pick()
  assert.equal(snapshot.known,3)
  assert.deepEqual(snapshot.rows[1].targets,[])
  afterEdit.close()
  state.acl=true
  assert.equal(albumCapable(),true)
  const next=await backupFor(state.ctx,client,'different-account',s=>snapshot=s)
  assert.equal(snapshot.last,0)
  assert.equal(snapshot.historyCount,0)
  assert.equal(fs.existsSync(journal),false)
  await next.chooseAlbum()
  assert.equal(state.requests,1)
  assert.equal(snapshot.phase,'idle')
  next.close()
})

test('a new handset can match a personal photo from another folder without upload, then display only its granted local revision', async t=>{
  const {assets,root,stage}=setup(t)
  const asset=assets[2]
  state.ctx.filesDir=root
  state.picked={photoUris:[asset.uri],movingPhotoBadgeStates:[0]}
  const {LocalPhotos}=await import('../entry/src/main/ets/core/Sync.ts')
  const {frameFrom}=await import('../entry/src/main/ets/core/Library.ts')
  const photo={id:12,filename:asset.displayName,folder_id:91,time:asset.taken,filesize:asset.size,type:'photo',
    additional:{thumbnail:{cache_key:'preview'}}}
  const remote='/home/Photos/Old Camera/'+photo.filename
  const calls=[]
  const wire={
    async post(url,headers,body) {
      const p=Object.fromEntries(new URLSearchParams(body))
      if(p.api==='SYNO.Foto.Browse.Folder'){
        assert.equal(p.id,'91')
        return {success:true,data:{folder:{id:91,name:'/Old Camera'}}}
      }
      assert.equal(p.api,'SYNO.Foto.Browse.Item')
      assert.equal(p.method,'list_with_filter')
      assert.ok(JSON.parse(p.time).some(r=>r.start_time<=photo.time && r.end_time>=photo.time))
      if(p.version==='7')return {success:false,error:{code:104}}
      assert.equal(p.version,'2')
      return {success:true,data:{list:p.offset==='0'?[photo]:[]}}
    },
    async stationPost(headers,body) {
      assert.equal(typeof body,'string','no multipart upload')
      const p=Object.fromEntries(new URLSearchParams(body))
      calls.push(p.method)
      if(p.method==='getinfo'){
        assert.deepEqual(JSON.parse(p.path),[remote])
        return {success:true,data:{files:[{path:remote,isdir:false,additional:{size:asset.size}}]}}
      }
      if(p.method==='start'){
        assert.equal(JSON.parse(p.file_path),remote)
        return {success:true,data:{taskid:'sample'}}
      }
      assert.equal(p.method,'status')
      return {success:true,data:{finished:true,md5:createHash('md5').update(asset.bytes).digest('hex')}}
    }
  }
  const client={demo:false,wire,local:new LocalPhotos(),api:{headers:()=>({}),mediaEndpoint:()=>'https://example.test/webapi/entry.cgi'}}
  let snapshot
  const q=await backupFor(state.ctx,client,'isolated',s=>snapshot=s)
  t.after(()=>q.close())
  await q.pick()
  await q.inspect()
  assert.equal(snapshot.known,1,snapshot.message)
  assert.equal(snapshot.remaining,0)
  assert.equal(snapshot.phase,'ready')
  await q.run()
  assert.equal(snapshot.saved,0)
  assert.equal(snapshot.phase,'done')
  assert.deepEqual(q.history()[0].targets,[remote])
  assert.deepEqual(fs.readdirSync(stage),[])
  assert.doesNotMatch(JSON.stringify(savedRows(root)),/file:|backup-stage|picker:|export-/)
  assert.equal(await client.local.original(frameFrom(photo,false)),asset.uri)
  assert.equal(await client.local.original(frameFrom(photo,true)),'')
  asset.modified++
  assert.equal(await client.local.original(frameFrom(photo,false)),'')
  assert.deepEqual(calls,['getinfo','start','status'])
  assert.equal(state.requests,0)
})

test('legacy receipts migrate once, tolerate a broken line, retain the newest state and clear on logout', async t=>{
  const {root}=setup(t)
  state.ctx.filesDir=root
  const {openBackup,closeCatalog,backupOwner,forgetBackup}=await import('../entry/src/main/ets/core/BackupStore.ets')
  const owner='sample'
  const row={key:'old',name:'old.jpg',bytes:7,moving:false,status:'saved',verifiedAt:100,
    targets:['/home/Photos/MobileBackup/帧藏/2026/01/old.jpg']}
  const gone={...row,key:'gone',name:'gone.jpg'}
  const config=path.join(root,'mobile-backup.json')
  const journal=path.join(root,'mobile-history.jsonl')
  fs.writeFileSync(config,JSON.stringify({owner,manual:[gone],wifi:false,album:'A',label:'Album',
    revisions:['old','inherited','gone'],checkpoint:'old',baseline:['excluded']}))
  fs.writeFileSync(journal,[JSON.stringify(owner),JSON.stringify(row),'{"bad":',JSON.stringify({...row,verifiedAt:200}),
    JSON.stringify(gone),JSON.stringify({...gone,status:'missing',targets:[]})].join('\n'))
  const saved=await openBackup(state.ctx,owner)
  assert.equal(saved.config.wifi,false)
  assert.equal(saved.catalog.total,1)
  assert.equal(saved.catalog.page('',0,10)[0].verifiedAt,200)
  const set=saved.catalog.lookup(['old','inherited','gone','excluded'])
  assert.deepEqual([...set.legacy],['inherited'])
  assert.ok(set.excluded.has('excluded'))
  assert.ok(set.missing.has('gone'))
  assert.equal(fs.existsSync(config)||fs.existsSync(journal),false)
  closeCatalog(saved.catalog)
  assert.equal(await backupOwner(state.ctx),owner)
  await forgetBackup(state.ctx)
  assert.equal(fs.existsSync(path.join(root,'mobile-backup.db')),false)
})

test('a failed migration leaves the old files intact and rolls back partial work so retry can succeed', async t=>{
  const {root}=setup(t)
  state.ctx.filesDir=root
  const {openBackup,backupOwner}=await import('../entry/src/main/ets/core/BackupStore.ets')
  const row={key:'sample',name:'old.jpg',bytes:7,moving:false,status:'saved',verifiedAt:100,
    targets:['/home/Photos/MobileBackup/帧藏/2026/01/old.jpg']}
  const journal=path.join(root,'mobile-history.jsonl')
  const text=JSON.stringify('sample')+'\n'+JSON.stringify(row)
  fs.writeFileSync(journal,text)
  const original=io.readLinesSync
  io.readLinesSync=p=>{
    const lines=original(p)
    return {next(){const next=lines.next();if(next.done)throw Error('read failed');return next}}
  }
  try {await assert.rejects(openBackup(state.ctx,'sample'),/原记录已保留/)}
  finally {io.readLinesSync=original}
  assert.equal(fs.readFileSync(journal,'utf8'),text)
  assert.equal(await backupOwner(state.ctx),'')
  assert.equal(savedRows(root)[1].length,0)
  const retried=await openBackup(state.ctx,'sample')
  assert.equal(retried.catalog.total,1)
  assert.equal(fs.existsSync(journal),false)
  await retried.catalog.close()
})

test('demo avoids opening a database, and another owner never receives old receipts, exclusions or NAS hints', async t=>{
  const {root}=setup(t)
  state.ctx.filesDir=root
  const {openBackup}=await import('../entry/src/main/ets/core/BackupStore.ets')
  const demo=await backupFor(state.ctx,{demo:true},'demo',()=>{})
  demo.close()
  assert.equal(fs.existsSync(path.join(root,'mobile-backup.db')),false)
  const first=await openBackup(state.ctx,'first')
  first.catalog.cache([{id:1,filename:'x.jpg',type:'photo',folder_id:9,filesize:7,time:1}],1)
  first.config.baseline=['old']
  first.catalog.save(first.config,true)
  await first.catalog.close()
  const second=await openBackup(state.ctx,'second')
  assert.equal(second.catalog.previousOwner(),'second')
  assert.deepEqual(second.catalog.candidates(['x.jpg']),[])
  assert.equal(second.catalog.lookup(['old']).excluded.size,0)
  await second.catalog.close()
})

test('persistent recovery survives removal of the RDB, scopes logins, and is cleared on explicit logout',async t=>{
  const {root,assets,phone}=setup(t)
  state.picked={photoUris:[assets[2].uri],movingPhotoBadgeStates:[0]}
  const {DeviceBinding}=await import('../entry/src/main/ets/core/DeviceBinding.ets')
  const {openBackup,closeCatalog,forgetBackup}=await import('../entry/src/main/ets/core/BackupStore.ets')
  const {LocalPhotos}=await import('../entry/src/main/ets/core/Sync.ts')
  const owner=(user='photo-owner',route='192.168.0.2',server='nas.example.test:5001')=>JSON.stringify([server,route,user])
  const local=new DeviceBinding(owner())
  const copies=new Map()
  const calls=[]
  let view
  const wire={
    async stationPost(h,body) {
      const f=body.fields
      assert.equal(f.overwrite,'false')
      assert.equal(f.path,'/home/zhencang/Mate 80')
      assert.equal(f.create_parents,'false')
      assert.equal((await local.read()).folder,'Mate 80')
      copies.set(f.path+'/'+f.file.remoteFileName,new Uint8Array(fs.readFileSync(f.file.contentOrPath)))
      calls.push('save')
      return {success:true}
    },
    async post(url,h,body) {
      const params=Object.fromEntries(new URLSearchParams(body))
      const folder=JSON.parse(params.folder_path)
      if(params.api==='SYNO.FileStation.CreateFolder'){
        assert.deepEqual(folder,['/home/zhencang'])
        assert.deepEqual(JSON.parse(params.name),['Mate 80'])
        assert.equal(params.force_parent,'false')
        calls.push('create')
        return {success:true,data:{folders:[{name:'Mate 80',isdir:true,path:'/home/zhencang/Mate 80'}]}}
      }
      assert.equal(params.api,'SYNO.FileStation.List')
      if(folder==='/home/zhencang'){
        calls.push('root')
        return {success:true,data:{offset:0,total:0,files:[]}}
      }
      assert.equal(folder,'/home/zhencang/'+(await local.read()).folder)
      const entries=Array.from(copies.keys()).map(path=>({path,name:path.split('/').pop(),isdir:false}))
      calls.push('parts')
      return {success:true,data:{offset:0,total:entries.length,files:entries}}
    },
    async recordFile(h,body) {
      const p=Object.fromEntries(new URLSearchParams(body))
      const [path]=JSON.parse(p.path)
      calls.push('read')
      return copies.get(path)
    }
  }
  function app(account) {
    const client={demo:false,wire,local:new LocalPhotos(),api:{headers:()=>({}),mediaEndpoint:()=>'https://nas.example.test:5001/webapi/entry.cgi'}}
    return backupFor(state.ctx,client,account,v=>view=v)
  }
  state.ctx.filesDir=root
  const {catalog}=await openBackup(state.ctx,owner())
  const [ref]=await phone.pick()
  catalog.savePrint(ref.key,digest(assets[2].bytes))
  closeCatalog(catalog)
  const first=await app(owner())
  assert.equal(persistent.size,0)
  await first.manageLog('enable')
  assert.equal(persistent.size,1,view.bindingWarning)
  const binding=await local.read()
  assert.ok(binding.synced)
  assert.equal((await new DeviceBinding(owner('someone-else')).read()),undefined)
  assert.equal((await new DeviceBinding(owner('photo-owner','','nas.example.test:10001')).read()),undefined)
  assert.equal((await new DeviceBinding(owner('photo-owner','192.168.0.3')).read()).id,binding.id)
  const payload=JSON.parse(Buffer.from([...persistent.values()][0].get(asset.Tag.SECRET)).toString())
  assert.deepEqual(Object.keys(payload).sort(),['enabled','folder','id','scope','synced'])
  assert.equal(payload.folder,'Mate 80')
  assert.equal(payload.id,Buffer.from([...copies.values()][0]).subarray(4,20).toString('hex'))
  assert.doesNotMatch(JSON.stringify(payload),/photo-owner|192\.168|example\.test|other\.jpg|file:\/\//)
  first.close()
  // A new app sandbox sees the same OS-managed slot. No old RDB is copied.
  state.ctx.filesDir=path.join(root,'other')
  fs.mkdirSync(state.ctx.filesDir)
  const other=await app(owner('different'))
  other.foreground(true)
  assert.equal(view.logWaiting,false)
  assert.equal(view.logName,'')
  assert.deepEqual(calls,['root','create','save'])
  other.close()
  state.ctx.filesDir=path.join(root,'reinstalled')
  fs.mkdirSync(state.ctx.filesDir)
  deviceInfo.marketName='New Model Label'
  t.after(()=>{deviceInfo.marketName='Mate 80'})
  const q=await app(owner())
  assert.equal(view.logWaiting,true)
  assert.deepEqual(calls,['root','create','save'])
  q.foreground(true)
  for(let i=0;i<100 && view.logBusy;i++) await new Promise(resolve=>setImmediate(resolve))
  assert.equal(view.logCount,1,view.logMessage)
  assert.equal(view.logName,'Mate 80')
  assert.equal(view.logFolder,'Mate 80')
  assert.equal(view.historyCount,0)
  assert.equal(view.automatic,false)
  assert.equal(state.requests,0)
  await q.pick()
  assert.equal(view.known,1)
  await q.run()
  q.close()
  const again=await app(owner())
  again.foreground(true)
  assert.equal(view.logWaiting,false)
  assert.equal(view.logEnabled,true)
  assert.deepEqual(calls,['root','create','save','parts','read'])
  again.close()
  await forgetBackup(state.ctx)
  assert.equal(persistent.size,0)
  assert.equal((await local.read()),undefined)
  assert.equal(copies.size,1)
})

test('a silently dropped system write cannot be reported as a retained identifier',async t=>{
  setup(t)
  const {DeviceBinding}=await import('../entry/src/main/ets/core/DeviceBinding.ets')
  const binding=new DeviceBinding('original')
  const add=asset.add
  t.after(()=>{asset.add=add})
  asset.add=async()=>{}
  await assert.rejects(binding.write({id:'zc-Test-'+'e'.repeat(32),enabled:true,synced:false}),/未能保存/)
})

test('explicit account replacement clears the previous slot, and a delayed write cannot reverse logout',async t=>{
  const {root}=setup(t)
  state.ctx.filesDir=root
  const {DeviceBinding,clearDeviceBinding}=await import('../entry/src/main/ets/core/DeviceBinding.ets')
  const {openBackup,closeCatalog}=await import('../entry/src/main/ets/core/BackupStore.ets')
  const link={id:'zc-Mate_80-'+'2'.repeat(32),enabled:true,synced:true}
  const binding=new DeviceBinding('original')
  const old=await openBackup(state.ctx,'original')
  closeCatalog(old.catalog)
  await binding.write(link)
  const next=await openBackup(state.ctx,'another')
  closeCatalog(next.catalog)
  assert.equal((await binding.read()),undefined)
  const add=asset.add
  let release
  const wait=new Promise(r=>{release=r})
  asset.add=async attrs=>{await wait;return add.call(asset,attrs)}
  t.after(()=>{asset.add=add})
  const writing=binding.write(link)
  const removing=clearDeviceBinding()
  release()
  await Promise.all([writing,removing])
  assert.equal(persistent.size,0)
})

test('session storage is device-only, nonpersistent, scoped, and logout wins a pending update', async t => {
  setup(t)
  const {readLogin,writeLogin,forgetLogin}=await import('../entry/src/main/ets/core/VaultStore.ets')
  const host='https://photos.example.test:5001', user='example', session={sid:'demo',token:'mock'}
  const store=record=>writeLogin(host,user,'fake','device',record)
  assert.equal(await store(undefined),false)
  assert.deepEqual(await readLogin(host,user),{password:'fake',deviceId:'device'})
  assert.equal(await store(session),true)
  assert.deepEqual((await readLogin(host,user)).session,session)
  assert.equal(await readLogin(host+1,user),undefined)
  assert.equal(await readLogin(host,'other'),undefined)
  assert.equal(await store({sid:'x'.repeat(1100),token:''}),false)
  assert.deepEqual(await readLogin(host,user),{password:'fake',deviceId:'device'})
  const add=asset.add
  t.after(()=>{asset.add=add})
  let release
  const pending=new Promise(resolve=>{release=resolve})
  asset.add=async attrs=>{await pending;await add.call(asset,attrs)}
  const writing=store(session)
  const clearing=forgetLogin(host,user)
  release()
  await Promise.all([writing,clearing])
  assert.equal(await readLogin(host,user),undefined)
})
