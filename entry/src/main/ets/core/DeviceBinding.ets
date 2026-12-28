import { asset } from '@kit.AssetStoreKit'
import { util } from '@kit.ArkTS'
import { BusinessError } from '@kit.BasicServicesKit'
import { hash } from '@kit.CoreFileKit'
import { validLocation } from './Recovery'
import type { BindingStore, SavedBinding } from './Recovery'

// Independent of login credentials. One active connection, as in the RDB.
// Keep the original directory name even if a system update changes the model.
const alias = 'zhencang.backup.device.v1'
let changing: Promise<void> = Promise.resolve()

interface StoredBinding extends SavedBinding {
  scope: string
}

function bytes(value: string): Uint8Array {
  return new util.TextEncoder().encodeInto(value)
}

function scopeFor(owner: string): string {
  // The HTTPS origin already includes the port. A LAN address is only a
  // routing hint. Explicitly switching to another server clears this slot.
  let key = owner
  try {
    const parts = JSON.parse(owner) as string[]
    if (Array.isArray(parts) && typeof parts[0] === 'string' && typeof parts[2] === 'string') {
      key = JSON.stringify([parts[0], parts[2]])
    }
  } catch (_) {}
  try {
    const sha = hash.createHash('sha256')
    sha.update(bytes(key).buffer as ArrayBuffer)
    const digest = sha.digest().toLowerCase()
    if (/^[a-f0-9]{64}$/.test(digest)) return digest
  } catch (_) {}
  throw new Error('无法确认接续账号')
}

function selector(): asset.AssetMap {
  const attrs = new Map<asset.Tag, asset.Value>()
  attrs.set(asset.Tag.ALIAS, bytes(alias))
  return attrs
}

// A logout that arrives during an async write must run last.
function change(operation: () => Promise<void>): Promise<void> {
  const result = changing.then(operation)
  changing = result.catch(() => {})
  return result
}

export function clearDeviceBinding(): Promise<void> {
  return change(async (): Promise<void> => {
    try { await asset.remove(selector()) }
    catch (err) {
      if ((err as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw new Error('未能清除本机接续编号')
    }
  })
}

export class DeviceBinding implements BindingStore {
  private owner: string

  constructor(owner: string) { this.owner = owner }

  async read(): Promise<SavedBinding | undefined> {
    await changing
    return this.readSlot()
  }

  private async readSlot(): Promise<SavedBinding | undefined> {
    const query = selector()
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
    let rows: asset.AssetMap[]
    try { rows = await asset.query(query) }
    catch (err) {
      if ((err as BusinessError).code === asset.ErrorCode.NOT_FOUND) return undefined
      throw new Error('无法读取本机接续编号')
    }
    if (!rows.length) return undefined
    const secret = rows[0].get(asset.Tag.SECRET)
    if (!(secret instanceof Uint8Array) || rows.length !== 1) throw new Error('接续编号格式无效')
    const entry = JSON.parse(new util.TextDecoder().decodeToString(secret)) as StoredBinding
    if (!entry || typeof entry.scope !== 'string' || !/^[0-9a-f]{64}$/.test(entry.scope) ||
      !validLocation(entry.id, entry.folder, entry.synced) || typeof entry.enabled !== 'boolean' ||
      typeof entry.synced !== 'boolean') throw new Error('接续编号格式无效')
    if (entry.scope !== scopeFor(this.owner)) return undefined
    const value: SavedBinding = {id:entry.id, enabled:entry.enabled, synced:entry.synced}
    if (entry.folder !== undefined) value.folder = entry.folder
    return value
  }

  async write(value: SavedBinding): Promise<void> {
    if (!validLocation(value.id, value.folder, value.synced)) throw new Error('接续目录或校验编号无效')
    const entry: StoredBinding = {
      scope:scopeFor(this.owner), id:value.id, folder:value.folder, enabled:value.enabled, synced:value.synced
    }
    const attrs = selector()
    attrs.set(asset.Tag.SECRET, bytes(JSON.stringify(entry)))
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED)
    attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)
    attrs.set(asset.Tag.IS_PERSISTENT, true)
    attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE)
    await change(async (): Promise<void> => {
      await asset.add(attrs)
      // Check the same read path that will be used on the next install.
      const saved = await this.readSlot()
      if (!saved || saved.id !== entry.id || saved.folder !== entry.folder ||
        saved.enabled !== entry.enabled || saved.synced !== entry.synced) {
        throw new Error('接续编号未能保存')
      }
    })
  }

  clear(): Promise<void> { return clearDeviceBinding() }
}
