import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Photos, merge, strips, galleryColumns, PAGE_SIZE } from '../entry/src/main/ets/core/Library.ts'
import { browse } from '../entry/src/main/ets/core/Discovery.ts'
import { BackupConfig, BackupQueue, forOwner } from '../entry/src/main/ets/core/Queue.ts'

const sample = Array.from({length:1000}, (_,i) => ({
  id: 1000-i, filename: i%10 ? 'IMG_'+i+'.jpg' : 'DJI_'+i+'.MP4',
  time: 1780000000-Math.floor(i/3)*1200
}))

test('1,000 timeline items through Photos pagination, tie ordering, reload, search and grid regrouping',async()=>{
  const offsets=[]
  const api = new Photos('https://example.test:5001',{async post(url,headers,body){
    const p = Object.fromEntries(new URLSearchParams(body))
    if(p.method==='login') return {success:true,data:{sid:'fixture'}}
    assert.equal(p.method,'list_with_filter')
    const offset=Number(p.offset)
    offsets.push(offset)
    assert.equal(Number(p.limit),PAGE_SIZE)
    return {success:true,data:{list:sample.slice(offset,offset+PAGE_SIZE)}}
  }})
  await api.login('test','stub','')
  let frames=[], offset=0
  for(let i=0;i<=Math.ceil(sample.length/PAGE_SIZE);i++){
    const page=await api.list(false,false,offset)
    frames=merge(frames,page.frames)
    offset+=page.count
    if(!page.more)break
  }
  assert.deepEqual(offsets,Array.from({length:14},(_,i)=>i*72))
  frames=merge(frames,(await api.list(false,false,0)).frames)
  assert.deepEqual(frames.map(f=>f.id),sample.map(f=>f.id))
  assert.equal(browse(frames,'','dji').length,100)
  assert.equal(browse(frames,'','photo').length,900)
  assert.equal(browse(frames,'img_999.jpg','')[0].id,1)
  for(const width of [320,360,600,840,1280]){
    const cols=galleryColumns(width)
    const rows=strips(frames,cols)
    assert.deepEqual(rows.flatMap(r=>r.cells.map(f=>f.id)),sample.map(f=>f.id))
    assert.ok(rows.every(r=>r.cells.length+r.paddingSlots.length===cols && frames[r.first]===r.cells[0]))
  }
})

const refs=sample.map(({id,filename,time})=>({
  key:'k'+id,uri:'file://media/Photo/'+id,name:filename,stamp:time,
  isMoving:false,video:filename.endsWith('.MP4'),size:10000+id
}))
const root='/home/Photos/MobileBackup/zhencang/2026/05/'
function fixture(selected=refs.slice(0,3)){
  const h={selected,calls:[],remote:new Set(),cfg:new BackupConfig(),fail:'',writable:true}
  h.cfg.owner='a'
  const records=new Map()
  const port={
    history:{
      read(){return records.get(h.owner)??[]},
      append(r){
        if(h.recordFailure) throw new Error('no space')
        if(!records.has(h.owner)) records.set(h.owner,[])
        records.get(h.owner).push(structuredClone(r))
      }
    },
    pick:async()=>h.selected,
    wireless:()=>true, close(){}, release(){},
    store(cfg){
      if(!h.writable || h.calls.length>=h.failAfter)throw new Error('full')
      h.cfg=structuredClone(cfg)
    },
    prepare:async r=>[r.name,...(r.isMoving?['clip.mp4']:[])].map(name=>({
      name,hash:'h'+name,path:'/private/staging/'+name,size:1024
    })),
    async send(file,stamp,pair,progress,verified){
      h.calls.push(file.name)
      if(file.name===h.fail)throw new Error('offline')
      const exists=h.remote.has(file.name)
      h.remote.add(file.name)
      if(h.closeOnCommit===file.name)h.q.close()
      verified(root+file.name)
      return exists
    }
  }
  h.open=(owner='a')=>{
    h.q?.close()
    h.owner=owner
    h.q=new BackupQueue(port,forOwner(h.cfg,owner),v=>{h.v=v})
    h.q.check()
  }
  h.open()
  return h
}

test('1,000 hand-picked items in 20 batches, retain verified history across 20 restarts and only the latest retry list',async()=>{
  const h=fixture()
  for(let i=0;i<1000;i+=50){
    h.selected=refs.slice(i,i+50)
    await h.q.pick()
    assert.equal(h.v.phase,'ready')
    assert.equal(h.v.selectedBytes,h.selected.reduce((n,r)=>n+r.size,0))
    assert.equal(h.calls.length,i)
    await h.q.run()
    assert.equal(h.v.phase,'done')
    assert.equal(h.v.saved,50)
    assert.equal(h.v.remaining,0)
    assert.deepEqual(h.v.rows.map(r=>r.targets[0]),h.selected.map(r=>root+r.name))
    h.open()
    assert.equal(h.v.prior,true)
    assert.equal(h.v.rows.length,50)
    assert.deepEqual(h.v.rows.map(r=>r.key),h.selected.map(r=>r.key))
    assert.doesNotMatch(JSON.stringify(h.cfg),/file:|staging|private/)
  }
  assert.equal(h.remote.size,1000)
  assert.equal(h.calls.length,1000)
  assert.equal(h.v.historyCount,1000)
  h.selected=refs.slice(0,50)
  await h.q.pick()
  assert.equal(h.v.known,50)
  assert.equal(h.v.remaining,0)
  assert.equal(h.v.selectedBytes,0)
  await h.q.run()
  assert.equal(h.calls.length,1000)
  assert.equal(h.q.history('dji_').length,100)
  assert.doesNotMatch(JSON.stringify(h.q.history()),/file:|staging|private/)
})

test('restart after failure needs an exact re-selection and new confirmation, even after a mismatch',async()=>{
  const h=fixture()
  h.fail=refs[1].name
  await h.q.pick()
  await h.q.run()
  assert.equal(h.v.phase,'failed')
  assert.deepEqual(h.cfg.manual.map(r=>r.status),['saved','failed','pending'])
  h.open('b')
  assert.equal(h.v.rows.length,0)
  h.open()
  assert.equal(h.v.remaining,2)
  for(const changed of [{size:1},{name:'other.jpg'},{isMoving:true},{key:'rev'}]){
    h.selected=[{...refs[1],...changed},refs[2]]
    await h.q.pick(false,true)
    assert.equal(h.v.phase,'idle')
    assert.match(h.v.message,/不一致/)
    await h.q.run()
    assert.equal(h.calls.length,2)
  }
  h.selected=[refs[2],refs[1]]
  h.fail=''
  await h.q.pick(false,true)
  assert.equal(h.v.phase,'ready')
  assert.equal(h.calls.length,2)
  await h.q.run()
  assert.equal(h.v.remaining,0)
  assert.deepEqual(h.calls,[refs[0].name,refs[1].name,refs[2].name,refs[1].name])
})

test('retry just the failed item leaves the following item paused',async()=>{
  const h=fixture()
  h.fail=refs[1].name
  await h.q.pick()
  await h.q.run()
  h.fail=''
  await h.q.run(true)
  assert.equal(h.v.phase,'paused')
  assert.equal(h.v.remaining,1)
  assert.equal(h.remote.has(refs[2].name),false)
  await h.q.run()
  assert.equal(h.v.saved,3)
  assert.equal(h.v.phase,'done')
})

test('partial moving photo cannot complete until both targets have verified',async()=>{
  const h=fixture([{...refs[1],isMoving:true}])
  h.fail='clip.mp4'
  await h.q.pick(true)
  assert.equal(h.v.unknownSize,true)
  await h.q.run()
  assert.equal(h.v.saved,0)
  assert.equal(h.v.remaining,1)
  assert.deepEqual(h.cfg.manual[0].targets,[root+refs[1].name])
  h.open()
  h.fail=''
  await h.q.pick(false,true)
  await h.q.run()
  assert.equal(h.remote.size,2)
  assert.equal(h.v.saved,1)
  assert.deepEqual(h.cfg.manual[0].targets,[root+refs[1].name,root+'clip.mp4'])
})

test('if the app closes just after the NAS commits, reopening rechecks pending rows without re-writing',async()=>{
  const h=fixture()
  h.closeOnCommit=refs[1].name
  await h.q.pick()
  await h.q.run()
  assert.equal(h.remote.size,2)
  assert.deepEqual(h.cfg.manual.map(r=>r.status),['saved','pending','pending'])
  h.open()
  h.closeOnCommit=''
  h.selected=refs.slice(1,3)
  await h.q.pick(false,true)
  assert.equal(h.calls.length,2)
  await h.q.run()
  assert.equal(h.v.phase,'done')
  assert.deepEqual(h.v.rows.map(r=>r.status),['skipped','saved'])
  assert.equal(h.remote.size,3)
})

test('a full disk interrupts before the next file, including on repeated continue',async()=>{
  const h=fixture()
  h.failAfter=1
  await h.q.pick()
  await h.q.run()
  assert.equal(h.v.phase,'paused')
  assert.match(h.v.message,/未保存/)
  await h.q.run()
  assert.equal(h.calls.length,1)
  assert.equal(h.v.phase,'paused')
  h.failAfter=Infinity
  await h.q.run()
  assert.equal(h.v.phase,'done')
  assert.equal(h.calls.length,3)
  assert.equal(h.v.remaining,0)
})

test('unconfirmed batches and initial storage failure leave previous receipts and originals untouched',async()=>{
  const h=fixture()
  await h.q.pick()
  await h.q.run()
  const cfg=structuredClone(h.cfg)
  h.selected=refs.slice(3,5)
  await h.q.pick()
  h.q.cancel()
  assert.deepEqual(h.cfg,cfg)
  await h.q.pick()
  h.writable=false
  await h.q.run()
  assert.equal(h.v.phase,'ready')
  assert.match(h.v.message,/尚未上传/)
  assert.deepEqual(h.cfg,cfg)
  assert.equal(h.calls.length,3)
  h.writable=true
  await h.q.run()
  assert.equal(h.calls.length,5)
})

test('mixed reselection resumes from the first unfinished version and new edits are exported', async () => {
  const h=fixture()
  h.fail=refs[1].name
  await h.q.pick()
  await h.q.run()
  h.open()
  assert.equal(h.v.historyCount,1)
  assert.equal(h.v.remaining,2)
  h.selected=refs.slice(0,4)
  h.fail=''
  await h.q.pick()
  assert.equal(h.v.known,1)
  assert.equal(h.v.remaining,3)
  assert.equal(h.v.selectedBytes,refs.slice(1,4).reduce((sum,r)=>sum+r.size,0))
  await h.q.run()
  assert.deepEqual(h.calls,[refs[0].name,refs[1].name,...refs.slice(1,4).map(r=>r.name)])
  h.open()
  h.selected=[{...refs[0],key:'edited'},refs[1]]
  await h.q.pick()
  assert.equal(h.v.known,1)
  await h.q.run()
  assert.equal(h.v.historyCount,5)
  assert.equal(h.calls.at(-1),refs[0].name)
  h.open('other')
  assert.equal(h.v.historyCount,0)
  await h.q.pick()
  assert.equal(h.v.known,0)
})

test('only verified whole pairs survive migration; a forced check can repair a missing remote', async () => {
  const h=fixture([refs[1]])
  h.cfg.manual=[{key:refs[1].key,name:refs[1].name,bytes:refs[1].size,moving:false,status:'skipped',targets:[root+refs[1].name]},
    {key:'partial',name:'live.jpg',bytes:10,moving:true,status:'saved',targets:[root+'live.jpg']},
    {key:'failed',name:'lost.jpg',bytes:10,moving:false,status:'failed',targets:[root+'lost.jpg']}]
  h.open()
  assert.equal(h.v.historyCount,1)
  await h.q.pick()
  assert.equal(h.v.known,1)
  h.q.recheckSelection()
  assert.equal(h.v.known,0)
  assert.equal(h.v.remaining,1)
  assert.equal(h.calls.length,0)
  await h.q.run()
  assert.deepEqual(h.calls,[refs[1].name])
  assert.equal(h.q.history().length,1)
  assert.ok(h.q.history()[0].verifiedAt>0)
})

test('history write failure stops before the next export, without claiming the failed revision', async () => {
  const h=fixture()
  h.recordFailure=true
  await h.q.pick()
  await h.q.run()
  assert.equal(h.calls.length,1)
  assert.equal(h.v.phase,'failed')
  assert.equal(h.v.historyCount,0)
  assert.equal(h.v.remaining,3)
  h.recordFailure=false
  await h.q.run()
  assert.equal(h.v.historyCount,3)
  assert.equal(h.v.skipped,1)
  assert.equal(h.remote.size,3)
})

test('guided recovery accepts a complete reselection of the same batch, but refuses extras and omissions',async()=>{
  const h=fixture()
  h.fail=refs[1].name
  await h.q.pick()
  await h.q.run()
  h.open()
  h.fail=''
  for (const selection of [refs.slice(0,2),refs.slice(0,4),[{...refs[0],size:9},refs[1],refs[2]]]) {
    h.selected=selection
    await h.q.pick(false,true)
    assert.equal(h.v.phase,'idle')
    assert.match(h.v.message,/不一致/)
  }
  h.selected=refs.slice(0,3)
  await h.q.pick(false,true)
  assert.equal(h.v.known,1)
  assert.equal(h.v.remaining,2)
  await h.q.run()
  assert.deepEqual(h.calls,[refs[0].name,refs[1].name,refs[1].name,refs[2].name])
})
