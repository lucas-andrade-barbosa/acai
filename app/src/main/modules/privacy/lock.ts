import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { AppError } from '@shared/contract'
import { MIN_PASSWORD, type LockState } from '@shared/contracts/privacy'
import type { Db } from '../../core/db'
import type { Secrets } from '../../core/secrets'

export const LOCK_MIGRATION = {
  id: 'privacy/001-lock',
  sql: `CREATE TABLE privacy_lock (id INTEGER PRIMARY KEY CHECK (id = 1), password TEXT, failures INTEGER NOT NULL DEFAULT 0, blocked_until INTEGER NOT NULL DEFAULT 0);`,
}
const KEY = 'privacy.password'
const FREE_TRIES = 4
const MAX_WAIT = 15 * 60_000

const hash = (password: string, salt: Buffer): Buffer => scryptSync(password.normalize('NFC'), salt, 32)

/**
 * The app lock. Only a salt and a scrypt hash are stored, in the key store when there is one. Wrong tries are counted
 * on disk, so restarting the app does not reset the wait. It hides the screen; it does not encrypt anything.
 */
export class AppLock {
  locked: boolean

  constructor(private db: Db, private secrets: Secrets, private now: () => number, private changed: (state: LockState) => void) {
    this.locked = this.enabled()
  }

  enabled(): boolean { return this.inKeyStore() || !!this.row()?.password }
  state(): LockState { return { enabled: this.enabled(), locked: this.locked, waitMs: this.waitMs() } }

  lock(): void {
    if (this.locked || !this.enabled()) return
    this.locked = true
    this.announce()
  }

  unlock(password: string): { ok: boolean; waitMs: number } {
    if (this.waitMs()) return { ok: false, waitMs: this.waitMs() }
    const ok = this.matches(password)
    if (ok && this.locked) { this.locked = false; this.announce() }
    return { ok, waitMs: this.waitMs() }
  }

  setPassword(password: string, current?: string): void {
    if ([...password].length < MIN_PASSWORD) throw new AppError('password_short', 'The password needs at least 4 characters.')
    if (this.enabled()) this.require(current ?? '')
    const salt = randomBytes(16)
    this.store(JSON.stringify({ salt: salt.toString('base64'), hash: hash(password, salt).toString('base64') }))
    this.announce()
  }

  removePassword(password: string): void {
    this.require(password)
    this.clear()
  }

  /** Forgets the password; also used after everything was deleted. */
  clear(): void {
    this.secrets.delete(KEY)
    this.db.run('DELETE FROM privacy_lock')
    this.locked = false
    this.announce()
  }

  private announce(): void { this.changed(this.state()) }
  private row() { return this.db.get<{ password: string | null; failures: number; blocked_until: number }>('SELECT * FROM privacy_lock') }
  private inKeyStore(): boolean { return !!this.db.get('SELECT 1 FROM secrets WHERE key = :key', { key: KEY }) }
  private waitMs(): number { return Math.min(MAX_WAIT, Math.max(0, (this.row()?.blocked_until ?? 0) - this.now())) }

  private store(value: string): void {
    this.db.run('DELETE FROM privacy_lock')
    try { this.secrets.set(KEY, value) } catch {
      this.secrets.delete(KEY)
      this.db.run('INSERT INTO privacy_lock (id, password) VALUES (1, :value)', { value })
    }
  }

  /** Checks a password and keeps the count of wrong ones. A stored password that cannot be read matches nothing. */
  private matches(password: string): boolean {
    const stored = this.inKeyStore() ? this.secrets.get(KEY) : this.row()?.password
    let ok = false
    if (stored) {
      const { salt, hash: expected } = JSON.parse(stored) as { salt: string; hash: string }
      ok = timingSafeEqual(hash(password, Buffer.from(salt, 'base64')), Buffer.from(expected, 'base64'))
    }
    const failures = ok ? 0 : (this.row()?.failures ?? 0) + 1
    const wait = failures > FREE_TRIES ? Math.min(MAX_WAIT, 30_000 * 2 ** (failures - FREE_TRIES - 1)) : 0
    this.db.run(`INSERT INTO privacy_lock (id, failures, blocked_until) VALUES (1, :failures, :until)
      ON CONFLICT(id) DO UPDATE SET failures = excluded.failures, blocked_until = excluded.blocked_until`, { failures, until: wait ? this.now() + wait : 0 })
    return ok
  }

  private require(password: string): void {
    if (this.waitMs()) throw new AppError('password_wait', 'Too many wrong tries. Wait a moment.')
    if (!this.matches(password)) throw new AppError('password_wrong', 'Wrong password.')
  }
}
