import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { BackupQueue, BackupConfig, BackupRow } from '../entry/src/main/ets/core/Queue.ts'
import { SpaceIndex } from '../entry/src/main/ets/core/Sync.ts'
import { Sql } from './rdb-fixture.mjs'

registerHooks({
  resolve(spec, ctx, next) {
    return next(spec === './Queue' ? './Queue.ts' : spec, ctx)
  }
})
const { BackupCatalog } = await import('../entry/src/main/ets/core/Catalog.ts')
const owner = 'isolated'
const stamp = 1785903240
const digest = 'a'.repeat(32)
const local = (key='a',name=key+'.jpg') => ({
  key, name, video:false, isMoving:false, size:7401300, stamp, added:stamp, uri:'file://media/Photo/'+key
})
const remote = (id=1, name='a.jpg', folder=9) => ({
  id,filename:name,folder_id:folder,filesize:7401300,time:stamp,type:'photo',additional:{thumbnail:{cache_key:'cache-key'}}
})
const receipt = (key='a',name=key+'.jpg') => Object.assign(new BackupRow(),{
  key,name,bytes:7401300,status:'skipped',verifiedAt:stamp,targets:['/home/Photos/Camera/'+name],
  checksum:digest,version:JSON.stringify([1,9,stamp,7401300,'cache-key'])
})
const files = [{name:'a.jpg',size:7401300,path:'/tmp/staged',hash:'0'.repeat(64)}]
async function fixture(t) {
  const db=new Sql()
  const catalog=new BackupCatalog(db)
  t.after(()=>catalog.close())
  const cfg=await catalog.start(owner,new BackupConfig())
  return {catalog,db,cfg}
}

test('history has one row per version, searchable bound values, bounded stable pages and no eager loads',async t=>{
  const {catalog,db}=await fixture(t)
  for(let i=0;i<205;i++)catalog.append(receipt('k'+i,'IMG_'+String(i).padStart(4,'0')+'.jpg'))
  const update=receipt('k1',"O'Hara 100%_照片.jpg")
  update.verifiedAt++
  catalog.append(update)
  assert.equal(catalog.total,205)
  assert.equal(catalog.count('img_'),204)
  assert.equal(catalog.count('100%_'),1)
  assert.equal(catalog.count("' OR 1=1 --"),0)
  assert.equal(catalog.page("O'Hara",0,60)[0].name,update.name)
  assert.equal(catalog.page('',0,1000).length,100)
  const all=[0,60,120,180].flatMap(offset=>catalog.page('',offset,60))
  assert.equal(all[0].key,'k1')
  assert.equal(new Set(all.map(row=>row.key)).size,205)
  assert.equal(db.rows('SELECT COUNT(*) FROM receipts',[])[0][0],'205')
  const reads=[]
  const original=db.rows.bind(db)
  db.rows=(sql,args)=>{reads.push(sql);return original(sql,args)}
  const config=await catalog.start(owner,new BackupConfig(),assert.fail)
  const q=new BackupQueue({history:catalog},config,()=>{})
  assert.ok(!reads.some(sql=>/FROM receipts/.test(sql)&&!/COUNT/.test(sql)))
  assert.equal(q.historyCount('IMG'),204)
  assert.equal(q.history('',180,60).length,25)
  assert.equal(q.historyCount(),205)
  assert.ok(reads.at(-1).includes('LIMIT ? OFFSET ?'))
})

test('invalid and incomplete receipts never replace a verified one, missing markers supersede stale manual entries',async t=>{
  const {catalog,cfg}=await fixture(t)
  catalog.append(receipt())
  assert.throws(()=>catalog.append({...receipt(),targets:['/photo/a.jpg']}))
  assert.throws(()=>catalog.append({...receipt(),moving:true}))
  assert.equal(catalog.total,1)
  cfg.manual=[receipt()]
  catalog.save(cfg,false)
  catalog.append({...receipt(),status:'missing',targets:[]})
  assert.equal(catalog.total,0)
  const restarted=await catalog.start(owner,new BackupConfig())
  const q=new BackupQueue({history:catalog},restarted,()=>{})
  assert.equal(q.historyCount(),0)
  assert.equal(q.tasks()[0].status,'missing')
  catalog.append(receipt())
  assert.equal(catalog.total,1)
  assert.ok(catalog.lookup(['a']).records.has('a'))
})

test('album configuration and exclusions commit together and failures roll back',async t=>{
  const {catalog,cfg,db}=await fixture(t)
  Object.assign(cfg,{album:'camera',label:'Camera',newOnly:true,baseline:['a','b']})
  catalog.save(cfg,true)
  const run=db.run.bind(db)
  db.run=(sql,args)=>{
    if(sql.includes('INTO settings'))throw Error('full')
    run(sql,args)
  }
  cfg.baseline=['c']
  assert.throws(()=>catalog.save(cfg,true),/full/)
  db.run=run
  assert.deepEqual([...catalog.lookup(['a','b','c']).excluded].sort(),['a','b'])
  const config=await catalog.start(owner,new BackupConfig())
  assert.equal(config.newOnly,true)
  assert.deepEqual(config.baseline,[])
  assert.deepEqual(config.revisions,[])
  assert.throws(()=>catalog.save({...cfg,owner:'other'},true))
})

test('personal candidates survive a restart; even on a hit, verify the actual remote file',async t=>{
  const {catalog,db}=await fixture(t)
  let pages=0,folders=0,checks=0
  const source={page:async offset=>{pages++;return offset ? [] : [remote()]},
    folder:async id=>{folders++;assert.equal(id,9);return '/Camera'}}
  const verify=async (f,path)=>{checks++;assert.equal(path,'/home/Photos/Camera/a.jpg');return digest}
  for(let i=0;i<2;i++){
    const store=i ? new BackupCatalog(db) : catalog
    if(i)await store.start(owner,new BackupConfig())
    const index=new SpaceIndex(source,store)
    assert.ok(await index.scan([local()],()=>true))
    assert.ok(await index.find(local(),files,verify))
  }
  assert.equal(pages,2)
  assert.equal(folders,2)
  assert.equal(checks,2)
  assert.equal(db.rows('SELECT COUNT(*) FROM personal',[])[0][0],'1')
})

test('a stale path triggers a fresh lookup, handles a move, then removes deleted candidates',async t=>{
  const {catalog}=await fixture(t)
  catalog.cache([remote()],1)
  const fresh=remote(2,'a.jpg',15)
  let pages=0
  const source={page:async offset=>{pages++;return offset?[]:[fresh]},folder:async id=>id===9?'/Old':'/Moved'}
  const index=new SpaceIndex(source,catalog)
  await index.scan([local()],()=>true)
  assert.equal(pages,0)
  const copy=await index.find(local(),files,async(f,p)=>p.includes('Moved')?digest:'')
  assert.deepEqual(copy.targets,['/home/Photos/Moved/a.jpg'])
  assert.deepEqual(catalog.candidates(['a.jpg']).map(r=>r.id),[2])
  source.page=async()=>[]
  source.folder=async()=>{throw Error('old folder gone')}
  await index.scan([local()],()=>true)
  assert.equal(await index.find(local(),files,assert.fail),undefined)
  assert.deepEqual(catalog.candidates(['a.jpg']),[])
})

test('an incomplete scan never prunes a previous index or turns lookup errors into permission to upload',async t=>{
  const {catalog}=await fixture(t)
  catalog.cache([remote()],2)
  const source={page:async offset=>{if(offset)throw Error('offline');return [remote(2,'b.jpg')]},folder:async()=>'/Camera'}
  const index=new SpaceIndex(source,catalog)
  await assert.rejects(index.scan([local('b')],()=>true),/offline/)
  await assert.rejects(index.find(local('b'),[{...files[0],name:'b.jpg'}],assert.fail),/尚未/)
  assert.equal(catalog.candidates(['a.jpg']).length,1)
  await index.scan([local()],()=>true)
  await assert.rejects(index.find(local(),files,async()=>{throw Error('no permission')}), /no permission/)
  await assert.rejects(index.find(local(),files,async()=>''),/offline/)
  assert.equal(catalog.candidates(['a.jpg']).length,1)
})

test('mixed batches fetch only missing dates, prune just the completed range and retain other days',async t=>{
  const {catalog}=await fixture(t)
  const old=remote()
  const added={...local('b'),stamp:stamp+86400*30}
  const second={...remote(2,'b.jpg'),time:added.stamp}
  catalog.cache([old],1)
  const source={page:async(offset,ranges)=>{
    assert.ok(ranges.some(r=>r.start_time<=added.stamp && added.stamp<=r.end_time))
    assert.ok(!ranges.some(r=>r.start_time<=stamp && stamp<=r.end_time))
    return offset?[]:[second]
  },folder:async()=>'/Camera'}
  const index=new SpaceIndex(source,catalog)
  await index.scan([local(),added],()=>true)
  assert.equal(catalog.candidates(['a.jpg','b.jpg']).length,2)
  assert.ok(await index.find(local(),files,async()=>digest))
  assert.ok(await index.find(added,[{...files[0],name:'b.jpg'}],async()=>digest))
})

async function handset(t,n=121) {
  const {catalog,db}=await fixture(t)
  const h={rows:Array.from({length:n},(_,i)=>local('asset'+i)),seen:[],catalog,db}
  h.port={
    history:catalog,store:(cfg,reset)=>catalog.save(cfg,reset),close(){},wireless:()=>true,
    albums:async()=>[{name:'Camera',uri:'album',count:h.rows.length}],
    scan:async(uri,o,n)=>h.rows.slice(o,o+n),
    prepare:async item=>[{...files[0],name:item.name}],release(){},send:assert.fail,
    sync:{scan:async(items,go)=>go(0),remember(){},forget(){},find:async item=>{
      if(item.key===h.fail) throw Error('offline')
      h.seen.push(item.key)
      return {targets:['/home/Photos/Camera/'+item.name],checksum:digest,version:''}
    }}
  }
  h.open=async()=>{
    const cfg=await catalog.start(owner,new BackupConfig())
    h.q=new BackupQueue(h.port,cfg,view=>h.view=view)
  }
  h.start=async mode=>{
    if(mode==='auto') h.q.check()
    else {await h.q.chooseAlbum();h.q.enable(0,false,mode)}
    for(let i=0;i<100 && h.view.phase==='running';i++)await new Promise(r=>setTimeout(r,2))
    assert.notEqual(h.view.phase,'running')
  }
  await h.open()
  return h
}

test('indexed queue handles several pages, incrementals, forced rescan and interrupted rechecks across restart',async t=>{
  const h=await handset(t)
  await h.start('all')
  assert.equal(h.view.phase,'done',h.view.message)
  assert.equal(h.view.historyCount,121)
  assert.equal(h.seen.length,121)
  h.seen=[]
  await h.open()
  await h.start('auto')
  assert.equal(h.seen.length,0)
  await h.start('all')
  assert.equal(h.view.phase,'done')
  assert.equal(h.seen.length,0)
  h.rows=h.rows.map(r=>({...r,key:'edited'+r.key}))
  h.fail='editedasset62'
  await h.start('all')
  assert.equal(h.view.phase,'failed')
  assert.equal(h.seen.length,62)
  h.fail=''
  await h.open()
  await h.start('auto')
  assert.equal(h.view.phase,'done')
  assert.equal(h.seen.length,121)
  assert.equal(new Set(h.seen).size,121)
  assert.equal(h.catalog.total,242)
  assert.equal(h.db.rows('SELECT COUNT(*) FROM receipts',[])[0][0],'242')
  assert.ok(h.db.rows('SELECT config FROM settings',[])[0][0].length<1000)
})

test('only-new exclusions survive reopening without being treated as successful backups',async t=>{
  const h=await handset(t,501)
  await h.start('new')
  assert.equal(h.view.excluded,501)
  assert.equal(h.catalog.total,0)
  await h.open()
  h.rows.push(local('added'))
  await h.start('auto')
  assert.deepEqual(h.seen,['added'])
  assert.equal(h.view.excluded,501)
  assert.equal(h.catalog.total,1)
  await h.start('all')
  assert.equal(h.view.excluded,0)
  assert.equal(h.catalog.total,502)
  assert.equal(h.db.rows('SELECT COUNT(*) FROM membership',[])[0][0],'0')
})


test('10,000 revisions and candidates remain unique across repeated full scans, including binary digest keys',async t=>{
  const {catalog,db}=await fixture(t)
  for(let pass=1;pass<=3;pass++){
    db.begin()
    for(let i=0;i<10000;i+=500) {
      const page=[]
      for(let j=i;j<i+500;j++){
        const key=j.toString(16).padStart(64,'0')
        const name='IMG_'+j+'.jpg'
        const r=receipt(key,name)
        r.verifiedAt+=pass
        r.pass='1000-'+pass
        catalog.append(r)
        page.push(remote(j+1,name))
      }
      catalog.cache(page,pass)
    }
    catalog.finish([],pass)
    db.commit()
    assert.equal(catalog.total,10000)
    assert.deepEqual(db.rows('SELECT COUNT(*),MAX(length(rev)),MAX(length(digest)) FROM receipts',[]),[['10000','32','16']])
    assert.deepEqual(db.rows('SELECT COUNT(*) FROM personal',[]),[['10000']])
    assert.deepEqual(db.rows('SELECT COUNT(*) FROM directories',[]),[['1']])
    const key='0'.repeat(64)
    const newest=catalog.lookup([key]).records.get(key)
    assert.equal(newest.checksum,digest)
    assert.equal(newest.pass,'1000-'+pass)
    assert.deepEqual(newest.targets,['/home/Photos/Camera/IMG_0.jpg'])
  }
  assert.equal(db.rows('PRAGMA integrity_check',[])[0][0],'ok')
})

test('the persisted index can release its in-memory candidates without retaining a scan or losing matching hints',async t=>{
  const {catalog}=await fixture(t)
  const index=new SpaceIndex({page:async n=>n?[]:[remote()],folder:async()=>'/Camera'},catalog)
  await index.scan([local()],()=>true)
  index.release()
  await assert.rejects(index.find(local(),files,assert.fail),/尚未/)
  assert.equal(catalog.candidates(['a.jpg']).length,1)
})

test('WAL migration uses no uncommitted reads on a separate query connection', async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const root=mkdtempSync(join(tmpdir(),'mingphotos-db-'))
  const path=join(root,'test.db')
  const writer=new Sql(path)
  writer.handle.exec('PRAGMA journal_mode=WAL')
  const reader=new Sql(path)
  t.after(async()=>{await reader.close();await writer.close();rmSync(root,{recursive:true,force:true})})
  writer.rows=(sql,args)=>reader.rows(sql,args)
  const catalog=new BackupCatalog(writer)
  const old=Array.from({length:209},(_,i)=>JSON.stringify(receipt('legacy'+i)))
  old.push(JSON.stringify({...receipt('m'),moving:true,targets:['/home/Photos/A/m.jpg','/home/Photos/A/m.mp4']}))
  await catalog.start(owner,new BackupConfig(),()=>old.shift())
  assert.equal(catalog.previousOwner(),owner)
  assert.equal(catalog.total,210)
  assert.deepEqual(catalog.lookup(['m']).records.get('m').targets,['/home/Photos/A/m.jpg','/home/Photos/A/m.mp4'])
  assert.deepEqual(catalog.lookup(['legacy0']).records.get('legacy0').targets,receipt('legacy0').targets)
})

test('a 10k unchanged album reads metadata once, never exports, lists, hashes remotely or retains a 10k task',async t=>{
  const h=await handset(t,10000)
  h.db.begin()
  for(const r of h.rows) h.catalog.append(receipt(r.key))
  h.db.commit()
  let read=0, full=0
  h.port.scan=async(uri,offset,n)=>{
    const rows=h.rows.slice(offset,offset+n)
    read+=rows.length
    return rows
  }
  h.port.sync.scan=assert.fail
  h.port.prepare=assert.fail
  const lookup=h.catalog.lookup.bind(h.catalog)
  h.catalog.lookup=(keys,compact)=>{
    const batch=lookup(keys,compact)
    full+=batch.records.size
    return batch
  }
  await h.start('all')
  assert.equal(h.view.phase,'done')
  assert.equal(h.view.taskCount,0)
  assert.equal(read,10000)
  assert.ok(full<=240)
  full=read=0
  await h.start('auto')
  assert.equal(h.view.phase,'done')
  assert.equal(h.q.tasks().length,0)
  assert.equal(full,0)
  assert.equal(read,10000)
  assert.equal(h.seen.length,0)
})

test('25 stale motion hints refresh together, bounded by still dates, and every clip is verified',async t=>{
  const {catalog}=await fixture(t)
  const refs=Array.from({length:25},(_,i)=>({...local('live'+i),isMoving:true}))
  const rows=Array.from({length:1000},(_,i)=>({...remote(i+1,'live'+i+'.jpg',20),type:'live'}))
  catalog.cache(rows.map(r=>({...r,folder_id:10})),1)
  let pages=0,read=0,clips=0
  const index=new SpaceIndex({
    folder:async id=>id===20?'/after':'/before',
    page:async (o,days)=>{
      assert.ok(days.length)
      const part=rows.slice(o,o+500)
      pages++
      read+=part.length
      return part
    }
  },catalog)
  assert.ok(await index.scan(refs,()=>true))
  assert.equal(pages,0)
  for(const r of refs){
    const pair=[{...files[0],name:r.name},{...files[0],name:r.key+'.mp4'}]
    const hit=await index.find(r,pair,async(file,path)=>{
      if(file===pair[1])clips++
      return path.includes('/after/')?digest:''
    })
    assert.equal(hit.targets.length,2)
  }
  assert.deepEqual({pages,read,clips},{pages:3,read:1000,clips:25})
})

test('confirmed missing and legacy markers survive all, resume, restart and ordinary picker',async t=>{
  const h=await handset(t,2)
  h.port.pick=async()=>h.rows
  await h.start('all')
  h.port.sync.find=async()=>undefined
  await h.q.pick()
  await h.q.inspect()
  assert.equal(h.view.remaining,2)
  h.q.cancel()
  h.port.sync.scan=assert.fail
  h.port.prepare=assert.fail
  await h.open()
  await h.start('all')
  await h.start('auto')
  await h.q.pick()
  assert.equal(h.view.remaining,0)
  assert.deepEqual(h.view.rows.map(r=>r.status),['missing','missing'])
  await h.q.run()
  assert.equal(h.view.phase,'done')
  assert.equal(h.catalog.total,0)
  assert.equal(h.db.rows("SELECT COUNT(*) FROM receipts WHERE status='missing'",[])[0][0],'2')
})

test('only-new captures exact membership without Wi-Fi, including same-second edits and old imports',async t=>{
  const h=await handset(t,2)
  h.port.wireless=()=>false
  await h.start('new')
  assert.equal(h.seen.length,0)
  assert.equal(h.db.rows('SELECT COUNT(*) FROM membership',[])[0][0],'2')
  h.rows[0]={...h.rows[0],key:'edited'}
  h.rows.push({...local('old'),added:1},{...local('new'),added:Math.floor(Date.now()/1000)})
  h.port.wireless=()=>true
  await h.open()
  await h.start('auto')
  assert.deepEqual(h.seen,['edited','old','new'])
  assert.equal(h.view.excluded,1)
})

test('cancel does not claim success or auto-resume after a failed configuration write',async t=>{
  const h=await handset(t,1)
  h.port.wireless=()=>false
  await h.start('all')
  const store=h.port.store
  h.port.store=()=>{throw Error('full')}
  h.q.cancel()
  assert.equal(h.view.phase,'paused')
  assert.match(h.view.message,/未保存/)
  assert.equal(h.view.automatic,true)
  h.port.wireless=()=>true
  h.q.foreground(true)
  await h.q.run()
  assert.equal(h.seen.length,0)
  h.port.store=store
  h.q.cancel()
  assert.equal(h.view.phase,'cancelled')
  await h.open()
  h.q.check()
  assert.equal(h.view.automatic,false)
  assert.equal(h.seen.length,0)
})

test('automatic checks keep unfinished picks reachable, a verified preview reconciles just that selection',async t=>{
  const h=await handset(t,1)
  const selected=h.rows.slice()
  h.port.pick=async()=>selected
  h.fail=selected[0].key
  await h.q.pick()
  await h.q.run()
  assert.equal(h.view.phase,'failed')
  h.rows=[]
  await h.open()
  await h.start('resume')
  assert.equal(h.view.prior,true)
  assert.equal(h.view.remaining,1)
  h.fail=''
  await h.q.pick(false,true)
  await h.q.inspect()
  await h.q.run()
  await h.open()
  assert.equal(h.view.remaining,0)
  assert.equal(h.q.tasks()[0].status,'skipped')
  assert.equal(h.catalog.total,1)
})

test('an interrupted starting snapshot can never exclude later arrivals on restart',async t=>{
  const h=await handset(t,2)
  const scan=h.port.scan
  h.port.scan=async (...args)=>{
    const batch=await scan(...args)
    if (h.rows.length===2) h.rows.push(local('late'))
    return batch
  }
  await h.start('new')
  assert.match(h.view.message,/起点未记录/)
  h.port.scan=scan
  await h.open()
  await h.start('auto')
  assert.equal(h.seen.length,0)
  assert.equal(h.db.rows('SELECT COUNT(*) FROM membership',[])[0][0],'0')
  await h.start('all')
  assert.deepEqual(h.seen,['asset0','asset1','late'])
})

test('manual and album fallbacks after an interrupted restore never bypass a suppressed version',async t=>{
  const h=await handset(t,1)
  h.port.pick=async()=>h.rows
  await h.start('all')
  h.port.sync.find=async()=>undefined
  await h.q.pick()
  await h.q.inspect()
  let sends=0
  h.port.send=async()=>{sends++;throw Error('quota')}
  await h.q.run()
  assert.equal(h.view.phase,'failed')
  assert.equal(sends,1)
  await h.open()
  await h.start('auto')
  assert.equal(h.view.phase,'done')
  await h.q.pick()
  assert.equal(h.view.remaining,0)
  assert.equal(sends,1)
})
