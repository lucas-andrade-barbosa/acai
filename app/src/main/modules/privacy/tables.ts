import type { Db } from '../../core/db'

/** The database's own tables: those holding rows, and the virtual ones (search indexes). */
export function tables(db: Db): { plain: string[]; virtual: string[] } {
  const all = db.all<{ name: string; type: string }>(`SELECT name, type FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
  return { plain: all.filter((t) => t.type === 'table').map((t) => t.name), virtual: all.filter((t) => t.type === 'virtual').map((t) => t.name) }
}
export const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

/** Empties every table but the migration log, and rewrites the file so the old rows cannot be read back from it. */
export function wipeDatabase(db: Db): void {
  const { plain, virtual } = tables(db)
  db.raw.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = OFF;')
  try {
    db.tx(() => {
      // twice, in case a trigger writes into a table that was already emptied
      for (let pass = 0; pass < 2; pass++) for (const t of plain) if (t !== '_migrations') db.run(`DELETE FROM ${quoted(t)}`)
      for (const t of virtual) {
        const command = (name: string) => db.run(`INSERT INTO ${quoted(t)}(${quoted(t)}) VALUES ('${name}')`)
        // external-content and contentless indexes take 'delete-all'. Ordinary ones keep deleted words until rebuilt.
        try { command('delete-all') } catch {
          db.run(`DELETE FROM ${quoted(t)}`)
          try { command('rebuild') } catch { /* not a search index */ }
        }
      }
    })
  } finally { db.raw.exec('PRAGMA foreign_keys = ON') }
  db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.raw.exec('VACUUM')
  db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
}
