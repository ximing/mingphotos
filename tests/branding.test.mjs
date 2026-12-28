import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loginAlias } from '../entry/src/main/ets/core/Vault.ts'
import { recordRoot, encodePrints, decodePrints, validDevice, validPart } from '../entry/src/main/ets/core/Recovery.ts'

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'))

test('the app, launcher and privacy policy share the same identity', () => {
  const { app } = read('AppScope/app.json5')
  const { module } = read('entry/src/main/module.json5')
  const names = read('AppScope/resources/base/element/string.json').string
  assert.equal(app.bundleName, 'plus.aimo.zhencang')
  assert.equal(read('oh-package.json5').name, 'zhencang')
  assert.equal(app.label, '$string:app_name')
  assert.equal(module.abilities.find(a => a.name === module.mainElement).label, app.label)
  const name = names.find(s => s.name === 'app_name').value
  assert.equal(name, '帧藏')
  const policy = read('docs/privacy.zh-CN.json')
  assert.equal(policy.title, name + '隐私政策')
  const intro = policy.sections[0].paragraphs[0]
  assert.ok(intro.includes('「帧藏相册」') && intro.includes('「' + name + '」') && intro.includes(app.bundleName))
})

test('the launcher uses a layered icon and the splash uses its flattened image', () => {
  const { app } = read('AppScope/app.json5')
  const { module } = read('entry/src/main/module.json5')
  const home = module.abilities.find(a => a.name === module.mainElement)
  assert.equal(app.icon, '$media:launcher_icon')
  assert.equal(home.icon, app.icon)
  assert.equal(home.startWindowIcon, '$media:logo')
  const media = 'AppScope/resources/base/media/'
  assert.deepEqual(read(media + 'launcher_icon.json')['layered-image'], {
    background: '$media:logo_background',
    foreground: '$media:logo_foreground'
  })
  for (const name of ['logo_background', 'logo_foreground', 'logo']) {
    const png = readFileSync(new URL('../' + media + name + '.png', import.meta.url))
    assert.equal(png.readUInt32BE(16), 1024, name)
    assert.equal(png.readUInt32BE(20), 1024, name)
    assert.equal(png[25], name === 'logo_foreground' ? 6 : 2, name)
  }
})

test('saved sessions and backup records are isolated from other apps', () => {
  assert.equal(loginAlias('https://nas.example', 'test'), 'zc1\nhttps://nas.example\ntest')
  assert.equal(recordRoot, '/home/zhencang')
  const suffix = 'Phone-' + '1'.repeat(32)
  const part = '1798300000000-' + '2'.repeat(64) + '.dat'
  assert.ok(validDevice('zc-' + suffix))
  assert.ok(!validDevice('xx-' + suffix))
  assert.ok(validPart('zc1-' + part))
  assert.ok(!validPart('xx1-' + part))
  const id = 'zc-' + suffix
  const rows = [{ revision: '3'.repeat(64), content: '' }]
  const bytes = encodePrints(id, rows)
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString(), 'ZC01')
  assert.deepEqual(decodePrints(id, bytes), rows)
  bytes.set(Buffer.from('XX01'))
  assert.throws(() => decodePrints(id, bytes))
})
