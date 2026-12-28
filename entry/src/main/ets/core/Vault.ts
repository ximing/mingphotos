import type { LoginSession } from './Library'

export interface SavedLogin {
  password: string
  deviceId: string
  session?: LoginSession
}

// Alias identifies one DSM account at one HTTPS origin. It is not secret.
export function loginAlias(host: string, account: string): string {
  const alias = 'zc1\n' + host + '\n' + account
  if (alias.length > 180) throw new Error('账号或地址过长，无法记住登录')
  return alias
}

function usable(session: LoginSession): boolean {
  return typeof session.sid === 'string' && session.sid.length > 0 && typeof session.token === 'string' &&
    !/[\u0000-\u001f\u007f;]/.test(session.sid + session.token)
}

export function packLogin(password: string, deviceId: string, session?: LoginSession): string {
  if (!password) throw new Error('请输入账号和密码')
  if (/[\u0000-\u001f\u007f]/.test(deviceId)) throw new Error('群晖返回的会话格式异常')
  const login: SavedLogin = { password: password, deviceId: deviceId }
  if (session) {
    if (!usable(session)) throw new Error('群晖返回的会话格式异常')
    login.session = { sid: session.sid, token: session.token }
  }
  return JSON.stringify(login)
}

export function unpackLogin(text: string): SavedLogin | undefined {
  try {
    const value = JSON.parse(text) as SavedLogin
    if (!value || typeof value.password !== 'string' || !value.password) return undefined
    if (typeof value.deviceId !== 'string' || /[\u0000-\u001f\u007f]/.test(value.deviceId)) return undefined
    const login: SavedLogin = { password: value.password, deviceId: value.deviceId }
    // Pre-upgrade records and corrupt session fields can still be used to sign in.
    if (value.session && usable(value.session)) {
      login.session = { sid: value.session.sid, token: value.session.token }
    }
    return login
  } catch (_) {
    return undefined
  }
}
