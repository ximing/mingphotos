// Portable companion for reviewing the demo without a HarmonyOS device.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { sampleFrames, day, clock } from '../entry/src/main/ets/core/Library.ts'

const root='entry/src/main/resources/'
const enc=(path,mime)=>'data:'+mime+';base64,'+readFileSync(path).toString('base64')
const frames=sampleFrames(new Date()).map(f=>({
  id:f.id,title:f.name,date:day(f.stamp),time:clock(f.stamp),kind:f.kind,
  image:enc(root+'rawfile/scene'+f.sample+'.jpg','image/jpeg'),
  movie:f.kind==='photo'?null:enc(root+'rawfile/'+(f.kind==='video'?'sun':'tide')+'.mp4','video/mp4')
}))
let page=readFileSync('preview/index.html','utf8')
page=page.replace('/*FRAMES*/[]',()=>JSON.stringify(frames))
page=page.replaceAll('LOGO_DATA',enc('AppScope/resources/base/media/logo.svg','image/svg+xml'))
mkdirSync('release',{recursive:true})
writeFileSync('release/映日-离线预览.html',page)
