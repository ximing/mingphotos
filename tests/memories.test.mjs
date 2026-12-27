import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Frame, sampleFrames } from '../entry/src/main/ets/core/Library.ts'
import { calendarDay, cardQueue, memories, yearsAgo, canAddPair } from '../entry/src/main/ets/core/Memories.ts'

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

test('today and history deduplicate by space, validate date hits, interleave years and retain motion', () => {
  const recent = frame(1, stamp(2026, 12, 26), {kind: 'live'})
  const a = frame(2, stamp(2025, 12, 26)), b = frame(3, stamp(2025, 12, 26))
  const c = frame(4, stamp(2023, 12, 26), {kind:'video'})
  const other = frame(1, stamp(2021, 12, 26), {team: true})
  const wrongDay = frame(5, stamp(2019, 12, 22))
  const result = memories([recent, a, other], [a, b, c, wrongDay, other], false, now)
  assert.deepEqual(result.today, [recent])
  assert.deepEqual(new Set(result.history), new Set([a, b, c]))
  assert.equal(result.history.length, 3)
  assert.ok(result.history.slice(0, 2).includes(c))
  assert.deepEqual(memories([recent, other], [], true, now).history, [other])
  const demo = memories(sampleFrames(now), sampleFrames(now), false, now)
  assert.equal(demo.today.length, 2)
  assert.equal(demo.history.length, 3)
})

test('pair action only adds two new, distinct, visible photos within the selection limit', () => {
  const [video, a, live, b] = sampleFrames(now)
  assert.ok(canAddPair(a, live, []))
  assert.ok(canAddPair(live, b, []))
  assert.ok(!canAddPair(a, undefined, []))
  assert.ok(!canAddPair(a, a, []))
  assert.ok(!canAddPair(a, b, [{key: b.key()}]))
  assert.ok(!canAddPair(video, b, []))
  assert.ok(!canAddPair(a, b, Array(23).fill({key:'other'})))
})

test('recommendations rotate on calendar days. A history card never falls back to another date', () => {
  const p = {stamp:stamp(2023, 12, 26)}, q = {stamp:stamp(2022, 10, 2)}
  const r = {stamp:stamp(2026, 12, 26)}
  const choices = [q, r, p]
  assert.deepEqual(cardQueue(choices, now, true), [p])
  assert.equal(cardQueue(choices, now, false)[0], p)
  const tomorrow = new Date(2026, 11, 27)
  assert.deepEqual(cardQueue(choices, tomorrow, true), [])
  const a = cardQueue(choices, tomorrow, false), b = cardQueue(choices, new Date(2026, 11, 28), false)
  assert.notEqual(a[0], b[0])
  assert.deepEqual(new Set(a), new Set(choices))
  assert.deepEqual(choices, [q, r, p])
  assert.deepEqual(cardQueue([], now, false), [])
})

// Exercise the actual form lifecycle and persistent app/card handoff. Only
// platform boundaries are substituted. The fixture never logs in to a NAS.
const sent = new Map()
const io = {
  accessSync: fs.existsSync, mkdirSync: fs.mkdirSync, listFileSync: fs.readdirSync,
  unlinkSync: fs.unlinkSync, renameSync: fs.renameSync, readTextSync: p => fs.readFileSync(p, 'utf8'),
  OpenMode: {READ_ONLY: fs.constants.O_RDONLY},
  openSync: (p, flags) => ({fd:fs.openSync(p, flags)}), closeSync: file => fs.closeSync(file.fd)
}
globalThis.mingMemoryKit = {
  fileIo: io,
  FormExtensionAbility: class {},
  formInfo: {FormParam:{IDENTITY_KEY:'id', NAME_KEY:'name', TEMPORARY_KEY:'temp'}},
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
    if (spec.startsWith('@kit.') || spec === '../core/Media') return {url:'mock:memory', shortCircuit:true}
    if (spec.startsWith('.') && !path.extname(spec)) {
      const ext = spec === './Picks' ? '.ets' : '.ts'
      return {url:new URL(spec+ext, ctx.parentURL).href, shortCircuit:true}
    }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url === 'mock:memory') return {format:'module', shortCircuit:true, source:
      'export const { fileIo, FormExtensionAbility, formInfo, formBindingData, formProvider, saveFile, discard, saveFileAsync, discardAsync } = globalThis.mingMemoryKit; export const Library = {}, Want = {}'}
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ming-widgets-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const book = new Picks(root)
  book.enter('account-one')
  const form = new Form()
  form.context = {filesDir:root}
  const date = new Date()
  const today = stamp(date.getFullYear(), date.getMonth()+1, date.getDate())
  // 28 calendar years handles a test run on a leap day as well.
  const past = stamp(date.getFullYear()-28, date.getMonth()+1, date.getDate())
  return {root, book, form, today, past}
}

test('two widgets receive independent payloads, cycling, persisted cursor, removal and logout', async t => {
  const {root, book, form, today, past} = setup(t)
  const add = (id, name) => form.onAddForm({parameters:{id, name}})
  assert.equal(add('30','MemoryCard').photo, '')
  assert.equal(add('31','HistoryCard').photo, '')
  await book.toggle(frame(1, today), media)
  assert.equal(sent.get('30').pick, 'p1')
  assert.equal(sent.get('31').title, '历史上的今天')
  assert.equal(sent.get('31').photo, '')
  await book.toggle(frame(2, past), media)
  assert.equal(sent.get('30').pick, 'p2')
  assert.equal(sent.get('30').canSkip, 'yes')
  assert.equal(sent.get('31').pick, 'p2')
  assert.equal(sent.get('31').title, '28 年前的今天')
  assert.equal(sent.get('31').canSkip, '')
  form.onFormEvent('30','{')
  form.onFormEvent('30','{"action":"other","current":"p2"}')
  assert.equal(sent.get('30').pick, 'p2')
  form.onFormEvent('30','{"action":"next","current":"p2"}')
  assert.equal(sent.get('30').pick, 'p1')
  assert.equal(sent.get('31').pick, 'p2')
  form.onUpdateForm('30')
  assert.equal(sent.get('30').pick, 'p1')
  const cursor = path.join(root, 'desk/card_30')
  fs.writeFileSync(cursor, JSON.stringify({history:false, offset:1, day:calendarDay(new Date())-1}))
  form.onUpdateForm('30')
  assert.equal(sent.get('30').pick, 'p2')
  form.onRemoveForm('30')
  sent.delete('30')
  book.remove('p2')
  assert.equal(sent.get('31').photo, '')
  assert.equal(sent.has('30'), false)
  book.clear()
  assert.equal(sent.get('31').pick, '')
  assert.equal(new Picks(root).items().length, 0)
  assert.deepEqual(fs.readdirSync(path.join(root, 'desk')), ['card_31'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'desk/card_31'))).history, true)
})

test('MatePad wraps a widget click in a message envelope and changes only the originating card', async t => {
  const {book, form, today, past} = setup(t)
  form.onAddForm({parameters:{id:'19', name:'MemoryCard'}})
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
  assert.equal(new Picks(root).binding().photo, '')
  form.onFormEvent('../sneak', '{"action":"next","current":"p22"}')
  form.onUpdateForm('../sneak')
  form.onFormEvent('99','{"action":"next","current":"p22"}')
  assert.equal(sent.size, 0)
})

test('old numeric widget registrations upgrade, broken previews are skipped, isolated demo cannot refresh them', async t => {
  const {root, book, form, today} = setup(t)
  fs.writeFileSync(path.join(root, 'desk/card_17'), '17')
  await book.toggle(frame(1, today), media)
  await book.toggle(frame(2, today), media)
  assert.equal(sent.get('17').canSkip, 'yes')
  const first = sent.get('17')
  fs.unlinkSync(path.join(root, 'desk', first.photo))
  form.onUpdateForm('17')
  const remaining = sent.get('17')
  assert.notEqual(remaining.pick, first.pick)
  assert.equal(remaining.canSkip, '')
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
  assert.equal(preview('27').photo, '')
  form.onUpdateForm('27')
  assert.equal(sent.get('27').title, '历史上的今天')
  assert.ok(!book.registered('27'))
  form.onCastToNormalForm('27')
  assert.ok(book.registered('27'))
  assert.equal(sent.get('27').photo, '')
  preview('28')
  const next = new Form()
  next.context = {filesDir:root}
  next.onCastToNormalForm('28')
  await Promise.resolve()
  assert.ok(book.registered('28'))
  assert.equal(sent.get('28').title, '历史上的今天')
  assert.equal(sent.get('28').photo, '')
  next.onRemoveForm('28')
  assert.ok(!book.registered('28'))
})
