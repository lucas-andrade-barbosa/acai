import { createHash } from 'node:crypto'
import { AppError } from '@shared/contract'
import type { McpChange } from '@shared/contracts/mcp'
import type { Doc, Folder, Id, Note } from '@shared/types'
import { fromJson, newId, type Migration } from '../../core/db'
import { fingerprint } from '../../fingerprint'
import type { Ctx } from '../../core/module'

export const CHANGES_MIGRATION: Migration = {
  id: 'api/001-changes',
  // `mine`: `other` is something the person left there, not a program. `left_as` is a digest of what the program left,
  // and `mine_as` has those of what the person had, also when it is in the note again and `other` is something else.
  sql: `CREATE TABLE api_changes (id TEXT PRIMARY KEY, note_id TEXT REFERENCES notes(id) ON DELETE CASCADE, folder_id TEXT, program TEXT NOT NULL, what TEXT NOT NULL, other TEXT NOT NULL, mine INTEGER NOT NULL, mine_as TEXT NOT NULL DEFAULT '', left_as TEXT NOT NULL, at INTEGER NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX api_changes_by_note ON api_changes(note_id, at DESC);
    -- it holds note text: marks the database file to be rewritten when that goes (see privacy/scrub.ts)
    CREATE TABLE IF NOT EXISTS privacy_scrub (id INTEGER PRIMARY KEY CHECK (id = 1));
    CREATE TRIGGER privacy_scrub_api_changes AFTER DELETE ON api_changes BEGIN
      INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub);
    END;`,
}
/** what programs left in a note is kept this many times; what the person left there, always */
const KEEP = 20
const FOLDERS = 100

type What = Exclude<McpChange['what'], 'folder' | 'note'>
interface Row { id: string; note_id: string | null; folder_id: string | null; title: string | null; program: string; what: McpChange['what']; other: string; mine: number; at: number; undone: number; trashed: number | null }
type Title = Pick<Note, 'title' | 'titleSource'>
type Own = { doc: Doc | null; fromAi: string[] }
type Made = Pick<Folder, 'name' | 'parentId' | 'icon' | 'description' | 'instructions' | 'pinned'>
const digest = (s: string): string => createHash('sha256').update(s).digest('base64')
/** Of what a value says, so that a new name for someone it mentions is not taken for something the person wrote. */
function digestOf(what: McpChange['what'], value: string): string {
  if (what === 'ai') return digest(fingerprint(fromJson<Doc | null>(value, null)))
  if (what !== 'own') return digest(value)
  const { doc, fromAi } = fromJson<Own>(value, { doc: null, fromAi: [] })
  return digest(JSON.stringify([fingerprint(doc), fromAi]))
}

/** What assistants changed. `other` is the side that is not in the note now: first what was there before. */
export class Changes {
  constructor(private ctx: Ctx, private tell: (change: McpChange | null) => void) {}

  /** Makes a change and keeps what it replaced, both or neither. */
  make(program: string, noteId: Id, what: What, change: () => void): void {
    const id = this.ctx.db.tx(() => {
      const before = this.read(noteId, what), mine = this.byPerson(noteId, what, before)
      this.ctx.use('notes').byProgram(noteId, change)
      return this.keep(program, noteId, what, before, mine, this.read(noteId, what))
    })
    if (id) this.tell(this.list().find((c) => c.id === id) ?? null)
  }
  /** AI notes that Açaí wrote because a program asked. `there` is false when they are no longer in the note. */
  written(program: string, noteId: Id, before: Doc | null, there: boolean): void {
    const was = JSON.stringify(before)
    const id = this.keep(program, noteId, 'ai', was, this.byPerson(noteId, 'ai', was), there ? this.read(noteId, 'ai') : null)
    // told once the step this is part of is over, and only if it went through
    if (id) queueMicrotask(() => { const change = this.list().find((c) => c.id === id); if (change) this.tell(change) })
  }
  private keep(program: string, noteId: Id, what: What, before: string, mine: 0 | 1, after: string | null): Id | null {
    if (after === before) return null
    const id = newId(), { db } = this.ctx
    db.run('INSERT INTO api_changes (id, note_id, program, what, other, mine, mine_as, left_as, at) VALUES (:id, :noteId, :program, :what, :before, :mine, :mineAs, :after, :at)', { id, noteId, program, what, before, mine, mineAs: mine ? digestOf(what, before) : '', after: after === null ? '' : digestOf(what, after), at: Date.now() })
    db.run('DELETE FROM api_changes WHERE note_id = :noteId AND mine = 0 AND id NOT IN (SELECT id FROM api_changes WHERE note_id = :noteId ORDER BY at DESC, rowid DESC LIMIT :keep)', { noteId, keep: KEEP })
    return id
  }
  /** Makes an empty folder, which can be taken away again while it is empty. */
  folder(program: string, input: { name: string; parentId: Id | null }): Id {
    const id = newId(), { db } = this.ctx
    const folder = db.tx(() => {
      const made = this.ctx.use('notes').saveFolder(input)
      db.run("INSERT INTO api_changes (id, folder_id, program, what, other, mine, left_as, at) VALUES (:id, :folder, :program, 'folder', :other, 0, '', :at)", { id, folder: made.id, program, other: JSON.stringify(made), at: Date.now() })
      db.run('DELETE FROM api_changes WHERE note_id IS NULL AND id NOT IN (SELECT id FROM api_changes WHERE note_id IS NULL ORDER BY at DESC, rowid DESC LIMIT :keep)', { keep: FOLDERS })
      return made.id
    })
    this.tell(this.list().find((c) => c.id === id) ?? null)
    return folder
  }
  /** Makes a note, which can go to the trash and come back. All there is in it was left by the program. */
  note(program: string, make: () => Id): Id {
    const id = newId(), { db } = this.ctx
    const noteId = db.tx(() => {
      const made = make()
      const left = (['title', 'own', 'ai', 'folders'] as const).map((what) => digestOf(what, this.read(made, what))).join('')
      db.run("INSERT INTO api_changes (id, note_id, program, what, other, mine, left_as, at) VALUES (:id, :made, :program, 'note', 'null', 0, :left, :at)", { id, made, program, left, at: Date.now() })
      return made
    })
    this.tell(this.list().find((c) => c.id === id) ?? null)
    return noteId
  }
  /** The newest hundred, and every one that holds something the person wrote. */
  list(): McpChange[] {
    const folders = new Map(this.ctx.use('notes').folders().map((f) => [f.id, f.name]))
    return this.ctx.db.all<Row>(`SELECT c.*, n.title, n.trashed_at AS trashed FROM api_changes c LEFT JOIN notes n ON n.id = c.note_id WHERE (c.note_id IS NULL OR n.trashed_at IS NULL OR c.what = 'note')
      AND (c.mine = 1 OR c.id IN (SELECT id FROM api_changes ORDER BY at DESC, rowid DESC LIMIT 100)) ORDER BY c.at DESC, c.rowid DESC`)
      .map((r) => ({
        id: r.id, noteId: r.note_id, program: r.program, what: r.what, at: r.at, yours: !!r.mine,
        ...(r.folder_id ? { title: folders.get(r.folder_id) ?? fromJson<Partial<Made>>(r.other, {}).name ?? '', undone: !folders.has(r.folder_id) } : { title: r.title ?? '', undone: r.what === 'note' ? r.trashed !== null : !!r.undone }),
      }))
  }
  /** A swap, so what was written since is kept too and doing it twice returns to where it started. */
  swap(id: Id): void {
    const { db } = this.ctx
    db.tx(() => {
      const row = db.get<Row>('SELECT * FROM api_changes WHERE id = :id', { id })
      if (!row) throw new AppError('mcp_change_gone', 'This change is no longer kept.')
      if (row.folder_id) return this.swapFolder(id, row.folder_id, row.other)
      if (row.what === 'note') {
        const notes = this.ctx.use('notes'), made = [row.note_id!]
        return notes.get(row.note_id!).trashedAt === null ? notes.trash(made) : notes.restore(made)
      }
      const noteId = row.note_id!, what = row.what as What
      const now = this.read(noteId, what), mine = this.byPerson(noteId, what, now)
      const back = () => this.write(noteId, what, row.other)
      // when what a program wrote is in the note again; the person's own words are not a program's change
      if (row.mine) back()
      else this.ctx.use('notes').byProgram(noteId, back)
      db.run('UPDATE api_changes SET other = :now, mine = :mine, mine_as = mine_as || :mineAs, undone = 1 - undone WHERE id = :id', { id, now, mine, mineAs: mine ? digestOf(what, now) : '' })
    })
    this.tell(null)
  }
  private swapFolder(id: Id, folderId: Id, other: string): void {
    const { db } = this.ctx, notes = this.ctx.use('notes'), folders = notes.folders()
    const now = folders.find((f) => f.id === folderId)
    if (now) {
      // without it, notes would no longer be where somebody put them
      if (folders.some((f) => f.parentId === folderId) || db.get('SELECT 1 FROM note_folders WHERE folder_id = :folderId', { folderId })) throw new AppError('mcp_folder_used', 'The folder is no longer empty.')
      notes.deleteFolder(folderId)
      db.run('UPDATE api_changes SET other = :now WHERE id = :id', { id, now: JSON.stringify(now) })
      return
    }
    const { name, parentId, icon, description, instructions, pinned } = JSON.parse(other) as Made
    const made = notes.saveFolder({ name, parentId: folders.some((f) => f.id === parentId) ? parentId : null, icon, description, instructions, pinned })
    db.run('UPDATE api_changes SET folder_id = :folder WHERE id = :id', { id, folder: made.id })
  }

  /** Whether this is something the person had there, and not only what a program left. Earlier versions of the app kept digests of the `exact` value. */
  private byPerson(noteId: Id, what: What, value: string): 0 | 1 {
    const known = this.ctx.db.get<{ mine: number | null; left: number | null }>("SELECT max(instr(mine_as, :digest) > 0 OR instr(mine_as, :exact) > 0) AS mine, max(CASE what WHEN 'note' THEN instr(left_as, :digest) > 0 ELSE left_as IN (:digest, :exact) END) AS left FROM api_changes WHERE note_id = :noteId AND what IN (:what, 'note')", { noteId, what, digest: digestOf(what, value), exact: digest(value) })
    return known?.mine || !known?.left ? 1 : 0
  }
  private read(noteId: Id, what: What): string {
    const n = this.ctx.use('notes').get(noteId)
    return JSON.stringify(what === 'title' ? { title: n.title, titleSource: n.titleSource } satisfies Title
      : what === 'own' ? { doc: n.userDoc, fromAi: (n.meta.fromAi ?? []) as string[] } satisfies Own
        : what === 'ai' ? n.aiDoc : [...n.folderIds].sort())
  }
  /** The text goes back as it was, so it is a `whole` other text to whoever follows the note. */
  private write(noteId: Id, what: What, value: string): void {
    const notes = this.ctx.use('notes')
    if (what === 'title') return notes.update(noteId, fromJson<Title>(value, { title: '', titleSource: 'none' }))
    if (what === 'ai') return notes.update(noteId, { aiDoc: fromJson<Doc | null>(value, null) }, null, true)
    const note = notes.get(noteId)
    if (what === 'own') {
      const { doc, fromAi } = fromJson<Own>(value, { doc: null, fromAi: [] })
      return notes.update(noteId, { userDoc: doc, meta: { ...note.meta, fromAi } }, null, true)
    }
    const wanted = fromJson<Id[]>(value, []), there = new Set(notes.folders().map((f) => f.id))
    for (const f of note.folderIds) if (!wanted.includes(f)) notes.removeFromFolder([noteId], f)
    for (const f of wanted) if (there.has(f) && !note.folderIds.includes(f)) notes.addToFolder([noteId], f)
  }
}
