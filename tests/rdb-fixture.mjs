import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

// Exercise the production schema and all bound SQL against SQLite. Only the
// HarmonyOS result-set/connection boundary is replaced in the handset tests.
export class Sql {
  constructor(file = ':memory:') {
    this.handle = new DatabaseSync(file)
    this.openCursors = 0
  }
  run(sql, args) { this.handle.prepare(sql).run(...args) }
  rows(sql, args) {
    return this.handle.prepare(sql).all(...args).map(r => Object.values(r).map(String))
  }
  begin() { this.handle.exec('BEGIN') }
  commit() { this.handle.exec('COMMIT') }
  rollback() { this.handle.exec('ROLLBACK') }
  async close() {
    if (this.openCursors) throw Error('unclosed result set')
    this.handle.close()
  }
  executeSync(sql, args) { this.run(sql, args) }
  querySqlSync(sql, args) {
    const rows = this.rows(sql, args)
    this.openCursors++
    let n = -1
    return {
      columnCount:rows[0]?.length ?? 0,
      goToNextRow:() => ++n < rows.length,
      getString:i => rows[n][i],
      close:() => this.openCursors--
    }
  }
  beginTransaction() { this.begin() }
  rollBack() { this.rollback() }
}

export const relationalStore = {
  SecurityLevel: {S3:3},
  getRdbStore:async (ctx, {name}) => new Sql(path.join(ctx.filesDir,name)),
  deleteRdbStore:async (ctx, name) => fs.unlinkSync(path.join(ctx.filesDir,name))
}

export function savedRows(root) {
  const db = new DatabaseSync(path.join(root,'mobile-backup.db'),{readOnly:true})
  try {
    return ['settings','receipts','membership','personal'].map(table => db.prepare('SELECT * FROM '+table).all())
  } finally { db.close() }
}
