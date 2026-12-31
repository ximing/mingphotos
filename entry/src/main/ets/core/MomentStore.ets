import { common } from '@kit.AbilityKit'
import { asset } from '@kit.AssetStoreKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'
import { discard, saveFile } from './Media'
import { MomentConfig, MomentUser, normalizeMomentOrigin, previewAppKey, validateMomentAppKey } from './MomentModel'

const MOMENT_ALIAS = 'zc1\nmoment'
const CONFIG_NAME = '/moment-config.json'

let changing: Promise<void> = Promise.resolve()

function serialize(operation: () => Promise<void>): Promise<void> {
  const result = changing.then(operation)
  changing = result.catch(() => {})
  return result
}

function encode(text: string): Uint8Array {
  return new util.TextEncoder().encodeInto(text)
}

function decode(data: Uint8Array): string {
  return new util.TextDecoder().decodeToString(data)
}

function notFound(err: Object): boolean {
  return (err as BusinessError).code === asset.ErrorCode.NOT_FOUND
}

function assetError(err: Object): Error {
  const detail = err as BusinessError
  const message = detail.message || '无法读写本机 Moment 凭据'
  return new Error(detail.code ? message + '（' + String(detail.code) + '）' : message)
}

export async function readMomentAppKey(): Promise<string> {
  const query = new Map<asset.Tag, asset.Value>()
  query.set(asset.Tag.ALIAS, encode(MOMENT_ALIAS))
  query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
  await changing
  let rows: Array<asset.AssetMap>
  try {
    rows = await asset.query(query)
  } catch (err) {
    if (notFound(err as Object)) return ''
    throw assetError(err as Object)
  }
  if (!rows.length) return ''
  const secret = rows[0].get(asset.Tag.SECRET) as Uint8Array
  if (!(secret instanceof Uint8Array) || secret.byteLength === 0) return ''
  return decode(secret)
}

async function writeMomentAppKey(token: string): Promise<void> {
  const clean = validateMomentAppKey(token)
  const attrs = new Map<asset.Tag, asset.Value>()
  attrs.set(asset.Tag.ALIAS, encode(MOMENT_ALIAS))
  attrs.set(asset.Tag.SECRET, encode(clean))
  attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED)
  attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)
  attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)
  await serialize(async (): Promise<void> => {
    try {
      await asset.add(attrs)
    } catch (err) {
      throw assetError(err as Object)
    }
  })
}

async function removeMomentAppKey(): Promise<void> {
  const query = new Map<asset.Tag, asset.Value>()
  query.set(asset.Tag.ALIAS, encode(MOMENT_ALIAS))
  await serialize(async (): Promise<void> => {
    try {
      await asset.remove(query)
    } catch (err) {
      if (!notFound(err as Object)) throw assetError(err as Object)
    }
  })
}

function writeMeta(ctx: common.UIAbilityContext, cfg: MomentConfig): void {
  const file = ctx.filesDir + CONFIG_NAME
  const text = JSON.stringify(cfg)
  try {
    saveFile(file + '.tmp', text)
    if (fs.readTextSync(file + '.tmp') !== text) throw new Error()
    fs.renameSync(file + '.tmp', file)
  } catch (_) {
    discard(file + '.tmp')
    throw new Error('无法保存 Moment 配置，请检查本机可用空间')
  }
}

export function readMomentConfig(ctx: common.UIAbilityContext): MomentConfig | undefined {
  const file = ctx.filesDir + CONFIG_NAME
  try {
    const raw = JSON.parse(fs.readTextSync(file)) as MomentConfig
    if (!raw || typeof raw.origin !== 'string' || !raw.origin) return undefined
    const origin = normalizeMomentOrigin(raw.origin)
    return {
      origin: origin,
      preview: typeof raw.preview === 'string' ? raw.preview : '',
      userId: typeof raw.userId === 'string' ? raw.userId : '',
      nickname: typeof raw.nickname === 'string' ? raw.nickname : '',
      email: typeof raw.email === 'string' ? raw.email : '',
      lastChainId: typeof raw.lastChainId === 'string' ? raw.lastChainId : ''
    }
  } catch (_) {
    return undefined
  }
}

export async function saveMomentConnection(
  ctx: common.UIAbilityContext,
  origin: string,
  appKey: string,
  user: MomentUser,
  lastChainId: string = ''
): Promise<MomentConfig> {
  const safeOrigin = normalizeMomentOrigin(origin)
  const cleanKey = validateMomentAppKey(appKey)
  await writeMomentAppKey(cleanKey)
  const existing = readMomentConfig(ctx)
  const keptChain = lastChainId || (existing && existing.origin === safeOrigin && existing.userId === user.id ?
    existing.lastChainId : '')
  const cfg: MomentConfig = {
    origin: safeOrigin,
    preview: previewAppKey(cleanKey),
    userId: user.id,
    nickname: user.nickname,
    email: user.email,
    lastChainId: keptChain
  }
  writeMeta(ctx, cfg)
  return cfg
}

export function rememberMomentChain(ctx: common.UIAbilityContext, chainId: string): void {
  const existing = readMomentConfig(ctx)
  if (!existing || existing.lastChainId === chainId) return
  existing.lastChainId = chainId
  try {
    writeMeta(ctx, existing)
  } catch (_) {}
}

export async function clearMomentConnection(ctx: common.UIAbilityContext): Promise<void> {
  discard(ctx.filesDir + CONFIG_NAME)
  discard(ctx.filesDir + CONFIG_NAME + '.tmp')
  await removeMomentAppKey()
}
