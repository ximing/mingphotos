import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameFrom } from '../entry/src/main/ets/core/Library.ts'
import { row } from './photo-fixture.mjs'
import { pageHandlers } from './page-fixture.mjs'

const events = { BUFFERING_START: 1, BUFFERING_END: 2, BUFFERING_PERCENT: 3, CACHED_DURATION: 4 }

// Run the actual player event bindings against deterministic media callbacks and a
// virtual clock. No NAS request, video, device or wall-clock delay is involved.
async function playback() {
  const players = [],
    timers = new Map(),
    sources = []
  let now = 100,
    next = 0
  const media = {
    BufferingInfoType: events,
    VideoScaleType: { VIDEO_SCALE_TYPE_SCALED_ASPECT: 1 },
    SeekMode: { SEEK_CLOSEST: 1 },
    createMediaSourceWithUrl: (url) => ({ url }),
    async createAVPlayer() {
      const callbacks = {}
      const engine = {
        callbacks,
        duration: 120000,
        seeks: [],
        state: 'idle',
        on(name, cb) {
          callbacks[name] = cb
        },
        off(name) {
          delete callbacks[name]
        },
        async setMediaSource(source, strategy) {
          sources.push([source.url, strategy])
          this.change('initialized')
        },
        change(s) {
          this.state = s
          callbacks.stateChange(s)
        },
        async prepare() {
          this.change('prepared')
        },
        async play() {
          this.change('playing')
        },
        async pause() {
          this.change('paused')
        },
        async release() {
          this.released = true
        },
        seek(value) {
          this.seeks.push(value)
        }
      }
      players.push(engine)
      return engine
    }
  }
  const p = await pageHandlers(
    'views/Player',
    [
      'start',
      'release',
      'fail',
      'retry',
      'switchStream',
      'pauseHidden',
      'monitorPlayback',
      'stopMonitoring',
      'checkBuffer',
      'buffering',
      'clearBufferNotice',
      'positionChanged',
      'rememberPosition'
    ],
    {
      media,
      Date: { now: () => now },
      releaseBarrier: Promise.resolve(),
      recordDiag() {},
      setTimeout: () => -1,
      clearTimeout() {},
      setInterval(fn) {
        timers.set(++next, fn)
        return next
      },
      clearInterval(id) {
        timers.delete(id)
      }
    }
  )
  Object.assign(p, {
    generation: 0,
    foreground: true,
    state: 'loading',
    playhead: 0,
    pendingSeek: 0,
    alternative: false,
    speedIndex: 0,
    muted: false,
    sliding: false,
    bufferText: '',
    slow: false,
    item: frameFrom(row(1, 'video'), false),
    control: { getXComponentSurfaceId: () => '' },
    onEnd() {
      p.ended = true
    },
    library: {
      wire: { lan: false, clearCompact() {} },
      api: { video: (f, alt) => (alt ? 'light' : 'original'), sharedForm: () => '', headers: () => ({}) }
    }
  })
  const tick = (ms) => {
    now += ms
    for (const fn of timers.values()) fn()
  }
  await p.start()
  players[0].callbacks.timeUpdate(30000)
  return { p, tick, players, sources, timers, cb: players[0].callbacks }
}

test('a silent stall at 00:30 gets a hint, recovery actions and immediate dismissal on real progress', async () => {
  const { p, tick, cb, sources, timers } = await playback()
  assert.deepEqual(sources, [['original', { preferredBufferDuration: 20 }]])
  tick(1200)
  cb.timeUpdate(30000)
  assert.equal(p.bufferText, '')
  tick(400)
  assert.equal(p.bufferText, '正在缓冲')
  cb.bufferingUpdate(events.CACHED_DURATION, 100)
  cb.bufferingUpdate(events.BUFFERING_PERCENT, 60)
  tick(4400)
  assert.equal(p.bufferText, '缓冲较慢')
  assert.equal(p.slow, true)
  cb.timeUpdate(30050)
  assert.equal(p.slow, false)
  assert.equal(p.bufferText, '')
  cb.stateChange('completed')
  assert.ok(p.ended)
  assert.equal(timers.size, 0)
  p.release()
})

test('use only player percentages from the current buffering episode; debounce short gaps', async () => {
  const { p, tick, cb } = await playback()
  cb.bufferingUpdate(events.BUFFERING_START, 0)
  tick(190)
  assert.equal(p.bufferText, '')
  cb.bufferingUpdate(events.BUFFERING_END, 0)
  tick(200)
  assert.equal(p.bufferText, '')
  cb.bufferingUpdate(events.BUFFERING_START, 0)
  cb.bufferingUpdate(events.BUFFERING_PERCENT, 42)
  tick(400)
  assert.equal(p.bufferText, '正在缓冲 42%')
  cb.bufferingUpdate(events.BUFFERING_PERCENT, Infinity)
  tick(400)
  assert.equal(p.bufferText, '正在缓冲')
  cb.bufferingUpdate(events.BUFFERING_END, 0)
  assert.equal(p.bufferText, '')
  p.release()
})

test('paused, scrubbing, background, released and stale players do not leave a spinner', async () => {
  const { p, tick, cb, timers } = await playback()
  const stale = cb.bufferingUpdate
  const staleCheck = [...timers.values()][0]
  tick(6600)
  cb.stateChange('paused')
  assert.equal(timers.size, 0)
  assert.equal(p.bufferText, '')
  cb.stateChange('playing')
  p.sliding = true
  tick(12000)
  assert.equal(p.bufferText, '')
  p.sliding = false
  tick(400)
  assert.equal(p.bufferText, '')
  p.foreground = false
  p.pauseHidden()
  tick(20000)
  assert.equal(timers.size, 0)
  assert.equal(p.bufferText, '')
  p.release()
  assert.equal(cb.bufferingUpdate, undefined)
  stale(events.BUFFERING_START, 0)
  staleCheck()
  assert.equal(p.bufferStart, -1)
  assert.equal(p.bufferText, '')
})

test('manual retry, stream switch and error fallback keep the stopped position across a reload', async () => {
  for (const action of ['retry', 'switchStream', 'error']) {
    const { p, players, tick, cb, sources, timers } = await playback()
    tick(6600)
    const stale = cb.timeUpdate
    if (action === 'error') cb.error({ code: 7, message: 'interrupted' })
    else p[action]()
    await new Promise((resolve) => setImmediate(resolve))
    stale(77777)
    assert.equal(players.length, 2)
    assert.deepEqual(players[1].seeks, [30000])
    assert.equal(sources[1][0], action === 'retry' ? 'original' : 'light')
    assert.equal(p.playhead, 30000)
    assert.equal(p.bufferText, '')
    assert.equal(timers.size, 1)
    players[1].callbacks.timeUpdate(30100)
    assert.equal(p.playhead, 30100)
    p.release()
    assert.equal(timers.size, 0)
  }
})
