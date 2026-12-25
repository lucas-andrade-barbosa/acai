import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { CORE_MIGRATIONS } from './schema'

export interface Migration { id: string; sql: string }
type Params = Record<string, SQLInputValue | boolean | undefined>

/** A thin typed layer over SQLite: named parameters, JSON helpers, nested-safe transactions. */
export class Db {
  readonly raw: DatabaseSync
  private depth = 0
  private refusal: Error | null = null

  constructor(path: string) {
    this.raw = new DatabaseSync(path)
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000; PRAGMA synchronous = NORMAL;')
    this.raw.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)')
    this.migrate(CORE_MIGRATIONS)
  }

  /** Applies the migrations that have not run yet. Ids are `<module>/<number>-<name>` and must never be renamed. */
  migrate(migrations: Migration[]): void {
    const done = new Set(this.all<{ id: string }>('SELECT id FROM _migrations').map((r) => r.id))
    for (const m of migrations) {
      if (done.has(m.id)) continue
      this.tx(() => {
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
  /** One row at a time, for tables too long to hold at once. Nothing may be written before the last one, or before leaving the loop. */
  each<T>(sql: string, params: Params = {}): Iterable<T> { return this.raw.prepare(sql).iterate(clean(params)) as Iterable<T> }
  run(sql: string, params: Params = {}): number {
    if (this.refusal) throw this.refusal
    this.usable()
    return Number(this.raw.prepare(sql).run(clean(params)).changes)
  }

  /** False while the database is closed to changes: background work waits for its next round. */
  get writable(): boolean { return !this.refusal }

  /**
   * Closes the database to changes made through `run` and `tx`, while its contents are being replaced: they are refused
   * with `refusal` until `release`. Only what runs inside `write` gets through.
   */
  hold(refusal: Error): { write<T>(fn: () => T): T; release(): void } {
    if (this.refusal) throw this.refusal
    this.refusal = refusal
    return {
      write: (fn) => {
        this.refusal = null
        try { return fn() } finally { this.refusal = refusal }
      },
      release: () => { this.refusal = null },
    }
  }

  /** Runs `fn` atomically. Nested calls become savepoints, so an inner failure can be caught without losing outer work. */
  tx<T>(fn: () => T): T {
    if (this.refusal) throw this.refusal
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

  close(): void { this.raw.close() }
}

function clean(params: Params): Record<string, SQLInputValue> {
  const out: Record<string, SQLInputValue> = {}
  for (const [k, v] of Object.entries(params)) out[k] = v === undefined ? null : typeof v === 'boolean' ? Number(v) : v
  return out
}

export const newId = (): string => randomUUID()
export const toJson = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v))
export function fromJson<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback
  try { return JSON.parse(v) as T } catch { return fallback }
}
