import { AppError } from '@shared/contract'
import type { VersionInfo } from '@shared/contracts/documents'
import type { Doc, Id } from '@shared/types'
import { fromJson, newId, type Db } from '../../core/db'
import { mentioning } from '../notes/service'

export const migrations = [{ id: 'documents/1-versions', sql: `
CREATE TABLE own_note_versions (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, doc TEXT NOT NULL, text TEXT NOT NULL, started_at INTEGER NOT NULL, saved_at INTEGER NOT NULL);
CREATE INDEX own_note_versions_by_note ON own_note_versions(note_id, saved_at DESC);` },
  { id: 'documents/2-mentioning', sql: mentioning('own_note_versions', 'doc') }]

/** What is written within this time is one version. */
const SITTING = 10 * 60_000
const MOST = 60

interface Row { id: string; doc: string; text: string; started_at: number; saved_at: number }

/**
 * Earlier states of what the person wrote. The newest version follows the text while it is being written; a pause, or losing a
 * good part of the text at once, starts another, so the state before a mistake is always there.
 */
export class Versions {
  constructor(private db: Db, private changed: (noteId: Id) => void) {}

  /** Ends the version being written, so the next change starts another. */
  close(noteId: Id): void { const last = this.rows(noteId, 1)[0]; if (last) this.db.run('UPDATE own_note_versions SET started_at = 0 WHERE id = :id', { id: last.id }) }
  /** Call after a note's own text was saved. */
  keep(noteId: Id, now = Date.now()): void {
    const note = this.db.get<{ user_doc: string | null; user_text: string }>('SELECT user_doc, user_text FROM notes WHERE id = :noteId', { noteId })
    if (!note?.user_doc) return
    const last = this.rows(noteId, 1)[0]
    if (last?.doc === note.user_doc) return
    // an image or a table counts too, so the documents are compared as well as the words
    const lost = last && (note.user_text.length < last.text.length * 0.8 - 20 || note.user_doc.length < last.doc.length * 0.7 - 200)
    if (last && !lost && now - last.started_at < SITTING && now - last.saved_at < SITTING) {
      this.db.run('UPDATE own_note_versions SET doc = :doc, text = :text, saved_at = :now WHERE id = :id', { id: last.id, doc: note.user_doc, text: note.user_text, now })
    } else {
      this.db.run('INSERT INTO own_note_versions (id, note_id, doc, text, started_at, saved_at) VALUES (:id, :noteId, :doc, :text, :now, :now)', { id: newId(), noteId, doc: note.user_doc, text: note.user_text, now })
      this.db.run('DELETE FROM own_note_versions WHERE note_id = :noteId AND id NOT IN (SELECT id FROM own_note_versions WHERE note_id = :noteId ORDER BY saved_at DESC, rowid DESC LIMIT :most)', { noteId, most: MOST })
    }
    this.changed(noteId)
  }
  list(noteId: Id): VersionInfo[] {
    const now = this.db.get<{ user_doc: string | null }>('SELECT user_doc FROM notes WHERE id = :noteId', { noteId })?.user_doc
    // empty versions say nothing, unless that is how the note is now
    return this.rows(noteId, MOST).map((r, i) => ({ id: r.id, savedAt: r.saved_at, words: r.text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0, start: r.text.replace(/\s+/g, ' ').trim().slice(0, 120), current: i === 0 && r.doc === now }))
      .filter((v) => v.words > 0 || v.current)
  }
  doc(noteId: Id, versionId: Id): Doc {
    const row = this.db.get<{ doc: string }>('SELECT doc FROM own_note_versions WHERE id = :versionId AND note_id = :noteId', { noteId, versionId })
    if (!row) throw new AppError('saved_version_not_found', 'This version no longer exists.')
    return fromJson<Doc>(row.doc, { type: 'doc' })
  }
  private rows(noteId: Id, limit: number): Row[] { return this.db.all<Row>('SELECT id, doc, text, started_at, saved_at FROM own_note_versions WHERE note_id = :noteId ORDER BY saved_at DESC, rowid DESC LIMIT :limit', { noteId, limit }) }
}
