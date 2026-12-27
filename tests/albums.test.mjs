import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Photos, PAGE_SIZE, merge, SessionExpiredError } from '../entry/src/main/ets/core/Library.ts'
import { sanitizeDiag } from '../entry/src/main/ets/core/Diag.ts'
import { checkSource } from '../scripts/check-originals.mjs'

async function session(replies) {
  const calls = [], sentHeaders = []
  const photos = new Photos('photos.example.test', {
    async post(url, headers, body) {
      const params = Object.fromEntries(new URLSearchParams(body))
      if (params.method === 'login') return {success:true, data:{sid:'test'}}
      assert.equal(headers.Cookie, 'id=test')
      assert.equal(url, 'https://photos.example.test/webapi/entry.cgi')
      calls.push(params)
      sentHeaders.push(headers)
      return replies.shift()
    }
  })
  await photos.login('sample','sample','')
  return {photos,calls,sentHeaders}
}
const list = list => ({success:true, data:{list}})
const fail = code => ({success:false, error:{code}})

test('shared and owned albums have separate read-only lists, raw offsets and safe cover metadata', async () => {
  const first = Array.from({length:PAGE_SIZE}, (_,i) => ({id:i+1, name:'旅行', item_count:i}))
  first[0].additional = {thumbnail:{unit_id:101,cache_key:'version'}}
  first[1].id = -1
  first[2].passphrase = 'never-store'
  const {photos,calls} = await session([list(first),list([]),list([{id:5,name:'家庭'}])])
  const page = await photos.albums(true,0)
  assert.equal(page.more,true)
  assert.equal(page.count,PAGE_SIZE)
  assert.equal(page.albums.length,PAGE_SIZE-1)
  assert.equal(page.albums[0].count,0)
  assert.equal(page.albums[0].cover.unitId,101)
  assert.equal(page.albums[0].name,'旅行')
  assert.doesNotMatch(JSON.stringify(page), /never-store/)
  assert.equal((await photos.albums(true,page.count)).more,false)
  assert.equal((await photos.albums(false,0)).albums[0].count,-1)
  assert.deepEqual(calls.map(p=>[p.api,p.method,p.offset,p.version]), [
    ['SYNO.Foto.Sharing.Misc','list_shared_with_me_album','0','2'],
    ['SYNO.Foto.Sharing.Misc','list_shared_with_me_album',String(PAGE_SIZE),'2'],
    ['SYNO.Foto.Browse.Album','list','0','2']
  ])
})

test('every album detail request stays scoped and equal IDs in two spaces are distinct', async () => {
  const rows = Array.from({length:PAGE_SIZE},(_,i)=>({id:i+1, filename:i+'.jpg', time:10}))
  rows[1] = {id:1,filename:'team.mp4',owner_user_id:0,time:15}
  const {photos,calls} = await session([list(rows),list([rows[0]])])
  const page = await photos.albumItems(9,0)
  const next = await photos.albumItems(9,page.count)
  assert.equal(page.more,true)
  assert.equal(next.more,false)
  assert.equal(merge(page.frames,next.frames).length,PAGE_SIZE)
  assert.equal(page.frames[1].video(),true)
  assert.match(photos.original(page.frames[1]),/FotoTeam\.Download/)
  assert.match(photos.thumbnail(page.frames[0],'sm'),/Foto\.Thumbnail/)
  for (const params of calls) {
    assert.equal(params.album_id,'9')
    assert.equal(params.method,'list')
    assert.equal(params.api,'SYNO.Foto.Browse.Item')
    assert.equal(params.limit,String(PAGE_SIZE))
  }
  assert.equal(calls[1].offset,String(PAGE_SIZE))
})

test('bad album IDs, revoked access, incompatible servers and expired sessions cannot fall back to a timeline',async()=>{
  const {photos,calls} = await session([fail(105), fail(103), fail(119), {success:true,data:{}}])
  for(const id of [0,-1,1.25,Number.NaN]) await assert.rejects(photos.albumItems(id,0), /无效/)
  await assert.rejects(photos.albumItems(4,0), /权限/)
  await assert.rejects(photos.albumItems(4,0), /兼容/)
  await assert.rejects(photos.albums(true,0), SessionExpiredError)
  await assert.rejects(photos.albums(true,0), /无法识别/)
  assert.equal(calls.length,4)
  for(const method of ['set_shared','update','delete','create']) {
    assert.throws(()=>checkSource('core/Library.ts', "form({api:'SYNO.Foto.Sharing.Misc',method:'"+method+"'})"))
  }
})

test('received album uses its invitation on all pages and isolates requests with the same item ID', async () => {
  const photosInAlbum = Array.from({length:PAGE_SIZE},(_,i) => ({id:i+1,filename:i+'.jpg'}))
  const invites = [
    {id:9,passphrase:'invite-one',additional:{thumbnail:{unit_id:17,cache_key:'abc'}}},
    {id:10,additional:{sharing_info:{passphrase:'invite-two'}}}
  ]
  const {photos,calls,sentHeaders} = await session([list(invites),list(photosInAlbum),
    list([{id:73,type:'video'}]),list([photosInAlbum[0]]),list([photosInAlbum[0]])])
  const albums = (await photos.albums(true,0)).albums
  assert.equal(albums[0].received,true)
  const cover = new URLSearchParams(photos.sharedForm(albums[0].cover,'sm'))
  assert.equal(cover.get('passphrase'),'"invite-one"')
  assert.equal(cover.get('id'),'17')
  assert.equal(cover.get('api'),'SYNO.Foto.Thumbnail')
  const first = await photos.albumItems(9,0,true)
  const video = (await photos.albumItems(9,first.count,true)).frames[0]
  const other = (await photos.albumItems(10,0,true)).frames[0]
  const owned = (await photos.albumItems(9,0,false)).frames[0]
  for(const [index,phrase] of [[1,'invite-one'],[2,'invite-one'],[3,'invite-two']]){
    assert.equal(calls[index].method,'list')
    assert.equal(calls[index].passphrase,JSON.stringify(phrase))
    assert.equal(calls[index].album_id,undefined)
    assert.equal(sentHeaders[index]['X-SYNO-SHARING'],undefined)
  }
  assert.equal(calls[2].offset,String(PAGE_SIZE))
  assert.equal(video.video(),true)
  assert.equal(new URLSearchParams(photos.sharedForm(other,'xl')).get('passphrase'),'"invite-two"')
  assert.equal(photos.sharedForm(owned,'sm'),'')
  for(const size of ['sm','m','xl','full','movie']){
    const body=new URLSearchParams(photos.sharedForm(video,size))
    assert.equal(body.get('passphrase'),'"invite-one"')
    assert.equal(body.get('album_id'),null)
  }
  assert.equal(new URLSearchParams(photos.sharedForm(video,'movie',true)).get('method'),'streaming')
  assert.equal(calls[4].album_id,'9')
  assert.equal(sentHeaders[4]['X-SYNO-SHARING'],undefined)
  assert.equal(new URLSearchParams(photos.sharedForm(first.frames[0],'full')).get('passphrase'),'"invite-one"')
  assert.doesNotMatch(JSON.stringify([albums,first,video,photos.video(video),photos.thumbnail(other,'sm')]),/invite-one|invite-two/)
  assert.doesNotMatch(sanitizeDiag('X-SYNO-SHARING: invite-one passphrase="invite-two"'), /invite-one|invite-two/)
  await photos.logout()
  assert.throws(()=>photos.sharedForm(first.frames[0],'full'),/刷新/)
})

test('metadata supplies missing access, retries a false empty page once, keeps paging on the selected API', async () => {
  const detail = {success:true,data:{album:{id:4,sharing_info:{passphrase:'code4'}}}}
  const {photos,calls} = await session([list([{id:4,item_count:73}]),detail,list([]),
    list(Array.from({length:PAGE_SIZE},(_,i)=>({id:i+1}))),list([{id:73}])])
  await photos.albums(true,0)
  assert.equal((await photos.albumItems(4,0,true)).frames.length,PAGE_SIZE)
  assert.equal((await photos.albumItems(4,PAGE_SIZE,true)).frames.length,1)
  assert.equal(calls[1].method,'get')
  assert.equal(calls[1].id,'4')
  assert.deepEqual(calls.slice(2).map(c=>c.version),['7','1','1'])
  assert.ok(calls.slice(2).every(c=>c.passphrase==='"code4"' && !c.album_id))
})

test('ID-only invitations stay scoped and revoked or unavailable shares never appear as empty libraries', async () => {
  const {photos,calls} = await session([list([{id:3,item_count:1},{id:4,passphrase:'removed'},
    {id:5,passphrase:'stale',item_count:2},{id:6,passphrase:'empty',item_count:0}]),
    fail(104),list([{id:12}]),fail(609),list([]),list([]),list([])])
  await photos.albums(true,0)
  const received = (await photos.albumItems(3,0,true)).frames[0]
  assert.equal(calls[2].album_id,'3')
  assert.equal(new URLSearchParams(photos.sharedForm(received,'full')).get('album_id'),'3')
  assert.equal(calls[2].passphrase,undefined)
  await assert.rejects(photos.albumItems(4,0,true),/权限/)
  await assert.rejects(photos.albumItems(5,0,true),/未能读取/)
  assert.equal((await photos.albumItems(6,0,true)).count,0)
  await assert.rejects(photos.albumItems(7,0,true),/刷新/)
  assert.equal(calls.length,7)
})

test('rejects an unsafe sharing header, propagates expiration during metadata lookup', async () => {
  const {photos,calls} = await session([list([{id:2,passphrase:'foo\r\nX-Extra: not-allowed'}]),
    list([{id:2}]),fail(119)])
  await assert.rejects(photos.albums(true,0),/异常/)
  await photos.albums(true,0)
  await assert.rejects(photos.albumItems(2,0,true),SessionExpiredError)
  assert.equal(calls.length,3)
})

test('received album labels use only the owner, never invited members, raw IDs or access data', async () => {
  const {photos,calls} = await session([list([
    {id:8, item_count:47, passphrase:'secret8', additional:{sharing_info:{
      owner:{id:1001,name:'  小夏\n 林  '}, permission:[{name:'member9'}], sharing_link:'private-url'}}},
    {id:10, sharing_info:{owner:{name:'阿远'}}},
    {id:12, owner_user_id:1002, additional:{sharing_info:{owner:{name:'  '}}}},
    {id:13, additional:{sharing_info:{owner:{name:1004}}}},
    {id:16, additional:{sharing_info:{is_expired:true}}}
  ])])
  const {albums} = await photos.albums(true,0)
  assert.deepEqual(JSON.parse(calls[0].additional), ['thumbnail','sharing_info'])
  assert.equal(calls.length,1)
  assert.equal(albums[0].subtitle(),'47 项 · 来自 小夏 林')
  assert.deepEqual(albums.map(a=>a.sharingLabel()),
    ['来自 小夏 林','来自 阿远','共享给我','共享给我','共享已过期'])
  assert.ok(albums.every(a=>a.received && a.shared))
  assert.doesNotMatch(JSON.stringify(albums),/private-url|secret8|member9|100[124]/)
})

test('own album sharing state stays separate from received access and covers private links', async () => {
  const {photos,calls} = await session([list([
    {id:1,item_count:0,shared:false,passphrase:'unused',additional:{sharing_info:{owner:{name:'self'},privacy_type:'private'}}},
    {id:2,shared:true,additional:{sharing_info:{privacy_type:'private'}}},
    {id:3,additional:{sharing_info:{privacy_type:'private',permission:[{name:'member'}]}}},
    {id:4,additional:{sharing_info:{privacy_type:'public-view'}}},
    {id:5,shared:true,additional:{sharing_info:{is_expired:true}}},
    {id:6,passphrase:'alone'}
  ]),list([])])
  const {albums} = await photos.albums(false,0)
  assert.deepEqual(albums.map(a=>a.sharingLabel()),['未共享','已共享','已共享','已共享','共享已过期','共享状态未知'])
  assert.equal(albums[0].subtitle(),'0 项 · 未共享')
  assert.ok(albums.every(a=>!a.received && !a.sharedBy))
  assert.doesNotMatch(JSON.stringify(albums),/unused|alone|member|self/)
  await photos.albumItems(2,0,albums[1].received)
  assert.equal(calls[1].album_id,'2')
  assert.equal(calls[1].passphrase,undefined)
})

test('legacy servers can omit sharing metadata without losing the album list or its scope', async()=>{
  const {photos,calls} = await session([fail(101),list([{id:3,passphrase:'invite3'}]), fail(105)])
  const {albums} = await photos.albums(true,72)
  assert.equal(albums[0].sharingLabel(),'共享给我')
  assert.equal(calls[1].additional,'["thumbnail"]')
  assert.equal(calls[1].offset,'72')
  assert.equal(calls[1].method,'list_shared_with_me_album')
  await assert.rejects(photos.albums(false,0),/权限/)
  assert.equal(calls.length,3)
})
