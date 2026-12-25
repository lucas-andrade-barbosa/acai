import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { setImmediate as breathe } from 'node:timers/promises'
import { AppError } from '@shared/contract'
import { MAX_ATTACHMENT_BYTES } from '@shared/contracts/attachments'
import type { Attachment, Id } from '@shared/types'
import { fromJson, newId, toJson, type Db } from '../../core/db'
import { isFolder, removeTree } from '../../lib/remove'
import type { AttachmentsService, FileCopies } from '../../services'
import { explain, markAsForeign, Opened, OPENED, plainName } from './open'
import { unusedFiles, versionOf } from './unused'

/** Days on which the app found a file unused before it goes: long enough to paste what was cut before a weekend. */
const UNUSED_DAYS = 7

/**
 * An image copied to another note still belongs to the note it came from. `attachment_uses` remembers the other notes that show it,
 * and when the first note is deleted the image passes to one of them instead of disappearing.
 */
export const migrations = [{ id: 'attachments/1-uses', sql: `
CREATE TABLE attachment_uses (
  attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, PRIMARY KEY (attachment_id, note_id));
CREATE INDEX attachment_uses_by_note ON attachment_uses(note_id);
CREATE TRIGGER attachments_pass_on BEFORE DELETE ON notes BEGIN
  UPDATE attachments SET note_id = (SELECT u.note_id FROM attachment_uses u JOIN notes n ON n.id = u.note_id WHERE u.attachment_id = attachments.id AND u.note_id != OLD.id ORDER BY n.trashed_at IS NOT NULL LIMIT 1)
  WHERE note_id = OLD.id AND EXISTS (SELECT 1 FROM attachment_uses u WHERE u.attachment_id = attachments.id AND u.note_id != OLD.id);
END;` }, {
  // on how many different days the app found that no text shows a file, and the last of them
  id: 'attachments/2-unused', sql: 'CREATE TABLE attachment_unused (attachment_id TEXT PRIMARY KEY, days INTEGER NOT NULL, last_day INTEGER NOT NULL);' }]

interface Row { id: string; note_id: string; kind: Attachment['kind']; name: string; mime: string; path: string; bytes: number; created_at: number; meta: string }
/** What the image viewer can draw. SVG is left out because it can carry scripts. */
export const IMAGE_TYPES: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'image/bmp': '.bmp' }

/** Files kept with a note, one directory per note. */
export class Attachments implements AttachmentsService {
  private opened: Opened
  constructor(private db: Db, private root: string, private changed: (noteId: Id) => void) { this.opened = new Opened(join(root, OPENED)) }

  list(noteId: Id): Attachment[] { return this.db.all<Row>('SELECT * FROM attachments WHERE note_id = :noteId ORDER BY created_at', { noteId }).map(toAttachment) }
  get(id: Id): Attachment {
    const row = this.db.get<Row>('SELECT * FROM attachments WHERE id = :id', { id })
    if (!row) throw new AppError('attachment_not_found', 'This file no longer exists.')
    return toAttachment(row)
  }
  /** A copy with the person's name for the file, to be opened by another program. */
  copyToOpen(id: Id): string {
    return this.opened.copy(this.stored(id))
  }
  /** A copy where the person chose. */
  async saveTo(id: Id, path: string): Promise<void> {
    const file = this.stored(id)
    await copyFile(file.path, path).catch((e: unknown) => { throw explain(e) })
    if (file.kind === 'file') markAsForeign(path)
  }
  private stored(id: Id): Attachment {
    const file = this.get(id)
    if (!existsSync(file.path)) throw new AppError('attachment_not_found', 'This file no longer exists.')
    return file
  }
  add(noteId: Id, file: { name: string; mime: string; data: Uint8Array; kind: Attachment['kind']; meta?: Record<string, unknown> }): Attachment {
    if (!this.db.get('SELECT 1 FROM notes WHERE id = :noteId', { noteId })) throw new AppError('note_not_found', 'This note no longer exists.')
    if (file.data.byteLength > MAX_ATTACHMENT_BYTES) throw new AppError('attachment_too_big', 'Files can have at most 25 MB.')
    const id = newId()
    const extension = IMAGE_TYPES[file.mime] ?? (/^\.\w{1,8}$/.exec(extname(file.name))?.[0] ?? '')
    const path = join(this.folder(noteId), id + extension)
    try {
      mkdirSync(this.folder(noteId), { recursive: true })
      writeFileSync(path, file.data)
      this.db.run('INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES (:id, :noteId, :kind, :name, :mime, :path, :bytes, :now, :meta)',
        { id, noteId, kind: file.kind, name: file.kind === 'file' ? plainName(file.name) : file.name, mime: file.mime, path, bytes: file.data.byteLength, now: Date.now(), meta: toJson(file.meta ?? {}) })
    } catch (e) {
      // what was written of a file that did not get in
      try { rmSync(path, { force: true }) } catch { /* the next sweep tries again */ }
      throw explain(e)
    }
    this.changed(noteId)
    return this.get(id)
  }
  /**
   * The copies wait in a folder of their own, so that large files do not hold the app while they are copied and nothing else has changed yet.
   * If the app closes meanwhile, the next sweep removes them.
   */
  async copies(from: Id[]): Promise<FileCopies> {
    const folder = this.folder(newId()), made = new Map<Id, { id: Id; path: string }>()
    let home: string | null = null
    const attached = (): Attachment[] => from.flatMap((id) => this.list(id)).filter((f) => f.kind === 'file')
    // no row speaks of these files, neither before they are placed nor after the transaction is undone
    const drop = (): void => { this.clean(folder); if (home) this.clean(home) }
    const start = (f: Attachment): string => {
      mkdirSync(folder, { recursive: true })
      const id = newId(), path = join(folder, id + extname(f.path))
      made.set(f.id, { id, path })
      return path
    }
    const problem = (f: Attachment, e: unknown): unknown => (existsSync(f.path) ? explain(e) : new AppError('attachment_lost', f.name))
    for (const f of attached()) try { await copyFile(f.path, start(f)) } catch (e) { drop(); throw problem(f, e) }
    return {
      drop,
      place: (noteId) => {
        home = this.folder(noteId)
        for (const f of attached()) {
          try {
            // attached while the others were being copied
            if (!made.has(f.id)) copyFileSync(f.path, start(f))
            const copy = made.get(f.id)!, path = join(home, basename(copy.path))
            mkdirSync(home, { recursive: true })
            renameSync(copy.path, path)
            this.db.run('INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) SELECT :id, :noteId, kind, name, mime, :path, bytes, created_at, meta FROM attachments WHERE id = :from', { id: copy.id, noteId, path, from: f.id })
          } catch (e) { throw problem(f, e) }
        }
        // removed from its note while it was being copied
        this.clean(folder)
        this.changed(noteId)
      },
    }
  }
  remove(id: Id): void { this.take(id) }
  /** Removes a file, unless something was written since the library was at `version`; says whether it did. */
  private take(id: Id, version?: string): boolean {
    const file = this.db.tx(() => {
      if (version !== undefined && versionOf(this.db) !== version) return null
      const found = this.get(id)
      this.db.run('DELETE FROM attachments WHERE id = :id', { id })
      this.seen(id)
      return found
    })
    if (!file) return false
    try { rmSync(file.path, { force: true }) } catch { /* in use: the next sweep tries again */ }
    this.forgetCopies()
    this.changed(file.noteId)
    return true
  }
  /** Notes which images of other notes a note shows, after its text changed. */
  track(noteId: Id): void {
    const row = this.db.get<{ user_doc: string | null; ai_doc: string | null }>('SELECT user_doc, ai_doc FROM notes WHERE id = :noteId', { noteId })
    if (!row) return
    const ids = [...new Set([...`${row.user_doc ?? ''}${row.ai_doc ?? ''}`.matchAll(/acai-file:\/\/attachment\/([\w-]+)/g)].map((m) => m[1]!))]
    this.db.tx(() => {
      this.db.run('DELETE FROM attachment_uses WHERE note_id = :noteId AND attachment_id NOT IN (SELECT value FROM json_each(:ids))', { noteId, ids: JSON.stringify(ids) })
      for (const id of ids) this.seen(id)
      if (ids.length) this.db.run('INSERT OR IGNORE INTO attachment_uses (attachment_id, note_id) SELECT id, :noteId FROM attachments WHERE note_id != :noteId AND id IN (SELECT value FROM json_each(:ids))', { noteId, ids: JSON.stringify(ids) })
    })
  }
  /** A page shows this file, so the wait before it is deleted starts again. */
  seen(id: Id): void { if (this.db.writable) this.db.run('DELETE FROM attachment_unused WHERE attachment_id = :id', { id }) }
  /** A restore brought another library, where the old waits mean nothing. */
  waitAgain(): void { this.db.run('DELETE FROM attachment_unused') }
  /**
   * Counts the days on which no text shows a file and, with `remove`, deletes those that have waited long enough. Undo brings a picture back
   * for as long as its window is open, so only the start of the app may ask for that: every window is new by then.
   * Days are counted as the app sees them, so a clock that jumps ahead adds one at most, and one that was ahead starts the wait again.
   */
  async checkUnused(remove: boolean, now = Date.now()): Promise<number> {
    let removed = 0
    // what is written while the library is read may show a file again: then it is read again, and after a few times the next start sees to it
    for (let looks = 3; looks > 0 && this.db.writable; looks--) {
      const before = versionOf(this.db)
      const unused = JSON.stringify([...await unusedFiles(this.db)])
      if (!this.db.writable) break
      const quiet = versionOf(this.db) === before
      this.db.tx(() => {
        this.db.run('DELETE FROM attachment_unused WHERE attachment_id NOT IN (SELECT value FROM json_each(:unused))', { unused })
        this.db.run(`INSERT INTO attachment_unused (attachment_id, days, last_day) SELECT value, 1, :today FROM json_each(:unused) WHERE true
          ON CONFLICT(attachment_id) DO UPDATE SET days = CASE WHEN last_day > :today THEN 1 ELSE days + (last_day < :today) END, last_day = :today`, { unused, today: Math.floor(now / 86_400_000) })
      })
      if (!remove) break
      let version = versionOf(this.db)
      const due = this.db.all<{ id: Id }>('SELECT attachment_id AS id FROM attachment_unused WHERE days > :days', { days: UNUSED_DAYS })
      while (quiet && due.length) {
        await breathe()
        if (!this.db.writable || !this.take(due[0]!.id, version)) break
        version = versionOf(this.db)
        due.shift()
        removed++
      }
      if (!due.length) break
    }
    return removed
  }
  /** The rows went with the note; this removes the files no other note shows. A file in use by another program is left for `sweep`. */
  forget(noteId: Id): void { this.clean(this.folder(noteId)); this.forgetCopies() }
  /** Removes every copy made to be opened, for when the files here may be others. */
  closeCopies(): void { this.opened.clear() }
  private forgetCopies(): void { this.opened.clear((id) => !!this.db.get('SELECT 1 FROM attachments WHERE id = :id', { id })) }
  /** Removes files left behind when they could not be deleted at the time. */
  sweep(): number {
    this.closeCopies()
    if (!existsSync(this.root)) return 0
    return readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[\w-]+$/.test(d.name)).reduce((n, d) => n + this.clean(join(this.root, d.name)), 0)
  }

  private clean(folder: string): number {
    // what a link leads to is not this app's, whatever the names in it
    if (!isFolder(folder)) { try { removeTree(folder) } catch { /* in use */ } return 0 }
    let removed = 0, kept = 0
    for (const name of readdirSync(folder)) {
      const id = name.split('.')[0]!
      // only files named by this service are its to remove
      if (!/^[\w-]{8,}$/.test(id) || this.db.get('SELECT 1 FROM attachments WHERE id = :id', { id })) { kept++; continue }
      try { rmSync(join(folder, name), { force: true }); removed++ } catch { kept++ }
    }
    if (!kept) try { removeTree(folder) } catch { /* the next sweep tries again */ }
    return removed
  }

  private folder(noteId: Id): string {
    if (!/^[\w-]+$/.test(noteId)) throw new AppError('invalid_input', 'bad note id')
    return join(this.root, noteId)
  }
}
const toAttachment = (r: Row): Attachment => ({ id: r.id, noteId: r.note_id, kind: r.kind, /* a restored or imported file has whatever name was written there */ name: r.kind === 'file' ? plainName(r.name) : r.name, mime: r.mime, path: r.path, bytes: r.bytes, createdAt: r.created_at, meta: fromJson(r.meta, {}) })
