import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

export interface Migration { id: string; sql: string }
type Params = Record<string, SQLInputValue | boolean | undefined>

export class Db {
  private raw: DatabaseSync
  private depth = 0

  constructor(path: string, migrations: Migration[]) {
    this.raw = new DatabaseSync(path)
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;')
    this.raw.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)')
    for (const m of migrations) {
      this.tx(() => {
        // looked up inside the transaction: the command line and the server may start at the same time
        if (this.get('SELECT 1 FROM _migrations WHERE id = :id', { id: m.id })) return
        this.raw.exec(m.sql)
        this.run('INSERT INTO _migrations (id, applied_at) VALUES (:id, :at)', { id: m.id, at: Date.now() })
      })
    }
  }

  all<T>(sql: string, params: Params = {}): T[] {
    this.usable()
    return this.raw.prepare(sql).all(clean(params)) as T[]
  }
  get<T>(sql: string, params: Params = {}): T | undefined {
    this.usable()
    return this.raw.prepare(sql).get(clean(params)) as T | undefined
  }
  run(sql: string, params: Params = {}): number {
    this.usable()
    return Number(this.raw.prepare(sql).run(clean(params)).changes)
  }

  tx<T>(fn: () => T): T {
    this.usable()
    const name = `sp${this.depth}`
    this.raw.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`)
    this.depth++
    try {
      const result = fn()
      this.usable()
      this.raw.exec(this.depth === 1 ? 'COMMIT' : `RELEASE ${name}`)
      return result
    } catch (e) {
      // on some failures, such as a full disk, SQLite undoes everything itself; asking again would hide why
      if (this.raw.isTransaction) this.raw.exec(this.depth === 1 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`)
      throw e
    } finally {
      // once for every way out: a commit that fails must not be counted twice
      this.depth--
    }
  }

  /** A transaction that SQLite gave up on takes nothing more: writes would be kept one by one, also those that `all` and `get` make with RETURNING. */
  private usable(): void {
    if (this.depth > 0 && !this.raw.isTransaction) throw new Error('the transaction was already undone')
  }

  /**
   * Removed text stays in the write-ahead log until it is folded back into the database and the log truncated;
   * `secure_delete` already zeroes it there. Call after removing content, outside any transaction.
   */
  scrub(): void { if (this.depth === 0) this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)') }

  close(): void { this.raw.close() }
}

function clean(params: Params): Record<string, SQLInputValue> {
  const out: Record<string, SQLInputValue> = {}
  for (const [k, v] of Object.entries(params)) out[k] = v === undefined ? null : typeof v === 'boolean' ? Number(v) : v
  return out
}
