import type { Db } from './db'

export interface Cipher {
  available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string
  /** Linux only: there is no key store, so what is kept is readable by anyone with the files */
  weak?(): boolean
  /** kept with that weak protection, and a key store is there now */
  outdated?(data: Buffer): boolean
  /** why nothing can be kept, in a form the screen can say */
  refused?(): Error
}

/** API keys and tokens, encrypted by the operating system's key store. They never travel to the renderer. */
export class Secrets {
  private upgraded = false
  constructor(private db: Db, private cipher: Cipher) {}

  weak(): boolean { return this.cipher.weak?.() ?? false }

  /** Once a run: what was kept weakly is kept again with the key store. One that fails stays as it was. */
  private upgrade(): void {
    if (this.upgraded || !this.cipher.outdated) return
    this.upgraded = true
    for (const row of this.db.all<{ key: string; value: Uint8Array }>('SELECT key, value FROM secrets')) {
      try {
        const data = Buffer.from(row.value)
        if (this.cipher.outdated(data)) this.set(row.key, this.cipher.decrypt(data))
      } catch { /* tried again the next run */ }
    }
  }

  get(key: string): string | null {
    this.upgrade()
    const row = this.db.get<{ value: Uint8Array }>('SELECT value FROM secrets WHERE key = :key', { key })
    if (!row) return null
    try { return this.cipher.decrypt(Buffer.from(row.value)) } catch { return null }
  }
  has(key: string): boolean { return this.get(key) !== null }
  set(key: string, value: string): void {
    if (!this.cipher.available()) throw this.cipher.refused?.() ?? new Error('The system key store is not available, so the key was not saved.')
    this.db.run('INSERT INTO secrets (key, value) VALUES (:key, :value) ON CONFLICT(key) DO UPDATE SET value = excluded.value', { key, value: this.cipher.encrypt(value) })
  }
  delete(key: string): void { this.db.run('DELETE FROM secrets WHERE key = :key', { key }) }
}
