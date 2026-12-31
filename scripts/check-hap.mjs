import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { checkOriginals } from './check-originals.mjs'
checkOriginals()
const file=process.argv.slice(2).find(s=>!s.startsWith('--')) ?? 'entry/build/default/outputs/default/entry-default-unsigned.hap'
const entry=name=>execFileSync('unzip',['-p',file,name],{maxBuffer:6*1024*1024})
const descriptor=JSON.parse(entry('module.json'))
assert.equal(descriptor.app.bundleName,'plus.aimo.zhencang')
assert.equal(descriptor.app.label,'$string:app_name')
const home=descriptor.module.abilities.find(a=>a.name==='EntryAbility')
assert.equal(home.label,descriptor.app.label)
assert.equal(descriptor.app.icon,'$media:launcher_icon')
assert.equal(home.icon,descriptor.app.icon)
assert.equal(home.startWindowIcon,'$media:logo')
const media='resources/base/media/'
const layers=JSON.parse(entry(media+'launcher_icon.json'))['layered-image']
// Resource compilation may replace media names with numeric IDs.
assert.match(layers.foreground,/^\$media:(?:logo_foreground|[1-9]\d*)$/)
assert.match(layers.background,/^\$media:(?:logo_background|[1-9]\d*)$/)
assert.notEqual(layers.background,layers.foreground)
// DevEco may downsample and re-encode PNGs when packaging.
for(const name of ['logo','logo_background','logo_foreground']) {
  const path=media+name+'.png'
  const source=readFileSync('AppScope/'+path)
  assert.equal(source.readUInt32BE(16),1024,path)
  assert.equal(source[25],name==='logo_foreground'?6:2,path)
  for(const png of [source,entry(path)]) {
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a',path)
    const width=png.readUInt32BE(16)
    assert.equal(width,png.readUInt32BE(20),path)
    assert.ok(width>=216,path)
  }
}
for (const name of ['cat_camera', 'paw_photos']) {
  const path = media + name + '.webp'
  const webp = entry(path)
  assert.equal(webp.toString('ascii', 0, 4), 'RIFF', path)
  assert.equal(webp.toString('ascii', 8, 12), 'WEBP', path)
  assert.ok(webp.length > 1024, path)
}
assert.ok(entry('resources.index').includes(Buffer.from('帧藏相册')),'安装包缺少帧藏相册应用名')
assert.deepEqual([...descriptor.module.deviceTypes].sort(), ['phone','tablet'])
assert.equal(descriptor.app.minAPIVersion, 60000020)
const permissions=['ohos.permission.GET_NETWORK_INFO','ohos.permission.INTERNET','ohos.permission.STORE_PERSISTENT_DATA']
if(process.argv.includes('--album'))permissions.push('ohos.permission.READ_IMAGEVIDEO')
assert.deepEqual(descriptor.module.requestPermissions.map(p=>p.name).sort(),permissions.sort())
assert.equal(descriptor.app.versionName,'0.3.1')
assert.equal(descriptor.app.versionCode,10010)
assert.equal(home.orientation, 'auto_rotation_restricted')
assert.equal(descriptor.module.extensionAbilities[0].type,'form')
for(const abc of ['ets/modules.abc','ets/widgets.abc'])assert(entry(abc).length>500)
const forms=JSON.parse(entry('resources/base/profile/form_config.json')).forms
assert.deepEqual(forms.map(x=>x.name),['MemoryCard','HistoryCard'])
assert.equal(forms[1].isDefault,false)
assert.equal(forms[1].scheduledUpdateTime,'08:30')
assert.deepEqual(forms[1].supportDimensions,['2*2','2*4'])
const form=forms[0]
assert.deepEqual(form.supportDimensions,['2*2','2*4'])
assert.equal(form.scheduledUpdateTime,'08:30')
for (const name of ['sun.mp4','tide.mp4',...Array.from({length:6},(_,i)=>'scene'+(1+i)+'.jpg')]) {
  const path='resources/rawfile/'+name
  assert.deepEqual(entry(path),readFileSync('entry/src/main/'+path))
}
console.log('Verified '+descriptor.app.bundleName+' '+descriptor.app.versionName+' including layered icon, brand illustrations, widget, 8 demo assets and scoped backup permissions')
