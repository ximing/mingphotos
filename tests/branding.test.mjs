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

function luminance(hex) {
  assert.match(hex, /^#[0-9A-Fa-f]{6}$/)
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

test('the splash, page and safe areas share a canvas in both themes', () => {
  const { module } = read('entry/src/main/module.json5')
  assert.equal(module.abilities.find(a => a.name === module.mainElement).startWindowBackground, '$color:window')
  const keys = []
  for (const theme of ['base', 'dark']) {
    const { color } = read('entry/src/main/resources/' + theme + '/element/color.json')
    const colors = Object.fromEntries(color.map(c => [c.name, c.value]))
    assert.equal(colors.window, colors.bg_page, theme)
    assert.equal(Object.keys(colors).length, color.length, theme)
    keys.push(Object.keys(colors).sort())
  }
  assert.deepEqual(keys[0], keys[1])
})

test('text and controls stay legible in light and dark palettes', () => {
  for (const theme of ['base', 'dark']) {
    const { color } = read('entry/src/main/resources/' + theme + '/element/color.json')
    const colors = Object.fromEntries(color.map(c => [c.name, c.value]))
    function contrast(fg, bg, minimum = 4.5) {
      const a = luminance(colors[fg])
      const b = luminance(colors[bg])
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      assert.ok(ratio >= minimum, theme + ' ' + fg + ' on ' + bg + ' = ' + ratio.toFixed(2))
    }
    for (const fg of ['text_primary', 'text_secondary', 'text_muted', 'brand_text', 'error_text']) {
      contrast(fg, 'bg_page')
      contrast(fg, 'bg_surface')
    }
    contrast('text_muted', 'bg_input')
    contrast('brand_text', 'bg_chip')
    contrast('brand_text', 'bg_chip_active')
    contrast('brand_on_accent', 'brand_accent')
    contrast('brand_on_accent', 'error_button')
    contrast('warn_text', 'warn_bg')
    contrast('card_empty_title', 'card_empty_bg')
    contrast('card_empty_hint', 'card_empty_bg')
    for (const edge of ['banner_start', 'banner_end']) {
      contrast('banner_ink', edge)
      contrast('text_secondary', edge)
    }
    contrast('brand_warm', 'bg_chip', 3)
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
