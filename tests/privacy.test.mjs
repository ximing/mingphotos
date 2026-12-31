import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { poolLimit } from '../entry/src/main/ets/core/Memories.ts'
import { policyTitle, policySections } from '../entry/src/main/ets/core/Privacy.ts'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const login = read('entry/src/main/ets/views/Connect.ets')
const page = read('entry/src/main/ets/pages/Index.ets')
const sheet = read('entry/src/main/ets/views/PrivacySheet.ets')

test('public HTML and picker app share the same offline policy and sensitive highlights, updated together', () => {
  execFileSync(process.execPath, ['scripts/build-privacy.mjs', '--check'], { cwd: root })
  const html = read('docs/privacy.html')
  assert.doesNotMatch(html, /<script|<iframe|<img|https?:\/\/|【|相册版除手选/)
  const stripTags = s => s.replace(/<strong class="sensitive">(.*?)<\/strong>/gs, '$1')
  const paragraphs = [...html.matchAll(/<(h1|h2|p)>(.*?)<\/\1>/gs)].map(m => stripTags(m[2]))
  assert.deepEqual(paragraphs, [policyTitle, ...policySections(false).flatMap(s => [s.title, ...s.paragraphs])])
  assert.match(html, /本版只支持手动选择/)
  const htmlSensitive = [...html.matchAll(/<strong class="sensitive">(.*?)<\/strong>/gs)].map(m => m[1])
  const appSensitive = policySections(false).flatMap(s =>
    s.richParagraphs.flatMap(spans => spans.filter(span => span.sensitive).map(span => span.text)))
  assert.deepEqual(htmlSensitive, appSensitive)
  assert.ok(appSensitive.length >= 20, 'sensitive highlights should cover all sensitive info categories')
  const joinedSensitive = appSensitive.join(' ')
  for (const term of ['群晖账号、密码', '两步验证码', '会话凭据', '设备令牌', 'AppKey', '照片和视频', '拍摄地点', '地点坐标', '人脸检测', '不满十四周岁儿童的个人信息']) {
    assert.ok(joinedSensitive.includes(term), 'missing sensitive highlight for: ' + term)
  }
  assert.match(html, /\.sensitive\{[^}]*font-weight:700[^}]*font-size:1\.06em[^}]*color:#a32800[^}]*text-decoration:underline/)
  assert.match(sheet, /Span\(span\.text\)/)
  assert.match(sheet, /FontWeight\.Bold/)
  assert.match(sheet, /TextDecorationType\.Underline/)
  assert.match(sheet, /fontSize\(span\.sensitive \? 17 : 16\)/)
})

test('settings and privacy text agree on desktop sharing sources and automatic preview limits', () => {
  const disclosure = page.match(/this\.note\('桌面卡片', '([^']+)'\)/)?.[1] ?? ''
  const policy = JSON.stringify(policySections(false))
  for (const term of ['个人空间', '共享空间', '共享给我', poolLimit + ' 张', (poolLimit / 2) + ' MiB', '不识别']) {
    assert.ok(disclosure.includes(term), term)
    assert.ok(policy.includes(term), term)
  }
})

test('trial notice explains album scanning and revocation without changing the picker policy', () => {
  const trial = JSON.stringify(policySections(true))
  assert.match(trial, /读取图片和视频的权限/)
  assert.match(trial, /撤回图库权限/)
  assert.doesNotMatch(trial, /本版只支持手动选择/)
  assert.doesNotMatch(JSON.stringify(policySections(false)), /相册版除手选/)
  assert.match(JSON.stringify(policySections(true)), /相册版除手选/)
  assert.match(sheet, /policySections\(albumCapable\(\)\)/)
})

test('first launch asks for the privacy policy before login or the offline demo', () => {
  assert.match(page, /PrivacyGate/)
  assert.match(page, /terminateSelf/)
  assert.match(page, /privacy-consent\.json/)
  assert.match(page, /if \(!this\.privacyReady\)/)
  const gate = read('entry/src/main/ets/views/PrivacySheet.ets')
  assert.match(gate, /同意并继续/)
  assert.match(gate, /不同意/)
  assert.match(gate, /查看《隐私政策》/)
  assert.match(login, /《隐私政策》/)
  assert.match(login, /登录和离线演示前/)
})

test('offline backup offers the same album controls as the installed edition', () => {
  assert.match(page, /this\.supportsAlbums = albumCapable\(\)/)
  assert.doesNotMatch(page, /demo\s*\|\|\s*albumCapable/)
})

// Exercise the actual event handlers without ArkUI rendering or live credentials.
async function handlers(source, names) {
  const methods = names.map(name => {
    const start = source.search(new RegExp('^  (?:private )?(?:async )?' + name + '\\(', 'm'))
    assert.notEqual(start, -1, name)
    return source.slice(start, source.indexOf('\n  }', start) + 4)
  }).join('\n')
  const js = stripTypeScriptTypes('export default class Controller {\n' + methods + '\n}')
  const { default: Controller } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
  return new Controller()
}

test('reading, cancel and repeated confirmations never initiate another request, demo skips credentials', async () => {
  const controller = await handlers(login, ['answerPolicy', 'submit'])
  const sent = []
  controller.onSignIn = async (...args) => { sent.push(args) }
  controller.password = 'example'
  controller.code = 'sample'
  controller.policyMode = 'view'
  controller.answerPolicy(true)
  controller.policyMode = 'consent'
  controller.answerPolicy(false)
  assert.equal(controller.policyMode, '')
  controller.answerPolicy(true)
  assert.deepEqual(sent, [])
  controller.policyMode = 'consent'
  controller.answerPolicy(true)
  controller.answerPolicy(true)
  assert.deepEqual(sent, [['example', 'sample', false]])
  assert.equal(controller.password + controller.code, '')
  controller.password = 'unused'
  await controller.submit(true)
  assert.deepEqual(sent[1], ['', '', true])
  assert.equal(login.match(/this\.submit\(false\)/g)?.length, 1)
  assert.match(login, /打开相册[^]*?\.onClick\(\(\) => \{ this\.policyMode = 'consent' \}\)/)
  assert.match(login, /浏览离线演示[^]*?\.onClick\(\(\) => this\.submit\(true\)\)/)
  assert.match(sheet, /取消[^]*?\.onClick\(\(\) => this\.onAnswer\(false\)\)/)
  assert.match(sheet, /同意并连接[^]*?\.onClick\(\(\) => this\.onAnswer\(true\)\)/)
})

test('back closes policy first, revocation requires the existing cleanup confirmation', async () => {
  const controller = await handlers(page, ['onBackPress', 'requestLeave'])
  controller.settings = true
  controller.policyMode = 'view'
  assert.equal(controller.onBackPress(), true)
  assert.equal(controller.policyMode, '')
  assert.equal(controller.settings, true)
  controller.policyMode = 'consent'
  assert.equal(controller.onBackPress(), true)
  assert.equal(controller.policyMode, '')
  controller.library = { demo: false }
  let cleared = 0
  controller.leave = () => { cleared++ }
  controller.ask = async step => { assert.equal(step, 'logout'); return 'cancel' }
  await controller.requestLeave()
  assert.equal(cleared, 0)
  controller.ask = async () => 'clear'
  await controller.requestLeave()
  assert.equal(cleared, 1)
  assert.match(page, /退出登录并清除本机记录[^]*?\.onClick\(\(\) => this\.requestLeave\(\)\)/)
})
