import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Photos, PAGE_SIZE, merge, SessionExpiredError } from '../entry/src/main/ets/core/Library.ts'
import { checkSource } from '../scripts/check-originals.mjs'

async function session(replies) {
  const calls = []
  const photos = new Photos('photos.example.test', {
    async post(url, headers, body) {
      const params = Object.fromEntries(new URLSearchParams(body))
      if (params.method === 'login') return {success:true, data:{sid:'test'}}
      assert.equal(headers.Cookie, 'id=test')
      assert.equal(url, 'https://photos.example.test/webapi/entry.cgi')
      calls.push(params)
      return replies.shift()
    }
  })
  await photos.login('sample','sample','')
  return {photos,calls}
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
