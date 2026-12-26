// Verify a locally built, picker-only HarmonyOS App Pack. This is not a
// signing check. Verify the production signature separately before submission.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../',import.meta.url))
function builtPackage() {
  const dir = join(root, 'build/outputs/default')
  const outputs = readdirSync(dir).filter(name => name.endsWith('-default-unsigned.app'))
  assert.equal(outputs.length,1,'未找到唯一未签名的发布包，请检查输出目录或指定文件')
  return join(dir, outputs[0])
}
const file = resolve(process.argv[2] ?? builtPackage())
assert(file.endsWith('.app'), '需传入 assembleApp 输出的 .app 文件')
const unzip = (...args) => execFileSync('unzip',args,{maxBuffer: 32*1024*1024})
const read = (pkg, name) => unzip('-p',pkg,name)
const names = pkg => unzip('-Z1',pkg).toString().trim().split(/\r?\n/)
const pack = JSON.parse(read(file,'pack.info'))
const {app, modules} = pack.summary
assert.equal(app.bundleType,'app')
assert.equal(modules.length,1)
assert.equal(modules[0].mainAbility,'EntryAbility')
assert.equal(pack.packages.length,1)
const entry = pack.packages[0]
assert.equal(entry.moduleType,'entry')
assert.equal(entry.deliveryWithInstall,true)
assert.deepEqual([...entry.deviceType].sort(),['phone','tablet'])
assert.equal(entry.name,'entry-default')
const hapName = entry.name + '.hap'
assert.deepEqual(names(file).filter(n=>/\.(?:hap|hsp)$/i.test(n)),[hapName])

const dir = mkdtempSync(join(tmpdir(),'mingphotos-store-'))
try {
  const hap = join(dir,hapName)
  writeFileSync(hap,read(file,hapName),{flag:'wx', mode:0o600})
  const inside = JSON.parse(read(hap,'module.json'))
  assert.equal(inside.app.buildMode,'release','请用 buildMode=release 重新构建')
  assert.equal(inside.app.debug,false,'不能提交调试包')
  assert.equal(inside.app.bundleName,app.bundleName)
  assert.equal(inside.app.versionCode,app.version.code)
  assert.equal(inside.app.versionName,app.version.name)
  assert.equal(inside.module.type,'entry')
  assert.equal(inside.module.mainElement,modules[0].mainAbility)
  assert.equal(inside.app.label,'$string:app_name')
  assert.equal(inside.app.icon,'$media:logo')
  const resources = join(root,'AppScope/resources/base')
  const labels = JSON.parse(readFileSync(join(resources,'element/string.json')))
  assert.equal(labels.string.find(s=>s.name==='app_name')?.value,'映日')
  const home = inside.module.abilities.find(a=>a.name===inside.module.mainElement)
  assert.equal(home.icon,inside.app.icon)
  assert.equal(home.startWindowIcon,inside.app.icon)
  const sourceIcon = readFileSync(join(resources,'media/logo.png'))
  const packagedIcon = read(hap,'resources/base/media/logo.png')
  // DevEco can downsample and re-encode the PNG at packaging time.
  for (const png of [sourceIcon,packagedIcon]) {
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    const width = png.readUInt32BE(16)
    assert.equal(width,png.readUInt32BE(20))
    assert.ok(width>=216)
  }
  assert.equal(sourceIcon[25],2,'桌面图标源文件需为不透明 RGB PNG')
  for(const name of [...names(file), ...names(hap)]) {
    assert(!/\.(p7b|p12|key|cer|pem|csr|map)$|(^|\/)\.env(\.|$)/i.test(name),'包中含有需复查的文件 '+name)
  }
  // Inspect the packaged HAP, not a possibly stale module output. No --album
  // option: the first store candidate only accepts the two network permissions.
  execFileSync(process.execPath,['scripts/check-hap.mjs',hap],{cwd:root,stdio:'inherit'})
  console.log('通过 .app 结构、发布模式和手选版权限检查。未验证发行签名。')
} finally {
  rmSync(dir,{recursive:true,force:true})
}
