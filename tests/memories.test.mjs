import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { framePeople, PhotoCrop } from '../entry/src/main/ets/core/Framing.ts'
import { AccessDeniedError, Frame, sampleFrames } from '../entry/src/main/ets/core/Library.ts'
import { alignPool, archiveOffsets, calendarDay, momentQueue, momentSlot, moments, nextMoment, yearsAgo, desktopCandidates } from '../entry/src/main/ets/core/Memories.ts'

const stamp = (y, m, d, h = 23) => Date.UTC(y, m - 1, d, h, 58) / 1000
const now = new Date(2026, 11, 26, 0, 10)
const frame = (id, date, options = {}) => Object.assign(new Frame(), { id, stamp: date, ...options })

test('anniversaries use the Photos wall clock, ignore today and never invent a leap day', () => {
  assert.equal(yearsAgo(stamp(2023, 12, 26), now), 3)
  assert.equal(yearsAgo(stamp(2026, 12, 26), now), 0)
  assert.equal(yearsAgo(stamp(2023, 12, 25), now), 0)
  assert.equal(yearsAgo(stamp(2027, 12, 26), now), 0)
  assert.equal(yearsAgo(0, now), 0)
  assert.equal(yearsAgo(NaN, now), 0)
  assert.equal(yearsAgo(stamp(2024, 2, 29), new Date(2028, 1, 29)), 4)
  assert.equal(yearsAgo(stamp(2024, 2, 29), new Date(2026, 2, 1)), 0)
  assert.equal(calendarDay(new Date(2026, 2, 9)) - calendarDay(new Date(2026, 2, 8)), 1)
})

test('moments prefer anniversaries, skip bursts, recently shown IDs and non-personal images', () => {
  const recent = frame(1, stamp(2026, 12, 26), {kind:'live'})
  const same = frame(2, recent.stamp), other = frame(3, stamp(2026, 10, 1))
  const past = frame(4, stamp(2025, 12, 26)), old = frame(5, stamp(2024, 7, 9))
  const rows = [recent,same,other,old,past,old,frame(6,past.stamp,{team:true}),frame(7,past.stamp,{kind:'video'}),
    frame(8,past.stamp,{portrait:true}),frame(9,past.stamp,{sharedAlbum:1}),frame(10,0),...sampleFrames(now)]
  const selected = desktopCandidates(rows,now,[{key:old.key()}])
  assert.equal(selected[0],past)
  assert.ok(selected.slice(1,3).includes(other))
  assert.equal(selected.at(-1),old)
  assert.deepEqual(new Set(selected),new Set([past,recent,same,other,old]))
  assert.deepEqual(desktopCandidates(sampleFrames(now),now,[]),[])
  assert.equal(moments(sampleFrames(now),false,now).length,5)
  assert.deepEqual(moments(rows,true,now),[rows[6]])
})

test('local slots cover nine distinct groups in three days, including recovery after skipped callbacks', () => {
  const times = [8,12,18].flatMap(h=>[0,1,2].map(d=>new Date(2026,11,26+d,h,30))).sort((a,b)=>a-b)
  const cache=Array.from({length:45},(_,i)=>({key:'p'+(i+1),stamp:stamp(2021,12,26)}))
  const first=times[0]
  const pool=alignPool(cache,first)
  const shown=[]
  for(const [i,at] of times.entries()){
    assert.equal(momentSlot(at),momentSlot(first)+i)
    assert.equal(momentSlot(new Date(at.getTime()-1)),momentSlot(at)-1)
    assert.equal(nextMoment(new Date(at.getTime()-1)),at.getTime())
    const group=momentQueue(pool,at).slice(0,5)
    assert.deepEqual(group,cache.slice(i*5,i*5+5))
    assert.deepEqual(momentQueue(pool,new Date(nextMoment(at)-1)).slice(0,5),group)
    shown.push(...group)
  }
  assert.equal(new Set(shown).size,45)
  assert.deepEqual(momentQueue(pool,new Date(2026,11,29,8,30)).slice(0,5),cache.slice(0,5))
  cache[1].stamp=stamp(2019,6,1)
  cache[0].stamp=stamp(2019,6,1)
  assert.equal(momentQueue(pool,first)[0],cache[2])
})

test('smaller caches repeat only as needed between consecutive groups',()=>{
  const morning=new Date(2026,11,26,8,30),noon=new Date(2026,11,26,12,30)
  for(let count=1;count<=45;count++){
    const cache=Array.from({length:count},(_,i)=>({key:'p'+(i+1),stamp:stamp(2026,10,1)}))
    const today=momentQueue(cache,morning).slice(0,5)
    const next=momentQueue(cache,noon).slice(0,5)
    assert.equal(new Set(today.concat(next)).size,Math.min(count,10))
    if(count>1)assert.notEqual(today[0],next[0])
  }
})

test('historical candidates use at most two non-overlapping pages and vary by year and month',()=>{
  const years=[2026,2025,2024,2023].map(year=>({year,months:[12,6].map(month=>({month,count:144}))}))
  const offsets=archiveOffsets(years,72,now)
  assert.equal(offsets.length,2)
  assert.ok(offsets[0]>=288 && offsets[0]%288<144)
  assert.notEqual(Math.floor(offsets[0]/288),Math.floor(offsets[1]/288))
  assert.notDeepEqual(offsets,archiveOffsets(years,72,new Date(2026,11,29)))
  assert.deepEqual(archiveOffsets([],72,now),[])
})

// Exercise the actual form lifecycle and persistent app/card handoff. Only
// platform boundaries are substituted. The fixture never logs in to a NAS.
const sent = new Map()
const locks = new Set()
let nas
const io = {
  copyFile: async (from,to)=>fs.copyFileSync(from,to),
  accessSync: fs.existsSync, statSync: fs.statSync, mkdirSync: fs.mkdirSync, listFileSync: fs.readdirSync,
  unlinkSync: fs.unlinkSync, renameSync: fs.renameSync, readTextSync: p => fs.readFileSync(p, 'utf8'),
  OpenMode: {READ_ONLY: fs.constants.O_RDONLY, CREATE:fs.constants.O_CREAT, READ_WRITE:fs.constants.O_RDWR},
  openSync: (p, flags) => {
    let acquired=false
    return {fd:fs.openSync(p, flags),tryLock(){
      if (locks.has(p)) throw Error('busy')
      locks.add(p);acquired=true
    },unlock(){ if(acquired)locks.delete(p) }}
  }, closeSync: file => fs.closeSync(file.fd)
}
globalThis.zhencangMemoryKit = {
  image: {PixelMapFormat:{RGBA_8888:3}},faceDetector:{},
  fileIo: io,
  readLogin:async()=>nas?.login,
  Wire:class {
    post(url,headers,body){
      const args=new URLSearchParams(body)
      if(args.get('api').startsWith('SYNO.FotoTeam.')||args.get('api').includes('Sharing')||
        args.has('album_id')||args.has('passphrase')||args.get('api').endsWith('.Album')){
        nas.extra.push(args)
        return nas.shared(args)
      }
      return nas.post(args)
    }
    bytesWithCancel(url,headers,body) {
      assert.equal(new URL(url).search,'')
      return {promise:nas.bytes(new URLSearchParams(body))}
    }
    bytes(url){return nas.bytes(new URL(url).searchParams)}
    close(){nas.closed++}
  },
  FormExtensionAbility: class {},
  formInfo: {FormDimension:{Dimension_2_4:3},FormLocation:{DESKTOP:0},FormParam:{DIMENSION_KEY:'dim',WIDTH_KEY:'width',HEIGHT_KEY:'height',IDENTITY_KEY:'id', NAME_KEY:'name', TEMPORARY_KEY:'temp',FORM_LOCATION_KEY:'location'}},
  formBindingData: {createFormBindingData: payload => payload},
  formProvider: {
    updateForm: async (id, payload) => sent.set(id, payload),
    getPublishedRunningFormInfoById: async id => ({formId:id, formName:'HistoryCard'})
  },
  saveFile: (p, bytes) => fs.writeFileSync(p, typeof bytes === 'string' ? bytes : Buffer.from(bytes)),
  discard: p => { try { fs.unlinkSync(p) } catch {} },
  saveFileAsync: async (p, bytes) => fs.writeFileSync(p, typeof bytes === 'string' ? bytes : Buffer.from(bytes)),
  discardAsync: async p => { try { fs.unlinkSync(p) } catch {} }
}
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@kit.') || ['../core/Media','../core/VaultStore','../core/Wire'].includes(spec)) return {url:'mock:memory', shortCircuit:true}
    if (spec.startsWith('.') && !path.extname(spec)) {
      const ext = ['./Picks','./Recommendations','./CardSource','./Focus'].includes(spec) ? '.ets' : '.ts'
      return {url:new URL(spec+ext, ctx.parentURL).href, shortCircuit:true}
    }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url === 'mock:memory') return {format:'module', shortCircuit:true, source:
      'export const { image, faceDetector, fileIo, readLogin, Wire, FormExtensionAbility, formInfo, formBindingData, formProvider, saveFile, discard, saveFileAsync, discardAsync } = globalThis.zhencangMemoryKit; export const Library = {}, Want = {}'}
    if (url.endsWith('.ets')) return {format:'module', shortCircuit:true,
      source:stripTypeScriptTypes(fs.readFileSync(new URL(url), 'utf8'))}
    return next(url, ctx)
  }
})

const { Picks } = await import('../entry/src/main/ets/widget/Picks.ets')
const { default: Form } = await import('../entry/src/main/ets/widget/MomentForm.ets')
const jpeg = fs.readFileSync(new URL('../entry/src/main/resources/rawfile/scene2.jpg', import.meta.url))
const media = {data: async () => jpeg}
const setup = t => {
  sent.clear()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhencang-widgets-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const book = new Picks(root)
  book.enter('account-one')
  const form = new Form()
  form.context = {filesDir:root,cacheDir:root}
  t.after(()=>form.onStop())
  const date = new Date()
  const today = stamp(date.getFullYear(), date.getMonth()+1, date.getDate())
  // 28 calendar years handles a test run on a leap day as well.
  const past = stamp(date.getFullYear()-28, date.getMonth()+1, date.getDate())
  return {root, book, form, today, past}
}

test('two widgets receive independent payloads, removal and logout', async t => {
  const {root,book,form,today,past}=setup(t)
  assert.equal(form.onAddForm({parameters:{id:'30',name:'MemoryCard'}}).title,'精彩时刻')
  assert.equal(form.onAddForm({parameters:{id:'31',name:'HistoryCard'}}).title,'精选')
  await book.toggle(frame(1,today),media)
  assert.equal(sent.get('31').pick,'p1')
  assert.equal(sent.has('30'),false)
  await book.toggle(frame(2,past),media)
  assert.deepEqual(JSON.parse(sent.get('31').slides).map(x=>x.pick),['p2','p1'])
  form.onUpdateForm('30')
  assert.equal(sent.get('30').photo,'')
  form.onRemoveForm('30')
  sent.delete('30')
  book.remove('p2')
  assert.equal(sent.get('31').pick,'p1')
  assert.equal(sent.has('30'),false)
  book.clear()
  assert.equal(sent.get('31').pick,'curate')
  assert.equal(new Picks(root).items().length,0)
  assert.deepEqual(fs.readdirSync(path.join(root,'desk')),['card_31'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'desk/card_31'))).manual,true)
})

test('MatePad wraps a widget click in a message envelope and changes only the originating card', async t => {
  const {book, form, today, past} = setup(t)
  form.onAddForm({parameters:{id:'19', name:'HistoryCard'}})
  form.onAddForm({parameters:{id:'20', name:'HistoryCard'}})
  await book.toggle(frame(1, today), media)
  await book.toggle(frame(2, past), media)
  const next = {action:'next', current:'p2'}
  for (const msg of [{action:'router', params:next}, {action:'message'}, {action:'message', params:null},
    {action:'message', params:{action:'other', current:'p2'}}, {action:'message', params:{action:'next', current:2}}]) {
    form.onFormEvent('19', JSON.stringify(msg))
    assert.equal(sent.get('19').pick, 'p2')
  }
  form.onFormEvent('19', JSON.stringify({action:'message', params:next}))
  assert.equal(sent.get('19').pick, 'p1')
  assert.equal(sent.get('20').pick, 'p2')
  form.onUpdateForm('19')
  assert.equal(sent.get('19').pick, 'p1')
  form.onFormEvent('19', JSON.stringify({action:'message', params:{...next,current:'p1'}}))
  assert.equal(sent.get('19').pick, 'p2')
})

test('account switch discards pending thumbnail. Corrupt choices and unknown card IDs cannot read arbitrary files', async t => {
  const {root, book, form, today} = setup(t)
  let complete
  const pending = new Promise(resolve => { complete = resolve })
  const change = book.toggle(frame(22, today), {data:async () => pending})
  book.enter('account-two')
  complete(jpeg)
  await assert.rejects(() => change, /重新选择/)
  assert.deepEqual(book.items(), [])
  const choices = path.join(root, 'desk/choices.json')
  fs.writeFileSync(choices, JSON.stringify({owner:'account-two',items:[
    {stamp:today,id:22,key:'p22',file:'../private.jpg'}
  ]}))
  assert.equal(new Picks(root).openBinding().data.photo, '')
  form.onFormEvent('../sneak', '{"action":"next","current":"p22"}')
  form.onUpdateForm('../sneak')
  form.onFormEvent('99','{"action":"next","current":"p22"}')
  assert.equal(sent.size, 0)
})

test('legacy HistoryCard registrations upgrade to curated, broken previews are skipped, demo cannot refresh them', async t => {
  const {root, book, form, today} = setup(t)
  fs.writeFileSync(path.join(root, 'desk/card_17'), JSON.stringify({history:true}))
  await book.toggle(frame(1, today), media)
  await book.toggle(frame(2, today), media)
  assert.equal(JSON.parse(sent.get('17').slides).length,2)
  const first = sent.get('17')
  fs.unlinkSync(path.join(root, 'desk', first.photo))
  form.onUpdateForm('17')
  const remaining = sent.get('17')
  assert.notEqual(remaining.pick, first.pick)
  assert.equal(remaining.slides, '')
  const demo = new Picks(root, true)
  demo.enter('demo')
  demo.track('17',false)
  await demo.toggle(sampleFrames(new Date())[1], media)
  demo.update('17')
  assert.equal(sent.get('17'), remaining)
})

test('both home-screen form definitions keep phone and wide sizes and daily updates', () => {
  const config = JSON.parse(fs.readFileSync(new URL('../entry/src/main/resources/base/profile/form_config.json', import.meta.url)))
  assert.deepEqual(config.forms.map(x => x.name), ['MemoryCard','HistoryCard'])
  for (const form of config.forms) {
    assert.deepEqual(form.supportDimensions, ['2*2','2*4'])
    assert.equal(form.updateEnabled, true)
    assert.equal(form.scheduledUpdateTime, '08:30')
    assert.equal(form.multiScheduledUpdateTime,form.name==='MemoryCard'?'08:30,12:30,18:30':undefined)
  }
})

test('manager previews register only on pin and recover the right mode after an extension restart', async t => {
  const {root, book, form, today} = setup(t)
  await book.toggle(frame(102, today), media)
  const preview = id => form.onAddForm({parameters:{id, name:'HistoryCard', temp:true}})
  assert.equal(preview('27').pick, 'p102')
  form.onUpdateForm('27')
  assert.equal(sent.get('27').title, '精选')
  assert.ok(!book.registered('27'))
  form.onCastToNormalForm('27')
  assert.ok(book.registered('27'))
  assert.equal(sent.get('27').pick, 'p102')
  preview('28')
  const next = new Form()
  next.context = {filesDir:root}
  next.onCastToNormalForm('28')
  await Promise.resolve()
  assert.ok(book.registered('28'))
  assert.equal(sent.get('28').title, '精选')
  assert.equal(sent.get('28').pick, 'p102')
  next.onRemoveForm('28')
  assert.ok(!book.registered('28'))
})

test('a long curated carousel continues from the visible slide without network or dropped photos', async t => {
  const {book,form,today,past}=setup(t)
  for(let i=1;i<=24;i++)await book.toggle(frame(i,i<=2?past:today),media)
  await assert.rejects(book.toggle(frame(25,today),media),/24/)
  let data=form.onAddForm({parameters:{id:'32',name:'HistoryCard'}})
  const seen=new Set()
  for(let n=0;n<8;n++){
    const slides=JSON.parse(data.slides)
    assert.equal(slides.length,5)
    assert.equal(data.more,slides.at(-1).pick)
    assert.equal(data.startIndex,1)
    assert.equal(data.pick,slides[data.startIndex].pick)
    assert.equal(data.previous,slides[0].pick)
    assert.deepEqual(Object.keys(data.formImages),slides.map(s=>s.photo))
    for(const s of slides.slice(data.startIndex)){seen.add(s.pick);assert.equal(s.title,'精选')}
    const last=data.more
    form.onFormEvent('32',JSON.stringify({action:'message',params:{action:'batch',current:last}}))
    data=sent.get('32')
    assert.equal(data.pick,last)
  }
  assert.equal(seen.size,24)
  form.onFormEvent('32',JSON.stringify({action:'next',current:'p1'}))
  assert.equal(sent.get('32').pick,'p24')
  book.remove('p2')
  assert.ok(JSON.parse(sent.get('32').slides).every(s=>s.pick!=='p2'))
  book.clear()
  assert.equal(sent.get('32').slides,'')
  assert.equal(sent.get('32').photo,'')
  assert.deepEqual(sent.get('32').formImages,{})
})

test('vertical paging crosses curated windows in either direction without repeating, losing a neighbor or touching the NAS',async t=>{
  const {book,form,today}=setup(t)
  const other=form.onAddForm({parameters:{id:'33',name:'HistoryCard'}})
  assert.equal(other.photo,'')
  for(let count=1;count<=24;count++){
    await book.toggle(frame(count,today),media)
    const id=String(700+count)
    let data=form.onAddForm({parameters:{id,name:'HistoryCard'}})
    const otherCard=sent.get('33')
    assert.equal(data.pick,'p'+count)
    if(count<=5){
      assert.equal(data.previous,'')
      assert.equal(data.more,'')
      assert.equal(data.startIndex,0)
      if(count===1)assert.equal(data.slides,'')
      continue
    }
    const order=book.items().map(p=>p.key)
    let step=0, index=data.startIndex
    for(const direction of [-1,1,1,-1,-1,-1,1,...Array(count+3).fill(1),...Array(count+3).fill(-1)]){
      const slides=JSON.parse(data.slides)
      assert.equal(slides.length,5)
      assert.equal(new Set(slides.map(s=>s.pick)).size,5)
      index+=direction
      step=(step+direction+count)%count
      assert.equal(slides[index].pick,order[step])
      if(index===0||index===4){
        const current=index===0?data.previous:data.more
        assert.equal(current,order[step])
        const action=index===0?'previous':'batch'
        form.onFormEvent(id,JSON.stringify({action:'message',params:{action,current}}))
        data=sent.get(id)
        index=data.startIndex
        assert.equal(index,direction<0?3:1)
        assert.equal(data.pick,order[step])
        assert.equal(JSON.parse(data.slides)[index].pick,data.pick)
      }
    }
    assert.equal(sent.get('33'),otherCard)
    form.onRemoveForm(id)
  }
})

test('empty, oversized and unreadable local previews cannot block other slides', async t=>{
  const {book,form,today}=setup(t)
  for(let i=1;i<=5;i++)await book.toggle(frame(i,today),media)
  const all=book.items()
  fs.truncateSync(book.pathFor(all[0]),0)
  fs.truncateSync(book.pathFor(all[1]),1500001)
  const open=io.openSync
  io.openSync=(file,flags)=>{
    if(file===book.pathFor(all[2]))throw new Error('unreadable')
    return open(file,flags)
  }
  t.after(()=>{io.openSync=open})
  const data=form.onAddForm({parameters:{id:'42',name:'HistoryCard'}})
  assert.deepEqual(JSON.parse(data.slides).map(s=>s.pick),all.slice(3).map(p=>p.key))
  const descriptors=Object.values(data.formImages)
  assert.equal(descriptors.length,2)
  form.onRemoveForm('42')
  for(const fd of descriptors)assert.throws(()=>fs.fstatSync(fd),{code:'EBADF'})
})

test('all carousel image files close on binding and platform failures', async t=>{
  const {book,form,today}=setup(t)
  for(let i=1;i<=6;i++)await book.toggle(frame(i,today),media)
  const {formBindingData,formProvider}=globalThis.zhencangMemoryKit
  const create=formBindingData.createFormBindingData
  const update=formProvider.updateForm
  const open=io.openSync, close=io.closeSync
  const live=new Set()
  io.openSync=(file,flags)=>{const f=open(file,flags);live.add(f.fd);return f}
  io.closeSync=f=>{live.delete(f.fd);close(f)}
  t.after(()=>{io.openSync=open;io.closeSync=close;formBindingData.createFormBindingData=create;formProvider.updateForm=update})
  const add=()=>form.onAddForm({parameters:{id:'22',name:'HistoryCard'}})
  formBindingData.createFormBindingData=()=>{throw new Error('bad binding')}
  assert.throws(add,/bad binding/)
  assert.equal(live.size,0)
  formBindingData.createFormBindingData=create
  add()
  assert.equal(live.size,5)
  add()
  assert.equal(live.size,5)
  formProvider.updateForm=async()=>{throw new Error('unavailable')}
  form.onUpdateForm('22')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(live.size,0)
  add()
  form.onStop()
  assert.equal(live.size,0)
})

const ready = async form => {
  for(let i=0;i<100 && form.filling;i++)await new Promise(resolve=>setTimeout(resolve,2))
  assert.ok(!form.filling)
}
function remote(t) {
  const harness=setup(t)
  const {book,root,today}=harness
  const host='https://photos.example.test:5001', account='fixture'
  const owner=JSON.stringify([host,'',account])
  const address={host,ip:'',account,owner}
  fs.writeFileSync(path.join(root,'address.json'),JSON.stringify(address))
  book.enter(owner)
  const rows=Array.from({length:18},(_,i)=>({id:i+1,time:today-86400*i,type:'photo',
    additional:{thumbnail:{unit_id:100+i,cache_key:'v1'}}}))
  nas={lists:[],images:[],extra:[],shared:async()=>({success:true,data:{list:[]}}),closed:0,login:{session:{sid:'fixture',token:''}},
    async post(body){
      nas.lists.push(body.get('api')+':'+body.get('method')+':'+body.get('offset'))
      return {success:true,data:{list:rows}}
    },
    async bytes(query){
      nas.images.push(query.get('api')+':'+query.get('size'))
      return jpeg.buffer.slice(jpeg.byteOffset,jpeg.byteOffset+jpeg.length)
    }
  }
  const manifest=path.join(root,'desk/recommendations.json')
  const read=()=>JSON.parse(fs.readFileSync(manifest))
  const stale=()=>{
    const data=read()
    data.updated=Date.now()-73*3600000
    data.attempted=0
    fs.writeFileSync(manifest,JSON.stringify(data))
  }
  const add=(id='40')=>harness.form.onAddForm({parameters:{id,name:'MemoryCard'}})
  return {...harness,owner,address,rows,read,stale,manifest,add}
}

test('pinned automatic card fills without UI and shares bounded cache across restarts, swipes and other cards',async t=>{
  const {form,book,add,root,read,stale,today}=remote(t)
  const preview=form.onAddForm({parameters:{id:'40',name:'MemoryCard',temp:true}})
  assert.equal(preview.photo,'')
  form.onUpdateForm('40')
  form.onAddForm({parameters:{id:'49',name:'HistoryCard'}})
  await book.toggle(frame(90,today,{team:true}),media)
  assert.equal(nas.lists.length,0)
  assert.equal(sent.get('49').pick,'s90')
  form.onCastToNormalForm('40')
  add('41')
  const other=new Form()
  other.context=form.context
  other.onUpdateForm('40')
  await Promise.all([ready(form),ready(other)])
  assert.deepEqual(nas.lists,['SYNO.Foto.Browse.Item:list_with_filter:0'])
  assert.deepEqual(nas.images,Array(18).fill('SYNO.Foto.Thumbnail:sm'))
  assert.equal(nas.closed,1)
  assert.deepEqual(nas.extra.map(a=>a.get('api')),['SYNO.FotoTeam.Browse.Item','SYNO.Foto.Sharing.Misc'])
  assert.equal(read().items.length,18)
  assert.doesNotMatch(JSON.stringify(read()),/"sid"|"token"|"password"|filename/i)
  for(const id of ['40','41']){
    const data=sent.get(id)
    assert.equal(data.title,'精彩时刻')
    assert.equal(data.more,'')
    assert.equal(data.previous,'')
    assert.equal(data.startIndex,0)
    assert.equal(JSON.parse(data.slides).length,5)
    assert.ok(JSON.parse(data.slides).every(s=>s.pick.startsWith('p')))
  }
  const current=sent.get('40').pick
  const reopened=new Form()
  reopened.context=form.context
  reopened.onFormEvent('40',JSON.stringify({action:'next',current}))
  assert.notEqual(sent.get('40').pick,current)
  reopened.onUpdateForm('40')
  await ready(reopened)
  assert.equal(nas.lists.length,1)
  assert.equal(nas.images.length,18)
  for(let i=0;i<5;i++){
    stale()
    form.onUpdateForm('40')
    await ready(form)
    const files=fs.readdirSync(path.join(root,'desk')).filter(f=>f.startsWith('auto_'))
    assert.equal(files.length,18)
    assert.deepEqual(new Set(files),new Set(read().items.map(p=>p.file)))
    assert.ok(files.reduce((n,file)=>n+fs.statSync(path.join(root,'desk',file)).size,0)<=45*512*1024)
    assert.equal(nas.images.length,18)
  }
  form.onRemoveForm('40')
  assert.equal(book.recommendations().length,18)
  form.onRemoveForm('41')
  assert.deepEqual(book.recommendations(),[])
  assert.equal(book.items()[0].key,'s90')
  assert.equal(fs.readdirSync(path.join(root,'desk')).filter(f=>f.startsWith('auto_')).length,0)
})

test('a scheduled refresh stays local for 72 hours with several photos, 24 hours with just one',async t=>{
  const {form,add,manifest,read}=remote(t)
  add()
  await ready(form)
  const initial=read()
  assert.equal(initial.items.length,18)
  for(const [size,hours] of [[5,72],[1,24]]){
    const data=read()
    data.items=data.items.slice(0,size)
    data.updated=Date.now()-hours*3600000+60000
    data.attempted=0
    fs.writeFileSync(manifest,JSON.stringify(data))
    const before=nas.lists.length
    form.onUpdateForm('40')
    await ready(form)
    assert.equal(nas.lists.length,before)
    data.updated-=120000
    fs.writeFileSync(manifest,JSON.stringify(data))
    form.onUpdateForm('40')
    await ready(form)
    assert.equal(nas.lists.length,before+1)
  }
})

test('no session, missing address, demo, or wrong owner cannot fetch. Expiry preserves local slides and backs off', async t=>{
  const {form,root,book,add,address,stale}=remote(t)
  const login=nas.login
  nas.login={password:'ignored'}
  add()
  await ready(form)
  nas.login=login
  fs.unlinkSync(path.join(root,'address.json'))
  form.onUpdateForm('40')
  await ready(form)
  fs.writeFileSync(path.join(root,'address.json'),JSON.stringify({...address,account:'different',owner:undefined}))
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.lists.length,0)
  fs.writeFileSync(path.join(root,'address.json'),JSON.stringify(address))
  form.onUpdateForm('40')
  await ready(form)
  const photos=sent.get('40').slides
  assert.ok(photos)
  stale()
  nas.post=async body=>{nas.lists.push(body.get('method'));return {success:false,error:{code:119}}}
  form.onUpdateForm('40')
  await ready(form)
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.lists.length,2)
  assert.equal(nas.images.length,18)
  assert.equal(sent.get('40').slides,photos)
  book.enter('demo')
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.lists.length,2)
  assert.equal(sent.get('40').photo,'')
})

test('autonomous selection reuses only validated personal browser thumbnails and refreshes without redownloading',async t=>{
  const {form,owner,root,add,rows,read,stale}=remote(t)
  rows.splice(5)
  const dir=path.join(root,'thumbs-v1')
  fs.mkdirSync(dir)
  const items=rows.map((row,i)=>{
    const file='100-1-'+i+'.img'
    fs.writeFileSync(path.join(dir,file),jpeg)
    return {file,size:jpeg.length,key:'0:p'+row.id+':'+(100+i)+':v1:sm'}
  })
  fs.writeFileSync(path.join(dir,'index.json'),JSON.stringify({owner,items}))
  add()
  await ready(form)
  assert.equal(read().items.length,5)
  assert.equal(nas.images.length,0)
  stale()
  rows[0].additional.thumbnail.cache_key='v2'
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.images.length,1)
  assert.ok(read().items.some(p=>p.version==='100:v2'))
  assert.ok(!read().items.some(p=>p.version==='100:v1'))
})

test('logout and removing the last automatic card invalidate pending work, including a second process',async t=>{
  for (const action of ['logout','remove','switch']) {
    const {form,book,root,add}=remote(t)
    let done
    const blocked=new Promise(resolve=>{done=resolve})
    nas.bytes=async()=>blocked
    add()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(nas.lists.length,1)
    if(action==='remove')form.onRemoveForm('40')
    else if(action==='switch') book.enter('other')
    else book.clear()
    done(jpeg.buffer.slice(jpeg.byteOffset,jpeg.byteOffset+jpeg.length))
    await ready(form)
    assert.deepEqual(new Picks(root).recommendations(),[])
    assert.equal(fs.readdirSync(path.join(root,'desk')).filter(f=>f.startsWith('auto_')).length,0)
    assert.ok(!sent.get('40')?.photo)
  }
})

test('published registrations recover after reinstall. Only automatic cards permit prefetch',async t=>{
  const {book,form,owner}=remote(t)
  const api=globalThis.zhencangMemoryKit.formProvider
  t.after(()=>delete api.getPublishedRunningFormInfos)
  const published=[{formId:'51',formName:'HistoryCard'},{formId:'999',formName:'Other'}]
  api.getPublishedRunningFormInfos=async()=>published
  assert.equal(await book.syncPublished(),false)
  assert.equal(sent.get('51').title,'精选')
  assert.equal(book.registered('999'),false)
  published.push({formId:'52',formName:'MemoryCard'})
  assert.equal(await book.syncPublished(),true)
  assert.equal(sent.get('52').title,'精彩时刻')
  assert.equal(nas.lists.length,0)
  form.onUpdateForm('52')
  await ready(form)
  assert.equal(nas.lists.length,1)
  assert.equal(sent.get('51').photo,'')
  assert.equal(new Picks(form.context.filesDir).store.owner,owner)
})

test('cards and the visible story keep eight-second autoplay without a refresh or next button',()=>{
  for(const page of ['widget/pages/Card','views/Desk']){
    const ui=fs.readFileSync(new URL('../entry/src/main/ets/'+page+'.ets',import.meta.url),'utf8')
    assert.match(ui,/\.interval\(8000\)/)
    assert.doesNotMatch(ui,/ic_reload|换一张|showNext\(|canSkip/)
    if(page==='views/Desk'){
      assert.match(ui,/\.vertical\(false\)\.disableSwipe\(this.paused \|\| this.photos.length < 2\)/)
      assert.match(ui,/\.onClick\(\(\) => this.showCandidate\(\)\)/)
    }else{
      assert.match(ui,/\.vertical\(true\)\.disableSwipe\(false\)\.index\(this.startIndex\)/)
      assert.match(ui,/\.onAnimationEnd\(/)
      assert.match(ui,/action: 'router'.*params: \{pick: pick\}/)
      assert.match(ui,/action:'previous', current:this.previous/)
      assert.match(ui,/action:'batch', current:this.more/)
    }
  }
})

test('the one visible story opens and selects the current image, independent of the manual grid',async()=>{
  const desk=fs.readFileSync(new URL('../entry/src/main/ets/views/Desk.ets',import.meta.url),'utf8')
  assert.doesNotMatch(desk,/今日推荐|历史上的今天|ToggleType|openFormManager/)
  const methods=['rebuild','displayed','candidate','toggleCandidate','showCandidate','choose','selectionChanged'].map(name=>{
    const start=desk.indexOf('  '+(name==='selectionChanged'?'':'private ')+name+'(')
    assert.notEqual(start,-1)
    return desk.slice(start,desk.indexOf('\n  }',start)+4)
  })
  const source=stripTypeScriptTypes('export default function create(moments,momentQueue,Frame,batchSize){return new class {\n'+methods.join('\n')+'\n}}')
  const {default:create}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
  const actions=[]
  const view=create(moments,momentQueue,Frame,5)
  Object.assign(view,{frames:sampleFrames(now),team:false,now,recent:[],photos:[],recommendations:[],
    storyFeed:{update:rows=>actions.push(rows.length)},openFrame:f=>actions.push(f.key()),
    onToggle:f=>actions.push(f.key()),load:()=>actions.push('picker')})
  view.rebuild(false)
  assert.deepEqual(actions,[5])
  const next=view.photos[1]
  view.displayed(1)
  view.showCandidate()
  view.toggleCandidate()
  assert.deepEqual(actions.slice(-2),[next.key(),next.key()])
  view.displayed(12)
  view.rebuild()
  assert.equal(view.candidate(),next)
  view.recommendations=alignPool([{key:'a5_p1',sharedAlbum:5,team:false,id:1,file:'f',stamp:stamp(2024,10,3)}],now)
  view.open=p=>actions.push('open '+p.key)
  view.rebuild(false)
  assert.equal(view.photos.length,1)
  view.showCandidate()
  assert.equal(actions.at(-1),'open a5_p1')
  view.choose()
  view.selectionChanged()
  assert.ok(view.selecting)
  assert.equal(actions.at(-1),'picker')
})

test('manual selection copies a cached preview without new requests and survives automatic eviction',async t=>{
  const {book,form,add,read}=remote(t)
  add()
  await ready(form)
  const first=read().items[0]
  const original=frame(first.id,first.stamp)
  await book.toggle(original,{data:async()=>{throw Error('unexpected download')}})
  const chosen=book.items()[0]
  assert.equal(chosen.key,first.key)
  assert.notEqual(chosen.file,first.file)
  form.onRemoveForm('40')
  assert.equal(fs.existsSync(book.pathFor(first)),false)
  assert.deepEqual(fs.readFileSync(book.pathFor(chosen)),jpeg)
  assert.equal(form.onAddForm({parameters:{name:'HistoryCard',id:'65'}}).pick,first.key)
  book.remove(chosen.key)
  assert.equal(sent.get('65').pick,'curate')
  assert.equal(fs.existsSync(book.pathFor(chosen)),false)
})

test('lock-screen, unrecognized and transient forms never start a recommendation fetch',async t=>{
  const {book,form}=remote(t)
  for (const parameters of [{name:'MemoryCard',id:'55',location:6},{name:'Other',id:'56'},
    {name:'MemoryCard',id:'57',temp:true}]) {
    assert.equal(form.onAddForm({parameters}).photo,'')
    form.onUpdateForm(parameters.id)
    assert.equal(book.registered(parameters.id),false)
  }
  const api=globalThis.zhencangMemoryKit.formProvider
  t.after(()=>delete api.getPublishedRunningFormInfos)
  api.getPublishedRunningFormInfos=async()=>[{formName:'MemoryCard',formLocation:1,formId:'58'}]
  assert.equal(await book.syncPublished(),false)
  assert.equal(book.registered('58'),false)
  await ready(form)
  assert.deepEqual(nas.lists,[])
})

test('a missing date index falls back to the second page, oversized previews and expired copies cannot displace a working set',async t=>{
  const {form,book,add,stale,rows,read}=remote(t)
  const first=nas.post
  nas.post=async q=>{
    if(q.get('offset')!=='0')return first(q)
    nas.lists.push(q.get('offset'))
    return {success:true,data:{list:Array.from({length:72},(_,i)=>({id:200+i,time:rows[0].time,type:'video'}))}}
  }
  add()
  await ready(form)
  assert.equal(nas.lists.length,3)
  assert.ok(nas.lists[1].includes('Timeline'))
  assert.ok(nas.lists[2].endsWith(':72'))
  assert.equal(nas.images.length,18)
  const saved=read().items
  nas.post=first
  for(const row of rows)row.additional.thumbnail.cache_key='edited'
  stale()
  let downloads=0
  nas.bytes=async()=>{downloads++;return new ArrayBuffer(512*1024+1)}
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(downloads,18)
  assert.deepEqual(book.recommendations(),saved)
  stale()
  nas.post=async()=>({success:true,data:{list:[]}})
  form.onUpdateForm('40')
  await ready(form)
  assert.deepEqual(book.recommendations(),[])
  assert.equal(sent.get('40').photo,'')
})

function mixedSources(rows, today) {
  const make=(n,id,kind)=>Array.from({length:n},(_,i)=>({id:id+i,time:today-i*86400,
    type:'photo',filename:'private-label.jpg',additional:{thumbnail:{unit_id:id+i,cache_key:kind}}}))
  rows.splice(0,rows.length,...make(47,1,'personal'))
  const team=make(14,1,'team')
  const albums=[{id:10,item_count:10,passphrase:'access-one',name:'private-title'},
    {id:20,item_count:3,passphrase:'expired',sharing_info:{is_expired:true}},
    {id:30,item_count:10,passphrase:'access-three'},{id:40,item_count:10,passphrase:'access-four'}]
  const ok=list=>({success:true,data:{list}})
  nas.shared=async a=>{
    if(a.get('api').includes('FotoTeam'))return ok(team)
    if(a.get('method')==='list_shared_with_me_album')return ok(albums)
    const invite=JSON.parse(a.get('passphrase'))
    assert.ok(['access-one','access-three','access-four'].includes(invite))
    assert.equal(a.get('album_id'),null)
    return ok(make(10,1,'received-'+invite.split('-')[1]))
  }
  return {albums,team}
}

test('one capped fill covers nine local 3+1+1 groups, shared posts stay scoped, new albums get a turn', async t=>{
  const {book,form,add,rows,read,stale,today,root}=remote(t)
  mixedSources(rows,today)
  const requests=[]
  let active=0,peak=0
  const bytes=nas.bytes
  nas.bytes=async q=>{
    requests.push(q)
    active++
    peak=Math.max(peak,active)
    await new Promise(r=>setImmediate(r))
    active--
    return bytes(q)
  }
  add()
  await ready(form)
  const snapshot=read()
  assert.equal(snapshot.items.length,45)
  assert.equal(requests.length,45)
  assert.equal(peak,3)
  assert.equal(requests.filter(r=>r.get('api').includes('FotoTeam')).length,9)
  const shared=requests.filter(r=>r.has('passphrase'))
  assert.equal(shared.length,9)
  assert.ok(shared.every(r=>r.get('size')==='sm' && !r.has('album_id') &&
    ['"access-one"','"access-three"'].includes(r.get('passphrase'))))
  const cases=[]
  for(let d=0;d<3;d++)for(const h of [8,12,18]){
    const group=momentQueue(snapshot.items,new Date(2026,10,1+d,h,30)).slice(0,5)
    assert.equal(group.filter(p=>p.key.startsWith('p')).length,3)
    assert.equal(group.filter(p=>p.key.startsWith('s')).length,1)
    assert.equal(group.filter(p=>p.sharedAlbum).length,1)
    cases.push(...group.map(p=>p.key))
    form.onUpdateForm('40')
    await ready(form)
  }
  assert.equal(new Set(cases).size,45)
  assert.equal(nas.lists.length,1)
  assert.equal(nas.extra.length,4)
  assert.equal(requests.length,45)
  assert.doesNotMatch(JSON.stringify([snapshot,sent.get('40')]),/passphrase|access-|private-|filename|owner_user_id|sharing_info/)
  assert.equal(fs.readdirSync(path.join(root,'desk')).filter(f=>f.startsWith('auto_')).length,45)
  stale()
  assert.ok(book.recommendations().every(p=>!p.team&&!p.sharedAlbum))
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.extra.length,7)
  assert.equal(nas.extra.at(-1).get('passphrase'),'"access-four"')
  assert.ok(read().items.some(p=>p.sharedAlbum===40))
  assert.ok(!read().items.some(p=>p.sharedAlbum===10 || p.sharedAlbum===30))
  assert.ok(requests.length<90)
  assert.deepEqual(new Set(fs.readdirSync(path.join(root,'desk')).filter(f=>f.startsWith('auto_'))),
    new Set(read().items.map(p=>p.file)))
})

test('withdrawn shares and missing Shared Space never block personal refresh or turn into unscoped item requests',async t=>{
  const {book,form,add,rows,today,stale,read}=remote(t)
  mixedSources(rows,today)
  add()
  await ready(form)
  const shared=read().items.filter(p=>p.sharedAlbum||p.team)
  assert.equal(shared.length,18)
  nas.shared=async a=>a.get('method')==='list_shared_with_me_album'?
    {success:true,data:{list:[{id:10,passphrase:'gone',item_count:1}]}}:{success:false,error:{code:609}}
  stale()
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.extra.at(-1).get('passphrase'),'"gone"')
  assert.equal(read().items.length,45)
  assert.ok(read().items.every(p=>!p.sharedAlbum&&!p.team))
  assert.ok(shared.every(p=>!fs.existsSync(book.pathFor(p))))
})

test('shared and personal manual hearts with the same ID stay independent across restarts and cold opens',async t=>{
  const {book,root,form,today}=setup(t)
  const personal=frame(8,today)
  const shared=frame(8,today,{sharedAlbum:9,albumOffset:72,itemOffset:144})
  await book.toggle(personal,media)
  await book.toggle(shared,media)
  const restored=new Picks(root)
  const [share,own]=restored.items()
  assert.equal(share.key,'a9_p8')
  assert.equal(own.key,'p8')
  const data=form.onAddForm({parameters:{id:'50',name:'HistoryCard'}})
  assert.deepEqual(JSON.parse(data.slides).map(p=>p.pick),[share.key,own.key])
  const index=fs.readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8')
  const start=index.indexOf('  private async findSelection(')
  assert.notEqual(start,-1)
  const js=stripTypeScriptTypes('export default (AccessDeniedError)=>new class {\n'+index.slice(start,index.indexOf('\n  }',start)+4)+'\n}')
  const {default:create}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))
  const controller=create(AccessDeniedError)
  const calls=[]
  const reader={
    page:async (...args)=>{calls.push(args);return {frames:[personal]}},
    albums:async (...args)=>{calls.push(args);return {albums:[{id:9,received:true}]}},
    albumItems:async (...args)=>{calls.push(args);return {frames:[personal,shared]}}
  }
  assert.equal(await controller.findSelection(reader,share),shared)
  assert.deepEqual(calls,[[true,72],[9,144,true]])
  reader.albums=async()=>({albums:[{id:9,received:true,expired:true}]})
  await assert.rejects(controller.findSelection(reader,share),AccessDeniedError)
  assert.equal(calls.length,2)
  assert.equal(await controller.findSelection(reader,own),personal)
  assert.deepEqual(calls.at(-1),[false,false,0,8])
  await restored.toggle(shared,media)
  assert.deepEqual(restored.items(),[own])
})

test('old small decks refill once and a slow first response backs off instead of retrying on each wake',async t=>{
  const {form,add,read,manifest,book}=remote(t)
  const bytes=nas.bytes
  let limit=5
  nas.bytes=async q=>{
    if(--limit<0)throw Error('slow network')
    return bytes(q)
  }
  add()
  await ready(form)
  assert.equal(read().items.length,5)
  assert.equal(read().partial,true)
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.lists.length,1)
  nas.bytes=bytes
  const small=read()
  small.attempted-=7*3600000
  fs.writeFileSync(manifest,JSON.stringify(small))
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(read().items.length,18)
  assert.equal(read().partial,false)
  const legacy={owner:small.owner,items:small.items,updated:Date.now(),attempted:0}
  fs.writeFileSync(manifest,JSON.stringify(legacy))
  assert.equal(book.recommendations().length,5)
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.lists.length,3)
  assert.equal(read().items.length,18)
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(nas.lists.length,3)
})

test('an offline refill retires expired shared copies but preserves personal previews',async t=>{
  const {book,form,add,rows,today,stale,read}=remote(t)
  mixedSources(rows,today)
  add()
  await ready(form)
  const original=read().items
  const denied=original.find(p=>p.sharedAlbum)
  book.unavailable(denied,true)
  assert.ok(!book.recommendations().some(p=>p.sharedAlbum===denied.sharedAlbum))
  assert.ok(book.recommendations().some(p=>p.sharedAlbum && p.sharedAlbum!==denied.sharedAlbum))
  stale()
  nas.post=async()=>{throw Error('offline')}
  form.onUpdateForm('40')
  await ready(form)
  assert.ok(JSON.parse(sent.get('40').slides).every(s=>s.pick.startsWith('p')))
  for(const p of original)assert.equal(fs.existsSync(book.pathFor(p)),!p.team&&!p.sharedAlbum)
})

test('a shared-only library can supply the card while a denied personal space is left alone',async t=>{
  const {form,add,rows,today,read}=remote(t)
  mixedSources(rows,today)
  nas.post=async()=>({success:false,error:{code:105}})
  add()
  await ready(form)
  assert.equal(read().items.length,34)
  assert.ok(read().items.every(p=>p.team||p.sharedAlbum))
  assert.ok(read().items.some(p=>p.sharedAlbum))
  assert.ok(read().items.some(p=>p.team))
})

test('a large library samples historical months using counts and rotates through shared space one page at a time',async t=>{
  const {form,add,rows,today,stale,read}=remote(t)
  const {team}=mixedSources(rows,today)
  const list=(offset,prefix)=>Array.from({length:72},(_,i)=>({id:offset+i+1,time:today-(offset+i)*86400,
    type:'photo',additional:{thumbnail:{unit_id:1+offset+i,cache_key:prefix}}}))
  const calls=[]
  nas.post=async q=>{
    if(q.get('api').includes('Timeline'))return {success:true,data:{section:[{
      list:[2026,2025,2024,2023].map(year=>({year,month:12,item_count:144}))}]}}
    const offset=Number(q.get('offset'))
    calls.push(offset)
    return {success:true,data:{list:list(offset,'personal')}}
  }
  team.splice(0,team.length,...list(0,'team'))
  add()
  await ready(form)
  assert.equal(calls.length,3)
  assert.ok(calls.slice(1).every(n=>n>=72))
  assert.ok(read().items.some(p=>p.key.startsWith('p')&&p.id>72))
  stale()
  form.onUpdateForm('40')
  await ready(form)
  assert.deepEqual(nas.extra.filter(q=>q.get('api').includes('FotoTeam')).map(q=>q.get('offset')),['0','72'])
})

test('each desktop slide zooms once after arrival, out-of-order decoding cannot move the visible frame',async()=>{
  const card=fs.readFileSync(new URL('../entry/src/main/ets/widget/pages/Card.ets',import.meta.url),'utf8')
  const handlers=['loaded','settled'].map(name=>{
    const start=card.indexOf('  private '+name+'(')
    assert.notEqual(start,-1)
    return card.slice(start,card.indexOf('\n  }',start)+4)
  })
  const source=stripTypeScriptTypes('export default new class {\n'+handlers.join('\n')+'\n}')
  const {default:view}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
  const first=JSON.stringify([{photo:'left'},{photo:'start'},{photo:'right'}])
  const second=JSON.stringify([{photo:'new'},{photo:'next'}])
  Object.assign(view,{focusedPhoto:'',shownBatch:'',slides:first,photo:'start'})
  view.loaded('right')
  assert.equal(view.focusedPhoto,'')
  view.loaded('start')
  assert.equal(view.focusedPhoto,'start')
  view.settled(first,2)
  view.loaded('left')
  view.loaded('start')
  view.settled(first,-1)
  assert.equal(view.focusedPhoto,'right')
  view.settled(first,1)
  assert.equal(view.focusedPhoto,'start')
  view.slides=second
  view.photo='new'
  view.loaded('new')
  view.settled(first,2)
  assert.equal(view.focusedPhoto,'new')
  view.slides=''
  view.photo='single'
  view.loaded('single')
  view.loaded('new')
  assert.equal(view.focusedPhoto,'single')
  const photo=card.slice(card.indexOf('  picture('),card.indexOf('  build()'))
  assert.match(photo,/Image\('memory:\/\/' \+ photo\)[^]*?\.scale\([^]*?\.animation\(\{duration: this\.focusedPhoto === photo \? 1000 : 0[^]*?\.onComplete\(/)
  assert.match(photo,/\.clip\(true\)/)
  assert.doesNotMatch(photo.slice(photo.indexOf('Column()')), /\.animation\(|\.scale\(/)
  assert.doesNotMatch(card,/setInterval|setTimeout|iterations:|\.updateForm\(|\.refresh\(/)
})

test('photo framing keeps faces inside the still and zoomed crop across both shapes',()=>{
  for(const [w,h] of [[640,320],[480,640],[512,512],[600,200]]){
    for(const aspect of [1,2.12,1.9]){
      for(const x of [0,0.1,0.36,0.76,0.87]){
        for(const y of [0,0.2,0.5,0.78]){
          const face={left:x*w,top:y*h,width:w*0.13,height:h*0.22}
          for(const group of [[face],[face,{left:0.02*w,top:0.05*h,width:0.15*w,height:0.2*h}]]){
            const plan=framePeople(w,h,aspect,group)
            assert.ok(plan.zoom>=1&&plan.zoom<=1.085)
            for(const r of group)for(const z of [1,plan.zoom]){
              for(const edge of [r.left/w,(r.left+r.width)/w]){
                const at=plan.x+plan.width*(plan.pivotX/100+(edge-plan.pivotX/100)*z)
                assert.ok(at>=-0.16&&at<=100.16,'horizontal '+at)
              }
              for(const edge of [r.top/h,(r.top+r.height)/h]){
                const at=plan.y+plan.height*(plan.pivotY/100+(edge-plan.pivotY/100)*z)
                assert.ok(at>=-0.16&&at<=100.16,'vertical '+at)
              }
            }
          }
        }
      }
    }
  }
  assert.deepEqual(framePeople(0,0,0,[]),new PhotoCrop())
  assert.deepEqual(framePeople(640,480,1,[{left:NaN,top:0,width:100,height:40}]),new PhotoCrop())
  assert.deepEqual(framePeople(640,480,1,[]),new PhotoCrop())
})

test('only pinned local previews are decoded, bounded and released, with no face records in bindings or files',async t=>{
  const {book,form,today,root}=setup(t)
  for(let i=1;i<=8;i++)await book.toggle(frame(i,today),media)
  const kit=globalThis.zhencangMemoryKit
  globalThis.canIUse=()=>true
  const calls={loaded:0,maps:0,released:0,init:0,done:0}
  t.after(()=>{delete globalThis.canIUse})
  kit.image.createImageSource=fd=>{
    assert.ok(fs.fstatSync(fd).size>0)
    return {
      getImageInfo:async()=>({size:{width:1920,height:1440}}),
      createPixelMap:async options=>{
        assert.deepEqual(options.desiredSize,{width:640,height:480})
        assert.equal(options.desiredPixelFormat,3)
        calls.loaded++
        return {getImageInfo:async()=>({size:options.desiredSize}),release:async()=>calls.maps++}
      },release:async()=>calls.released++
    }
  }
  Object.assign(kit.faceDetector,{
    init:async()=>{calls.init++;return true},
    detect:async()=>[
      {probability:0.96,rect:{left:460,top:48,width:64,height:96},points:[{x:512,y:80}]},
      {probability:0.21,rect:{left:5,top:37,width:29,height:50}}
    ],
    release:async()=>{calls.done++}
  })
  const before=fs.readdirSync(path.join(root,'desk'))
  form.onAddForm({parameters:{id:'90',name:'HistoryCard',temp:true}})
  assert.equal(calls.init,0)
  form.onAddForm({parameters:{id:'91',name:'HistoryCard',dim:3,width:320,height:150}})
  for(let i=0;i<50&&!sent.has('91');i++)await new Promise(r=>setImmediate(r))
  const payload=sent.get('91')
  const slides=JSON.parse(payload.slides)
  assert.equal(slides.length,5)
  assert.ok(slides.every(s=>s.crop.pivotX>70&&s.crop.y===0&&s.crop.height>150))
  assert.deepEqual(calls,{loaded:5,maps:5,released:5,init:1,done:1})
  assert.doesNotMatch(JSON.stringify(payload),/points|probability|pose|left|rect|feature/i)
  assert.deepEqual(fs.readdirSync(path.join(root,'desk')).filter(f=>f!=='card_91'),before)
  form.onUpdateForm('91')
  assert.equal(calls.init,1)
  kit.faceDetector.detect=async()=>{throw Error('unsupported')}
  form.onAddForm({parameters:{id:'92',name:'HistoryCard',dim:2}})
  for(let i=0;i<50&&!sent.has('92');i++)await new Promise(r=>setImmediate(r))
  assert.ok(JSON.parse(sent.get('92').slides).every(s=>s.crop.zoom===1.04&&s.crop.pivotX===50))
  assert.deepEqual(calls,{loaded:10,maps:10,released:10,init:2,done:2})
})
