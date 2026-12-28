import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Frame, sampleFrames } from '../entry/src/main/ets/core/Library.ts'
import { calendarDay, momentQueue, moments, yearsAgo, desktopCandidates } from '../entry/src/main/ets/core/Memories.ts'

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

test('a new calendar day changes the group entirely when ten cached photos are available', () => {
  const cache=Array.from({length:10},(_,id)=>({key:'p'+id,stamp:stamp(2026,10,1)}))
  const first=momentQueue(cache,now).slice(0,5)
  assert.deepEqual(first,momentQueue(cache,now).slice(0,5))
  assert.equal(new Set(first.concat(momentQueue(cache,new Date(2026,11,27)).slice(0,5))).size,10)
  cache[1].stamp=stamp(2022,12,26)
  assert.equal(momentQueue(cache,now)[0],cache[1])
})

test('daily rotation changes only the order with up to five photos and reuses only the necessary overlap otherwise',()=>{
  const tomorrow=new Date(2026,11,27)
  for(let count=1;count<=10;count++){
    const cache=Array.from({length:count},(_,i)=>({key:'p'+(i+1),stamp:stamp(2026,10,1)}))
    const today=momentQueue(cache,now).slice(0,5)
    const next=momentQueue(cache,tomorrow).slice(0,5)
    assert.equal(new Set(today.concat(next)).size,count)
    if(count>1)assert.notEqual(today[0],next[0])
  }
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
  fileIo: io,
  readLogin:async()=>nas?.login,
  Wire:class {
    post(url,headers,body){return nas.post(new URLSearchParams(body))}
    bytes(url){return nas.bytes(new URL(url).searchParams)}
    close(){nas.closed++}
  },
  FormExtensionAbility: class {},
  formInfo: {FormLocation:{DESKTOP:0},FormParam:{IDENTITY_KEY:'id', NAME_KEY:'name', TEMPORARY_KEY:'temp',FORM_LOCATION_KEY:'location'}},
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
      const ext = ['./Picks','./Recommendations','./CardSource'].includes(spec) ? '.ets' : '.ts'
      return {url:new URL(spec+ext, ctx.parentURL).href, shortCircuit:true}
    }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url === 'mock:memory') return {format:'module', shortCircuit:true, source:
      'export const { fileIo, readLogin, Wire, FormExtensionAbility, formInfo, formBindingData, formProvider, saveFile, discard, saveFileAsync, discardAsync } = globalThis.zhencangMemoryKit; export const Library = {}, Want = {}'}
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
  nas={lists:[],images:[],closed:0,login:{session:{sid:'fixture',token:''}},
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
  assert.deepEqual(nas.images,Array(5).fill('SYNO.Foto.Thumbnail:sm'))
  assert.equal(nas.closed,1)
  assert.equal(read().items.length,5)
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
  assert.equal(nas.images.length,5)
  for(let i=0;i<5;i++){
    stale()
    form.onUpdateForm('40')
    await ready(form)
    const files=fs.readdirSync(path.join(root,'desk')).filter(f=>f.startsWith('auto_'))
    assert.equal(files.length,10)
    assert.deepEqual(new Set(files),new Set(read().items.map(p=>p.file)))
    assert.ok(files.reduce((n,file)=>n+fs.statSync(path.join(root,'desk',file)).size,0)<=5*1024*1024)
    assert.equal(nas.images.length,5*(i+2))
  }
  form.onRemoveForm('40')
  assert.equal(book.recommendations().length,10)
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
  assert.equal(initial.items.length,5)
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
  assert.equal(nas.images.length,5)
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
  const source=stripTypeScriptTypes('export default function create(moments,momentQueue){return new class {\n'+methods.join('\n')+'\n}}')
  const {default:create}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
  const actions=[]
  const view=create(moments,momentQueue)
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

test('only low-yield pages need a second list, oversized previews and expired copies cannot displace a working set',async t=>{
  const {form,book,add,stale,rows,read}=remote(t)
  const first=nas.post
  nas.post=async q=>{
    if(q.get('offset')!=='0')return first(q)
    nas.lists.push(q.get('offset'))
    return {success:true,data:{list:Array.from({length:72},(_,i)=>({id:200+i,time:rows[0].time,type:'video'}))}}
  }
  add()
  await ready(form)
  assert.equal(nas.lists.length,2)
  assert.ok(nas.lists[1].endsWith(':72'))
  assert.equal(nas.images.length,5)
  const saved=read().items
  nas.post=first
  for(const row of rows)row.additional.thumbnail.cache_key='edited'
  stale()
  let downloads=0
  nas.bytes=async()=>{downloads++;return new ArrayBuffer(512*1024+1)}
  form.onUpdateForm('40')
  await ready(form)
  assert.equal(downloads,5)
  assert.deepEqual(book.recommendations(),saved)
  stale()
  nas.post=async()=>({success:true,data:{list:[]}})
  form.onUpdateForm('40')
  await ready(form)
  assert.deepEqual(book.recommendations(),[])
  assert.equal(sent.get('40').photo,'')
})
