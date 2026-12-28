import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { BackupQueue, BackupConfig, BackupRow } from '../entry/src/main/ets/core/Queue.ts'
import {
  Recovery, contentPrint, encodePrints, decodePrints, recordsPerFile, validDevice, validPart, deviceLabel,
  modelName, readableFolder, validLocation
} from '../entry/src/main/ets/core/Recovery.ts'
import { Sql } from './rdb-fixture.mjs'

registerHooks({ resolve(spec,ctx,next) { return next(spec === './Queue' ? './Queue.ts' : spec,ctx) } })
const {BackupCatalog} = await import('../entry/src/main/ets/core/Catalog.ts')
const active = () => true
const hex = n => n.toString(16).padStart(64,'0')
const id = 'zc-Mate_80-' + '1'.repeat(32)
const other = 'zc-Mate_80-' + '2'.repeat(32)
const part = n => 'zc1-1798300000000-' + hex(n) + '.dat'
const file = n => ({name:'photo.jpg',path:'/private/local',size:7,hash:hex(n)})
const asset = (n, moving=false) => ({
  key:hex(n),uri:'file://media/Photo/'+n,name:'photo.jpg',size:7,isMoving:moving,video:false,stamp:1712345678
})

class Remote {
  calls = []
  chunks = new Map()
  newId() { return id }
  async devices() {
    this.calls.push('list')
    return [other,id].map((key,i)=>({id:key,label:deviceLabel(key),updated:1798300000000+i}))
  }
  async parts(device) {
    assert.equal(device,id)
    this.calls.push('parts')
    return [...this.chunks.keys()]
  }
  async put(device,bytes,time) {
    this.calls.push('put')
    assert.equal(device,id)
    assert.ok(time>0)
    if (this.fail) throw Error('network')
    this.chunks.set(part(this.chunks.size),bytes.slice())
  }
  async read(device,key) {
    assert.equal(device,id)
    this.calls.push('read')
    return this.chunks.get(key).slice()
  }
  async legacyDigest() {return 'b'.repeat(32)}
}

async function setup(t,remote,legacy,binding) {
  const catalog = new BackupCatalog(new Sql())
  const cfg = await catalog.start('owner',new BackupConfig())
  t.after(()=>catalog.close())
  if (legacy) legacy(catalog)
  const recovery = new Recovery(catalog,remote,binding)
  await recovery.loadBinding()
  const state = {asset:asset(1),files:[file(1)],network:[],opens:0,wifi:true}
  const port = {
    recovery, history:catalog,
    pick:async()=>[state.asset],prepare:async()=>{state.opens++;return state.files},
    release:()=>{},wireless:()=>state.wifi,store:(cfg,reset)=>catalog.save(cfg,reset),close:()=>{},
    scan:async(_,offset)=>offset?[]:[state.asset],
    send:async(f,stamp,group,progress,verified)=>{
      state.network.push('upload')
      verified('/home/Photos/Backups/'+f.name,'b'.repeat(32))
      return false
    },
    sync:{
      scan:async(items,proceed)=>{state.network.push('scan');return proceed(items.length)},
      find:async()=>{state.network.push('find');return undefined}, remember:()=>{}, forget:()=>{}
    }
  }
  const q = new BackupQueue(port,cfg,s=>state.last=s)
  return {catalog,recovery,q,state,cfg}
}
async function selectAndRun(q) { await q.pick(); await q.run() }

test('reinstall, same model, manual choice, exact revision, changed URI and changed content',async t=>{
  const remote=new Remote()
  const original=await setup(t,remote)
  await selectAndRun(original.q)
  assert.equal(original.state.last.saved,1)
  assert.deepEqual(remote.calls,[],'explicit opt-in')
  await original.q.manageLog('enable')
  assert.deepEqual(remote.calls,['put'])
  assert.equal(original.state.last.logCount,1)
  assert.equal(original.state.last.logName,'Mate 80 · 11111111')
  const {q,state,catalog}=await setup(t,remote)
  assert.equal(state.last.logEnabled,false)
  await q.manageLog('restore',id)
  assert.deepEqual(remote.calls,['put'],'no unsolicited binding')
  await q.manageLog('list')
  assert.deepEqual(state.last.devices.map(d=>d.label),['Mate 80 · 22222222','Mate 80 · 11111111'])
  assert.deepEqual(remote.calls,['put','list'])
  await q.manageLog('restore',id)
  assert.deepEqual(remote.calls,['put','list','parts','read'])
  assert.equal(state.last.automatic,false)
  assert.equal(state.last.logCount,1)
  assert.equal(state.last.historyCount,0,'no fictitious path')
  remote.calls=[]
  await selectAndRun(q)
  assert.equal(state.last.skipped,1)
  assert.equal(state.opens,0)
  assert.deepEqual(remote.calls,[])
  state.asset=asset(2)
  await selectAndRun(q)
  assert.equal(state.last.skipped,1)
  assert.deepEqual(state.last.rows[0].targets,[])
  assert.deepEqual(state.network,[],'no photo index query when every new URI matched')
  assert.deepEqual(remote.calls,['put'],'one alias only')
  assert.deepEqual(decodePrints(id,remote.chunks.get(part(1))),[{revision:hex(2),content:hex(1)}])
  await selectAndRun(q)
  assert.equal(state.opens,1,'alias is durable')
  assert.equal(catalog.deviceLog().count,2)
  assert.deepEqual(remote.calls,['put'])
  state.asset=asset(3)
  state.files=[file(3)]
  await selectAndRun(q)
  assert.deepEqual(state.network,['scan','find','upload'])
  assert.equal(state.last.historyCount,1)
  await q.manageLog('save')
  assert.deepEqual(remote.calls,['put','put'])
})

test('an explicit negative check retains protection through cancel and permits only the confirmed repair',async t=>{
  const remote=new Remote()
  const {q,state,catalog}=await setup(t,remote)
  await selectAndRun(q)
  state.network=[]
  state.asset=asset(7)
  await q.pick()
  await q.inspect()
  assert.equal(state.last.remaining,1)
  assert.deepEqual(state.network,['scan','find'])
  q.cancel()
  await selectAndRun(q)
  assert.equal(state.last.skipped,1)
  assert.ok(catalog.lookup([hex(7)]).missing.has(hex(7)))
  await q.pick()
  await q.inspect()
  await q.run()
  assert.deepEqual(state.network,['scan','find','scan','find','upload'])
  assert.equal(state.last.saved,1)
  assert.deepEqual(remote.calls,[])
})

test('a restored live photo needs both SHA-256 digests, including the clip',async t=>{
  const remote=new Remote()
  const {q,state}=await setup(t,remote)
  const pair = n => [file(1),{...file(n),name:'photo.mp4'}]
  state.asset=asset(1,true)
  state.files=pair(9)
  await q.manageLog('enable')
  assert.deepEqual(remote.calls,[])
  await selectAndRun(q)
  assert.equal(remote.chunks.get(part(0)).byteLength,22+97)
  const restored=await setup(t,remote)
  await restored.q.manageLog('list')
  await restored.q.manageLog('restore',id)
  restored.state.asset=asset(2,true)
  restored.state.files=pair(9)
  await selectAndRun(restored.q)
  assert.equal(restored.state.last.skipped,1)
  assert.deepEqual(restored.state.network,[])
  restored.state.asset=asset(3,true)
  restored.state.files=pair(10)
  await selectAndRun(restored.q)
  assert.deepEqual(restored.state.network,['scan','find','upload','upload'])
  assert.equal(contentPrint([file(1)],true),'')
  assert.equal(contentPrint(pair(9),false),'')
})

test('automatic album scans after remapping read each original once and never refill a deleted copy',async t=>{
  const {q,state,recovery,cfg,catalog}=await setup(t,new Remote())
  catalog.savePrint(hex(37),hex(1))
  cfg.automatic=true
  cfg.album='local'
  cfg.label='demo'
  async function run() {
    q.startAlbum()
    for(let i=0;i<100 && state.last.phase==='running';i++) await new Promise(r=>setImmediate(r))
    assert.equal(state.last.phase,'done',state.last.message)
  }
  await run()
  assert.equal(state.last.skipped,1)
  await run()
  assert.equal(state.last.total,0)
  assert.equal(state.opens,1)
  assert.deepEqual(state.network,[])
  assert.equal(recovery.log.enabled,false)
})

test('only successful parts are acknowledged, paused records wait and switching accounts clears the binding',async t=>{
  const remote=new Remote()
  const {q,state,catalog,recovery}=await setup(t,remote)
  await q.manageLog('enable')
  remote.fail=true
  await selectAndRun(q)
  assert.equal(state.last.phase,'done')
  assert.equal(state.last.saved,1)
  assert.match(state.last.logMessage,/未同步/)
  assert.match(new Recovery(catalog,remote).notice,/尚未同步/)
  assert.equal(catalog.unsent(10).length,1)
  remote.fail=false
  await q.manageLog('disable')
  await selectAndRun(q)
  state.wifi=false
  await q.manageLog('enable')
  assert.deepEqual(remote.calls,['put'])
  state.wifi=true
  await q.manageLog('save')
  assert.deepEqual(remote.calls,['put','put'])
  assert.equal(catalog.unsent(10).length,0)
  assert.ok(recovery.log.updated>0)
  const reopened=new Recovery(catalog,remote)
  assert.equal(reopened.log.id,id)
  await reopened.flush(active)
  assert.deepEqual(remote.calls,['put','put'])
  await catalog.start('other',new BackupConfig())
  assert.deepEqual(catalog.deviceLog(),{id:'',enabled:false,updated:0,count:0,pending:false})
  assert.equal(catalog.hasPrint(hex(1)),false)
})

test('restore stages parts atomically and rejects malformed or cross-device data and a late response',async t=>{
  const remote=new Remote()
  const {catalog,recovery}=await setup(t,remote)
  catalog.savePrint(hex(100),hex(101))
  const row={revision:hex(1),content:hex(1)}
  const bytes=encodePrints(id,[row])
  remote.chunks.set(part(0),bytes)
  await recovery.discover(active)
  for (const broken of [encodePrints(other,[row]),bytes.slice(0,-1),new Uint8Array([...bytes,1])]) {
    remote.chunks.set(part(1),broken)
    await assert.rejects(recovery.restore(id,active),/不完整/)
    assert.equal(catalog.hasPrint(row.content),false)
    assert.equal(catalog.hasPrint(hex(101)),true)
    assert.equal(catalog.deviceLog().id,'')
  }
  remote.chunks.set(part(1),bytes)
  let alive=true
  const read=remote.read.bind(remote)
  remote.read=async(...args)=>{alive=false;return read(...args)}
  await assert.rejects(recovery.restore(id,()=>alive),/重试/)
  assert.equal(catalog.deviceLog().id,'')
  assert.equal(catalog.deviceLog().count,1)
  await recovery.restore(id,active)
  assert.equal(catalog.deviceLog().count,2)
  assert.deepEqual(catalog.unsent(5),[{revision:hex(100),content:hex(101)}])
  assert.equal(validDevice('../'+id),false)
  assert.equal(validPart('x/'+part(1)),false)
})

test('large logs remain bounded, clean entries are never sent twice, failed tail retries independently',async t=>{
  const remote=new Remote()
  const {catalog,recovery}=await setup(t,remote)
  for(let n=0;n<recordsPerFile+1;n++) catalog.savePrint(hex(n),hex(n+10000))
  recovery.enable(true)
  const put=remote.put.bind(remote)
  remote.put=async(...args)=>{
    if(remote.chunks.size) throw Error('network')
    await put(...args)
  }
  await assert.rejects(recovery.flush(active),/network/)
  assert.equal(catalog.unsent(recordsPerFile).length,1)
  remote.put=put
  await recovery.flush(active)
  await recovery.flush(active)
  assert.equal(remote.chunks.size,2)
  assert.equal(remote.chunks.get(part(0)).byteLength,22+65*recordsPerFile)
  const restored=await setup(t,remote)
  await restored.recovery.discover(active)
  await restored.recovery.restore(id,active)
  assert.equal(restored.catalog.deviceLog().count,recordsPerFile+1)
  assert.ok(restored.catalog.hasPrint(hex(recordsPerFile+10000)))
  assert.deepEqual(restored.catalog.unsent(1),[])
})

test('migrate complete ordinary checksums and negative history, never use a still-only digest for motion',async t=>{
  const remote=new Remote()
  const {recovery,catalog}=await setup(t,remote,store=>{
    for(const n of [1,2,3]) {
      const targets=['/home/Photos/Camera/p.jpg']
      if(n===2) targets.push('/home/Photos/Camera/p.mp4')
      store.append(Object.assign(new BackupRow(),{
        key:hex(n),name:'p.jpg',status:n===3?'missing':'saved',verifiedAt:1712345000000,
        targets:n===3?[]:targets,moving:n===2,checksum:'b'.repeat(32)
      }))
    }
  })
  assert.deepEqual(catalog.unsent(10).map(r=>r.content),['b'.repeat(32),'',''])
  assert.equal(await recovery.match(hex(42),[file(5)],false,active),true)
  assert.equal(await recovery.match(hex(43),[file(5),file(6)],true,active),false)
  assert.equal(catalog.hasPrint(hex(5)),true)
})

class Binding {
  writes=0
  async read() {return this.saved}
  async write(value) {this.writes++;this.saved={...value}}
  async clear() {this.saved=undefined}
}

const phoneID='a'.repeat(32)
const twinID='b'.repeat(32)
const phoneFolder='HUAWEI Mate 80 Pro Max (2)'
class ReadableRemote extends Remote {
  newId(){return phoneID}
  async reserve(){this.calls.push('reserve');return phoneFolder}
  async devices(){return [{id:phoneFolder,label:phoneFolder,updated:1798300000000}]}
  async put(dir,bytes,time){assert.equal(dir,phoneFolder);return super.put(id,bytes,time)}
  async parts(dir){assert.equal(dir,phoneFolder);return super.parts(id)}
  async read(dir,key){assert.equal(dir,phoneFolder);return super.read(id,key)}
}

test('readable names are safe single segments and only a complete path can identify a synced v2 log',()=>{
  assert.equal(modelName('  HUAWEI   Mate 80 Pro Max  '),'HUAWEI Mate 80 Pro Max')
  assert.equal(modelName('../Mate/80+'),'Mate 80+')
  assert.equal(modelName('...'),'HarmonyOS')
  assert.equal(deviceLabel(phoneFolder),phoneFolder)
  for(const name of ['平板 11','Mate 80','Mate 80 (2)','Mate 80 (10)','Mate 80 (101)','Pura X Max']){
    assert.ok(readableFolder(name),name)
    assert.ok(validLocation(phoneID,name,true))
  }
  for(const name of ['',phoneID,id,'/home/zhencang/Mate','..','x/../z','x%2Fy','name\n',' name','Mate (1)','Mate (02)']){
    assert.equal(readableFolder(name),false,name)
    assert.equal(validLocation(phoneID,name,true),false)
  }
  assert.equal(validLocation(id,phoneFolder,true),false)
  assert.equal(validLocation(phoneID,undefined,true),false)
  assert.equal(validLocation(phoneID,undefined,false),true)
})

test('new logs claim only once, retry in place and survive an upgrade and a reinstall with no gallery',async t=>{
  const remote=new ReadableRemote(), binding=new Binding()
  const first=await setup(t,remote,undefined,binding)
  await first.q.manageLog('enable')
  await first.q.manageLog('save')
  assert.deepEqual(remote.calls,[])
  assert.equal(first.state.last.logName.includes(phoneID),false)
  const empty=await setup(t,remote,undefined,binding)
  empty.q.foreground(true)
  await idle(empty.state)
  assert.deepEqual(remote.calls,[])
  assert.equal(empty.state.last.logEnabled,true)
  empty.catalog.savePrint(hex(8),hex(9))
  remote.fail=true
  await empty.q.manageLog('save')
  assert.deepEqual(binding.saved,{id:phoneID,folder:phoneFolder,enabled:true,synced:false})
  assert.equal(empty.catalog.deviceLog().pending,true)
  remote.fail=false
  await empty.q.manageLog('save')
  assert.equal(binding.saved.synced,true)
  await empty.q.manageLog('disable')
  assert.equal(binding.saved.folder,phoneFolder)
  await empty.q.manageLog('enable')
  assert.deepEqual(remote.calls,['reserve','put','put'])
  const upgraded=new Recovery(empty.catalog,remote,binding)
  await upgraded.loadBinding()
  await upgraded.flush(active)
  assert.equal(upgraded.label(),phoneFolder)
  assert.equal(upgraded.waiting,undefined)
  assert.deepEqual(remote.calls,['reserve','put','put'])
  const next=await setup(t,remote,undefined,binding)
  next.state.asset=undefined
  next.q.foreground(true)
  await idle(next.state)
  assert.deepEqual(remote.calls,['reserve','put','put','parts','read'])
  assert.equal(next.catalog.hasPrint(hex(9)),true)
  assert.equal(next.state.opens,0)
  assert.equal(next.state.last.logName,phoneFolder)
  assert.equal(next.state.last.logFolder,phoneFolder)
  assert.equal(next.catalog.deviceLog().folder,phoneFolder)
  next.catalog.savePrint(hex(10),hex(11))
  await next.q.manageLog('save')
  assert.deepEqual(remote.calls.slice(4),['read','put'])
})

test('automatic restore rejects a replaced readable directory, even when all its files agree',async t=>{
  const remote=new ReadableRemote(), binding=new Binding()
  binding.saved={id:phoneID,folder:phoneFolder,enabled:true,synced:true}
  remote.chunks.set(part(0),encodePrints(twinID,[{revision:hex(8),content:hex(9)}]))
  const next=await setup(t,remote,undefined,binding)
  next.q.foreground(true)
  await idle(next.state)
  assert.equal(next.state.last.logWaiting,true)
  assert.equal(next.catalog.deviceLog().id,'')
  assert.equal(next.catalog.hasPrint(hex(9)),false)
  assert.equal(binding.saved.id,phoneID)
  assert.deepEqual(remote.calls,['parts','read'])
})

test('manual recovery of a readable folder validates every part before committing its internal ID',async t=>{
  const remote=new ReadableRemote(), binding=new Binding()
  remote.chunks.set(part(0),encodePrints(twinID,[{revision:hex(8),content:hex(9)}]))
  remote.chunks.set(part(1),encodePrints(phoneID,[{revision:hex(2),content:hex(3)}]))
  const next=await setup(t,remote,undefined,binding)
  await next.q.manageLog('list')
  assert.equal(next.state.last.devices[0].label,phoneFolder)
  assert.deepEqual(remote.calls,[])
  await next.q.manageLog('restore',phoneFolder)
  assert.equal(next.catalog.deviceLog().id,'')
  assert.equal(next.catalog.hasPrint(hex(9)),false)
  assert.equal(binding.saved,undefined)
  remote.chunks.delete(part(1))
  await next.q.manageLog('restore',phoneFolder)
  assert.deepEqual(binding.saved,{id:twinID,folder:phoneFolder,enabled:true,synced:true})
  assert.equal(next.catalog.hasPrint(hex(9)),true)
  assert.equal(next.state.last.logName,phoneFolder)
})

async function idle(state) {
  for (let i=0;i<100 && state.last.logBusy;i++) await new Promise(r=>setImmediate(r))
  assert.equal(state.last.logBusy,false)
}

test('foreground reconnect uses only the retained device, honors Wi-Fi and resumes without enabling album backup',async t=>{
  const remote=new Remote(),binding=new Binding()
  const first=await setup(t,remote,undefined,binding)
  first.q.foreground(true)
  await selectAndRun(first.q)
  assert.equal(binding.writes,0)
  assert.deepEqual(remote.calls,[])
  await first.q.manageLog('enable')
  assert.deepEqual(binding.saved,{id,enabled:true,synced:true})
  assert.deepEqual(remote.calls,['put'])
  first.q.close()
  const {q,state,catalog}=await setup(t,remote,undefined,binding)
  assert.equal(state.last.logWaiting,true)
  state.wifi=false
  q.foreground(true)
  await q.pick()
  assert.equal(state.last.phase,'idle')
  assert.match(state.last.logMessage,/Wi-Fi/)
  assert.deepEqual(remote.calls,['put'])
  state.wifi=true
  q.foreground(false)
  q.check()
  assert.deepEqual(remote.calls,['put'])
  q.foreground(true)
  q.check()
  await idle(state)
  assert.deepEqual(remote.calls,['put','parts','read'])
  assert.equal(state.last.logWaiting,false)
  assert.equal(state.last.automatic,false)
  assert.equal(catalog.deviceLog().id,id)
  assert.equal(state.last.logCount,1)
  await selectAndRun(q)
  assert.equal(state.opens,0)
  assert.equal(state.last.skipped,1)
  assert.equal(state.last.historyCount,0)
  state.asset=asset(2)
  await selectAndRun(q)
  assert.deepEqual(state.network,[])
  q.foreground(true)
  assert.deepEqual(remote.calls,['put','parts','read','put'])
  assert.equal(binding.writes,2,'the binding stays local across ordinary batches')
})

test('a paused binding stays offline until the user explicitly resumes',async t=>{
  const remote=new Remote(),binding=new Binding()
  const first=await setup(t,remote,undefined,binding)
  await first.q.manageLog('enable')
  await selectAndRun(first.q)
  await first.q.manageLog('disable')
  assert.deepEqual(binding.saved,{id,enabled:false,synced:true})
  const next=await setup(t,remote,undefined,binding)
  next.q.foreground(true)
  assert.equal(next.state.last.logPaused,true)
  assert.deepEqual(remote.calls,['put'])
  await next.q.manageLog('resume')
  assert.equal(next.state.last.logEnabled,true)
  assert.equal(binding.saved.enabled,true)
  assert.deepEqual(remote.calls,['put','parts','read'])
})

test('a new installation retains an unused identifier but will not silently adopt an empty previously synced log',async t=>{
  const remote=new Remote(),binding=new Binding()
  binding.saved={id,enabled:true,synced:false}
  const fresh=await setup(t,remote,undefined,binding)
  fresh.q.foreground(true)
  await idle(fresh.state)
  assert.equal(fresh.catalog.deviceLog().id,id)
  assert.equal(fresh.state.last.logWaiting,false)
  assert.deepEqual(remote.calls,['parts'])
  binding.saved.synced=true
  const lost=await setup(t,remote,undefined,binding)
  lost.q.foreground(true)
  await idle(lost.state)
  assert.equal(lost.state.last.logWaiting,true)
  assert.equal(lost.catalog.deviceLog().id,'')
  assert.match(lost.state.last.logMessage,/接续未完成/)
  await lost.q.manageLog('enable')
  await lost.q.pick()
  lost.q.check()
  assert.equal(lost.state.last.phase,'idle')
  assert.deepEqual(remote.calls,['parts','parts'],'no polling or implicit reset')
  await lost.q.manageLog('abandon')
  assert.equal(lost.state.last.logWaiting,false)
  assert.equal(binding.saved,undefined)
  await lost.q.manageLog('list')
  assert.equal(lost.state.last.devices.length,2)
})

test('interruption, retry, invalid content and logout cannot publish partial restored state',async t=>{
  const remote=new Remote(),binding=new Binding()
  binding.saved={id,enabled:true,synced:true}
  const bytes=encodePrints(id,[{revision:hex(1),content:hex(7)}])
  remote.chunks.set(part(0),bytes)
  remote.chunks.set(part(1),bytes.slice(0,-1))
  const {q,state,catalog}=await setup(t,remote,undefined,binding)
  q.foreground(true)
  await idle(state)
  assert.equal(state.last.logWaiting,true)
  assert.equal(catalog.hasPrint(hex(7)),false)
  remote.chunks.set(part(1),bytes)
  const read=remote.read.bind(remote)
  remote.read=async(...args)=>{ q.foreground(false);return read(...args) }
  await q.manageLog('resume')
  assert.equal(catalog.hasPrint(hex(7)),false)
  remote.read=read
  q.foreground(true)
  await idle(state)
  assert.equal(catalog.hasPrint(hex(7)),true)
  assert.equal(state.last.logWaiting,false)
  const next=await setup(t,remote,undefined,binding)
  remote.read=async(...args)=>{next.q.close();return read(...args)}
  await next.q.manageLog('resume')
  assert.equal(next.catalog.deviceLog().id,'')
  assert.equal(next.catalog.hasPrint(hex(7)),false)
  assert.equal(binding.writes,0)
})

test('upgrading an existing log stores its original ID once and never reads File Station',async t=>{
  const remote=new Remote(),binding=new Binding()
  const old=await setup(t,remote)
  await old.q.manageLog('enable')
  await selectAndRun(old.q)
  const upgraded=new Recovery(old.catalog,remote,binding)
  await upgraded.loadBinding()
  assert.deepEqual(binding.saved,{id,enabled:true,synced:true})
  await upgraded.loadBinding()
  assert.equal(binding.writes,1)
  assert.equal(upgraded.waiting,undefined)
  assert.deepEqual(remote.calls,['put'])
})

test('system storage failures still allow the established manual recovery path and leave photo status intact',async t=>{
  const remote=new Remote(),binding=new Binding()
  binding.read=async()=>{throw Error('locked')}
  binding.write=async()=>{throw Error('unavailable')}
  remote.chunks.set(part(0),encodePrints(id,[{revision:hex(1),content:hex(7)}]))
  const {q,state}=await setup(t,remote,undefined,binding)
  assert.match(state.last.bindingWarning,/手动找回/)
  await q.manageLog('list')
  await q.manageLog('restore',id)
  assert.equal(state.last.logCount,1)
  assert.match(state.last.bindingWarning,/系统未保存/)
  await selectAndRun(q)
  assert.equal(state.last.skipped,1)
  assert.deepEqual(state.network,[])
})
