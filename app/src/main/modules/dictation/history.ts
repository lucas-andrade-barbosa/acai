import type { DictationEntry } from '@shared/contracts/dictation'
import { newId, type Db, type Migration } from '../../core/db'
import type { Id } from '@shared/types'

export const MIGRATIONS: Migration[] = [{
  id: 'dictation/001-history',
  sql: `
CREATE TABLE dictation_history (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, text TEXT NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0);
CREATE INDEX dictation_history_by_time ON dictation_history(created_at DESC);`,
}, {
  // marks the database file to be rewritten, so a removed dictation cannot be read back from it (see privacy/scrub.ts)
  id: 'dictation/002-scrub',
  sql: `
CREATE TABLE IF NOT EXISTS privacy_scrub (id INTEGER PRIMARY KEY CHECK (id = 1));
CREATE TRIGGER privacy_scrub_dictation AFTER DELETE ON dictation_history BEGIN
  INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub);
END;`,
}]

/** no more than this many are kept */
export const KEPT = 500
/** and this many of the oldest go at once: every removal has the database file rewritten, too much for each dictation */
export const TRIMMED = 50
const COLUMNS = 'id, created_at AS createdAt, text, duration_ms AS durationMs'

export class History {
  constructor(private db: Db) {}

  add(text: string, durationMs: number, createdAt: number): void {
    this.db.tx(() => {
      this.db.run('INSERT INTO dictation_history (id, created_at, text, duration_ms) VALUES (:id, :createdAt, :text, :durationMs)', { id: newId(), createdAt, text, durationMs })
      if (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM dictation_history')!.n <= KEPT) return
      this.db.run('DELETE FROM dictation_history WHERE id IN (SELECT id FROM dictation_history ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET :left)', { left: KEPT - TRIMMED })
    })
  }
  list(): DictationEntry[] { return this.db.all<DictationEntry>(`SELECT ${COLUMNS} FROM dictation_history ORDER BY created_at DESC, rowid DESC`) }
  get(id: Id): DictationEntry | null { return this.db.get<DictationEntry>(`SELECT ${COLUMNS} FROM dictation_history WHERE id = :id`, { id }) ?? null }
  latest(): DictationEntry | null { return this.db.get<DictationEntry>(`SELECT ${COLUMNS} FROM dictation_history ORDER BY created_at DESC, rowid DESC LIMIT 1`) ?? null }
  remove(id: Id): void { this.db.run('DELETE FROM dictation_history WHERE id = :id', { id }) }
  clear(): void { this.db.run('DELETE FROM dictation_history') }
}
