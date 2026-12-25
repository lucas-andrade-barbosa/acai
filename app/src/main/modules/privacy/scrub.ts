import type { Db } from '../../core/db'
import { quoted, tables } from './tables'

const MARK = 'INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub);'

/**
 * A mark that text was removed and the database file not yet rewritten. The database sets it itself, in the same
 * transaction as the removal, so no feature has to remember to and a crash does not forget it.
 */
export const SCRUB_MIGRATION = {
  id: 'privacy/002-scrub',
  // another feature's migration may have made the table first, for a trigger of its own
  sql: `CREATE TABLE IF NOT EXISTS privacy_scrub (id INTEGER PRIMARY KEY CHECK (id = 1));
    ${['notes', 'segments', 'note_versions', 'chat_messages', 'tasks'].map((t) => `CREATE TRIGGER privacy_scrub_${t} AFTER DELETE ON ${t} BEGIN ${MARK} END;`).join('\n')}
    -- words still changing while they are being heard are not a removal
    CREATE TRIGGER privacy_scrub_segment_text AFTER UPDATE OF text ON segments WHEN old.final = 1 AND old.text <> new.text BEGIN ${MARK} END;`,
}

/** What is written about people and companies counts too. Adding to it is not a removal. */
export const SCRUB_PEOPLE_MIGRATION = {
  id: 'privacy/003-scrub-people',
  sql: ['people', 'companies'].map((t) => `CREATE TRIGGER privacy_scrub_${t} AFTER DELETE ON ${t} BEGIN ${MARK} END;
    CREATE TRIGGER privacy_scrub_${t}_about AFTER UPDATE OF about ON ${t} WHEN instr(new.about, old.about) = 0 BEGIN ${MARK} END;`).join('\n'),
}

export const scrubPending = (db: Db): boolean => !!db.get('SELECT 1 FROM privacy_scrub')

/**
 * Removes what deleted rows leave behind, so it cannot be read back from the database files: search indexes keep
 * removed words until they are rebuilt (merging them is not enough), and freed space keeps old text until the file
 * is rewritten.
 * Takes as long as the database is big (seconds for a large one), so it runs only when nobody is waiting.
 */
export function scrub(db: Db): void {
  try {
    for (const t of tables(db).virtual) {
      const command = (name: string) => db.run(`INSERT INTO ${quoted(t)}(${quoted(t)}) VALUES ('${name}')`)
      // an index without its own copy of the text cannot be rebuilt: merge it
      try { command('rebuild') } catch {
        try { command('optimize') } catch { /* not a search index */ }
      }
    }
    db.raw.exec('VACUUM')
    db.run('DELETE FROM privacy_scrub')
  } finally {
    db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }
}
