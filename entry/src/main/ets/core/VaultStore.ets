import { asset } from '@kit.AssetStoreKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'
import { loginAlias, packLogin, unpackLogin } from './Vault'
import type { SavedLogin } from './Vault'
import type { LoginSession } from './Library'

// A logout queued while DSM is refreshing the login must take effect last.
let changing: Promise<void> = Promise.resolve()

function change(operation: () => Promise<void>): Promise<void> {
  const result = changing.then(operation)
  changing = result.catch(() => {})
  return result
}

function bytes(text: string): Uint8Array {
  return new util.TextEncoder().encodeInto(text)
}

function text(data: Uint8Array): string {
  return new util.TextDecoder().decodeToString(data)
}

function missing(err: Object): boolean {
  return (err as BusinessError).code === asset.ErrorCode.NOT_FOUND
}

function failure(err: Object): Error {
  const detail = err as BusinessError
  const message = detail.message || '无法读写本机登录凭据'
  return new Error(detail.code ? message + '（' + String(detail.code) + '）' : message)
}

export async function readLogin(host: string, account: string): Promise<SavedLogin | undefined> {
  const query = new Map<asset.Tag, asset.Value>()
  query.set(asset.Tag.ALIAS, bytes(loginAlias(host, account)))
  query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
  await changing
  let rows: Array<asset.AssetMap>
  try {
    rows = await asset.query(query)
  } catch (err) {
    if (missing(err as Object)) return undefined
    throw failure(err as Object)
  }
  if (!rows.length) return undefined
  const secret = rows[0].get(asset.Tag.SECRET) as Uint8Array
  if (!(secret instanceof Uint8Array) || secret.byteLength === 0) return undefined
  return unpackLogin(text(secret))
}

export async function writeLogin(host: string, account: string, password: string, deviceId: string,
  session?: LoginSession): Promise<boolean> {
  const attrs = new Map<asset.Tag, asset.Value>()
  attrs.set(asset.Tag.ALIAS, bytes(loginAlias(host, account)))
  // Keep compatibility with the 1024-byte secret limit on long credentials.
  const data = bytes(packLogin(password, deviceId, session))
  const retained = !!session && data.byteLength <= 1024
  attrs.set(asset.Tag.SECRET, retained ? data : bytes(packLogin(password, deviceId)))
  attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED)
  attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)
  attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)
  await change(async (): Promise<void> => {
    try { await asset.add(attrs) }
    catch (err) { throw failure(err as Object) }
  })
  return retained
}

export function forgetLogin(host: string, account: string): Promise<void> {
  return change(() => removeLogin(host, account))
}

async function removeLogin(host: string, account: string): Promise<void> {
  const query = new Map<asset.Tag, asset.Value>()
  query.set(asset.Tag.ALIAS, bytes(loginAlias(host, account)))
  try {
    await asset.remove(query)
  } catch (err) {
    if (!missing(err as Object)) throw failure(err as Object)
  }
}
