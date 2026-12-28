import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BackupQueue, BackupConfig, forOwner, verifiedRow } from '../entry/src/main/ets/core/Queue.ts'
import { sampleFrames } from '../entry/src/main/ets/core/Library.ts'
import { yearsAgo, inside, dateQuery, browse, sizeLabel, navigationSize, hingeFor } from '../entry/src/main/ets/core/Discovery.ts'
const item = (i=1, extra={})=>({uri:'picker://private/'+i,key:String(i),name:i+'.jpg',stamp:2,added:200-i,video:false,isMoving:false,...extra})
const group = (n=5)=>Array.from({length:n},(_,i)=>item(i))
const tick = () => new Promise(resolve=>setImmediate(resolve))
function fake(source=group(),config=new BackupConfig()) {
  let h={source, state:null, calls:[], page:[], config, released:0, wifi:true}
  h.port={
    pick: async()=>h.source, albums:async()=>[{uri:'a',name:'相机',count:5},{uri:'',name:'全部',count:99}],
    scan:async(uri,offset,limit)=>{h.page.push({uri,offset,limit});return h.source.slice(offset,offset+limit)},
    prepare:async row=>[row.name,...(row.isMoving?[row.key+'.mp4']:[])].map(name=>({name,path:'/tmp/'+name,size:32,hash:'hash-'+name})),
    release(){h.released++},wireless:()=>h.wifi,close(){},store(cfg){h.persisted=structuredClone(cfg)},
    async send(file,stamp,pair,progress){h.calls.push({name:file.name,pair,stamp});progress(20);return false}
  }
  h.queue=new BackupQueue(h.port,config,v=>{h.state=v})
  h.auto=async()=>{await h.queue.chooseAlbum();assert.equal(h.state.albums.length,1);h.queue.enable(0,false);await tick()}
  return h
}
test('manual selection requires confirmation and Wi-Fi; no automatic prompt on restart',async()=>{
 const h=fake([item(1),item(1),item(2)])
 h.queue.check()
 await h.queue.pick()
 assert.equal(h.state.total,2)
 assert.equal(h.calls.length,0)
 h.wifi=false
 await h.queue.run()
 assert.equal(h.state.phase,'paused')
 assert.equal(h.calls.length,0)
 h.wifi=true
 h.queue.foreground(true)
 await tick()
 assert.equal(h.state.saved,2)
 assert.equal(h.released,2)
 assert.ok(!JSON.stringify(h.persisted).includes('picker'))
})
test('a motion photo is one transaction; a failed second half cannot advance the checkpoint',async()=>{
 const h=fake([item(1,{isMoving:true}),item(2)])
 const send=h.port.send
 h.port.send=async(...args)=>{await send(...args);if(h.calls.length===2)throw new Error('中断');return h.calls.length===3}
 await h.auto()
 assert.equal(h.state.phase,'failed')
 assert.equal(h.state.saved,0)
 assert.equal(h.config.checkpoint,'')
 assert.equal(h.calls[0].pair,h.calls[1].pair)
 assert.equal(h.calls[0].pair,'hash-1.jpghash-1.mp4')
 await h.queue.run()
 assert.equal(h.state.saved,2)
 assert.equal(h.calls.length,5)
 assert.equal(h.config.checkpoint,'1')
 assert.equal(h.released,3)
})
test('scan pagination, same-second insertions, video opt out, and full verification',async()=>{
 const h=fake(group(127))
 h.source[2].video=true
 await h.auto()
 assert.equal(h.state.saved,126)
 assert.deepEqual(h.page.map(x=>x.offset),[0,60,120, 0,60,120, 0,60,120])
 h.source.splice(1,0,item(501,{added:200}))
 h.queue.check()
 await tick()
 assert.equal(h.state.saved,1)
 assert.equal(h.calls.at(-1).name,'501.jpg')
 h.queue.check()
 await tick()
 assert.equal(h.state.total,0)
 h.queue.startAlbum(true)
 await tick()
 assert.equal(h.state.saved,127)
})
test('an exact page boundary needs one empty read and never loses or repeats a photo',async()=>{
 for(const n of [59,60,61,120,121]){
   const h=fake(group(n))
   await h.auto()
   assert.equal(h.state.phase,'done')
   assert.deepEqual(h.calls.map(c=>c.name),h.source.map(r=>r.name))
   assert.equal(h.page.length,(Math.floor(n/60)+1)*3)
   assert.equal(h.persisted.revisions.length,n)
   const next=fake(h.source,h.config)
   next.queue.check()
   await tick()
   assert.equal(next.state.phase,'done')
   assert.equal(next.calls.length,0)
 }
})

test('removing the first photo after 60 transfers cannot hide the 61st or advance an incomplete index',async()=>{
 const h=fake(group(61))
 const send=h.port.send
 h.port.send=async(...args)=>{
   const result=await send(...args)
   if(h.calls.length===60) h.source.shift()
   return result
 }
 await h.auto()
 assert.equal(h.state.phase,'done')
 assert.deepEqual(h.calls.map(c=>c.name),group(61).map(row=>row.name))
 assert.deepEqual(h.persisted.revisions,h.source.map(row=>row.key))
 h.queue.check()
 await tick()
 assert.equal(h.state.total,0)
 assert.equal(h.released,61)
})
test('page shifts from insertion and removal are reconciled before any stale reference is exported',async()=>{
 for(const insert of [false,true]) {
   const h=fake(group(121))
   const scan=h.port.scan
   h.port.scan=async(...args)=>{
     if(h.page.length===1) {
       if(insert) h.source.unshift(item(777))
       else h.source.shift()
     }
     return scan(...args)
   }
   await h.auto()
   assert.equal(h.state.phase,'done')
   assert.deepEqual(h.calls.map(c=>c.name),h.source.map(row=>row.name))
 }
})
test('1,000 same-second, same-name photos migrate once, then only older imports and edits are exported',async()=>{
 const source=Array.from({length:1000},(_,i)=>item(i,{name:'same.jpg',added:77}))
 const previous={owner:'A',album:'a',label:'相机',automatic:true,newest:77,marked:['0'],checkpoint:'0'}
 const h=fake(source,forOwner(previous,'A'))
 h.queue.check()
 await tick()
 assert.equal(h.state.phase,'done')
 assert.equal(h.released,1000)
 assert.equal(new Set(h.persisted.revisions).size,1000)
 assert.ok(!JSON.stringify(h.persisted).includes('picker://'))
 assert.deepEqual(forOwner(h.persisted,'B').revisions,[])
 const next=fake(source,forOwner(JSON.parse(JSON.stringify(h.persisted)),'A'))
 const prepare=next.port.prepare
 const exported=[]
 next.port.prepare=async row=>{exported.push(row.key);return prepare(row)}
 const scan=next.port.scan
 next.port.scan=async(uri,offset,limit)=>{
   if(!offset) next.source.reverse()
   return scan(uri,offset,limit)
 }
 next.queue.check()
 await tick()
 assert.equal(next.state.phase,'done')
 assert.equal(next.page.length,34)
 assert.equal(next.calls.length,0)
 assert.deepEqual(exported,[])
 next.source[800]={...next.source[800],key:'edit'}
 next.source.push(item(1001,{added:1}),item(1002,{added:0}))
 next.queue.check()
 await tick()
 assert.equal(next.state.phase,'done')
 assert.deepEqual(exported.sort(),['1001','1002','edit'])
 assert.equal(next.calls.length,3)
 next.queue.check()
 await tick()
 assert.equal(next.state.total,0)
 assert.equal(exported.length,3)
})
test('bounded unstable checks preserve the previous pass and retry without repeating verified files',async()=>{
 const h=fake(group(3))
 await h.auto()
 const committed=structuredClone(h.config)
 const send=h.port.send
 const scan=h.port.scan
 let changes=0
 h.source.push(item(90))
 h.port.send=async(...args)=>{
   const result=await send(...args)
   h.port.scan=async(...args)=>{
     h.source[0]=item(100+changes++)
     return scan(...args)
   }
   return result
 }
 h.queue.startAlbum(true)
 await tick()
 assert.equal(h.state.phase,'failed')
 assert.equal(changes,3)
 assert.deepEqual(structuredClone(h.config),committed)
 assert.deepEqual(h.persisted,committed)
 h.port.scan=scan
 h.port.send=send
 await h.queue.run()
 assert.equal(h.state.phase,'done')
 assert.equal(h.calls.length,3+4+1)
 assert.deepEqual(h.persisted.revisions,h.source.map(row=>row.key))
})
test('pausing during metadata collection stops the scan and a resumed pass starts at zero',async()=>{
 const h=fake(group(61))
 const scan=h.port.scan
 h.port.scan=async(...args)=>{
   if(!h.page.length) h.queue.pause()
   return scan(...args)
 }
 await h.auto()
 assert.equal(h.state.phase,'paused')
 assert.equal(h.calls.length,0)
 assert.equal(h.page.length,1)
 await h.queue.run()
 assert.equal(h.page[1].offset,0)
 assert.equal(h.state.saved,61)
})
test('resume refreshes the remaining album and skips a photo moved out while paused',async()=>{
 const h=fake(group(3))
 const send=h.port.send
 h.port.send=async(...args)=>{
   if(!h.calls.length) h.queue.pause()
   return send(...args)
 }
 await h.auto()
 assert.equal(h.state.phase,'paused')
 h.source.splice(1,1)
 h.source.push(item(8,{added:1}))
 await h.queue.run()
 assert.equal(h.state.phase,'done')
 assert.equal(h.state.total,3)
 assert.deepEqual(h.calls.map(call=>call.name),['0.jpg','2.jpg','8.jpg'])
 assert.deepEqual(h.persisted.revisions,['0','2','8'])
})
test('user pause survives foreground changes and a cancelled job does not resume',async()=>{
 const h=fake()
 const send=h.port.send
 h.port.send=async(...args)=>{h.queue.pause();return send(...args)}
 await h.auto()
 assert.equal(h.state.phase,'paused')
 assert.equal(h.state.saved,1)
 h.queue.foreground(false)
 h.queue.foreground(true)
 assert.equal(h.calls.length,1)
 h.queue.cancel()
 assert.equal(h.config.automatic,false)
 assert.equal(h.config.checkpoint,'')
 h.queue.check()
 assert.equal(h.calls.length,1)
})
test('loss of foreground pauses before the next file and resumes on return',async()=>{
 const h=fake()
 const send=h.port.send
 h.port.send=async(...args)=>{if(!h.calls.length)h.queue.foreground(false);return send(...args)}
 await h.auto()
 assert.equal(h.state.phase,'paused')
 assert.equal(h.calls.length,1)
 h.queue.foreground(true)
 await tick()
 assert.equal(h.state.saved,5)
})
test('logout during export releases files without sending; server and account isolate enrollment',async()=>{
 const h=fake()
 h.port.prepare=async()=>{h.queue.close();return [{}]}
 await h.queue.pick()
 await h.queue.run()
 assert.equal(h.calls.length,0)
 assert.equal(h.released,1)
 const settings={owner:'A',automatic:true,album:'abc',label:'x',checkpoint:'private',wifi:false}
 assert.equal(forOwner(settings,'A').automatic,true)
 assert.equal(forOwner(settings,'B').automatic,false)
 assert.equal(forOwner(settings,'B').checkpoint,'')
 assert.equal(forOwner(settings,'B').wifi,true)
})
test('picker cancellation, missing motion file and repeated pages never report a successful backup',async()=>{
 const h=fake([])
 await h.queue.pick()
 assert.equal(h.state.phase,'idle')
 h.source=[item(1,{isMoving:true})]
 h.port.prepare=async()=>[{}]
 await h.auto()
 assert.equal(h.state.phase,'failed')
 assert.equal(h.calls.length,0)
 const bad=fake()
 bad.port.scan=async()=>group(60)
 await bad.auto()
 assert.equal(bad.state.phase,'failed')
 assert.equal(bad.config.checkpoint,'')
})
test('date filters and history use Photos wall time and reject impossible dates and leap rollover',()=>{
 const now=new Date(2024,1,29,10)
 const dates=yearsAgo(now,8)
 assert.equal(dates.length,2)
 assert.equal(inside(Date.UTC(2020,1,29,23,59,59)/1000,dates),true)
 assert.equal(inside(Date.UTC(2020,2,1)/1000,dates),false)
 assert.deepEqual(dateQuery('2023-02-29'),[])
 assert.deepEqual(dateQuery('2024年2月29日'),dateQuery('2024-02-29'))
 assert.deepEqual(dateQuery('2025-13'),[])
 const frames=sampleFrames(new Date(2025,11,8))
 assert.equal(browse(frames,'2024-12','').length,3)
 assert.equal(browse(frames,'潮汐','live').length,1)
 assert.equal(browse(frames,'','video').length,1)
 assert.equal(sizeLabel(2*1024*1024),'2.0 MB')
})
test('layout responds to narrow outer screen, tablet, split screen and actual hover geometry',()=>{
 assert.equal(navigationSize(332,760),0)
 assert.equal(navigationSize(772,690),78)
 assert.equal(navigationSize(1220,714),162)
 assert.equal(navigationSize(900,310),0)
 assert.equal(hingeFor(830,700,0,340,830,22).bottom,372)
 assert.equal(hingeFor(830,700,400,0,30,700).left,388)
 assert.equal(hingeFor(360,700,0,800,830,22).top,0)
})

test('receipts without a checksum accept only the old and current export trees and never split a live pair',()=>{
 const photo={key:'old',name:'x.jpg',moving:false,bytes:12,status:'saved'}
 const base='/home/Photos/MobileBackup/'
 const old=base+'帧藏/2026/01/', next=base+'zhencang/2026/01/'
 for(const folder of [old,next]){
   const targets=[folder+'x.jpg']
   assert.deepEqual(verifiedRow({...photo,targets})?.targets,targets)
   targets.push(folder+'x.mp4')
   assert.deepEqual(verifiedRow({...photo,moving:true,targets})?.targets,targets)
 }
 for(const bad of [base+'映日/2026/01/',base+'zhencang/2026/13/',next+'../',next+'sub/',base+'zhencang2/2026/01/']){
   assert.equal(verifiedRow({...photo,targets:[bad+'x.jpg']}),undefined)
 }
 assert.equal(verifiedRow({...photo,moving:true,targets:[old+'x.jpg',next+'x.mp4']}),undefined)
})

test('a restart across the folder rename keeps verified receipts and resumes under the English path',async()=>{
 const rows=[]
 const oldRoot='/home/Photos/MobileBackup/帧藏/2026/12/'
 const root='/home/Photos/MobileBackup/zhencang/2026/12/'
 const cfg=new BackupConfig()
 cfg.owner='a'
 const h=fake(group(4),cfg)
 h.port.history={read:()=>rows,append:r=>rows.push(r)}
 const send=h.port.send
 h.port.send=async (file,stamp,pair,progress,verified)=>{
   if(file.name==='2.jpg')throw new Error('interrupted')
   verified(oldRoot+file.name)
   return send(file,stamp,pair,progress)
 }
 await h.auto()
 assert.equal(h.state.phase,'failed')
 assert.equal(h.state.historyCount,2)
 assert.equal(h.persisted.checkpoint,'')
 h.queue.close()
 const again=fake(group(4),forOwner(h.persisted,'a'))
 again.port.history=h.port.history
 const resend=again.port.send
 again.port.send=async(file,stamp,pair,progress,verified)=>{
   verified(root+file.name)
   return resend(file,stamp,pair,progress)
 }
 again.queue=new BackupQueue(again.port,again.config,v=>again.state=v)
 again.queue.check()
 await tick()
 assert.equal(again.state.phase,'done')
 assert.deepEqual(again.calls.map(f=>f.name),['2.jpg','3.jpg'])
 assert.deepEqual(rows.map(row=>row.targets[0]),[oldRoot+'0.jpg',oldRoot+'1.jpg',root+'2.jpg',root+'3.jpg'])
 assert.equal(again.state.historyCount,4)
 again.queue.startAlbum(true)
 await tick()
 assert.equal(again.calls.length,2)
 assert.equal(again.state.historyCount,4)
})
