import { setImmediate as breathe } from 'node:timers/promises'
import type { SQLInputValue } from 'node:sqlite'
import type { Id } from '@shared/types'
import type { Db } from '../../core/db'

/**
 * The pictures put into a text, also those taken of a screen, which nobody can see once no text shows them. Other kinds are listed beside
 * the text (files attached to the note, recorded sound) and are never among these, unless their feature says so with `onlyInText` in `meta`.
 * An attached file is not among them whatever its `meta` says, which may have come with an import.
 */
const IN_TEXT = "(a.kind = 'image' OR (a.kind <> 'file' AND json_extract(a.meta, '$.onlyInText') = 1))"
/** The app waits no longer than this, in milliseconds, for one slice of rows. */
const SLICE = 8
/** The shape of every id; a file with another one stays. */
const UUID = /^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`

/**
 * The files that no text shows now: those whose id is nowhere in the database. Every table is read once, whatever it is for: notes, also
 * in the trash, older versions, templates, chats, and what a later feature adds. One mention too many only keeps a file.
 * What is written meanwhile may be missed; `versionOf` tells whether anything was.
 */
export async function unusedFiles(db: Db): Promise<Set<Id>> {
  const left = new Set(db.all<{ id: Id }>(`SELECT id FROM attachments a WHERE ${IN_TEXT}`).map((r) => r.id).filter((id) => UUID.test(id)))
  // going from hyphen to hyphen is much faster than looking for each id, and finds one inside a longer word as well
  const look = (text: string, own: unknown) => {
    for (let at = text.indexOf('-'); at >= 0; at = text.indexOf('-', at + 1)) {
      if (at < 8 || text[at + 5] !== '-') continue
      const id = text.slice(at - 8, at + 28)
      if (id !== own) left.delete(id)
    }
  }
  // the search indexes only repeat what other tables hold
  const tables = db.all<{ name: string; wr: number }>("SELECT name, wr FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'attachment_unused' ORDER BY name <> 'notes'")
  for (const { name, wr } of tables) {
    const all = db.all<{ name: string; type: string; pk: number }>('SELECT name, type, pk FROM pragma_table_info(:name)', { name })
    // a file's own row names it as well, and only what it says about other files counts
    const columns = name === 'attachments' ? ['meta', 'id'] : all.filter((c) => !/INT|REAL/i.test(c.type)).map((c) => c.name)
    if (!columns.length) continue
    const keys = wr ? all.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => quote(c.name)) : ['rowid']
    const sql = (after: string) => `SELECT ${[...columns.map((c, i) => `${quote(c)} AS c${i}`), ...keys.map((k, i) => `${k} AS k${i}`)].join(', ')} FROM ${quote(name)} ${after} ORDER BY ${keys.join(', ')}`
    let last: Record<string, SQLInputValue> | undefined
    for (let more = true; more;) {
      if (!left.size) return left
      await breathe()
      const from = last, until = performance.now() + SLICE
      more = false
      for (const row of db.each<Record<string, SQLInputValue>>(sql(from ? `WHERE (${keys.join(', ')}) > (${keys.map((_, i) => `:k${i}`).join(', ')})` : ''), from ? Object.fromEntries(keys.map((_, i) => [`k${i}`, from[`k${i}`]!])) : {})) {
        for (let i = 0; i < columns.length; i++) {
          const value = row[`c${i}`]
          if (typeof value === 'string') look(value, name === 'attachments' ? row['c1'] : null)
          else if (value instanceof Uint8Array) look(Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('latin1'), null)
        }
        last = row
        if (performance.now() > until) { more = true; break }
      }
    }
  }
  return left
}
/** Another one after anything was written, or after the rows were numbered again: the same means that what was read still holds. */
export const versionOf = (db: Db): string => Object.values(db.get<object>('SELECT total_changes(), schema_version FROM pragma_schema_version')!).join()
