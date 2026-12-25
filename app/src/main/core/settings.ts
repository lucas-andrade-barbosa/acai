import type { z } from 'zod'
import { fromJson, type Db } from './db'
import type { Bus } from './bus'

/** Settings are declared by the module that owns them, as `{ 'area.name': schema.default(value) }`. */
export type SettingDefs = Record<string, z.ZodType>

export class Settings {
  private defs = new Map<string, z.ZodType>()
  constructor(private db: Db, private bus: Bus) {}

  declare(defs: SettingDefs): void {
    for (const [key, schema] of Object.entries(defs)) {
      if (this.defs.has(key)) throw new Error(`setting declared twice: ${key}`)
      this.defs.set(key, schema)
    }
  }

  /** The stored value, or the default when there is none or it no longer fits the schema. */
  get<T>(key: string): T {
    const schema = this.def(key)
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = :key', { key })
    const parsed = schema.safeParse(row ? fromJson<unknown>(row.value, undefined) : undefined)
    return (parsed.success ? parsed.data : schema.parse(undefined)) as T
  }

  /** Whether a value was ever stored, also one equal to the default. */
  has(key: string): boolean { this.def(key); return !!this.db.get('SELECT 1 FROM settings WHERE key = :key', { key }) }

  set(key: string, value: unknown): void {
    const parsed = this.def(key).parse(value)
    this.db.run('INSERT INTO settings (key, value) VALUES (:key, :value) ON CONFLICT(key) DO UPDATE SET value = excluded.value', { key, value: JSON.stringify(parsed) })
    this.bus.emit('setting.changed', { key, value: parsed })
  }

  all(): Record<string, unknown> { return Object.fromEntries([...this.defs.keys()].map((k) => [k, this.get(k)])) }

  private def(key: string): z.ZodType {
    const schema = this.defs.get(key)
    if (!schema) throw new Error(`unknown setting: ${key}`)
    return schema
  }
}
