import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { canDeletePhoto, companion, frameFrom, sampleFrames } from '../entry/src/main/ets/core/Library.ts'
import { row } from './photo-fixture.mjs'
import { pageHandlers } from './page-fixture.mjs'

const $r = (name) => name
const photo = (id, type = 'photo') => frameFrom(row(id, type), false)
const readView = (name) =>
  readFileSync(new URL('../entry/src/main/ets/views/' + name + '.ets', import.meta.url), 'utf8')

async function menu(...frames) {
  const viewer = await pageHandlers('views/Viewer', ['openMore', 'perform', 'actionsFor', 'choose', 'finish'], {
    $r,
    canDeletePhoto
  })
  return Object.assign(viewer, {
    frames,
    at: 0,
    details: false,
    playing: false,
    auto: false,
    full: false,
    menuOpen: false,
    playerMenu: {},
    library: { demo: frames[0].sample > 0 },
    current: () => viewer.frames[viewer.at],
    paired: () => companion(viewer.current(), viewer.frames),
    onViewed() {},
    preload() {},
    onDelete(item) {
      viewer.removed = item
    },
    onNextPage() {
      viewer.requested = true
    }
  })
}

function titles(viewer) {
  viewer.openMore()
  return viewer.menuItems.map((action) => action.title)
}

function tap(viewer, title) {
  const action = viewer.menuItems.find((x) => x.title === title)
  assert.ok(action, title)
  viewer.perform(action)
  assert.equal(viewer.menuOpen, false)
}

test('all video sources render on the same surface at SDR brightness, without window overrides', () => {
  const player = readView('Player')
  assert.equal(player.match(/XComponent\(\{/g)?.length, 1)
  assert.match(player, /type: XComponentType\.SURFACE[^}]*\}\)[\s\S]*?\.hdrBrightness\(0\)\s*\.onLoad/)
  assert.doesNotMatch(player + readView('Viewer'), /setWindowBrightness|setBrightness\(|\.brightness\(/)
})

test('More is in the header and the only photo action below the filmstrip is the heart', () => {
  const viewer = readView('Viewer')
  const header = viewer.slice(
    viewer.indexOf("this.round($r('sys.symbol.arrow_left')"),
    viewer.indexOf('Swiper(this.swipe)')
  )
  const footer = viewer.slice(viewer.indexOf('Filmstrip({'))
  assert.match(header, /\.bindMenu\(this\.menuOpen, this\.moreMenu/)
  assert.doesNotMatch(header, /sys\.symbol\.heart/)
  assert.match(footer, /sys\.symbol\.heart_fill.*移出精选/)
  assert.match(footer, /sys\.symbol\.heart'.*加入精选/)
  assert.doesNotMatch(footer, /查看原图|查看详情|播放动态|删除群晖原片|sys\.symbol\.trash/)
})

test('photo actions retain preview, details, motion, paging and a separate delete confirmation', async () => {
  const v = await menu(photo(1))
  v.canLoad = true
  assert.deepEqual(titles(v), ['查看详情', '查看原图', '查找内嵌动态', '加载下一页', '删除群晖原片'])
  assert.ok(v.menuItems.at(-1).destructive)
  assert.equal(v.removed, undefined)
  tap(v, '查看详情')
  assert.equal(titles(v)[0], '收起详情')
  tap(v, '查看原图')
  assert.ok(titles(v).includes('查看预览'))
  tap(v, '加载下一页')
  assert.ok(v.requested)
  v.loading = true
  assert.ok(!titles(v).includes('加载下一页'))
  tap(v, '删除群晖原片')
  assert.equal(v.removed, v.current())
  titles(v)
  tap(v, '查找内嵌动态')
  assert.ok(v.embedded && v.playing)
  assert.ok(!titles(v).includes('删除群晖原片'))
})

test('photo actions include Moment publish only when enabled for real NAS items', async () => {
  const v = await menu(photo(1))
  v.allowMoment = true
  let published
  v.onPublishMoment = (item) => { published = item }
  assert.deepEqual(titles(v), ['查看详情', '查看原图', '查找内嵌动态', '发布到 Moment', '删除群晖原片'])
  assert.ok(v.menuItems.at(-1).destructive)
  tap(v, '发布到 Moment')
  assert.equal(published, v.current())
  const demo = await menu(sampleFrames(new Date())[1])
  demo.allowMoment = true
  assert.ok(!titles(demo).includes('发布到 Moment'))
})

test('received, demo, moving and paired photos retain the right actions', async () => {
  const received = Object.assign(photo(13), { sharedAlbum: 4 })
  assert.ok(!titles(await menu(received)).includes('删除群晖原片'))
  assert.deepEqual(titles(await menu(sampleFrames(new Date())[1])), ['查看详情'])
  const v = await menu(photo(1, 'live'))
  assert.ok(titles(v).includes('播放动态'))
  tap(v, '播放动态')
  assert.ok(v.playing && !v.embedded)
  const pair = await menu(photo(2), photo(3, 'video'))
  assert.ok(titles(pair).includes('试播同名短片'))
  tap(pair, '试播同名短片')
  assert.ok(pair.playing && !pair.embedded)
})

test('advancing to a different original dismisses More and rejects a previous action', async () => {
  const v = await menu(photo(1), photo(2))
  titles(v)
  const stale = v.menuItems.at(-1)
  v.choose(1)
  assert.equal(v.menuOpen, false)
  v.perform(stale)
  assert.equal(v.removed, undefined)
  v.deleting = true
  v.openMore()
  assert.equal(v.menuOpen, false)
})

async function controls(item) {
  const p = await pageHandlers(
    'views/Player',
    ['isControlReady', 'playbackActions', 'aboutToAppear', 'aboutToDisappear'],
    { $r }
  )
  Object.assign(p, {
    item,
    player: { state: 'playing' },
    speedIndex: 0,
    speedLabels: ['1.0x', '1.25x'],
    muted: false,
    alternative: false,
    embedded: false,
    playhead: 3740,
    length: 4200,
    menu: {},
    readActions: () => p.playbackActions(),
    cycleSpeed() {
      p.speedIndex++
    },
    toggleMute() {
      p.muted = !p.muted
    },
    switchStream() {
      p.alternative = !p.alternative
    },
    mark(seconds) {
      p.marked = seconds
    },
    release() {
      p.released = true
    }
  })
  p.aboutToAppear()
  return p
}

test('video menu runs current controls, toggles continuous playback and keeps markers at the chosen second', async () => {
  const item = photo(8, 'video')
  const v = await menu(item)
  const p = await controls(item)
  v.playing = true
  v.playerMenu = p.menu
  assert.deepEqual(titles(v), ['查看详情', '记住这一刻', '播放倍速 · 1.0x', '静音', '切换到流畅', '开启连续播放'])
  tap(v, '记住这一刻')
  assert.equal(p.marked, 3)
  titles(v)
  tap(v, '静音')
  assert.ok(titles(v).includes('取消静音'))
  tap(v, '播放倍速 · 1.0x')
  assert.ok(titles(v).includes('播放倍速 · 1.25x'))
  tap(v, '切换到流畅')
  assert.ok(titles(v).includes('切换到原画'))
  tap(v, '开启连续播放')
  assert.ok(titles(v).includes('关闭连续播放'))
  v.waitForNext = true
  tap(v, '关闭连续播放')
  assert.equal(v.waitForNext, false)
  p.player.state = 'initialized'
  assert.deepEqual(titles(v), ['查看详情', '开启连续播放'])
  p.aboutToDisappear()
  assert.ok(p.released)
  assert.equal(v.playerMenu.read, undefined)
})

test('live and demo playback hide unsupported commands and a departing player cannot clear the next menu', async () => {
  const item = photo(1, 'live')
  const p = await controls(item)
  const v = await menu(item)
  v.playerMenu = p.menu
  v.playing = true
  assert.deepEqual(titles(v), ['查看详情', '播放倍速 · 1.0x', '静音'])
  v.finish()
  assert.ok(!v.menuOpen && !v.playing)
  const next = await controls(sampleFrames(new Date())[0])
  p.menu.read = next.readActions
  p.aboutToDisappear()
  assert.equal(v.playerMenu.read, next.readActions)
  assert.deepEqual(
    v.playerMenu.read().map((x) => x.title),
    ['记住这一刻', '播放倍速 · 1.0x', '静音']
  )
})
