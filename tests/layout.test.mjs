import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Hinge, hingeFor, navigationSize } from '../entry/src/main/ets/core/Discovery.ts'
import { SafeInsets, loginLayout, storyHeight, videoColumns, viewerSlots } from '../entry/src/main/ets/core/Layout.ts'

const flat = new Hinge()

test('system bars, cutout and home indicator reserve each edge once and rotate independently', () => {
  const portrait = new SafeInsets()
  portrait.include(39.1, 0, 0, 0)
  portrait.include(34, 0, 0, 0)
  portrait.include(0, 28, 0, 0)
  assert.deepEqual({ ...portrait }, {top:39.1, bottom:28, left:0, right:0})
  const landscape = new SafeInsets()
  landscape.include(0, 16, 0, 0)
  landscape.include(0, 0, 39.1, 0)
  landscape.include(0, 0, 0, 12)
  assert.deepEqual({ ...landscape }, {top:0, bottom:16, left:39.1, right:12})
})

test('portrait phones, outer screens and portrait tablets keep a single, scrollable banner', () => {
  for (const [width, height] of [[280, 690], [320, 640], [330, 730], [360, 780], [390, 844], [736, 1080]]) {
    const box = loginLayout(width, height, flat)
    assert.equal(box.side + box.top, 0)
    assert.ok(box.banner >= 94 && box.banner <= width * 0.54)
    assert.equal(box.narrow, width === 280)
    assert.ok(width - 2 * box.inset >= width * 0.85)
  }
  assert.equal(loginLayout(320, 640, flat).compact, true)
  assert.equal(loginLayout(360, 780, flat).compact, false)
})

test('large windows make room for a left illustration and a readable login pane', () => {
  for (const [w, h] of [[684, 640], [800, 765], [1120, 736], [1120, 675], [1360, 900], [1920, 1080]]) {
    const box = loginLayout(w, h, flat)
    assert.equal(box.banner + box.top, 0)
    assert.ok(box.side >= w * 0.45)
    assert.ok(w - box.side <= 650 && w - box.side - 2 * box.inset >= 310)
  }
})

test('short landscape windows fit both field groups, leaving space for navigation', () => {
  for (const w of [584, 610, 780, 915, 1120]) {
    const box = loginLayout(w, 360, flat)
    assert.equal(box.paired, true)
    assert.equal(box.side + box.banner, 0)
    assert.ok((Math.min(810,w) - 2 * box.inset) / 2 - 8 >= 270)
  }
  assert.equal(navigationSize(780, 360), 78)
  assert.equal(navigationSize(360, 780), 0)
})

test('hinges take priority over breakpoints and keep form controls on the second panel', () => {
  const vertical = hingeFor(800, 765, 390, 0, 20, 765)
  const book = loginLayout(800, 765, vertical)
  assert.equal(book.side, 378)
  assert.equal(book.side + book.gap, 422)
  const horizontal = hingeFor(800, 765, 0, 372, 800, 20)
  const desk = loginLayout(800, 765, horizontal)
  assert.equal(desk.top, 362)
  assert.equal(desk.top + desk.gap, 402)
  assert.equal(desk.paired, true)
  const offscreen = hingeFor(330, 730, 393, 0, 12, 820)
  assert.deepEqual(loginLayout(330, 730, offscreen), loginLayout(330, 730, flat))
})

test('thumbnail strip always fits the usable pane and retreats on short screens', () => {
  assert.deepEqual([280, 320, 360, 390, 800].map(w => viewerSlots(w, 700, flat)), [5, 5, 6, 7, 7])
  assert.equal(viewerSlots(780, 360, flat), 0)
  assert.equal(viewerSlots(360, 560, flat), 0)
  assert.equal(viewerSlots(800, 765, hingeFor(800, 765, 0, 530, 800, 20)), 0)
  for (let width = 280; width <= 1340; width++) {
    for (const hinge of [flat, hingeFor(width, 800, width / 2, 0, 22, 800)]) {
      const n = viewerSlots(width, 800, hinge)
      assert.ok(n > 1 && n <= 7 && 46 * n + 6 * (n - 1) + 20 <= width - hinge.right)
    }
  }
})

test('video posters and memory actions adapt to their content area, excluding the navigation rail', () => {
  assert.deepEqual([320,360,390,472,615,722,958,1920].map(videoColumns), [1,1,1,2,2,3,4,6])
  assert.equal(storyHeight(320, 503), 146)
  assert.ok(2 * storyHeight(360, 643) + 300 <= 643)
  assert.ok(storyHeight(390, 707) > storyHeight(360, 643))
  assert.equal(storyHeight(1200, 746), 335)
})
