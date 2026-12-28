import { relationalStore } from '@kit.ArkData'
import { common } from '@kit.AbilityKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { BackupCatalog } from './Catalog'
import { clearDeviceBinding } from './DeviceBinding'
import type { SqlArg, CatalogSql } from './Catalog'
import { BackupConfig } from './Queue'
import { discard } from './Media'
import { recordDiag } from './Diag'

const name = 'mobile-backup.db'
const settings: relationalStore.StoreConfig = {
  name: name, securityLevel: relationalStore.SecurityLevel.S3
}

// Serialize handle disposal and logout with the next sign-in.
let closing: Promise<void> = Promise.resolve()

class DeviceSql implements CatalogSql {
  private db: relationalStore.RdbStore
  constructor(db: relationalStore.RdbStore) { this.db = db }

  run(sql: string, args: SqlArg[]): void {
    this.db.executeSync(sql, args)
  }

  rows(sql: string, args: SqlArg[]): string[][] {
    const result = this.db.querySqlSync(sql, args)
    try {
      const values: string[][] = []
      const columns = result.columnCount
      while (result.goToNextRow()) {
        const row: string[] = []
        for (let i = 0; i < columns; i++) row.push(result.getString(i))
        values.push(row)
      }
      return values
    } finally { result.close() }
  }

  begin(): void { this.db.beginTransaction() }
  commit(): void { this.db.commit() }
  rollback(): void { this.db.rollBack() }
  close(): Promise<void> { return this.db.close() }
}

async function open(ctx: common.UIAbilityContext): Promise<BackupCatalog> {
  await closing
  const db = new DeviceSql(await relationalStore.getRdbStore(ctx, settings))
  try { return new BackupCatalog(db) }
  catch (err) {
    await db.close()
    throw err as Error
  }
}

export async function backupOwner(ctx: common.UIAbilityContext): Promise<string> {
  const catalog = await open(ctx)
  try { return catalog.previousOwner() }
  finally { await catalog.close() }
}

function discardLegacy(root: string): void {
  for (const file of ['/mobile-history.jsonl', '/mobile-backup.json']) {
    discard(root + file)
    discard(root + file + '.tmp')
  }
}

export function closeCatalog(catalog: BackupCatalog): void {
  closing = catalog.close().catch(() => { recordDiag('Backup', 'store.close', 'failed') })
}

export function forgetBackup(ctx: common.UIAbilityContext): Promise<void> {
  discardLegacy(ctx.filesDir)
  const removing = closing.then(async (): Promise<void> => {
    // Explicit logout forgets this device's link even if local RDB cleanup fails.
    try { await clearDeviceBinding() }
    finally { await relationalStore.deleteRdbStore(ctx, name) }
  })
  closing = removing.catch(() => { recordDiag('Backup', 'store.reset', 'failed') })
  return removing
}

export class DeviceBackup {
  catalog: BackupCatalog
  config: BackupConfig
  constructor(catalog: BackupCatalog, config: BackupConfig) {
    this.catalog = catalog
    this.config = config
  }
}

export async function openBackup(ctx: common.UIAbilityContext, owner: string): Promise<DeviceBackup> {
  const catalog = await open(ctx)
  try {
    let prior = new BackupConfig()
    let next: (() => string | undefined) | undefined = undefined
    // A committed database is authoritative even if the process exited
    // between the migration commit and deleting the legacy files.
    const previous = catalog.previousOwner()
    if (previous && previous !== owner) await clearDeviceBinding()
    if (!previous) {
      const config = ctx.filesDir + '/mobile-backup.json'
      if (fs.accessSync(config)) prior = JSON.parse(fs.readTextSync(config)) as BackupConfig
      const history = ctx.filesDir + '/mobile-history.jsonl'
      if (fs.accessSync(history)) {
        const lines = fs.readLinesSync(history)
        const header = lines.next()
        if (!header.done && header.value.trim() === JSON.stringify(owner)) {
          next = (): string | undefined => {
            const line = lines.next()
            return line.done ? undefined : line.value
          }
        }
      }
    }
    const current = await catalog.start(owner, prior, next)
    discardLegacy(ctx.filesDir)
    return new DeviceBackup(catalog, current)
  } catch (_) {
    await catalog.close()
    throw new Error('无法迁移或读取本机备份记录，原记录已保留。请检查可用空间后重试。')
  }
}
