import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loginAlias, packLogin, unpackLogin } from '../entry/src/main/ets/core/Vault.ts'

test('saved login round-trips the password and device token', () => {
  const packed = packLogin('測+%&= #\n下一行', 'device-1')
  assert.equal(packed.includes('測+%&= #'), true)
  assert.deepEqual(unpackLogin(packed), { password: '測+%&= #\n下一行', deviceId: 'device-1' })
  assert.equal(unpackLogin(''), undefined)
  assert.equal(unpackLogin('{"password":""}'), undefined)
  assert.equal(unpackLogin('{"password":"p","deviceId":"bad\\nid"}'), undefined)
  assert.notEqual(loginAlias('https://nas.example:5001', '家庭'), loginAlias('https://nas.example:10001', '家庭'))
  assert.throws(() => loginAlias('https://nas.example', 'a'.repeat(200)))
  assert.throws(() => packLogin('', 'device'))
})

test('the saved session is optional and only usable fields survive decoding', () => {
  const session = {sid:'example', token:'sample'}
  const legacy = {password:'fake', deviceId:'test'}
  assert.deepEqual(unpackLogin(packLogin('fake','test',{...session, otp:'omit'})), {...legacy, session})
  assert.deepEqual(unpackLogin(packLogin('fake','test',{sid:'example', token:''})).session.token, '')
  for (const invalid of [{}, {sid:'',token:'t'}, {sid:'demo;',token:''}, {sid:4,token:''},
                         {sid:'a',token:'b\nc'}, {sid:'a',token:{}}]) {
    assert.deepEqual(unpackLogin(JSON.stringify({...legacy, session:invalid})), legacy)
    assert.throws(() => packLogin('fake','test',invalid), /会话格式/)
  }
})
