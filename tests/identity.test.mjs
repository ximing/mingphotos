import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './Library') return next('./Library.ts', ctx)
    return next(spec, ctx)
  }
})
const { addressFor, readAddress, selectAddress } = await import('../entry/src/main/ets/core/Identity.ts')

const host = 'https://photos.example.test:5001'
const user = '家庭'
const a = '192.168.1.8'
const b = '10.0.0.4'
const legacy = JSON.stringify({ host, ip: a, account: user })
const original = JSON.stringify([host, a, user])
const stores = [original, original, original]
const route = ip => addressFor(' Photos.Example.Test:5001/ ', ip, ' 家庭 ')
const never = async () => assert.fail('Unexpected confirmation')

test('legacy address and all three owner keys survive route edits, restarts and automatic DNS', async () => {
  let previous = readAddress(legacy)
  assert.equal(previous.owner, original)
  assert.deepEqual(await selectAddress(route(a), previous, stores, never), previous)
  for (const ip of [b, '', a]) {
    const steps = []
    const saved = await selectAddress(route(ip), previous, stores, async step => {
      steps.push(step)
      return 'keep'
    })
    assert.deepEqual(steps, ['route'])
    assert.equal(saved.owner, original)
    assert.equal(saved.ip, ip)
    previous = readAddress(JSON.stringify(saved))
    assert.deepEqual(await selectAddress(route(ip), previous, stores, never), saved)
  }
})

test('first connection needs no approval, cancellation never updates the previous address', async () => {
  assert.deepEqual(await selectAddress(route(a), undefined, [], never), route(a))
  const previous = readAddress(legacy)
  assert.equal(await selectAddress(route(b), previous, stores, async () => 'cancel'), undefined)
  const steps = []
  assert.equal(await selectAddress(route(b), previous, stores, async step => {
    steps.push(step)
    return step === 'route' ? 'different' : 'cancel'
  }), undefined)
  assert.deepEqual(steps, ['route', 'replace'])
  assert.deepEqual(previous, route(a))
})

test('a different NAS reusing the original IP gets a fresh owner after explicit clearance', async () => {
  const moved = await selectAddress(route(b), readAddress(legacy), stores, async () => 'keep')
  const steps = []
  const switched = await selectAddress(route(a), moved, stores, async step => {
    steps.push(step)
    return step === 'route' ? 'different' : 'clear'
  })
  assert.deepEqual(steps, ['route', 'replace'])
  assert.notEqual(switched.owner, original)
  const reopened = readAddress(JSON.stringify(switched))
  assert.deepEqual(await selectAddress(route(a), reopened, [switched.owner], never), switched)
})

test('different origin, port, account, orphaned or inconsistent stores never allow reuse', async () => {
  const previous = readAddress(legacy)
  for (const [target, source, owners] of [
    [addressFor('other.example.test:5001', a, user), previous, stores],
    [addressFor('photos.example.test', a, user), previous, stores],
    [addressFor(host, a, 'other'), previous, stores],
    [route(a), undefined, stores],
    [route(a), previous, [original, '', original]],
    [route(a), previous, ['demo', original]],
  ]) {
    const steps = []
    assert.equal(await selectAddress(target, source, owners, async step => {
      steps.push(step)
      return 'keep'
    }), undefined)
    assert.deepEqual(steps, ['replace'])
    const switched = await selectAddress(target, source, owners, async () => 'clear')
    assert.ok(!owners.includes(switched.owner))
  }
})

test('forged saved owners and malformed addresses are rejected without exposing foreign fields', () => {
  for (const owner of ['demo', '', 'null', JSON.stringify(['https://other.test', a, user]),
    JSON.stringify([host, a, 'other']), JSON.stringify([host, '8.8.8.8', user]), JSON.stringify([host, a, user, 'bad'])]) {
    assert.equal(readAddress(JSON.stringify({ host, ip: b, account: user, owner })), undefined)
  }
  for (const text of ['', '{}', 'null', '[]', '{"host":"one"}']) assert.equal(readAddress(text), undefined)
  assert.deepEqual(readAddress(JSON.stringify({ ...route(a), extra: 'drop' })), route(a))
})
