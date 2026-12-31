import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frameFrom, Photos, sampleFrames } from '../entry/src/main/ets/core/Library.ts'
import {
  buildCreateChainBody,
  canAddToMomentSelection,
  chainPayloadFields,
  exifWall,
  fieldsForManifest,
  MOMENT_MAX_PHOTOS,
  MomentDraft,
  momentErrorText,
  MomentRequestError,
  momentWallFromFrame,
  moveMomentItem,
  normalizeMomentOrigin,
  parseExifCoordinate,
  parseMomentResponse,
  previewAppKey,
  selectionMediaKind,
  sortTemplates,
  summarizeMomentPayload,
  toggleMomentSelection,
  validateMomentAppKey,
  writableChains
} from '../entry/src/main/ets/core/MomentModel.ts'
import {
  checkVideoLimits,
  inferVideoMime,
  MomentPosterCache,
  retryMomentTransfer,
  runMomentUploadQueue,
  uploadMomentParts
} from '../entry/src/main/ets/core/MomentTransfer.ts'
import { row } from './photo-fixture.mjs'

const photo = (id, time = 1767187200) => frameFrom({ ...row(id, 'photo'), time }, false)
const video = (id, durationMs = 15000, size = 8 * 1024 * 1024) => frameFrom({
  ...row(id, 'video'),
  filename: 'CLIP_' + id + '.mp4',
  filesize: size,
  additional: { video_meta: { duration: durationMs } }
}, false)

test('Moment origin enforces HTTPS-only hosts without paths or query strings', () => {
  assert.equal(normalizeMomentOrigin('moment.aimo.plus'), 'https://moment.aimo.plus')
  assert.equal(normalizeMomentOrigin('https://Moment.Aimo.Plus:443/'), 'https://moment.aimo.plus')
  assert.equal(normalizeMomentOrigin('https://moment.example.com:8443/'), 'https://moment.example.com:8443')
  for (const bad of ['', 'http://moment.aimo.plus', 'http://192.168.1.5:3000', 'ftp://a.com',
    'https://moment.aimo.plus/api', 'https://moment.aimo.plus?a=1', 'https://moment.aimo.plus:70000', 'https://a..b']) {
    assert.throws(() => normalizeMomentOrigin(bad), /HTTPS|格式|端口/, bad)
  }
})

test('Moment AppKey validation requires mmt_ prefix and masks preview', () => {
  const token = 'mmt_' + 'aB12_xyz-9'.repeat(5)
  assert.equal(validateMomentAppKey('  ' + token + '  '), token)
  assert.equal(previewAppKey(token), 'mmt_aB12***yz-9')
  for (const bad of ['', 'jwt_token_12345678901234567890', 'mmt_short', 'mmt_has space 123456789012345678']) {
    assert.throws(() => validateMomentAppKey(bad), /AppKey/, bad)
  }
})

test('Selection enforces strict mutual exclusion: up to 9 photos OR 1 video', () => {
  let picked = []
  for (let i = 1; i <= MOMENT_MAX_PHOTOS; i++) {
    picked = toggleMomentSelection(picked, photo(i))
  }
  assert.equal(picked.length, 9)
  assert.equal(selectionMediaKind(picked), 'media')
  // 10th photo rejected
  assert.equal(canAddToMomentSelection(picked, photo(10)).ok, false)
  assert.throws(() => toggleMomentSelection(picked, photo(10)), /9 张/)
  // Adding a video while photos are selected is rejected
  assert.equal(canAddToMomentSelection(picked, video(99)).ok, false)
  assert.throws(() => toggleMomentSelection(picked, video(99)), /不能同时选择照片和视频/)
  // Deselecting works
  picked = toggleMomentSelection(picked, photo(1))
  assert.equal(picked.length, 8)
  // Reordering works
  const moved = moveMomentItem(picked, 0, 2)
  assert.equal(moved[2].id, 2)
  assert.equal(moved[0].id, 3)

  // Video selection is exclusive to 1 item
  const oneVideo = toggleMomentSelection([], video(50))
  assert.equal(oneVideo.length, 1)
  assert.equal(selectionMediaKind(oneVideo), 'video')
  assert.throws(() => toggleMomentSelection(oneVideo, video(51)), /1 个视频/)
  assert.throws(() => toggleMomentSelection(oneVideo, photo(1)), /1 个视频/)
  // Demo samples cannot be selected
  assert.equal(canAddToMomentSelection([], sampleFrames(new Date())[0]).ok, false)
  // Single live photo can toggle to video mode
  assert.equal(selectionMediaKind([photo(1)], true), 'video')
  assert.equal(selectionMediaKind([]), 'text')
})

test('Synology UTC-shaped wall time maps cleanly to Moment happenedAt, offset and backfill', () => {
  const f = photo(1, Date.UTC(2025, 4, 10, 14, 30, 0) / 1000)
  const wall = momentWallFromFrame(f)
  assert.equal(new Date(wall).toISOString(), '2025-05-10T14:30:00.000Z')
  const draft = new MomentDraft()
  draft.initFromFrame(f)
  const expectedIso = new Date(wall + draft.tzOffset() * 60000).toISOString()
  assert.equal(draft.happenedAtIso(), expectedIso)
  assert.equal(draft.isBackfill(Date.UTC(2026, 0, 1)), true)
  assert.equal(draft.isBackfill(Date.parse(expectedIso) + 60_000), false)

  assert.equal(exifWall('2026:07:15 09:42:11'), Date.UTC(2026, 6, 15, 9, 42))
  assert.equal(parseExifCoordinate('30/1, 15/1, 36/1', 'N'), 30.26)
  assert.equal(parseExifCoordinate('120, 9, 0', 'W'), -120.15)
})

test('MomentDraft preserves per-chain state, validates full template payloads, place and poster rules', () => {
  const babyManifest = {
    version: 1,
    kinds: [
      {
        key: 'milestone',
        label: '里程碑',
        payloadSchema: {
          properties: {
            catalog_key: { type: 'string' },
            custom_label: { type: 'string' },
            note: { type: 'string' }
          }
        }
      },
      {
        key: 'metric',
        label: '成长记录',
        payloadSchema: {
          properties: {
            metric: { type: 'string', enum: ['height', 'weight'] },
            value: { type: 'number' },
            unit: { type: 'string', enum: ['cm', 'kg'] }
          }
        }
      }
    ],
    milestoneCatalog: [
      { key: 'first-steps', label: '第一次走路', icon: 'milestone-first-steps' }
    ]
  }
  const fields = fieldsForManifest(babyManifest, 'milestone')
  assert.equal(fields[0].type, 'catalog')
  assert.equal(summarizeMomentPayload(babyManifest, 'milestone', { catalog_key: 'first-steps' }), '第一次走路')
  assert.equal(summarizeMomentPayload(babyManifest, 'metric', { metric: 'height', value: 78.5, unit: 'cm' }), '身高 78.5cm')

  const draft = new MomentDraft()
  draft.switchChain('chain-baby')
  draft.chain.kind = 'milestone'
  draft.chain.payload = { catalog_key: 'first-steps' }
  draft.chain.tagIds = ['t1']
  draft.chain.people = [{ id: 'p1', name: '宝宝' }]
  draft.applyAutoPlace({ lat: 30.259, lng: 120.155 }, '西湖')

  // Switching to another chain and back retains draft
  draft.switchChain('chain-daily')
  assert.equal(draft.chain.kind, 'standard')
  assert.deepEqual(draft.chain.tagIds, [])
  draft.switchChain('chain-baby')
  assert.equal(draft.chain.kind, 'milestone')
  assert.deepEqual(draft.chain.tagIds, ['t1'])

  // Structured text-only moment fills fallback summary as content
  const textBody = draft.buildBody(babyManifest, 'text', [])
  assert.equal(textBody['type'], 'text')
  assert.equal(textBody['content'], '第一次走路')
  assert.equal(textBody['kind'], 'milestone')
  assert.deepEqual(textBody['personIds'], ['p1'])
  assert.deepEqual(textBody['place'], { lat: 30.259, lng: 120.155, name: '西湖' })
  assert.equal(textBody['posterMediaId'], undefined)

  // Video carries posterMediaId; media grid omits posterMediaId
  const videoBody = draft.buildBody(babyManifest, 'video', ['m-vid'], 'm-poster')
  assert.equal(videoBody['posterMediaId'], 'm-poster')
  const mediaBody = draft.buildBody(babyManifest, 'media', ['m-1', 'm-2'], 'm-poster')
  assert.equal(mediaBody['posterMediaId'], undefined)

  // Removing coords leaves manual place name only
  draft.removeCoords()
  assert.deepEqual(draft.placePayload(), { name: '西湖' })
  assert.equal(draft.applyAutoPlace({ lat: 1, lng: 2 }, 'other'), false)
})

test('Chain creation validates name, visibility, templates, colors and baby birthdate payload', () => {
  const templates = sortTemplates([
    { key: 'u_custom', scope: 'user', name: '我的自定义', description: null, icon: '⭐', status: 'active' },
    { key: 'archived_one', scope: 'user', name: '已归档', description: null, icon: '⭐', status: 'archived' },
    { key: 'travel', scope: 'official', name: '旅行', description: null, icon: 'tpl-travel', status: 'active' },
    { key: 'daily', scope: 'official', name: '日常生活', description: null, icon: 'tpl-daily', status: 'active' }
  ])
  assert.deepEqual(templates.map(t => t.key), ['daily', 'travel', 'u_custom'])

  const babyChainFields = chainPayloadFields({
    chainPayloadSchema: {
      properties: {
        baby_name: { type: 'string' },
        birthdate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        gender: { type: 'string', enum: ['boy', 'girl', 'unknown'] },
        trips: { type: 'array' }
      }
    }
  })
  assert.deepEqual(babyChainFields.map(f => f.key + ':' + f.type), ['baby_name:text', 'birthdate:date', 'gender:enum'])

  const body = buildCreateChainBody('宝宝日记', '点滴成长', 'baby', 'private', 'orange', '👶',
    { baby_name: '团子', birthdate: '2025-06-01', gender: 'girl' })
  assert.equal(body.name, '宝宝日记')
  assert.equal(body.template, 'baby')
  assert.equal(body.color, 'orange')
  assert.deepEqual(body.payload, { baby_name: '团子', birthdate: '2025-06-01', gender: 'girl' })

  assert.throws(() => buildCreateChainBody('  ', '', 'daily', 'private', '', '', {}), /名称/)
  assert.throws(() => buildCreateChainBody('宝宝', '', 'baby', 'private', '', '', { birthdate: '2025-02-30' }), /出生日期/)
  assert.deepEqual(writableChains([
    { id: '1', name: 'A', description: null, template: 'daily', myRole: 'owner' },
    { id: '2', name: 'B', description: null, template: 'daily', myRole: 'viewer' },
    { id: '3', name: 'C', description: null, template: 'travel', myRole: 'editor' }
  ]).map(c => c.id), ['1', '3'])
})

test('Multipart upload orchestration, retries, video limits and poster caching work reliably', async () => {
  assert.equal(inferVideoMime('DJI_001.MP4'), 'video/mp4')
  assert.equal(inferVideoMime('clip.mov'), 'video/quicktime')
  assert.equal(inferVideoMime('clip.mkv'), '')
  assert.match(checkVideoLimits(video(1, 301000, 1024)), /5 分钟/)
  assert.match(checkVideoLimits(video(2, 10000, 501 * 1024 * 1024)), /500 MB/)
  assert.equal(checkVideoLimits(video(3, 60000, 50 * 1024 * 1024)), '')

  // 20 MB file with 8 MB partSize -> 3 parts (8, 8, 4 MB)
  const signedBatches = []
  const chunks = []
  const parts = await uploadMomentParts(
    { mediaId: 'm1', method: 'multipart', partSize: 8 * 1024 * 1024 },
    20 * 1024 * 1024,
    async (req) => {
      signedBatches.push(req.partNumbers)
      return { urls: req.partNumbers.map(n => ({ partNumber: n, url: 'https://s3.test/p' + n })) }
    },
    async (url, start, length, onBytes) => {
      chunks.push([url, start, length])
      onBytes(length)
      return '"etag-' + start + '"'
    }
  )
  assert.deepEqual(signedBatches, [[1, 2, 3]])
  assert.deepEqual(chunks.map(c => c[2]), [8 * 1024 * 1024, 8 * 1024 * 1024, 4 * 1024 * 1024])
  assert.deepEqual(parts.map(p => p.partNumber), [1, 2, 3])

  // Queue progress reaches 100%
  const percents = []
  const ids = await runMomentUploadQueue(
    [{ size: 100 }, { size: 300 }],
    async (item, i, loaded) => { loaded(item.size / 2); return 'id-' + i },
    (p) => percents.push(p.percent)
  )
  assert.deepEqual(ids, ['id-0', 'id-1'])
  assert.equal(percents.at(-1), 100)

  // Retry on 503 succeeds on 2nd attempt, does not retry 401
  const statusOf = (err) => err instanceof MomentRequestError ? err.status : 0
  let tries = 0
  const ok = await retryMomentTransfer(async () => {
    tries++
    if (tries === 1) throw new MomentRequestError(503, 'HTTP_503')
    return 'done'
  }, () => true, statusOf)
  assert.equal(ok, 'done')
  assert.equal(tries, 2)

  let authTries = 0
  await assert.rejects(() => retryMomentTransfer(async () => {
    authTries++
    throw new MomentRequestError(401, 'UNAUTHORIZED')
  }, () => true, statusOf), /UNAUTHORIZED/)
  assert.equal(authTries, 1)

  // Poster cache reuses uploaded poster until rejected by MEDIA_INVALID
  const cache = new MomentPosterCache()
  let uploads = 0
  const p1 = await cache.get('c1', 'v1', async () => 'poster-' + (++uploads))
  const p2 = await cache.get('c1', 'v1', async () => 'poster-' + (++uploads))
  assert.equal(p1, p2)
  assert.equal(uploads, 1)
  cache.rejected(400, 'MEDIA_INVALID')
  const p3 = await cache.get('c1', 'v1', async () => 'poster-' + (++uploads))
  assert.equal(p3, 'poster-2')
})

test('Synology itemMetadata parses GPS, address, persons and tags with graceful fallback', async () => {
  const api = new Photos('https://nas.test:5001', {
    async post(_url, _h, body) {
      const p = Object.fromEntries(new URLSearchParams(body))
      if (p.method === 'login') return { success: true, data: { sid: 's1' } }
      assert.equal(p.api, 'SYNO.Foto.Browse.Item')
      assert.equal(p.method, 'get')
      return {
        success: true,
        data: {
          list: [{
            id: 42,
            filename: 'IMG_42.jpg',
            time: 1767187200,
            type: 'photo',
            additional: {
              exif: { gps: { latitude: 30.259, longitude: 120.155 } },
              address: { country: '中国', city: '杭州市', county: '西湖区', landmark: '断桥' },
              person: [{ name: '小夏' }, { name: '' }, { name: '小夏' }],
              tag: [{ name: '旅行' }, { name: '日落' }]
            }
          }]
        }
      }
    }
  })
  await api.login('u', 'p', '')
  const meta = await api.itemMetadata(photo(42))
  assert.equal(meta.lat, 30.259)
  assert.equal(meta.lng, 120.155)
  assert.equal(meta.placeName, '杭州市 · 西湖区 · 断桥')
  assert.deepEqual(meta.people, ['小夏'])
  assert.deepEqual(meta.tags, ['旅行', '日落'])
})

test('Moment error parsing extracts API error codes and validation field hints', () => {
  assert.throws(() => parseMomentResponse(401, JSON.stringify({ error: { code: 'UNAUTHORIZED' } })),
    (err) => err instanceof MomentRequestError && err.status === 401 && momentErrorText(err).includes('AppKey'))
  assert.throws(() => parseMomentResponse(401, JSON.stringify({
    error: { code: 'AuthorizationRequiredError', message: 'Authorization is required for request on GET /api/auth/me' }
  })), (err) => err instanceof MomentRequestError && err.status === 401 && momentErrorText(err).includes('AppKey'))
  assert.throws(() => parseMomentResponse(429, JSON.stringify({ error: { code: 'TooManyRequests' } })),
    (err) => err instanceof MomentRequestError && err.status === 429 && momentErrorText(err).includes('频繁'))
  assert.throws(() => parseMomentResponse(400, JSON.stringify({
    error: { code: 'VALIDATION_ERROR', details: [{ path: ['payload'], message: 'MOMENT_PAYLOAD_INVALID' }] }
  })), (err) => momentErrorText(err).includes('模板'))
})
