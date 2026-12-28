import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { parseInput, runCheck, samples, transport } from '../scripts/nas-check.mjs'

function fixture() {
  const stored = new Map()
  const wire = {
    apiUrl: 'https://test.invalid/webapi/entry.cgi',
    calls: [], writes: [], messages: [], extra: false,
    timeline: list => list, otp: '135790',
    async post(url,headers,body) {
      assert.equal(url, wire.apiUrl)
      const q = Object.fromEntries(new URLSearchParams(body))
      wire.calls.push(q.method)
      if (q.method === 'login') {
        assert.equal(q.account,'zhencang_test')
        assert.equal(q.session,undefined)
        assert.equal(q.passwd,'local-only')
        assert.equal(q.otp_code,wire.otp || undefined)
        return {success:true,data:{sid:'session-in-memory'}}
      }
      assert.equal(headers.Cookie,'id=session-in-memory')
      if (q.method === 'logout') return {success:true}
      if (q.api === 'SYNO.Foto.Browse.Item') {
        const list = Array.from(stored.values()).map((f,i) => ({
          id:i+1,filename:f.target,folder_id:2,time:f.stamp,type:f.target.endsWith('.mp4')?'video':'photo',
          filesize:f.size, additional:{video_meta:{duration:3000}}
        }))
        if (wire.extra) list.push({filename:'personal-example.jpg',id:100})
        return {success:true,data:{list:wire.timeline(list)}}
      }
      if(q.method==='getinfo') {
        return {success:true,data:{files:JSON.parse(q.path).map(path=>{
          const f = stored.get(path)
          return f ? {path,isdir:false,additional:{size:f.size}} : {path,code:408}
        })}}
      }
      if(q.method==='start') {
        wire.last = stored.get(JSON.parse(q.file_path))
        return {success:true,data:{taskid:'local-task'}}
      }
      assert.equal(q.method,'status')
      return {success:true,data:{finished:true,md5:createHash('md5').update(wire.last.bytes).digest('hex')}}
    },
    async upload(headers, fields, file) {
      assert.equal(headers.Cookie,'id=session-in-memory')
      assert.equal(fields.overwrite,'false')
      assert.match(fields.path,/^\/home\/Photos\/MobileBackup\/zhencang\/\d{4}\/\d{2}$/)
      const path = fields.path+'/'+file.target
      assert(!stored.has(path))
      wire.writes.push(file.target)
      // Photos returns local wall-clock fields on its UTC-shaped timeline.
      const when = new Date(Number(fields.mtime))
      stored.set(path,{ ...file,stamp:when.getTime()/1000 - when.getTimezoneOffset()*60 })
      return {success:true}
    },
    async send(url,headers) {
      const q = new URL(url).searchParams
      assert.equal(headers.Cookie,'id=session-in-memory')
      assert(q.get('api').startsWith('SYNO.Foto.'))
      const files=[...stored.values()]
      if(headers.Range) {
        const {size,bytes}=files.at(-1)
        return {data:bytes.subarray(0,4096),status:206,headers:{'content-range':'bytes 0-4095/'+size}}
      }
      return {data:files[0].bytes,status:200}
    }
  }
  const run = today => runCheck(wire,'local-only',wire.otp,m=>wire.messages.push(m),1,today)
  return {wire,run,stored}
}

test('real-NAS harness only permits four fixed assets and a duplicate pass makes no writes', async()=>{
  const {wire,run}=fixture()
  await run()
  assert.equal(wire.writes.length,4)
  assert.equal(wire.calls.filter(m=>m==='status').length,8)
  assert.equal(wire.calls.at(-1),'logout')
  assert.ok(wire.messages.some(m=>m.includes('已存在 3 项')))
  assert.ok(wire.messages.some(m=>m.includes('HTTP 206')))
  assert.ok(wire.messages.some(m=>m.includes('匹配到同名短片')))
  assert.ok(wire.messages.some(m=>m.includes('往年同日的样本已匹配')))
  await run()
  assert.equal(wire.writes.length,4)
  assert.doesNotMatch(wire.messages.join(), /session-in-memory|local-only|135790/)
})

test('single-line stdin, with or without a trailing newline, needs no OTP', async()=>{
  assert.deepEqual(parseInput('local-only'), ['local-only',''])
  assert.deepEqual(parseInput('local-only\n'), ['local-only',''])
  assert.deepEqual(parseInput('local-only\r\n135790\r\n'), ['local-only','135790'])
  assert.throws(()=>parseInput('local-only\n13579'))
  assert.throws(()=>parseInput('local-only\n135790\nextra'))
  const {wire,run}=fixture()
  wire.otp=parseInput('local-only')[1]
  await run()
  assert.equal(wire.calls.at(-1),'logout')
})

test('later days and months reuse the same targets, even before Photos catches up', async()=>{
  const {wire,run,stored}=fixture()
  await run(new Date(2026,11,26))
  const paths=[...stored.keys()]
  assert.equal(paths.length,4)
  assert.match(paths[0], /\/2025\/12\//)
  for(const path of paths.slice(1)) assert.match(path, /\/2026\/12\//)
  assert.ok(wire.messages.some(m=>m.includes('真实当天也命中')))
  await run(new Date(2026,11,27))
  let stale=true
  wire.timeline=list=>{
    if (!stale) return list
    stale=false
    return []
  }
  wire.messages.length=0
  await run(new Date(2027,0,1))
  assert.equal(wire.writes.length,4)
  assert.deepEqual([...stored.keys()],paths)
  assert.ok(wire.messages.some(m=>m.includes('按模拟日期 2026-12-26，往年同日的样本已匹配')))
  assert.ok(wire.messages.some(m=>m.includes('真实当天未命中')))
})

test('non-fixture items in the personal timeline prevent any upload',async()=>{
  const {wire,run}=fixture()
  wire.extra=true
  await assert.rejects(run,/非测试内容/)
  assert.equal(wire.writes.length,0)
  assert.deepEqual(wire.calls,['login','list_with_filter','logout'])
})

test('a name conflict stops the test without overwriting or picking an alternate name', async()=>{
  const {wire,run,stored}=fixture()
  const f=samples()[0].files[0]
  stored.set(f.folder+'/'+f.target,{...f,size:42})
  await assert.rejects(run,/目标路径冲突/)
  assert.equal(wire.writes.length,0)
  assert.equal(wire.calls.at(-1),'logout')
})

test('a conflict in the last target prevents any writes, even when the size matches',async()=>{
  const {wire,run,stored}=fixture()
  const f=samples()[2].files[0]
  stored.set(f.folder+'/'+f.target,{...f,bytes:Buffer.alloc(f.size)})
  await assert.rejects(run,/目标路径冲突/)
  assert.equal(wire.writes.length,0)
  assert.equal(wire.calls.at(-1),'logout')
})

test('an unrelated folder or duplicate name in the timeline prevents writes',async()=>{
  const {wire,run,stored}=fixture()
  const f=samples()[1].files[0]
  stored.set('/other/'+f.target,f)
  await assert.rejects(run,/同名条目/)
  stored.set(f.folder+'/'+f.target,f)
  await assert.rejects(run,/非测试内容/)
  assert.equal(wire.writes.length,0)
})

test('a missing motion clip fails unless Photos merged the pair into one live item',async()=>{
  const {wire,run}=fixture()
  const [cover,clip]=samples()[1].files
  wire.timeline=list=>list.filter(row=>row.filename!==clip.target)
  await assert.rejects(run,/动态照片配对失败/)
  assert.equal(wire.calls.at(-1),'logout')
  wire.timeline=list=>list.filter(row=>row.filename!==clip.target)
    .map(row=>row.filename===cover.target ? {...row,type:'live'} : row)
  await run()
  assert.equal(wire.writes.length,4)
  assert.ok(wire.messages.some(m=>m.includes('群晖识别为动态照片')))
})

test('a malformed DSM code or a known error prefix cannot leak response data',async()=>{
  const {wire,run}=fixture()
  const secret='session-in-memory local-only 135790'
  wire.upload=async()=>({success:false,error:{code:secret}})
  await assert.rejects(run,err=>err.message.includes('失败') && !err.message.includes(secret))
  wire.upload=async()=>{throw Error('账号或密码不正确'+secret)}
  await assert.rejects(run,err=>err.message.includes('失败') && !err.message.includes(secret))
  assert.doesNotMatch(wire.messages.join(), /session-in-memory|local-only|135790/)
  assert.equal(wire.calls.at(-1),'logout')
})

test('a connection failure never prints server text, credentials or session details', async()=>{
  const {wire,run}=fixture()
  wire.upload=async()=>{throw Error('session-in-memory local-only 135790')}
  await assert.rejects(run,err=>! /session-in-memory|local-only|135790/.test(err.message))
  assert.equal(wire.calls.at(-1),'logout')
})

test('network adapter blocks non-LAN destinations, redirects and unrelated endpoints before sending',async()=>{
  assert.throws(()=>transport('example.test','8.8.8.8'))
  assert.throws(()=>transport('example.test',''))
  const test=transport('example.test','192.168.1.1')
  await assert.rejects(test.send('https://other.invalid/webapi/entry.cgi',{}),/测试范围/)
  await assert.rejects(test.send('https://example.test/other',{}),/测试范围/)
})
