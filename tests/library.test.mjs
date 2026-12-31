import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pageHandlers } from './page-fixture.mjs'
import { get, row, book, fake, granted, fail } from './photo-fixture.mjs'
import { Photos, Frame, day, clock, duration, endpoint, localIp, frameFrom, merge, strips, galleryColumns, frameIndex, timelineRow,
  checkedRange, daily, companion, movieOffset, sampleFrames, PAGE_SIZE, isImage } from '../entry/src/main/ets/core/Library.ts'

const raw = new URL('../entry/src/main/resources/rawfile/', import.meta.url)
const image = name => fs.readFileSync(new URL(name,raw))
const buffer = b => b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)
test('HTTPS origins are normalized and cannot contain paths, credentials or queries',()=>{
  assert.equal(endpoint(' NAS.Example.test:5001/ '),'https://nas.example.test:5001')
  assert.equal(endpoint('https://10.0.0.2:5001'),'https://10.0.0.2:5001')
  for (const input of ['http://x','x/#y','a:b@c','n\nas','nas:90009','nas:0','host?token=x','n..org','']) {
    assert.throws(()=>endpoint(input))
  }
  for (const v of ['10.0.0.1','192.168.0.7','172.16.0.3','172.31.2.250','']) assert.equal(localIp(v),v)
  for (const v of ['172.32.0.3','8.8.8.8','127.0.0.1','169.254.5.4','10.0.0.999','10.01.02.3','10.0.0']) assert.throws(()=>localIp(v))
})

test('password and OTP use form POST. Photo, video and thumbnail URLs carry no secrets',async()=>{
  const {api,seen} = fake([granted()])
  await api.login(' 家庭 ','測+%&= #','001237')
  assert.equal(seen[0].params.passwd,'測+%&= #')
  assert.equal(seen[0].params.otp_code,'001237')
  assert.equal(seen[0].params.account,'家庭')
  assert.equal(seen[0].params.session, undefined)
  assert.equal(seen[0].params.enable_device_token,'yes')
  assert.equal(seen[0].params.device_name,'帧藏')
  assert.equal(seen[0].params.device_id, undefined)
  assert.equal(seen[0].url,'https://example.com:5001/webapi/entry.cgi')
  const list = await api.list(true,true,72)
  assert.equal(list.count,3)
  assert.deepEqual(list.frames.map(x=>x.key()),['s21'])
  assert.equal(seen[1].params.api,'SYNO.FotoTeam.Browse.Item')
  assert.equal(seen[1].params.offset,'72')
  assert.equal(seen[1].params.method,'list_with_filter')
  assert.equal(seen[1].params.item_type,'[-2]')
  assert.equal(seen[1].headers.Cookie,'id=test-session')
  assert.equal(seen[1].headers['X-SYNO-TOKEN'],'test-nonce')
  const f = list.frames[0]
  const thumb = new URL(api.thumbnail(f,'sm'))
  assert.equal(thumb.searchParams.get('id'),'821')
  assert.equal(thumb.searchParams.get('type'),'unit')
  assert.equal(JSON.parse(new URL(api.original(f)).searchParams.get('item_id'))[0],21)
  assert.match(api.video(f,true),/SYNO.FotoTeam.Streaming/)
  for (const url of [api.video(f),api.video(f,true),api.thumbnail(f,'sm'),api.original(f)]) {
    assert.doesNotMatch(url,/test-session|test-nonce|_sid|synotoken|passwd/i)
  }
  await api.logout()
  assert.throws(()=>api.headers())
  assert.equal(seen.at(-1).params.method,'logout')
  assert.equal(seen.at(-1).params.session, undefined)
})

test('a trusted device token is sent and replaced by the token DSM returns', async () => {
  const {api, seen} = fake([get({sid:'sess', synotoken:'nonce', did:'device-1'})])
  assert.equal(await api.login('a','b','', 'old-device'), 'device-1')
  assert.equal(seen[0].params.device_id, 'old-device')
  assert.equal(seen[0].params.otp_code, undefined)
  const broken = fake([get({sid:'sess', synotoken:'nonce', did:'bad\nid'})])
  await assert.rejects(() => broken.api.login('a','b',''), /会话格式/)
  assert.throws(() => broken.api.headers())
})

test('bad login, OTP and permission errors do not grant access or repeat login',async()=>{
  for (const [code,expected] of [[400,/密码/],[401,/停用/],[402,/DSM.*402/],[403,/两步/],[404,/验证码/],[407,/限制/]]) {
    const {api,seen} = fake([fail(code)])
    await assert.rejects(()=>api.login('a','b',''),expected)
    assert.equal(seen.length,1)
    assert.throws(()=>api.headers())
  }
  const {api,seen} = fake([granted(),fail(105),fail(119)])
  await api.login('a','b','')
  await assert.rejects(()=>api.list(true,false,0),/权限/)
  await assert.rejects(()=>api.list(true,false,0),/失效/)
  assert.equal(seen.length,3)
})

test('version fallback only for unsupported parameters or methods, offsets track raw items', async()=>{
  const rows = Array.from({length: PAGE_SIZE},(_,i)=>row(i+1))
  const {api,seen} = fake([granted(),fail(120),get({list:rows}),get({list:[rows.at(-1),row(80)]})])
  await api.login('a','b','')
  const a=await api.list(false,false,0)
  const b=await api.list(false,false,a.count)
  assert.equal(seen[2].params.method,'list')
  assert.equal(seen[3].params.offset,String(PAGE_SIZE))
  assert.equal(a.more,true); assert.equal(b.more,false)
  assert.equal(merge(a.frames,b.frames).length,PAGE_SIZE+1)
  assert.equal(merge(a.frames,b.frames)[0].id,80)
})

test('widget requests one authorized ID and ignores unrelated results',async()=>{
  const {api,seen} = fake([granted()])
  await api.login('a','b','')
  const b=await api.list(false,false,0,22)
  assert.equal(seen[1].params.method,'get')
  assert.equal(seen[1].params.id,'[22]')
  assert.deepEqual(b.frames.map(x=>x.key()),['p22'])
  assert.equal(b.frames[0].kind,'live')
})

test('wall clock stays on the capture date. Grid ordering and grouping retain space IDs',()=>{
  const frames=book.map(x=>frameFrom(x,false))
  const shared=frameFrom(book[0],true)
  assert.equal(day(shared.stamp),'2024年12月25日')
  assert.equal(clock(shared.stamp),'23:57')
  assert.equal(duration(3723),'1:02:03')
  const mixed=merge(frames,[shared,shared])
  assert.equal(mixed.length,4)
  mixed.push(frameFrom({...row(45),time:shared.stamp-86400},false))
  const rows=strips(mixed)
  assert.deepEqual(rows.map(x=>x.cells.length),[3,1,1])
  assert.equal(rows[1].label,'')
  assert.equal(rows[2].first,4)
  assert.equal(rows[2].label,'2024年12月24日')
  assert.equal(strips([]).length,0)
})

test('viewer follows the same photo when another page sorts ahead or the hint is stale', () => {
  const before = [frameFrom(row(5), false), frameFrom(row(5), true)]
  const viewed = before[1].selectionKey()
  const after = merge(before, [frameFrom(row(7), false)])
  assert.equal(frameIndex(before, viewed, 1), 1)
  assert.equal(frameIndex(after, viewed, 1), 2)
  assert.equal(frameIndex(after, viewed, -1), 2)
  assert.equal(frameIndex(before.slice(0, 1), viewed, 1), -1)
  assert.equal(frameIndex([], '', 0), -1)
})

test('returning to a photo accounts for date breaks, folder rows and the current grid width', () => {
  const frames = Array.from({length: 20}, (_, i) => frameFrom(row(i+1), false))
  frames[0].stamp += 86400
  frames[1].addedAt = frames[1].stamp * 1000
  const target = frames[7].selectionKey()
  assert.equal(timelineRow(strips(frames, 3), 0, target), 3)
  assert.equal(timelineRow(strips(frames, 3), 4, target), 7)
  assert.equal(timelineRow(strips(frames, 8), 4, target), 5)
  assert.equal(timelineRow(strips(frames, 3, true), 0, target), 3)
  for (const columns of [1, 2, 3, 5, 8]) {
    const rows = strips(frames, columns)
    for (const frame of frames) {
      const index = timelineRow(rows, 2, frame.selectionKey())
      assert.ok(rows[index - 2].cells.includes(frame))
    }
  }
})

test('a received photo never jumps to a personal photo with the same id or to a missing row', () => {
  const personal = frameFrom(row(18), false)
  const received = frameFrom(row(18), false)
  received.sharedAlbum = 12
  const key = received.selectionKey()
  const rows = strips([personal, received], 1)
  assert.equal(frameIndex([personal, received], key, 0), 1)
  assert.equal(timelineRow(rows, 2, key), 3)
  assert.equal(timelineRow(strips([personal]), 4, key), -1)
  assert.equal(timelineRow([], 2, key), -1)
  assert.equal(timelineRow(rows, 0, ''), -1)
})

test('tablet grid tracks window width without changing order or mixing dates',()=>{
  const media=Array.from({length:17},(_,i)=>frameFrom(row(i+1),false))
  media[16].stamp-=86400
  for(const [width,n] of [[0,3],[378,3],[599,3],[600,4],[800,5],[960,6],[1280,8],[1800,8],[420,3]]) {
    assert.equal(galleryColumns(width),n)
    const lines=strips(media,n)
    assert.deepEqual(lines.flatMap(r=>r.cells),media)
    assert.equal(lines.at(-1).first,16)
    assert.equal(lines.at(-1).label,day(media[16].stamp))
    for(const r of lines) {
      assert.equal(r.cells.length+r.paddingSlots.length,n)
      assert.equal(media[r.first].key(),r.cells[0].key())
    }
  }
})

test('Photos duration fields are milliseconds, including three-second companion clips',()=>{
  const movie = row(21,'video')
  for (const [meta, seconds] of [[{duration:3000},3],[{duration:6000},6],[{duration_ms:3500},3.5],
    [{duration:8001},8.001],[{duration:7200000},7200],[{},0]]) {
    movie.additional.video_meta = meta
    const clip = frameFrom(movie,false)
    assert.equal(clip.seconds,seconds)
    if (seconds>8) assert.equal(companion(frameFrom(row(20),false),[clip]),undefined)
  }
})

test('paired MP4 stays visible. Uncertain same-name companions are not auto-paired',()=>{
  const p=frameFrom(row(10),false),v=frameFrom(row(11,'video'),false)
  assert.equal(companion(p,[p,v]),v)
  for(const variant of [{seconds:80},{folder:7},{stamp:p.stamp+5},{team:true},{name:'else.mp4'}]) {
    assert.equal(companion(p,[Object.assign(frameFrom(row(11,'video'),false),variant)]),undefined)
  }
  assert.equal(companion(p,[v,v]),undefined)
  assert.equal(merge([p],[v]).length,2)
})
test('embedded JPEG and MP4 sample preserves every video byte and rejects false signatures',()=>{
  const cover=image('scene3.jpg'),mp4=image('tide.mp4')
  const embedded=Buffer.concat([cover,mp4])
  assert.equal(movieOffset(cover),-1)
  assert.equal(movieOffset(mp4),-1)
  assert.equal(movieOffset(Buffer.concat([cover,mp4.subarray(0,90)])),-1)
  assert.equal(movieOffset(embedded),cover.length)
  assert.deepEqual(embedded.subarray(movieOffset(embedded)),mp4)
  assert.equal(isImage(buffer(cover)),true)
  assert.equal(isImage(buffer(Buffer.from('{"success":false}'))),false)
})
test('daily choices are opt-in, anniversary first, no fallback to the library',()=>{
  const today=new Date(2026,11,25,10)
  const a={stamp:Date.UTC(2025,11,25)/1000},b={stamp:Date.UTC(2025,10,10)/1000}
  assert.equal(daily([],today),undefined)
  assert.equal(daily([a,b],today),a)
  assert.notEqual(daily([a,b],new Date(2026,11,27)),daily([a,b],new Date(2026,11,28)))
  assert.deepEqual(sampleFrames(today).map(f=>f.kind),['video','photo','live','photo','photo','photo'])
})

test('seek offsets and lengths are checked before forwarding bytes',()=>{
  assert.equal(checkedRange('bytes 400-799/1000',400,400).total,1000)
  for(const v of ['bytes 0-399/1000','bytes 400-798/1000','bytes 400-799/799','bytes */400','']) {
    assert.throws(()=>checkedRange(v,400,400))
  }
})

// Run the production, non-UI ArkTS classes with only the OS boundaries mocked.
const updates = new Map()
const sent=[]
let config, respond
const rcp = {
  Request: class {
    constructor(url,method,headers,content) { Object.assign(this,{url:new URL(url),method,headers,content}) }
  },
  createSession(settings) {
    config=settings
    return {
      async fetch(req) {
        sent.push(req)
        const res=await respond(req)
        if(req.destination && res.body) {
          const split=Math.min(37,res.body.byteLength)
          req.destination(res.body.slice(0,split))
          req.destination(res.body.slice(split))
          return {...res,body:undefined}
        }
        return res
      },
      cancel(req){req.cancelled=true}, close(){}
    }
  }
}
const io = {
  accessSync: fs.existsSync, statSync: fs.statSync, mkdirSync: fs.mkdirSync, listFileSync: fs.readdirSync,
  unlinkSync: fs.unlinkSync, renameSync: fs.renameSync, readTextSync:p=>fs.readFileSync(p,'utf8'),
  OpenMode:{READ_ONLY:0,CREATE:fs.constants.O_CREAT,WRITE_ONLY:fs.constants.O_WRONLY,TRUNC:fs.constants.O_TRUNC},
  openSync:(p,flags)=>({fd:fs.openSync(p,flags)}),closeSync:file=>fs.closeSync(file.fd),
  writeSync:(fd,b)=>fs.writeSync(fd,typeof b==='string'?b:Buffer.from(b)),
  open:async (p,flags)=>({fd:fs.openSync(p,flags)}),close:async file=>fs.closeSync(file.fd),
  write:async (fd,b)=>fs.writeSync(fd,typeof b==='string'?b:Buffer.from(b)),
  rename:async (a,b)=>fs.renameSync(a,b),unlink:async p=>fs.unlinkSync(p),
  listFile:async p=>fs.readdirSync(p),access:async p=>fs.existsSync(p)
}
globalThis.zhencangStubs={rcp, fileIo:io,fileUri:{getUriFromPath:p=>pathToFileURL(p).href},
  formBindingData:{createFormBindingData:obj=>obj}, formProvider:{updateForm:async(id,data)=>updates.set(id,data)},
  media:{LoadingRequestError:{LOADING_ERROR_SUCCESS:0,LOADING_ERROR_NO_RESOURCE:2}}}
registerHooks({
  resolve(spec,ctx,next){
    if(spec.startsWith('@kit.'))return{url:'mock:kit',shortCircuit:true}
    if(spec.startsWith('.') && !path.extname(spec)){
      const base=new URL(spec,ctx.parentURL)
      for (const ext of ['.ts','.ets']) {
        const url=base.href+ext
        if(fs.existsSync(fileURLToPath(url)))return{url,shortCircuit:true}
      }
    }
    return next(spec,ctx)
  },
  load(url,ctx,next){
    if(url==='mock:kit')return{format:'module',shortCircuit:true,source:
      'export const { rcp,fileIo,fileUri,formBindingData,formProvider,media,image,faceDetector }=globalThis.zhencangStubs; export const common={}, BusinessError={}, formInfo={}'}
    if(url.endsWith('.ets'))return {format:'module',shortCircuit:true,
      source:stripTypeScriptTypes(fs.readFileSync(new URL(url),'utf8'))}
    return next(url,ctx)
  }
})
const {Wire}=await import('../entry/src/main/ets/core/Wire.ets')
const {VideoSource}=await import('../entry/src/main/ets/core/VideoSource.ets')
const {Library}=await import('../entry/src/main/ets/core/Media.ets')
const {Picks}=await import('../entry/src/main/ets/widget/Picks.ets')

test('LAN DNS keeps the TLS name, disables redirects and refuses other origins',async()=>{
  const wire=new Wire('example.test:5001','192.168.2.3')
  assert.deepEqual(config.requestConfiguration.dns.dnsRules,[{host:'example.test',port:5001,ipAddresses:['192.168.2.3']}])
  assert.equal(config.requestConfiguration.transfer.autoRedirect,false)
  await assert.rejects(()=>wire.bytes('https://wrong.test/webapi/entry.cgi',{}),/只允许/)
  respond=()=>({statusCode:302})
  await assert.rejects(()=>wire.bytes('https://example.test:5001/webapi/entry.cgi',{}),/302/)
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  const api=new Photos('example.test:5001',wire)
  await api.login('a','b','')
  assert.equal(sent.at(-1).method,'POST')
  assert.match(sent.at(-1).headers['Content-Type'],/x-www-form-urlencoded/)
})

test('actual transport and video loader support range seeking, partial writes and closing in flight',async()=>{
  const wire=new Wire('example.test:5001','10.2.3.4')
  const api=new Photos('example.test:5001',wire)
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  await api.login('a','b','')
  const rawVideo=image('sun.mp4')
  respond=async req=>{
    assert.equal(req.headers.Cookie,'id=test-session')
    const [,start,end]=/bytes=(\d+)-(\d+)/.exec(req.headers.Range).map(Number)
    const body=rawVideo.subarray(start,end+1)
    await wait(3)
    return {statusCode:206,headers:{'content-range':'bytes '+start+'-'+(start+body.length-1)+'/'+rawVideo.length},body:buffer(body)}
  }
  const player=new VideoSource(wire,api,api.video(frameFrom(row(10,'video'),false)))
  const pushed=[],headers=[],completed=[]
  const handle=player.open({
    respondHeader:(_,h)=>headers.push(h),
    respondData:(_,pos,data)=>{const n=Math.min(509,data.byteLength);pushed.push([pos,Buffer.from(data).subarray(0,n)]);return n},
    finishLoading:(_,code)=>completed.push(code)
  })
  player.read(handle,0,4096)
  player.read(handle,16384,2048)
  await wait(60)
  assert.equal(headers[0]['Content-Length'],String(rawVideo.length))
  assert.equal(pushed[0][0],16384)
  assert.deepEqual(Buffer.concat(pushed.map(x=>x[1])),rawVideo.subarray(16384,18432))
  player.read(handle,rawVideo.length-50,-1)
  await wait(40)
  assert.deepEqual(completed,[0])
  player.read(handle,0,2000)
  player.close(handle)
  const length=pushed.length
  await wait(40)
  assert.equal(pushed.length,length)
})

test('on-disk cache, motion demo, widget opt-in, switching accounts and logout',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-gallery-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const ctx={filesDir:root,cacheDir:root,resourceManager:{getRawFileContent:async name=>image(name)}}
  const app=new Library(ctx)
  const data=await app.page(false,false,0)
  assert.equal((await app.page(false,true,0)).frames.length,1)
  const photo=data.frames[2]
  const [a,b]=await Promise.all([app.obtain(photo,'xl'),app.obtain(photo,'xl')])
  assert.equal(a,b)
  assert.deepEqual(fs.readFileSync(a),image('scene3.jpg'))
  assert.deepEqual(fs.readFileSync(await app.obtain(photo,'movie')),image('tide.mp4'))
  const picks=new Picks(root)
  picks.enter('A')
  picks.track('320',false,true)
  await assert.rejects(()=>picks.toggle(data.frames[0],app),/仅支持/)
  await picks.toggle(photo,app)
  assert.equal(updates.get('320').pick,'d3')
  const saved=new Picks(root)
  assert.equal(saved.items().length,1)
  const file=saved.pathFor(saved.items()[0])
  assert.deepEqual(fs.readFileSync(file),image('scene3.jpg'))
  saved.enter('B')
  assert.equal(fs.existsSync(file),false)
  assert.equal(updates.get('320').photo,'')
  assert.equal(saved.items().length,0)
  app.close()
  assert.equal(fs.existsSync(a),false)
  await assert.rejects(()=>app.obtain(photo,'xl'),/关闭/)
})

test('record downloads stay on the signed-in server and stop immediately on overflow',async()=>{
  const wire=new Wire('example.test:5001','10.0.0.2')
  const payload=Buffer.alloc(100,7)
  respond=req=>{
    assert.equal(req.method,'POST')
    assert.equal(req.url.href,'https://example.test:5001/webapi/entry.cgi')
    assert.equal(req.content,'method=download')
    return {statusCode:200,body:buffer(payload)}
  }
  assert.deepEqual(Buffer.from(await wire.recordFile({},'method=download',100)),payload)
  await assert.rejects(wire.recordFile({},'method=download',99),/大小异常/)
  assert.equal(sent.at(-1).cancelled,true)
  wire.close()
})

test('a NAS ignoring Range cannot send an unbounded movie into the player buffer', async()=>{
  const wire=new Wire('example.test:5001','10.0.0.2')
  const url='https://example.test:5001/webapi/entry.cgi?method=streaming'
  for(const rejects of [false,true]) {
    let delivered=0
    respond=req=>{
      assert.equal(req.headers.Range,'bytes=0-1048575')
      const chunk=new ArrayBuffer(1024*1024)
      for(let i=0;i<4096 && !req.cancelled;i++){
        req.destination(chunk)
        delivered++
      }
      if(rejects)throw {code:1007900992}
      return {statusCode:200,headers:{}}
    }
    await assert.rejects(wire.range(url,{},0,1024*1024),/分段/)
    assert.equal(delivered,17)
    assert.equal(sent.at(-1).cancelled,true)
  }
  respond=()=>({statusCode:206,body:buffer(Buffer.from('ok')),headers:{'content-range':'bytes 0-1/2'}})
  assert.equal(Buffer.from((await wire.range(url,{},0,2)).data).toString(),'ok')
  wire.close()
})

test('small MP4 response without range support stays in memory and is sliced for seeks',async()=>{
  const wire=new Wire('https://example.test:443','10.0.0.2')
  assert.equal(config.requestConfiguration.proxy,'no-proxy')
  const url='https://example.test/webapi/entry.cgi?method=streaming'
  const source=image('tide.mp4')
  let calls=0
  respond=()=>{calls++;return {statusCode:200,body:buffer(source),headers:{}}}
  const first=await wire.range(url,{},0,1024)
  const last=await wire.range(url,{},source.length-20,512)
  assert.deepEqual(Buffer.from(first.data),source.subarray(0,1024))
  assert.deepEqual(Buffer.from(last.data),source.subarray(-20))
  assert.equal(calls,1)
  respond=()=>({statusCode:200,body:buffer(Buffer.from('{"success":false}')),headers:{}})
  await assert.rejects(()=>wire.range(url+'&id=3',{},0,1024),/分段/)
  wire.close()
})
test('offline demo cannot replace desktop choices from a real account',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-gallery-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const live=new Picks(root)
  live.enter('example-account')
  const fixture={data:async()=>buffer(image('scene2.jpg'))}
  await live.toggle(frameFrom(row(101),false),fixture)
  assert.equal(live.holdsPrivatePicks(),true)
  const demo=new Picks(root,live.holdsPrivatePicks())
  demo.enter('demo')
  await demo.toggle(sampleFrames(new Date())[1],fixture)
  demo.clear()
  assert.equal(new Picks(root).items()[0].key,'p101')
  live.clear()
  assert.equal(new Picks(root).items().length,0)
})

test('date lookup uses the selected space, verifies range and rejects servers ignoring dates',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-date-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const lib=new Library({filesDir:root,cacheDir:root},'https://example.test:5001')
  respond=()=>({statusCode:200,toJSON:()=>get({sid:'example'})})
  await lib.api.login('test','test','')
  const target=row(99)
  const range=[{start_time:target.time-10,end_time:target.time+10}]
  respond=()=>({statusCode:200,toJSON:()=>get({list:[target]})})
  assert.equal((await lib.dates(true,range)).frames[0].key(),'s99')
  const params=new URLSearchParams(sent.at(-1).content)
  assert.equal(params.get('api'),'SYNO.FotoTeam.Browse.Item')
  assert.deepEqual(JSON.parse(params.get('time')),range)
  target.time+=60
  await assert.rejects(()=>lib.dates(false,range),/指定日期/)
  lib.close()
})

test('video highlights survive reopen only in the original account and are not stored in demo',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-marks-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const ctx={filesDir:root,cacheDir:root}
  const f=frameFrom(row(2,'video'),false)
  const lib=new Library(ctx,'https://example.test')
  lib.setOwner('A')
  lib.mark(f,5,false)
  lib.mark(f,0,false)
  assert.deepEqual(lib.mark(f,5,false),[0,5])
  const next=new Library(ctx,'https://example.test')
  next.setOwner('A')
  assert.deepEqual(next.moments(f),[0,5])
  assert.deepEqual(next.mark(f,5,true),[0])
  const demo=new Library(ctx)
  demo.setOwner('demo')
  demo.mark(f,3,false)
  next.setOwner('A')
  assert.deepEqual(next.moments(f),[0])
  next.setOwner('B')
  assert.deepEqual(next.moments(f),[])
  assert.equal(fs.existsSync(path.join(root,'highlights.json')),false)
})

test('received album loads its preview, photo and movie through scoped requests on the connected NAS', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-shared-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const app=new Library({cacheDir:root,filesDir:root},'example.test:5001','10.0.0.2')
  const ok=data=>({statusCode:200,toJSON:()=>({success:true,data})})
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  await app.api.login('a','b','')
  respond=()=>ok({list:[{id:42,passphrase:'scoped42',item_count:2}]})
  const album=(await app.albums(true,0)).albums[0]
  respond=()=>ok({list:[{id:1,filename:'1.jpg'},{id:2,type:'video',filename:'2.mp4'}]})
  const [photo,video]=(await app.albumItems(album.id,0,album.received)).frames
  respond=req=>{
    assert.equal(req.headers['X-SYNO-SHARING'],undefined)
    assert.equal(req.headers.Cookie,'id=test-session')
    assert.equal(req.method,'POST')
    assert.equal(new URLSearchParams(req.content).get('passphrase'),'"scoped42"')
    assert.doesNotMatch(req.url.href,/scoped42/)
    return {statusCode:200,body:buffer(image('scene1.jpg'))}
  }
  await app.data(photo,'sm')
  assert.equal(new URLSearchParams(sent.at(-1).content).get('api'),'SYNO.Foto.Thumbnail')
  await app.data(photo,'full')
  const full=sent.at(-1)
  assert.equal(full.method,'POST')
  assert.equal(new URLSearchParams(full.content).get('passphrase'),'"scoped42"')
  assert.equal(new URLSearchParams(full.content).get('album_id'),null)
  const player=new VideoSource(app.wire,app.api,app.api.video(video),app.api.sharedForm(video,'movie'))
  const raw=image('sun.mp4').subarray(0,256)
  respond=req=>({statusCode:206,headers:{'content-range':'bytes 0-255/5000'},body:buffer(raw)})
  const handle=player.open({respondHeader:()=>{},respondData:(_,pos,data)=>data.byteLength,finishLoading:()=>{}})
  player.read(handle,0,256)
  await wait(15)
  assert.equal(sent.at(-1).headers['X-SYNO-SHARING'],undefined)
  assert.equal(sent.at(-1).method,'POST')
  assert.equal(sent.at(-1).headers.Range,'bytes=0-255')
  assert.equal(new URLSearchParams(sent.at(-1).content).get('passphrase'),'"scoped42"')
  assert.equal(sent.at(-1).url.search,'')
  assert.doesNotMatch(sent.at(-1).url.href,/scoped42/)
  player.close(handle)
  respond=()=>ok({})
  app.close()
})

const {SmartAlbums, SmartView, SmartGroup} = await import('../entry/src/main/ets/core/Smart.ts')

async function smartMock(...replies) {
  const seen = []
  const wire = {
    async post(url,headers,body) {
      const params = Object.fromEntries(new URLSearchParams(body))
      if (params.method === 'login') return granted()
      assert.equal(headers.Cookie,'id=test-session')
      assert.equal(headers['X-SYNO-TOKEN'],'test-nonce')
      assert.doesNotMatch(url,/test-session|test-nonce/)
      seen.push(params)
      assert.ok(replies.length, 'unexpected additional request')
      return replies.shift()
    }
  }
  const api = new Photos('example.com:5001',wire)
  await api.login('account','pass','')
  return { smart:new SmartAlbums(api,wire), seen }
}

test('recent additions preserve import order, including older captures, across page boundaries',async()=>{
  const today = new Date(2026,11,25,12).getTime()
  const old = {...row(2),time:Date.UTC(1990,4,2)/1000,indexed_time:today}
  const fresh = {...row(23,'live'),indexed_time:(today-86400000)/1000}
  const {smart,seen} = await smartMock(get({list:[old,fresh]}),get({list:[fresh,row(99,'video')]}))
  const recent = new SmartView('recent')
  const a = await smart.items(recent,0)
  const b = await smart.items(recent,a.count)
  assert.equal(seen[0].api,'SYNO.Foto.Browse.RecentlyAdded')
  assert.equal(seen[0].version,'6')
  assert.equal(seen[1].offset,'2')
  assert.equal(seen[0].sort_direction,'"desc"')
  const frames = merge(a.frames,b.frames,true)
  assert.deepEqual(frames.map(f=>f.id),[2,23,99])
  assert.deepEqual(frames.map(f=>f.kind),['photo','live','video'])
  assert.equal(day(frames[0].stamp),'1990年5月2日')
  assert.deepEqual(strips(frames,3,true).map(s=>s.label),['2026年12月25日添加','2026年12月24日添加','最近添加'])
  assert.equal(strips(frames,3)[0].label,'1990年5月2日')
  assert.deepEqual(merge([],frames).map(f=>f.id),[99,23,2])
  assert.equal(recent.back().kind,'')
})

test('recent additions can retry an older version without leaving the selected space',async()=>{
  const {smart,seen} = await smartMock(fail(104),get({list:[row(4)]}))
  const result = await smart.items(new SmartView('recent',true),72)
  assert.equal(result.frames[0].key(),'s4')
  assert.deepEqual(seen.map(q=>[q.api,q.version,q.offset]),[
    ['SYNO.FotoTeam.Browse.RecentlyAdded','6','72'],['SYNO.FotoTeam.Browse.RecentlyAdded','1','72']])
})

test('people ignore hidden and malformed groups, keep paging by raw count, and use unit covers',async()=>{
  const rows = Array.from({length:PAGE_SIZE},()=>({id:48,show:false,name:'hidden'}))
  rows[0]={id:0}
  rows[1]=null
  rows[2]={id:45,item_count:8,name:' 小夏 ',additional:{thumbnail:{unit_id:114,cache_key:'t'}}}
  rows[3]={id:46,name:' ',item_count:-3}
  const {smart,seen} = await smartMock(get({list:rows}),get({list:[]}))
  const view = new SmartView('people',true)
  const first = await smart.groups(view,0)
  assert.equal(first.count,PAGE_SIZE)
  assert.equal(first.more,true)
  assert.equal(seen[0].show_hidden,'false')
  assert.equal(seen[0].show_more,'false')
  assert.deepEqual(first.groups.map(g=>g.name),['小夏','未命名人物 46'])
  assert.equal(first.groups[0].cover.key(),'s114')
  assert.equal(first.groups[0].count,8)
  assert.equal(first.groups[1].count,-1)
  assert.equal(first.groups[1].cover,undefined)
  const last = await smart.groups(view,first.count)
  assert.equal(last.more,false)
  assert.equal(seen[1].offset,String(PAGE_SIZE))
})

test('group details only request the selected person, place or tag, with the original space and back path',async()=>{
  for (const team of [false,true]) {
    const prefix = team ? 'SYNO.FotoTeam.Browse.' : 'SYNO.Foto.Browse.'
    for (const [kind,api,field] of [['people','Person','person_id'],['places','Geocoding','geocoding_id'],['tags','GeneralTag','general_tag']]) {
      const place = {country:'中国',first_level:'山东',second_level:'青岛'}
      const data = {id:15,item_count:2,...(kind==='places'?place:{name:'演示'})}
      const {smart,seen} = await smartMock(get({list:[data]}),get({list:[row(12),row(18)]}))
      const view = new SmartView(kind,team)
      const group = (await smart.groups(view,0)).groups[0]
      assert.equal(seen[0].api,prefix+api)
      assert.equal(group.name,kind==='places'?'青岛':'演示')
      if(kind==='places') assert.equal(group.region,'中国 · 山东')
      const detail = new SmartView(kind,team,group)
      assert.equal(detail.items(),true)
      assert.equal(detail.title(),group.name)
      assert.ok(detail.subtitle().includes(team?'共享空间':'个人空间'))
      assert.deepEqual(detail.back(),view)
      assert.deepEqual(detail.back().back(),new SmartView())
      const items = await smart.items(detail,72)
      assert.equal(items.frames[0].team,team)
      assert.equal(seen[1].api,prefix+'Item')
      assert.equal(seen[1].offset,'72')
      assert.equal(seen[1].method,kind==='tags'?'list_with_filter':'list')
      assert.equal(seen[1][field],kind==='tags'?'[15]':'15')
      if(kind==='tags') assert.equal(seen[1][field+'_policy'],'"or"')
    }
  }
})

test('smart failures and expired sessions never fall back to the general timeline or the other space',async()=>{
  const {smart,seen} = await smartMock(fail(105),fail(119),fail(104),get({}))
  const view = new SmartView('tags',true)
  await assert.rejects(()=>smart.groups(view,-1),/刷新/)
  await assert.rejects(()=>smart.items(view,0),/分组/)
  await assert.rejects(()=>smart.items(new SmartView('places',true,new SmartGroup()),0),/分组/)
  assert.equal(seen.length,0)
  await assert.rejects(()=>smart.groups(view,0),/权限/)
  await assert.rejects(()=>smart.groups(view,0),/失效/)
  await assert.rejects(()=>smart.items(new SmartView('tags',true,{id:1}),0),/不支持/)
  await assert.rejects(()=>smart.groups(view,0),/无法识别/)
  assert.equal(seen.length,4)
  assert.ok(seen.every(q=>q.api.startsWith('SYNO.FotoTeam.')))
  assert.equal(seen[2].general_tag,'[1]')
})

test('offline smart albums have navigable groups and recent additions from the bundled samples only',async()=>{
  const smart = new SmartAlbums()
  const recent = (await smart.items(new SmartView('recent'),0)).frames
  const keys = new Set(recent.map(f=>f.key()))
  assert.equal(keys.size,6)
  assert.ok(recent.every(f=>f.addedAt>0))
  for (const kind of ['people','places','tags']) {
    const groups = await smart.groups(new SmartView(kind),0)
    assert.ok(groups.count>0)
    for(const group of groups.groups) {
      const page = await smart.items(new SmartView(kind,false,group),0)
      assert.equal(page.count,group.count)
      assert.ok(page.count>0 && page.frames.every(f=>keys.has(f.key())))
    }
  }
})

test('person cover is a face, with a separate photo cache and the original group filter', async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'person-cover-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const app = new Library({cacheDir:root,filesDir:root},'example.test:5001')
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  await app.api.login('a','b','')
  const person={id:115,cover:21,additional:{thumbnail:{cache_key:'same'}}}
  respond=()=>({statusCode:200,toJSON:()=>get({list:[person]})})
  const group = (await app.smart.groups(new SmartView('people'),0)).groups[0]
  const cover = group.cover
  assert.equal(cover.portrait,true)
  assert.equal(cover.id,21)
  assert.equal(cover.team,false)
  const other = frameFrom({id:21,additional:{thumbnail:{unit_id:21,cache_key:'same'}}},false)
  assert.notEqual(cover.key(),other.key())
  const requests=[]
  respond=req=>{
    const q=req.url.searchParams
    requests.push([q.get('api'),q.get('id'),q.get('type'),q.get('cache_key'),q.get('size')])
    assert.equal(req.headers.Cookie,'id=test-session')
    assert.doesNotMatch(req.url.href,/test-session|test-nonce/)
    return {statusCode:200,body:buffer(image('scene1.jpg'))}
  }
  const portrait=await app.picture(cover,'sm')
  assert.equal(app.peekPicture(cover),portrait)
  assert.equal(app.peekPicture(other),'')
  const photo=await app.picture(other,'sm')
  assert.notEqual(photo,portrait)
  assert.equal(await app.picture(cover,'sm'),portrait)
  assert.deepEqual(requests,[['SYNO.Foto.Thumbnail','21','face','same','sm'],
    ['SYNO.Foto.Thumbnail','21','unit','same','sm']])
  respond=req=>{
    assert.equal(new URLSearchParams(req.content).get('person_id'),'115')
    return {statusCode:200,toJSON:()=>get({list:[]})}
  }
  await app.smart.items(new SmartView('people',false,group),0)
  respond=()=>({statusCode:200,toJSON:()=>get({})})
  app.close()
})

test('people tile uses up to four visible portraits from the right space, never unrelated photos',async()=>{
  const list = [{id:1,cover:35,show:false},{id:2,cover:33},{id:3,cover:33},{id:4,cover:0}]
  const {smart,seen} = await smartMock(get({list}),get({list:[{id:5,cover:3,additional:{thumbnail:{unit_id:12,cache_key:'cache'}}}]}))
  const portraits = await smart.covers(new SmartView('people',true))
  assert.deepEqual(portraits.map(f=>f.key()),['sf33'])
  assert.equal(seen[0].api,'SYNO.FotoTeam.Browse.Person')
  assert.equal(seen[0].show_hidden,'false')
  assert.equal(seen[0].limit,'4')
  const group = (await smart.groups(new SmartView('people',true),0)).groups[0]
  const api = new Photos('example.test',{post:async()=>get({})})
  const q = new URL(api.thumbnail(group.cover,'sm')).searchParams
  assert.equal(q.get('api'),'SYNO.FotoTeam.Thumbnail')
  assert.equal(q.get('type'),'face')
  assert.equal(q.get('id'),'3')
  assert.equal(seen.length,2)
})

test('recent tile requests only thumbnails and observes the four image limit even on an oversized response',async()=>{
  const list=[7,3,5,8,6,1].map(n=>row(n))
  const {smart,seen}=await smartMock(get({list}))
  const covers=await smart.covers(new SmartView('recent'))
  assert.deepEqual(covers.map(f=>f.id),[7,3,5,8])
  assert.equal(seen[0].api,'SYNO.Foto.Browse.RecentlyAdded')
  assert.equal(seen[0].limit,'4')
  assert.equal(seen[0].additional,'["thumbnail"]')
})

test('place and tag tiles use existing thumbnails or one scoped item, stop after space change, and stay empty when empty',async()=>{
  for(const kind of ['places','tags']) {
    const view=new SmartView(kind,true)
    const groupList=get({list:[{id:11,cover:80,additional:{thumbnail:{unit_id:123,cache_key:'k'}}},
      {id:12,item_count:5},{id:13,item_count:0},{id:14,item_count:1}]})
    const {smart,seen}=await smartMock(groupList,get({list:[row(8)]}),fail(105),groupList,get({list:[]}))
    const covers=await smart.covers(view)
    assert.deepEqual(covers.map(f=>f.key()),['s123','s8'])
    assert.equal(covers[0].portrait,false)
    assert.equal(seen[0].limit,'4')
    assert.equal(seen[1].api,'SYNO.FotoTeam.Browse.Item')
    assert.equal(seen[1].limit,'1')
    assert.equal(seen[1].additional,'["thumbnail"]')
    assert.equal(kind==='places'?seen[1].geocoding_id:seen[1].general_tag,kind==='places'?'12':'[12]')
    assert.equal(seen.length,3)
    assert.deepEqual(await smart.covers(view,()=>false),[])
    assert.equal(seen.length,4)
    assert.deepEqual(await smart.covers(view),[])
    assert.equal(seen.length,5)
  }
})

test('demo tiles use four distinct bundled pictures each and demo portraits only for people',async()=>{
  const smart = new SmartAlbums()
  for(const kind of ['recent','people','places','tags']) {
    const tile=await smart.covers(new SmartView(kind))
    assert.equal(new Set(tile.map(f=>f.key())).size,4)
    assert.ok(tile.every(f=>f.sample && f.portrait===(kind==='people')))
  }
})

test('a person uses the direct collection on every page, including a version retry with the identical scope',async()=>{
  const page = get({list:Array.from({length:PAGE_SIZE},(_,i)=>row(i+1))})
  const {smart,seen} = await smartMock(fail(104),page,get({list:[]}))
  const view = new SmartView('people',true,{id:17,count:PAGE_SIZE,cover:{id:42}})
  const first = await smart.items(view,0)
  assert.equal(first.more,true)
  assert.equal(first.frames.length,PAGE_SIZE)
  assert.equal(first.frames[0].team,true)
  const last = await smart.items(view,first.count)
  assert.equal(last.more,false)
  assert.deepEqual(seen.map(q=>[q.version,q.offset]),[['7','0'],['2','0'],['7',String(PAGE_SIZE)]])
  for(const q of seen) {
    assert.equal(q.api,'SYNO.FotoTeam.Browse.Item')
    assert.equal(q.method,'list')
    assert.equal(q.person_id,'17')
    assert.equal(q.person,undefined)
    assert.equal(q.person_policy,undefined)
  }
})

test('an unexpectedly empty first page for a known person is retryable and never widens the request',async()=>{
  const {smart,seen} = await smartMock(get({list:[]}),get({list:[row(77)]}),fail(105),get({list:[]}))
  const person = new SmartView('people',false,{id:51,count:2})
  await assert.rejects(()=>smart.items(person,0),/重新载入/)
  assert.equal((await smart.items(person,0)).frames[0].id,77)
  await assert.rejects(()=>smart.items(person,0),/权限/)
  const empty=await smart.items(new SmartView('people',false,{id:52,count:0}),0)
  assert.equal(empty.count,0)
  assert.deepEqual(seen.map(q=>q.person_id),['51','51','51','52'])
  assert.ok(seen.every(q=>q.api==='SYNO.Foto.Browse.Item' && q.method==='list'))
})

const {Gallery, PhotoView, PhotoFolder} = await import('../entry/src/main/ets/core/Gallery.ts')
const {byDate} = await import('../entry/src/main/ets/core/Dates.ets')

async function galleryMock(...replies) {
  const seen = []
  const wire = {async post(url,headers,body) {
    const args = Object.fromEntries(new URLSearchParams(body))
    if (args.method === 'login') return granted()
    assert.equal(headers.Cookie,'id=test-session')
    assert.equal(headers['X-SYNO-TOKEN'],'test-nonce')
    assert.ok(replies.length,'Unexpected request')
    seen.push(args)
    return replies.shift()
  }}
  const api = new Photos('example.test:5001',wire)
  await api.login('a','b','')
  return {gallery:new Gallery(api,wire),api,wire,seen}
}

test('timeline sections aggregate every populated month in descending order across years and pages',async()=>{
  const section=[{list:[
    {year:2021,month:4,day:1,item_count:160},
    {year:2025,month:5,day:2,item_count:9}
  ]},{list:[
    {year:2025,month:5,day:3,item_count:2},{year:2025,month:12,day:20,item_count:15},
    {year:2024,month:13,day:3,item_count:1},{year:2024,month:3,day:3,item_count:0}
  ]}]
  const {gallery,seen}=await galleryMock(get({section}),get({section:[]}),fail(119))
  const years=await gallery.years(true)
  assert.deepEqual(years.map(y=>[y.year,y.count]),[[2025,26],[2021,160]])
  assert.deepEqual(years[0].months.map(m=>[m.month,m.count]),[[12,15],[5,11]])
  assert.equal(years[0].months[0].end_time,Date.UTC(2026,0,1)/1000-1)
  assert.equal(seen[0].api,'SYNO.FotoTeam.Browse.Timeline')
  assert.equal(seen[0].method,'get')
  assert.deepEqual(await gallery.years(false),[])
  assert.equal(seen[1].api,'SYNO.Foto.Browse.Timeline')
  await assert.rejects(()=>gallery.years(false),/失效/)
})

test('year selects a represented month and month selects a day, keeping leap days, date boundaries and the back path',()=>{
  const stamp = Date.UTC(2024,1,11,23,59)/1000
  const years = new PhotoView('year')
  const months = years.zoom(stamp)
  const days = months.zoom(stamp)
  assert.equal(new PhotoView().mode,'day')
  assert.equal(months.mode,'month')
  assert.equal(days.mode,'day')
  assert.equal(months.ranges()[0].end_time,Date.UTC(2024,2,1)/1000-1)
  assert.equal(days.ranges()[0].end_time,Date.UTC(2024,1,12)/1000-1)
  assert.equal(years.zoom(Date.UTC(2025,11,31)/1000).ranges()[0].end_time,Date.UTC(2026,0,1)/1000-1)
  assert.equal(days.parent,months)
  assert.equal(months.parent,years)
  assert.deepEqual(new PhotoView('month').ranges(),[])
  const frames=[30,29,28,26,25,24].map((d,i)=>frameFrom({...row(i+1),time:Date.UTC(2024,1,d)/1000},false))
  const lines=strips(frames,4,false,true)
  assert.deepEqual(lines.map(l=>[l.label,l.first,l.cells.length]),[['2024年3月',0,1],['2024年2月',1,4],['',5,1]])
  assert.equal(strips(frames,3)[1].label,'2024年2月29日')
})

test('year previews request only a bounded set of thumbnails and reject an ignored time filter',async()=>{
  const {api,wire,seen}=await galleryMock(get({list:[row(1)]}),get({list:[{...row(2),time:42}]}))
  const month=[{start_time:Date.UTC(2024,11,1)/1000,end_time:Date.UTC(2025,0,1)/1000-1}]
  const sample=await byDate(api,wire,'https://example.test:5001',true,month,0,4)
  assert.equal(sample.frames[0].key(),'s1')
  assert.equal(seen[0].limit,'4')
  assert.equal(seen[0].additional,'["thumbnail"]')
  assert.deepEqual(JSON.parse(seen[0].time),month)
  await assert.rejects(()=>byDate(api,wire,'https://example.test:5001',true,month,0,4),/指定日期/)
})

test('folder mode resolves the real root, presents immediate children and keeps media in their folder',async()=>{
  for (const team of [false,true]) {
    const prefix=team?'SYNO.FotoTeam.Browse.':'SYNO.Foto.Browse.'
    const thumbnail=[1,2,3,4,5].map(n=>({unit_id:n,cache_key:String(n)}))
    const list=[{id:98,name:'/Photos/Trip/',parent:3,additional:{thumbnail}},
      {id:11,parent:98,name:'/Photos/Trip/Day 1'},{id:3,parent:3},{id:0,parent:3}]
    const {gallery,seen}=await galleryMock(get({folder:{id:3}}),get({list}),get({list:[row(21)]}),
      get({list:[list[1]]}),get({list:[row(20)]}))
    const root=await gallery.folders(team,0,0)
    assert.equal(root.id,3)
    assert.equal(root.count,4)
    assert.deepEqual(root.folders.map(f=>[f.id,f.name]),[[98,'Trip']])
    assert.equal(root.folders[0].covers.length,4)
    assert.equal(root.folders[0].covers[0].team,team)
    assert.equal((await gallery.files(team,root.id,0)).frames[0].id,21)
    const nested=await gallery.folders(team,98,0)
    assert.equal(nested.folders[0].name,'Day 1')
    await assert.rejects(()=>gallery.files(team,98,0),/未按指定文件夹/)
    assert.deepEqual(seen.map(q=>[q.api,q.method,q.id??q.folder_id]),[
      [prefix+'Folder','get','0'],[prefix+'Folder','list','3'],[prefix+'Item','list','3'],
      [prefix+'Folder','list','98'],[prefix+'Item','list','98']])
  }
})

test('directory and media offsets are independent, and retries never expand folder or space',async()=>{
  const list=Array.from({length:PAGE_SIZE},(_,i)=>({id:100+i,name:'d'+i,parent:3}))
  const {gallery,seen}=await galleryMock(get({list}),get({list:[]}),fail(104),get({list:[row(9)]}),fail(105),get({folder:{id:0}}))
  const a=await gallery.folders(true,3,0)
  assert.equal(a.more,true)
  const b=await gallery.folders(true,3,a.count)
  assert.equal(b.more,false)
  assert.equal(seen[1].offset,String(PAGE_SIZE))
  await gallery.files(true,3,0)
  assert.deepEqual(seen.slice(2).map(q=>[q.version,q.folder_id,q.offset]),[['7','3','0'],['2','3','0']])
  await assert.rejects(()=>gallery.folders(true,3,0),/权限/)
  await assert.rejects(()=>gallery.folders(true,0,0),/根文件夹/)
  await assert.rejects(()=>gallery.files(true,0,0),/不可用/)
  await assert.rejects(()=>gallery.folders(true,-1,0),/上一级/)
  assert.equal(seen.length,6)
  assert.ok(seen.every(q=>q.api.startsWith('SYNO.FotoTeam.')))
})

test('offline folders can contain both subfolders and photos, and navigating up restores the parent',async()=>{
  const gallery=new Gallery(undefined,undefined,sampleFrames(new Date()))
  const root=new PhotoView('folder')
  const a=await gallery.folders(false,0,0)
  const parent=root.enter(a.folders[0])
  const b=await gallery.folders(false,parent.folder.id,0)
  assert.ok((await gallery.files(false,b.id,0)).frames.length)
  const child=parent.enter(b.folders[0])
  assert.ok((await gallery.files(false,child.folder.id,0)).frames.length)
  assert.equal(child.parent.parent,root)
  assert.deepEqual(child.ranges(),[])
})

const {SearchQuery, keywordPage, searchNames, searchMedia} = await import('../entry/src/main/ets/core/Search.ets')
const {BrowseCache, restoredPreviews} = await import('../entry/src/main/ets/core/BrowseCache.ts')
const {yearSlots} = await import('../entry/src/main/ets/core/Gallery.ts')

test('NAS keyword search uses the active space and raw pagination, not substring filtering of tag hits', async()=>{
  const list=Array.from({length:PAGE_SIZE},(_,i)=>row(i+1,i?'photo':'video'))
  list[2].id=0
  const {api,wire,seen}=await galleryMock(get({list}),get({list:[]}))
  const query=new SearchQuery(' 海 边  2024年12月 ', 'video')
  const page=await searchMedia({api,wire},true,{},new SmartView(),-1,query,0)
  assert.equal(query.keyword,'海 边')
  assert.deepEqual(page.frames.map(f=>f.key()),['s1'])
  assert.equal(page.more,true)
  assert.equal(page.count,PAGE_SIZE)
  assert.equal(seen[0].method,'list_item')
  assert.equal(seen[0].api,'SYNO.FotoTeam.Search.Search')
  assert.equal(seen[0].keyword,JSON.stringify(query.keyword))
  assert.equal(seen[0].sort_by,'"takentime"')
  assert.equal(seen[0].version,'7')
  assert.equal(seen[0].limit,String(PAGE_SIZE))
  assert.equal(seen[0].item_type,undefined)
  assert.equal((await keywordPage(api,wire,false,'A&B "quoted"',page.count)).count,0)
  assert.equal(seen[1].api,'SYNO.Foto.Search.Search')
  assert.equal(seen[1].offset,String(PAGE_SIZE))
  assert.equal(JSON.parse(seen[1].keyword),'A&B "quoted"')
})

test('search retries only incompatible versions, fails closed on denied access or malformed responses',async()=>{
  const {api,wire,seen}=await galleryMock(fail(104),get({list:book}),fail(119),fail(105),get({}),fail(102))
  const read=()=>keywordPage(api,wire,false,'x',0)
  assert.equal((await read()).frames.length,3)
  assert.equal(seen[1].version,'1')
  assert.equal(seen[0].keyword,seen[1].keyword)
  await assert.rejects(read,/失效/)
  await assert.rejects(read,/权限/)
  await assert.rejects(read,/无法识别/)
  await assert.rejects(read,/不支持/)
  await assert.rejects(()=>keywordPage(api,wire,true,' ',0),/关键词/)
  assert.equal(seen.length,6)
})

test('folder, received album and smart group searches never widen to the whole space or mutate a cached page',async()=>{
  const page={count:72,more:true,frames:book.map(r=>frameFrom(r,false))}
  const calls=[]
  const lib={
    api:{}, wire:{},
    async albumItems(id,offset,received){ calls.push(['album',id,offset,received]);return page },
    smart:{async items(view,offset){calls.push([view.kind,view.group.id,offset]);return page}},
    gallery:{
      async folders(team,id,offset){calls.push(['root',team,id,offset]);return {id:22}},
      async files(team,id,offset){calls.push(['files',team,id,offset]);return page}
    },
    async dates(team,range,offset){calls.push(['dates',team,range[0].start_time,offset]);return page}
  }
  const search=(album,group,folder,text,kind)=>searchMedia(lib,false,album,group,folder,new SearchQuery(text,kind),72)
  const empty=new SmartView()
  const album=await search({id:8,received:true},empty,-1,'2024-12 IMG 09','live')
  assert.deepEqual(album.frames.map(f=>f.id),[22])
  const sparse=await search({},new SmartView('tags',false,{id:7}),-1,'xyz','')
  assert.equal(sparse.frames.length,0)
  assert.equal(sparse.count,72)
  assert.equal(sparse.more,true)
  assert.equal((await search({},empty,0,'img 2025','')).frames.length,0)
  assert.equal((await search({},empty,4,'IMG 2024-12-25','video')).frames.length,1)
  assert.equal((await search({},empty,-1,'2024年12月','photo')).frames.length,1)
  assert.equal(page.frames.length,3)
  assert.deepEqual(calls,[['album',8,72,true],['tags',7,72],['root',false,0,0],['files',false,22,72],
    ['files',false,4,72],['dates',false,Date.UTC(2024,11,1)/1000,72]])
})

test('matching album and group names keeps the receiving album flag and smart view space',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-search-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const lib=new Library({cacheDir:root,filesDir:root})
  const shared=await searchNames(lib,'received',false,'海',0)
  assert.equal(shared.hits.length,1)
  assert.equal(shared.hits[0].album.received,true)
  assert.equal((await searchNames(lib,'mine',false,'海',0)).hits.length,0)
  for(const scope of ['people','places','tags']){
    const all=await searchNames(lib,scope,true,'',0)
    assert.ok(all.hits.length)
    const match=await searchNames(lib,scope,true,all.hits[0].title,0)
    assert.equal(match.hits[0].view.kind,scope)
    assert.equal(match.hits[0].view.team,true)
    assert.equal(match.hits[0].view.group.id,all.hits[0].view.group.id)
  }
  for(let i=0;i<10;i++)lib.rememberSearch('word'+i)
  lib.rememberSearch(' word5 ')
  lib.rememberSearch('   ')
  assert.equal(lib.searches.length,8)
  assert.equal(lib.searches[0],'word5')
  assert.equal(new Set(lib.searches).size,8)
  lib.close()
  assert.deepEqual(lib.searches,[])
})

test('year layout reserves its final number of slots before any monthly samples arrive',async()=>{
  const {gallery}=await galleryMock(get({section:[{list:[
    {year:2025,month:2,day:2,item_count:1},{year:2025,month:4,day:3,item_count:501},
    {year:2025,month:3,day:3,item_count:3},{year:2025,month:1,day:1,item_count:2}
  ]}]}))
  const year=(await gallery.years(false))[0]
  const slots=yearSlots(year)
  assert.deepEqual(slots.map(stamp=>new Date(stamp*1000).getUTCMonth()+1),[4,4,4,4,3,3,3,2,1,1])
  assert.equal(Math.ceil(slots.length/8),2)
  assert.equal(slots[8],year.months[3].start_time)
})

test('metadata cache coalesces reads, evicts by recency, expires after 90s and never caches failures',async()=>{
  let calls=0
  const read=async()=>++calls
  const memo=new BrowseCache(2)
  const a=memo.get('a',read,0)
  assert.equal(memo.get('a',read,1),a)
  assert.equal(await memo.get('b',read,2),2)
  assert.equal(await memo.get('a',read,3),1)
  assert.equal(await memo.get('c',read,4),3)
  assert.equal(await memo.get('b',read,5),4)
  assert.equal(await memo.get('b',read,89999),4)
  assert.equal(await memo.get('b',read,90005),5)
  await assert.rejects(memo.get('error',async()=>{throw Error('retry')},1),/retry/)
  assert.equal(await memo.get('error',read,2),6)
  memo.clear()
  assert.equal(await memo.get('b',read,90006),7)
})

test('cached timeline results are scoped by space and media type. Refresh also discards year and date reads',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-pages-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const app=new Library({cacheDir:root,filesDir:root},'https://example.test')
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  await app.api.login('a','b','')
  let count=0
  respond=()=>{count++;return {statusCode:200,toJSON:()=>get({list:book,section:[]})}}
  const range=[{start_time:book[0].time-1,end_time:book[0].time+1}]
  for(let i=0;i<2;i++){
    await app.page(false,false,0)
    await app.page(false,true,0)
    await app.page(true,true,0)
    await app.dates(false,range,0,4)
    await app.dates(false,range)
    await app.years(false)
  }
  assert.equal(count,6)
  app.invalidatePages()
  await app.page(true,true,0)
  await app.dates(false,range,0,4)
  await app.years(false)
  assert.equal(count,9)
  app.close()
})

test('the preview manifest rejects a different account, malformed keys, arbitrary paths and oversized files',()=>{
  const valid={file:'1756345678901-1328-3.img',key:'0:p42:42:stamp:sm',size:321}
  const items=[valid,{...valid,file:'../file.img'},{...valid,file:'1-1-2.img',key:'8:p99:10:s:sm'},
    {...valid,file:'1-1-4.img',key:'0:p9:9:s:full'},{...valid,file:'1-1-5.img',key:'0:p4:4:s:sm',size:121*1024*1024}]
  const text=JSON.stringify({owner:'A',items})
  assert.deepEqual(restoredPreviews(text,'A'),[valid])
  assert.deepEqual(restoredPreviews(text,'B'),[])
  assert.deepEqual(restoredPreviews('{','A'),[])
  assert.deepEqual(restoredPreviews(text,''),[])
})

test('reopening reuses only authenticated version-matched thumbnails. Logout and explicit clear invalidate them',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-browse-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const ctx={cacheDir:root,filesDir:root}
  const open=async()=>{
    const lib=new Library(ctx,'example.test')
    respond=()=>({statusCode:200,toJSON:()=>granted()})
    await lib.api.login('a','b','')
    return lib
  }
  const frame=frameFrom(row(17),false)
  const first=await open()
  first.setOwner('same')
  let downloads=0
  respond=()=>{downloads++;return {statusCode:200,body:buffer(image('scene1.jpg'))}}
  const path1=await first.obtain(frame,'sm')
  const unversioned=frameFrom(row(88),false)
  unversioned.cache=''
  const path2=await first.obtain(unversioned,'sm')
  const path3=await first.obtain(frame,'m')
  assert.equal(downloads,3)
  first.rememberSearch('private-text')
  first.close()
  const index=path.join(root,'thumbs-v1','index.json')
  const text=fs.readFileSync(index,'utf8')
  assert.doesNotMatch(text,/private-text|IMG_|test-session|test-nonce|https:/)
  assert.equal(JSON.parse(text).items.length,1)
  assert.equal(fs.existsSync(path2),false)
  assert.equal(fs.existsSync(path3),false)
  const second=await open()
  assert.equal(second.peekPicture(frame),'')
  second.setOwner('same')
  assert.equal(second.peekPicture(frame),pathToFileURL(path1).href)
  assert.equal(await second.obtain(frame,'sm'),path1)
  assert.equal(second.peekPicture(frameFrom(row(17),true)),'')
  assert.equal(second.peekPicture(frame,'m'),'')
  const changed=frameFrom(row(17),false)
  changed.cache='updated'
  assert.equal(second.peekPicture(changed),'')
  changed.cache=frame.cache
  changed.sharedAlbum=77
  assert.equal(second.peekPicture(changed),'')
  second.clearPreviews()
  assert.equal(second.peekPicture(frame),'')
  assert.equal(fs.existsSync(index),false)
  assert.equal(fs.existsSync(path1),false)
  respond=()=>({statusCode:200,body:buffer(image('scene1.jpg'))})
  const after=await second.obtain(frame,'sm')
  second.close(true)
  assert.equal(fs.existsSync(index),false)
  assert.equal(fs.existsSync(after),false)
})

test('switching accounts or eviction by the OS forces a cache miss and permits redownloading',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-account-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const app=new Library({cacheDir:root,filesDir:root},'example.test')
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  await app.api.login('a','b','')
  const frame=frameFrom(row(2),false)
  app.setOwner('A')
  respond=()=>({statusCode:200,body:buffer(image('scene1.jpg'))})
  fs.unlinkSync(await app.obtain(frame,'sm'))
  assert.equal(app.peekPicture(frame),'')
  const restored=await app.obtain(frame,'sm')
  assert.ok(fs.existsSync(restored))
  app.setOwner('B')
  assert.equal(app.peekPicture(frame),'')
  assert.equal(fs.existsSync(restored),false)
  app.close(true)
})

test('clearing previews cancels shared in-flight and queued thumbnails before they can refill the cache',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-clear-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const app=new Library({cacheDir:root,filesDir:root},'https://example.test')
  respond=()=>({statusCode:200,toJSON:()=>granted()})
  await app.api.login('a','b','')
  app.setOwner('A')
  let requests=0
  let release
  const waitForResponse=new Promise(resolve=>{release=resolve})
  respond=async()=>{requests++;await waitForResponse;return {statusCode:200,body:buffer(image('scene1.jpg'))}}
  const frames=Array.from({length:8},(_,i)=>frameFrom(row(i+1),false))
  const completed=Promise.allSettled([...frames,frames[0]].map(f=>app.picture(f)))
  app.clearPreviews()
  release()
  assert.ok((await completed).every(result=>result.status==='rejected'))
  await wait(10)
  assert.ok(requests<frames.length)
  assert.ok(frames.every(f=>app.peekPicture(f)===''))
  assert.equal(fs.readdirSync(path.join(root,'thumbs-v1')).length,0)
  app.close(true)
})

// Run the actual startup handlers with an in-memory vault, real Library/page cache
// and the transport stub above. No actions can reach a real server or a device.
async function startup(t, session, replies) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhencang-start-'))
  const index=fs.readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url),'utf8')
  const methods=['syncRemembered','restore','dropSaved','persistLogin','connect'].map(name=>{
    const start=index.search(new RegExp('^  (?:private )?(?:async )?'+name+'\\(', 'm'))
    assert.notEqual(start,-1,name)
    return index.slice(start,index.indexOf('\n  }',start)+4)
  })
  const code=stripTypeScriptTypes('export default function make(deps) {\n'+
    'const {Library, Picks, addressFor, selectAddress, LoginRejectedError, readLogin, writeLogin, forgetLogin}=deps\n'+
    'const albumCapable=()=>false, backupOwner=async()=>"", backupFor=async()=>({foreground(){}})\n'+
    'return new class {\n'+methods.join('\n')+'\n}\n}')
  const {default:make}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  const {addressFor,selectAddress}=await import('../entry/src/main/ets/core/Identity.ts')
  const {LoginRejectedError}=await import('../entry/src/main/ets/core/Library.ts')
  const credentials={password:'test', deviceId:'mock',session}
  const writes=[]
  const controller=make({Library,Picks,addressFor,selectAddress,LoginRejectedError,
    readLogin:async()=>credentials, forgetLogin:async()=>writes.push('clear'),
    writeLogin:async(host,user,pass,device,saved)=>{writes.push(saved);return true}})
  const address=addressFor('example.test:5001','','test')
  const start=sent.length
  respond=()=>{
    const reply=replies.shift()
    return {statusCode:typeof reply==='number'?reply:200,toJSON:()=>reply}
  }
  let page
  Object.assign(controller,address,{previous:address,session:0,restoring:true,connected:false,
    ctx:{cacheDir:root,filesDir:root},localOwners:()=>[],remember(){},incoming(){},prepareDesktop(){},
    reset(){page=this.library.page(false,false,0)}})
  t.after(()=>{
    clearInterval(controller.checkTimer)
    controller.library?.close()
    fs.rmSync(root,{recursive:true,force:true})
  })
  await controller.restore()
  await page
  const calls=()=>sent.slice(start).map(req=>new URLSearchParams(req.content).get('method'))
  return {controller,writes,calls}
}

test('cold launch uses one live first page, no login, and ordinary close retains the session',async t=>{
  const session={sid:'valid',token:'nonce'}
  const {controller,calls,writes}=await startup(t,session,[get({list:book})])
  assert.equal(controller.connected,true)
  assert.equal(controller.restoring,false)
  assert.deepEqual(writes,[])
  assert.equal((await controller.library.page(false,false,0)).count,book.length)
  assert.equal(sent.at(-1).headers.Cookie,'id=valid')
  controller.library.close()
  assert.equal(controller.library.api.currentSession(),undefined)
  assert.deepEqual(calls(),['list_with_filter'])
})

test('explicit logout ends a resumed session even when the first page has no photos',async t=>{
  const {controller,calls}=await startup(t,{sid:'valid',token:''},[get({list:[]}),get({})])
  controller.library.close(true)
  await wait(0)
  assert.deepEqual(calls(),['list_with_filter','logout'])
})

test('a legacy login or an explicitly expired session signs in once and stores the renewal',async t=>{
  for (const code of [0,106,107,119]) {
    const expired=code?{sid:'expired',token:''}:undefined
    const {controller,calls,writes}=await startup(t,expired,[...(code?[fail(code)]:[]),granted(),get({list:book})])
    assert.equal(controller.connected,true)
    assert.deepEqual(calls(),[...(code?['list_with_filter']:[]),'login','list_with_filter'])
    assert.equal(new URLSearchParams(sent.at(-2).content).get('device_id'),'mock')
    assert.deepEqual(writes,[{sid:'test-session',token:'test-nonce'}])
    controller.library.close()
  }
})

test('permissions, malformed responses and HTTP failures never trigger a password retry', async t=>{
  for (const reply of [fail(105),fail(803),get({}),401,403,503]) {
    const {controller,calls,writes}=await startup(t,{sid:'valid',token:''},[reply])
    assert.equal(controller.connected,false)
    assert.ok(controller.restoreIssue)
    assert.equal(controller.restoring,true)
    assert.deepEqual(calls(),['list_with_filter'])
    assert.deepEqual(writes,[])
  }
})

test('expired login requiring OTP shows the form, only wrong credentials drop the saved login',async t=>{
  for (const code of [403,400]) {
    const {controller,calls,writes}=await startup(t,{sid:'expired',token:''},[fail(119),fail(code)])
    assert.equal(controller.connected,false)
    assert.equal(controller.restoring,false)
    assert.equal(controller.restoreIssue,'')
    assert.match(controller.loginError,code===403?/验证码/:/密码/)
    assert.deepEqual(calls(),['list_with_filter','login'])
    assert.deepEqual(writes,code===403?[]:['clear'])
  }
})

// Exercise the same change handler as the title-bar Select. Selecting the
// active option must not start another load or discard a navigation stack.
async function spaceController(tab) {
  const page = await pageHandlers('pages/Index', ['selectedTeam', 'selectSpace'], { PhotoView, ALBUMS: 4 })
  return Object.assign(page, {
    connected: true,
    library: { demo: false },
    tab,
    team: false,
    albumTeam: false,
    received: true,
    catalog: [1],
    photoView: new PhotoView('year').zoom(1234),
    loads: 0,
    reset() {
      this.loads++
    }
  })
}

test('photo, video and memory space changes drop stale ranges once, keeping the selected mode', async () => {
  for (const tab of [0, 1, 2]) {
    const main = await spaceController(tab)
    const view = main.photoView
    for (const choice of [0, -1, 2]) main.selectSpace(choice)
    assert.equal(main.loads, 0)
    assert.equal(main.photoView, view)
    main.selectSpace(1)
    main.selectSpace(1)
    assert.equal(main.loads, 1)
    assert.equal(main.selectedTeam(), true)
    assert.equal(main.photoView.mode, 'month')
    assert.equal(main.photoView.parent, undefined)
    assert.deepEqual(main.photoView.ranges(), [])
    assert.deepEqual(main.catalog, [])
    main.selectSpace(0)
    assert.equal(main.selectedTeam(), false)
    assert.equal(main.loads, 2)
  }
})

test('smart album space stays independent of the timeline, received filter and album list', async () => {
  const main = await spaceController(4)
  const view = main.photoView
  main.selectSpace(1)
  assert.equal(main.selectedTeam(), true)
  assert.equal(main.team, false)
  assert.equal(main.received, true)
  assert.equal(main.photoView, view)
  assert.deepEqual(main.catalog, [1])
  assert.equal(main.loads, 0)
  main.received = false
  main.selectSpace(0)
  assert.equal(main.received, false)
  assert.equal(main.loads, 0)
})

test('no media space changes from backup, offline preview or after disconnection', async () => {
  for (const state of [{ tab: 3 }, { library: { demo: true } }, { connected: false }]) {
    const main = Object.assign(await spaceController(0), state)
    main.selectSpace(1)
    assert.equal(main.team, false)
    assert.equal(main.loads, 0)
  }
})

test('a LAN timeout never replays a destructive photo request via the public route', async () => {
  const wire = new Wire('example.test:5001', '10.0.0.2')
  const api = new Photos('example.test:5001', wire)
  api.useSession({ sid: 'demo', token: '' })
  const start = sent.length
  respond = (req) => {
    if (new URLSearchParams(req.content).get('method') === 'delete') {
      throw Object.assign(new Error('timeout'), { code: 1007900028 })
    }
    return { statusCode: 200, toJSON: () => get({ list: [row(9)] }) }
  }
  await assert.rejects(
    api.deleteNasPhoto(frameFrom(row(9), false), () => true),
    /未能确认/
  )
  assert.deepEqual(
    sent.slice(start).map((req) => new URLSearchParams(req.content).get('method')),
    ['get', 'delete']
  )
  wire.close()
})

test('forgetting a NAS item clears its previews, in-flight requests and picks but keeps same IDs in other spaces', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhencang-forget-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const app = new Library({ filesDir: root, cacheDir: root }, 'example.test')
  app.api.useSession({ sid: 'demo', token: '' })
  app.setOwner('A')
  const item = frameFrom(row(17), false)
  const other = frameFrom(row(17), true)
  const picks = new Picks(root)
  picks.enter('A')
  const fixture = { data: async () => buffer(image('scene2.jpg')) }
  await picks.toggle(item, fixture)
  await picks.toggle(other, fixture)
  const picked = picks.pathFor(picks.items().find((p) => p.key === 'p17'))
  respond = () => ({ statusCode: 200, toJSON: () => get({ list: [row(17)] }) })
  assert.equal((await app.page(false, false, 0)).count, 1)
  respond = () => ({ statusCode: 200, body: buffer(image('scene2.jpg')) })
  const small = await app.obtain(item, 'sm')
  const large = await app.obtain(item, 'xl')
  const keep = await app.obtain(other, 'sm')
  let finish
  const inFlight = new Promise((resolve) => {
    finish = resolve
  })
  respond = () => inFlight
  const pending = assert.rejects(app.obtain(item, 'full'))
  app.forgetPhoto(item)
  picks.forgetPhoto(item)
  finish({ statusCode: 200, body: buffer(image('scene2.jpg')) })
  await pending
  assert.equal(app.peekPicture(item), '')
  assert.equal(app.peekPicture(other), pathToFileURL(keep).href)
  assert.deepEqual(
    new Picks(root).items().map((x) => x.key),
    ['s17']
  )
  assert.ok(!fs.existsSync(picked) && fs.existsSync(keep))
  respond = () => ({ statusCode: 200, toJSON: () => get({ list: [] }) })
  assert.equal((await app.page(false, false, 0)).count, 0)
  for (let i = 0; i < 30 && (fs.existsSync(small) || fs.existsSync(large)); i++) await wait(5)
  assert.ok(!fs.existsSync(small) && !fs.existsSync(large))
  app.close(true)
})

// A deferred range lets the test control network ordering without sleeping.
const MiB = 1024 * 1024
function rangePlayer() {
  const requests = [],
    writes = [],
    finished = []
  const wire = {
    rangeWithCancel(url, headers, start, count, body) {
      let resolve, reject
      const promise = new Promise((yes, no) => {
        resolve = yes
        reject = no
      })
      const request = { start, count, body, canceled: false, resolve, reject }
      requests.push(request)
      return {
        promise,
        cancel() {
          request.canceled = true
        }
      }
    }
  }
  const loader = new VideoSource(wire, { headers: () => ({}) }, 'https://example.test/clip', 'scoped-form')
  const sink = {
    respondHeader() {},
    respondData(id, at, bytes) {
      writes.push([at, bytes.byteLength])
      return bytes.byteLength
    },
    finishLoading(id, code) {
      finished.push(code)
    }
  }
  const id = loader.open(sink)
  return {
    requests,
    writes,
    finished,
    sink,
    loader,
    read: (offset, count = -1) => loader.read(id, offset, count),
    async deliver(index, total = 5 * MiB, size) {
      const req = requests[index]
      req.resolve({
        data: new ArrayBuffer(size ?? Math.min(req.count, total - req.start)),
        total,
        mime: 'video/mp4'
      })
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
}

test('sequential video reads overlap one future range and never send it out of order', async () => {
  const p = rangePlayer()
  p.read(0)
  assert.equal(p.requests.length, 1)
  await p.deliver(0)
  assert.deepEqual(
    p.requests.map((x) => x.start),
    [0, MiB, 2 * MiB]
  )
  assert.ok(p.requests.every((x) => x.count <= MiB && x.body === 'scoped-form'))
  await p.deliver(2)
  assert.deepEqual(p.writes, [[0, MiB]])
  assert.equal(p.requests.length, 3)
  await p.deliver(1)
  assert.deepEqual(p.writes, [
    [0, MiB],
    [MiB, MiB],
    [2 * MiB, MiB]
  ])
  assert.equal(p.requests.length, 5)
  await p.deliver(3)
  await p.deliver(4)
  assert.deepEqual(p.finished, [0])
  assert.equal(p.requests.length, 5)
  p.loader.stop()
})

test('seeking reuses a pending range, cancels unrelated requests and blocks late arrivals', async () => {
  const p = rangePlayer()
  p.read(0)
  await p.deliver(0, 10 * MiB)
  p.read(2 * MiB + 500, 900)
  assert.equal(p.requests.length, 3)
  assert.ok(p.requests[1].canceled)
  assert.ok(!p.requests[2].canceled)
  await p.deliver(1, 10 * MiB)
  await p.deliver(2, 10 * MiB)
  assert.deepEqual(p.writes, [
    [0, MiB],
    [2 * MiB + 500, 900]
  ])
  p.read(6 * MiB)
  assert.deepEqual(
    p.requests.slice(-2).map((x) => x.start),
    [6 * MiB, 7 * MiB]
  )
  p.loader.stop()
  assert.ok(p.requests.slice(-2).every((x) => x.canceled))
  await p.deliver(3, 10 * MiB)
  await p.deliver(4, 10 * MiB)
  assert.equal(p.writes.length, 2)
  assert.deepEqual(p.finished, [])
})

test('full decoder buffers resume from the unsent byte without polling, missing bytes or duplicates', async () => {
  const p = rangePlayer()
  let attempt = 0
  p.sink.respondData = (_, offset, bytes) => {
    ++attempt
    if (attempt === 2) return -3
    const accepted = attempt === 1 ? 127 : bytes.byteLength
    p.writes.push([offset, accepted])
    return accepted
  }
  p.read(0)
  await p.deliver(0, 2 * MiB)
  assert.equal(attempt, 2)
  assert.ok(p.requests.length <= 2)
  p.read(127, 75)
  await wait(0)
  assert.deepEqual(p.writes, [
    [0, 127],
    [127, 75]
  ])
  p.read(202)
  await wait(0)
  await p.deliver(1, 2 * MiB)
  assert.deepEqual(p.writes, [
    [0, 127],
    [127, 75],
    [202, MiB - 202],
    [MiB, MiB]
  ])
  assert.deepEqual(p.finished, [0])
  assert.equal(p.requests.length, 2)
  p.loader.stop()
})

test('isolated probes stay small and contiguous finite reads reuse the next block', async () => {
  const p = rangePlayer()
  p.read(0, 256)
  assert.equal(p.requests[0].count, 256)
  await p.deliver(0)
  assert.equal(p.requests.length, 1)
  p.read(256, 16384)
  await p.deliver(1)
  p.read(16640, 1000)
  await wait(0)
  assert.equal(p.requests.length, 2)
  assert.deepEqual(p.writes, [
    [0, 256],
    [256, 16384],
    [16640, 1000]
  ])
  p.loader.stop()
})

test('a rejected speculative read is requested again only on demand and a stopped read is never pushed', async () => {
  const p = rangePlayer()
  p.read(0)
  await p.deliver(0, 3 * MiB)
  p.requests[2].reject(new Error('slow connection'))
  await wait(0)
  assert.deepEqual(p.finished, [])
  assert.equal(p.requests.length, 3)
  await p.deliver(1, 3 * MiB)
  assert.equal(p.requests.at(-1).start, 2 * MiB)
  p.sink.respondData = () => -2
  await p.deliver(3, 3 * MiB)
  assert.equal(p.requests.length, 4)
  assert.deepEqual(p.finished, [])
  p.loader.stop()
})

test('aligned finite reads start the following request before the current range arrives', async () => {
  const p = rangePlayer()
  p.read(0, MiB)
  await p.deliver(0, 4 * MiB)
  p.read(MiB, MiB)
  assert.deepEqual(
    p.requests.map((r) => r.start),
    [0, MiB, 2 * MiB]
  )
  await p.deliver(2, 4 * MiB)
  assert.deepEqual(p.writes, [[0, MiB]])
  await p.deliver(1, 4 * MiB)
  p.read(2 * MiB, MiB)
  await wait(0)
  assert.deepEqual(p.writes, [
    [0, MiB],
    [MiB, MiB],
    [2 * MiB, MiB]
  ])
  assert.equal(p.requests.length, 4)
  p.loader.stop()
})

test('shorter 206 responses do not skip data or repeatedly fetch the wrong following range', async () => {
  const p = rangePlayer()
  p.read(0)
  const size = MiB / 4
  for (let i = 0; i < 5; ++i) {
    assert.equal(p.requests[i].start, i * size)
    await p.deliver(i, 5 * size, size)
  }
  assert.deepEqual(
    p.writes,
    Array.from({ length: 5 }, (_, i) => [i * size, size])
  )
  assert.equal(p.requests.length, 5)
  assert.equal(p.requests[1].count, size)
  assert.deepEqual(p.finished, [0])
  p.loader.stop()
})

test('a synchronous failure to set up prefetch does not invalidate the current read', async () => {
  const p = rangePlayer()
  p.read(0)
  const headers = p.loader.api.headers
  p.loader.api.headers = () => {
    throw new Error('unavailable')
  }
  p.sink.respondData = (_, at, bytes) => {
    p.writes.push([at, bytes.byteLength])
    return -3
  }
  await p.deliver(0)
  assert.deepEqual(p.writes, [[0, MiB]])
  assert.deepEqual(p.finished, [])
  p.loader.api.headers = headers
  p.loader.stop()
})

test('a canceled request returning a late full MP4 cannot populate a later player cache', async () => {
  const wire = new Wire('example.test', '10.0.0.2')
  const url = 'https://example.test/webapi/entry.cgi?method=streaming'
  let resolve
  respond = () =>
    new Promise((done) => {
      resolve = done
    })
  const pending = wire.rangeWithCancel(url, {}, 0, 256)
  pending.cancel()
  wire.clearCompact()
  resolve({ statusCode: 200, body: buffer(image('sun.mp4')), headers: {} })
  await assert.rejects(pending.promise, /取消/)
  let requests = 0
  respond = () => {
    requests++
    return { statusCode: 200, body: buffer(image('tide.mp4')), headers: {} }
  }
  await wire.range(url, {}, 0, 256)
  assert.equal(requests, 1)
  wire.close()
})
