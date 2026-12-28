import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import {
  Frame,
  SessionExpiredError,
  canDeletePhoto,
  frameFrom,
  frameIndex,
  isSessionExpired,
  samePhoto,
  sampleFrames,
  withoutPhoto
} from '../entry/src/main/ets/core/Library.ts'
import { pageHandlers } from './page-fixture.mjs'
import { fake, fail, get, granted, row } from './photo-fixture.mjs'

test('confirmed photo deletion addresses one original in its own NAS space, never the thumbnail', async () => {
  for (const team of [false, true]) {
    const record = row(41, team ? 'live' : 'photo')
    const { api, seen } = fake([granted(), get({ list: [record] }), get({}), get({ list: [] })])
    await api.login('a', 'b', '')
    const item = frameFrom(record, team)
    assert.ok(canDeletePhoto(item))
    assert.equal(item.unitId, 841)
    await api.deleteNasPhoto(item, () => true)
    const endpoint = team ? 'SYNO.FotoTeam.Browse.Item' : 'SYNO.Foto.Browse.Item'
    assert.deepEqual(
      seen.slice(1).map((r) => r.params.method),
      ['get', 'delete', 'get']
    )
    for (const r of seen.slice(1)) {
      assert.equal(r.params.api, endpoint)
      assert.equal(r.params.id, '[41]')
    }
    assert.deepEqual(seen[2].params, { api: endpoint, version: '2', method: 'delete', id: '[41]' })
    assert.equal(seen[2].headers.Cookie, 'id=test-session')
  }
})

test('invitations, placeholders, demo, unknown types, videos and uncertain album ownership are read-only', async () => {
  const record = row(35)
  const { api, seen } = fake([
    granted(),
    get({ list: [record, { ...row(36), owner_user_id: 0 }, { ...row(37), owner_user_id: 35 }] })
  ])
  await api.login('a', 'b', '')
  const album = await api.albumItems(11, 0)
  assert.deepEqual(album.frames.map(canDeletePhoto), [false, true, true])
  assert.deepEqual(
    album.frames.map((f) => f.team),
    [false, true, false]
  )
  const blocked = [
    new Frame(),
    album.frames[0],
    ...sampleFrames(new Date()),
    frameFrom(row(12, 'video'), false),
    frameFrom(row(15, 'unknown'), true),
    frameFrom({ ...record, filename: '' }, false),
    ...[{ id: 0 }, { id: 2.3 }, { sharedAlbum: 14 }, { sample: 1 }, { portrait: true }, { team: undefined }].map(
      (fields) => Object.assign(frameFrom(record, false), fields)
    )
  ]
  for (const item of blocked) {
    assert.equal(canDeletePhoto(item), false)
    await assert.rejects(
      api.deleteNasPhoto(item, () => true),
      /不支持删除/
    )
  }
  assert.equal(seen.length, 2)
})

test('stale selection, changed photo, ambiguous lookup and replaced session prevent the delete request', async () => {
  const record = row(9)
  for (const list of [
    [],
    [row(10)],
    [record, row(10)],
    [record, record],
    ...[
      { filename: 'other.jpg' },
      { time: 1 },
      { filesize: 44 },
      { type: 'live' },
      { folder_id: 4 },
      { additional: {} }
    ].map((fields) => [{ ...record, ...fields }])
  ]) {
    const { api, seen } = fake([granted(), get({ list })])
    await api.login('a', 'b', '')
    await assert.rejects(
      api.deleteNasPhoto(frameFrom(record, false), () => true),
      /未执行删除/
    )
    assert.deepEqual(
      seen.map((r) => r.params.method),
      ['login', 'get']
    )
  }
  for (const changeSession of [false, true]) {
    const { api, seen } = fake([granted(), get({ list: [record] })])
    await api.login('a', 'b', '')
    const deleting = api.deleteNasPhoto(frameFrom(record, true), () => changeSession)
    if (changeSession) api.useSession({ sid: 'another', token: '' })
    await assert.rejects(deleting, /未执行删除/)
    assert.equal(seen.length, 2)
  }
})

test('no retry or optimistic success on permission failure, expiration, missing reply or unchanged NAS item', async () => {
  const record = row(8)
  for (const [reply, after, expected] of [
    [fail(105), null, /没有删除/],
    [fail(106), null, /失效/],
    [fail(500), null, /未完成删除/],
    [get({}), get({ list: [record] }), /仍在群晖/],
    [get({}), fail(105), /未能确认/],
    [get({}), get({}), /未能确认/]
  ]) {
    const { api, seen } = fake([granted(), get({ list: [record] }), reply, after])
    await api.login('a', 'b', '')
    await assert.rejects(
      api.deleteNasPhoto(frameFrom(record, true), () => true),
      expected
    )
    assert.equal(seen.filter((r) => r.params.method === 'delete').length, 1)
    assert.equal(seen.length, after ? 4 : 3)
  }
})

async function viewerPage() {
  const page = await pageHandlers(
    'pages/Index',
    ['viewing', 'confirmDelete', 'deleteConfirmed', 'removeFromView', 'dismiss'],
    { canDeletePhoto, samePhoto, withoutPhoto, frameIndex, isSessionExpired, $r: (x) => x }
  )
  const items = [1, 2, 3].map((id) => frameFrom(row(id), true))
  const calls = []
  const library = {
    api: {
      deleteNasPhoto: async (item, current) => {
        assert.ok(current())
        calls.push(item.selectionKey())
      }
    },
    forgetPhoto: (item) => calls.push('cache:' + item.selectionKey()),
    invalidatePages: () => calls.push('invalidate')
  }
  Object.assign(page, {
    session: 4,
    library,
    connected: true,
    deleting: false,
    active: 0,
    viewedKey: 's2',
    frames: items,
    catalog: items,
    single: [],
    cursor: 3,
    generation: 0,
    viewerRevision: 0,
    getUIContext: () => ({
      showAlertDialog: (options) => {
        page.dialog = options
      }
    }),
    toast: (message) => {
      page.notice = message
    },
    promptReauth: (kind) => {
      page.auth = kind
    }
  })
  return { page, calls, items, library }
}

test('dialog names the actual shared original, defaults to cancel and does not follow a changed selection', async () => {
  const { page, calls, items } = await viewerPage()
  page.confirmDelete(items[0])
  assert.equal(page.dialog, undefined)
  page.confirmDelete(items[1])
  const dialog = page.dialog
  assert.match(dialog.title, /共享空间/)
  assert.ok(dialog.message.includes(items[1].name))
  assert.match(dialog.message, /其他用户/)
  assert.match(dialog.message, /手机原件保留/)
  assert.equal(dialog.primaryButton.defaultFocus, true)
  dialog.primaryButton.action()
  assert.deepEqual(calls, [])
  page.viewedKey = 's3'
  dialog.secondaryButton.action()
  page.viewedKey = 's2'
  page.session++
  dialog.secondaryButton.action()
  await wait(0)
  assert.deepEqual(calls, [])
  assert.equal(page.frames.length, 3)
})

test('one confirmation advances to the next photo, then the previous one, then closes the last', async () => {
  const { page, calls, items, library } = await viewerPage()
  page.confirmDelete(items[1])
  page.dialog.secondaryButton.action()
  page.dialog.secondaryButton.action()
  await wait(0)
  assert.deepEqual(calls, ['s2', 'cache:s2'])
  assert.deepEqual(
    page.frames.map((f) => f.key()),
    ['s1', 's3']
  )
  assert.deepEqual(page.catalog, page.frames)
  assert.equal(page.viewedKey, 's3')
  assert.equal(page.active, 1)
  assert.equal(page.cursor, 2)
  assert.equal(page.viewerRevision, 1)
  await page.deleteConfirmed(items[2], library, 4)
  assert.equal(page.viewedKey, 's1')
  assert.equal(page.active, 0)
  await page.deleteConfirmed(items[0], library, 4)
  assert.equal(page.active, -1)
  assert.equal(page.cursor, 0)
  assert.equal(page.deleting, false)
})

test('a denied delete retains the photo, and a search deletion preserves unrelated IDs and return position', async () => {
  const { page, items, library } = await viewerPage()
  const keep = frameFrom(row(2), false)
  page.single = [items[1], keep]
  page.nextResults = () => {}
  const perform = library.api.deleteNasPhoto
  library.api.deleteNasPhoto = async () => {
    throw new Error('没有删除权限')
  }
  await page.deleteConfirmed(items[1], library, 4)
  assert.equal(page.single.length, 2)
  assert.equal(page.frames.length, 3)
  assert.match(page.notice, /权限/)
  assert.equal(page.deleting, false)
  library.api.deleteNasPhoto = perform
  const search = await pageHandlers('views/PhotoSearch', ['forgetResult'], { withoutPhoto })
  Object.assign(search, { frames: page.single, cursor: 22, generation: 1, loading: true })
  await page.deleteConfirmed(items[1], library, 4)
  search.removed = page.removedResult
  search.forgetResult()
  assert.deepEqual(search.frames, [keep])
  assert.equal(search.cursor, 21)
  assert.equal(search.generation, 2)
  assert.equal(search.loading, false)
  assert.deepEqual(page.single, [keep])
  page.dismiss()
  assert.equal(page.searchTarget, 'p2')
})

test('expired sessions ask for a fresh confirmation and never queue a delete for replay', async () => {
  const { page, library, items, calls } = await viewerPage()
  let attempts = 0
  library.api.deleteNasPhoto = async () => {
    attempts++
    throw new SessionExpiredError()
  }
  await page.deleteConfirmed(items[1], library, page.session)
  assert.equal(attempts, 1)
  assert.equal(page.auth, 'deletePhotoRequest')
  assert.match(page.notice, /重新确认/)
  assert.deepEqual(calls, ['invalidate'])
  assert.equal(page.deleting, false)
  assert.equal(page.frames.length, 3)
})

test('a pending acknowledgement keeps the photo visible and cannot change another session', async () => {
  const { page, library, items, calls } = await viewerPage()
  let finish
  library.api.deleteNasPhoto = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  const pending = page.deleteConfirmed(items[1], library, page.session)
  assert.equal(page.deleting, true)
  assert.equal(page.frames.length, 3)
  page.session++
  page.library = {}
  finish()
  await pending
  assert.deepEqual(calls, [])
  assert.equal(page.frames.length, 3)
  assert.equal(page.notice, undefined)
})
