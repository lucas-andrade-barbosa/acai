import type { Db } from './db'

export interface Cipher { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }

/** API keys and tokens, encrypted by the operating system's key store. They never travel to the renderer. */
export class Secrets {
  constructor(private db: Db, private cipher: Cipher) {}

  get(key: string): string | null {
    const row = this.db.get<{ value: Uint8Array }>('SELECT value FROM secrets WHERE key = :key', { key })
    if (!row) return null
    try { return this.cipher.decrypt(Buffer.from(row.value)) } catch { return null }
  }
  has(key: string): boolean { return this.get(key) !== null }
  set(key: string, value: string): void {
    if (!this.cipher.available()) throw new Error('The system key store is not available, so the key was not saved.')
    this.db.run('INSERT INTO secrets (key, value) VALUES (:key, :value) ON CONFLICT(key) DO UPDATE SET value = excluded.value', { key, value: this.cipher.encrypt(value) })
  }
  delete(key: string): void { this.db.run('DELETE FROM secrets WHERE key = :key', { key }) }
}
