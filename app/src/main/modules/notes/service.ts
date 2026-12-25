import { AppError } from '@shared/contract'
import type { DocField, NoteDetail } from '@shared/contracts/notes'
import { RESTORE_STEP, restoresBefore } from '@shared/contracts/notes'
import { docText } from '@shared/doc'
import { companyDomain } from '@shared/mail'
import { currentMentions } from '@shared/mentions'
import type { Doc, Folder, Id, Note, NoteStatus, NoteSummary, PersonRef, Tag } from '@shared/types'
import type { Bus, BusEvents } from '../../core/bus'
import { fromJson, newId, toJson, type Db } from '../../core/db'
import { fingerprint } from '../../fingerprint'
import { sampleSql } from './sample'

interface NoteRow {
  id: string; title: string; title_source: Note['titleSource']; created_at: number; updated_at: number; started_at: number | null; ended_at: number | null
  event_id: string | null; user_doc: string | null; user_text: string; ai_doc: string | null; ai_text: string; template_id: string | null
  status: NoteStatus; summary_language: string | null; source: Note['source']; trashed_at: number | null; meta: string
}
type SummaryRow = Pick<NoteRow, 'id' | 'title' | 'created_at' | 'updated_at' | 'started_at' | 'ended_at' | 'event_id' | 'status' | 'trashed_at' | 'source'> & { has_ai: number }
const SUMMARY = 'n.id, n.title, n.created_at, n.updated_at, n.started_at, n.ended_at, n.event_id, n.status, n.trashed_at, n.source, n.ai_doc IS NOT NULL AS has_ai'
interface FolderRow { id: string; parent_id: string | null; name: string; icon: string | null; description: string; instructions: string; pinned: number; position: number; created_at: number }

export interface ListFilter { folderId?: string; tagId?: string; personId?: string; companyId?: string; trashed?: boolean; before?: number; beforeId?: string; limit?: number }

const OWN_VERSIONS = 20
export interface NoteName { id: Id; title: string; /** when the meeting was, or the note was made */ at: number }
/** as in the index `notes_by_meeting`, or the index is not used */
const HELD = 'COALESCE(n.started_at, n.created_at)'

/** The notes in a folder, with a tag, of a person or of a company, either outside the trash or in it. */
function inside(f: Pick<ListFilter, 'folderId' | 'tagId' | 'personId' | 'companyId' | 'trashed'>): { where: string[]; params: Record<string, string | number> } {
  const where = [f.trashed ? 'n.trashed_at IS NOT NULL' : 'n.trashed_at IS NULL'], params: Record<string, string | number> = {}
  // a folder shows its subfolders' notes too
  if (f.folderId) where.push(`n.id IN (WITH RECURSIVE t(id) AS (SELECT :folderId UNION SELECT c.id FROM folders c JOIN t ON c.parent_id = t.id)
      SELECT note_id FROM note_folders WHERE folder_id IN (SELECT id FROM t))`)
  if (f.tagId) where.push('n.id IN (SELECT note_id FROM note_tags WHERE tag_id = :tagId)')
  if (f.personId) where.push('n.id IN (SELECT note_id FROM note_people WHERE person_id = :personId)')
  if (f.companyId) where.push('n.id IN (SELECT np.note_id FROM note_people np JOIN people p ON p.id = np.person_id WHERE p.company_id = :companyId)')
  for (const k of ['folderId', 'tagId', 'personId', 'companyId'] as const) if (f[k]) params[k] = f[k]
  return { where, params }
}

/** The one owner of notes, folders, tags and who attended. Other modules change notes through this service. */
export class NotesService {
  private revs = new Map<Id, Record<DocField, number>>()
  private restores = 0
  constructor(private db: Db, private bus: Bus, private notify: { notes(ids: Id[]): void; doc(id: Id, field: DocField, origin: string | null): void; folders(): void; tags(): void; favorites(): void }) {}

  list(f: ListFilter = {}): NoteSummary[] {
    const { where, params } = inside(f)
    if (f.before !== undefined) {
      where.push(f.beforeId ? '(n.created_at, n.id) < (:before, :beforeId)' : 'n.created_at < :before')
      params.before = f.before
      if (f.beforeId) params.beforeId = f.beforeId
    }
    params.limit = f.limit ?? 60
    return this.summaries(this.db.all<SummaryRow>(`SELECT ${SUMMARY} FROM notes n WHERE ${where.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT :limit`, params))
  }

  /**
   * How many notes there are in a place, and the names of the newest `limit` by when they were held, without the trash.
   * Read from an index and nothing else, so it can be asked again on every change of a large library. `ids` instead of a
   * place takes those notes; a place leaves the sample out, notes named one by one do not.
   */
  brief(f: Pick<ListFilter, 'folderId' | 'personId' | 'companyId'> & { ids?: Id[] }, limit: number): { total: number; notes: NoteName[] } {
    const { where, params } = inside(f)
    if (f.ids) { where.push('n.id IN (SELECT value FROM json_each(:ids))'); params.ids = JSON.stringify(f.ids) }
    else where.push(`n.id NOT IN (SELECT s.id FROM notes s WHERE ${sampleSql('s')})`)
    const from = `FROM notes n WHERE ${where.join(' AND ')}`
    return {
      total: this.db.get<{ n: number }>(`SELECT count(*) AS n ${from}`, params)!.n,
      notes: limit ? this.db.all<NoteName>(`SELECT n.id, n.title, ${HELD} AS at ${from} ORDER BY ${HELD} DESC, n.id DESC LIMIT :limit`, { ...params, limit }) : [],
    }
  }

  summary(ids: Id[]): NoteSummary[] {
    const found = this.summaries(this.db.all<SummaryRow>(`SELECT ${SUMMARY} FROM notes n WHERE n.id IN (SELECT value FROM json_each(:ids))`, { ids: JSON.stringify(ids) }))
    const byId = new Map(found.map((n) => [n.id, n]))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }

  get(id: Id): NoteDetail {
    const row = this.row(id)
    const { folders, tags, people } = this.links([id])
    return { ...toNote(row), folderIds: folders.get(id) ?? [], tagIds: tags.get(id) ?? [], people: people.get(id) ?? [] }
  }

  /** the invented meeting, trashed or not: what reads across notes leaves these out (see `sample.ts`) */
  samples(): Set<Id> { return new Set(this.db.all<{ id: string }>(`SELECT n.id FROM notes n WHERE ${sampleSql()}`).map((r) => r.id)) }

  exists(id: Id): boolean { return !!this.db.get('SELECT 1 FROM notes WHERE id = :id', { id }) }

  create(input: { title?: string; titleSource?: Note['titleSource']; eventId?: Id; folderId?: Id; source?: Note['source']; createdAt?: number; meta?: Record<string, unknown> } = {}): NoteDetail {
    const id = newId()
    const now = Date.now()
    this.db.tx(() => {
      this.db.run(`INSERT INTO notes (id, title, title_source, created_at, updated_at, event_id, source, meta)
        VALUES (:id, :title, :titleSource, :createdAt, :now, :eventId, :source, :meta)`, {
        id, title: input.title ?? '', titleSource: input.titleSource ?? (input.title ? 'user' : 'none'), createdAt: input.createdAt ?? now, now,
        eventId: input.eventId, source: input.source ?? 'live', meta: toJson(input.meta ?? {}),
      })
      if (input.folderId) this.link(id, input.folderId)
    })
    this.bus.emit('note.created', { id })
    if (input.folderId) this.bus.emit('note.folderAdded', { id, folderId: input.folderId })
    this.notify.notes([id])
    return this.get(id)
  }

  /** Changes stored fields. Text columns follow their documents, so search is always current. `whole`: another text takes the place of the one there. */
  update(id: Id, patch: Partial<Pick<Note, 'title' | 'titleSource' | 'startedAt' | 'endedAt' | 'eventId' | 'userDoc' | 'aiDoc' | 'templateId' | 'status' | 'summaryLanguage' | 'meta'>>, origin: string | null = null, whole = false): void {
    const columns: Record<string, string | number | null> = {}
    const map = { title: 'title', titleSource: 'title_source', startedAt: 'started_at', endedAt: 'ended_at', eventId: 'event_id', templateId: 'template_id', status: 'status', summaryLanguage: 'summary_language' } as const
    for (const [k, c] of Object.entries(map)) if (patch[k as keyof typeof map] !== undefined) columns[c] = patch[k as keyof typeof map] as string | number | null
    const docs = { userDoc: patch.userDoc && this.mentions(patch.userDoc), aiDoc: patch.aiDoc && this.mentions(patch.aiDoc) }
    if (docs.userDoc !== undefined) { columns.user_doc = toJson(docs.userDoc); columns.user_text = docText(docs.userDoc) }
    if (docs.aiDoc !== undefined) { columns.ai_doc = toJson(docs.aiDoc); columns.ai_text = docText(docs.aiDoc) }
    if (patch.meta !== undefined) columns.meta = toJson(patch.meta)
    if (!Object.keys(columns).length) return
    const changed = this.db.run(`UPDATE notes SET ${Object.keys(columns).map((c) => `${c} = :${c}`).join(', ')}, updated_at = :now WHERE id = :id`, { ...columns, now: Date.now(), id })
    if (!changed) throw new AppError('note_not_found', 'This note no longer exists.')
    for (const field of ['userDoc', 'aiDoc'] as const) if (patch[field] !== undefined) {
      // stored under other names than it was written with: one more revision, so whoever wrote it reads it again
      const renamed = docs[field] !== patch[field]
      this.revs.set(id, { ...this.revisions(id), [field]: this.revisions(id)[field] + (renamed ? 2 : 1) })
      this.notify.doc(id, field, renamed ? null : origin)
    }
    this.bus.emit('note.updated', { id, fields: Object.keys(patch), ...(whole ? { whole } : {}) })
    if (patch.status) this.bus.emit('note.status', { id, status: patch.status })
    this.notify.notes([id])
  }

  /**
   * Makes a program's change and says so in the same step. It names every text that came out different, since a change of
   * one can reach the other: a task that is in both is reworded and ticked in both.
   */
  byProgram(id: Id, change: () => void): void {
    this.db.tx(() => {
      const before = this.get(id)
      change()
      const after = this.get(id)
      const fields = (['title', 'userDoc', 'aiDoc'] as const).filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]))
      if (fields.length) this.bus.emit('note.byProgram', { id, fields, before })
    })
  }

  /** How many times each document was stored since the app started. */
  revisions(id: Id): Record<DocField, number> { const start = this.restores * RESTORE_STEP; return this.revs.get(id) ?? { userDoc: start, aiDoc: start } }
  /** A backup took the place of the library: what windows read before is not what is stored now. */
  restored(): void { this.restores++; this.revs.clear() }
  /** Refuses what was made from the library as it was before a restore, whether or not the note is still there. */
  sinceRestore(seen: number | undefined): void {
    if (seen !== undefined && restoresBefore(seen) < this.restores) throw new AppError('doc_restored', 'A backup was restored meanwhile.')
  }
  /**
   * Stores a document, unless it changed after the revision `seen`. Returns the revision this text got: another feature may change
   * the text again as soon as it hears of it, and whoever stored this one has not seen that yet.
   */
  store(id: Id, field: DocField, doc: Doc, origin?: string, seen?: number): number {
    this.sinceRestore(seen)
    if (seen !== undefined && seen !== this.revisions(id)[field]) throw new AppError('stale_doc', 'This text changed meanwhile.')
    const next = this.revisions(id)[field] + 1
    this.update(id, { [field]: doc }, origin)
    return next
  }
  /** One step, so a restore comes before it or after it, never between the copy and its text. */
  recover({ copy, title, ...docs }: { copy?: Id | undefined; title: string; userDoc?: Doc | undefined; aiDoc?: Doc | undefined }): Id {
    return this.db.tx(() => {
      const id = copy !== undefined && this.exists(copy) ? copy : this.create({ title }).id
      this.update(id, { ...(docs.userDoc ? { userDoc: docs.userDoc } : {}), ...(docs.aiDoc ? { aiDoc: docs.aiDoc } : {}) })
      return id
    })
  }
  setUserDoc(id: Id, doc: Doc): void { this.update(id, { userDoc: doc }) }

  // ---- earlier versions of what the person wrote (those of the AI notes belong to `enhance`)
  /**
   * Puts a text the person accepted in place of their own notes, and keeps those. A version that says the same leaves the list, so going back and forth does not fill it.
   * What the person wrote has a list of its own to fill (`from_chat` 0), so accepted changes, however many, do not push it out. `put` is the accepted text that came after a version.
   */
  rewrite(id: Id, doc: Doc): void {
    const now = this.get(id).userDoc, print = fingerprint(doc)
    if (fingerprint(now) === print) return
    this.db.tx(() => {
      const rows = this.db.all<{ id: Id; doc: string; from_chat: number; put: string }>('SELECT id, doc, from_chat, put FROM own_versions WHERE note_id = :id ORDER BY created_at DESC, rowid DESC', { id })
      const back = rows.filter((v) => fingerprint(fromJson<Doc | null>(v.doc, null)) === print), put = back.some((v) => !v.from_chat) ? '' : print
      for (const v of back) this.db.run('DELETE FROM own_versions WHERE id = :id', { id: v.id })
      if (docText(now).trim()) this.db.run('INSERT INTO own_versions (id, note_id, doc, created_at, from_chat, put) VALUES (:version, :id, :doc, :now, :fromChat, :put)', { version: newId(), id, doc: toJson(now), now: Date.now(), fromChat: Number(rows[0]?.put === fingerprint(now)), put })
      const newest = (of: string) => `SELECT id FROM (SELECT id FROM own_versions WHERE note_id = :id ${of} ORDER BY created_at DESC, rowid DESC LIMIT :most)`
      this.db.run(`DELETE FROM own_versions WHERE note_id = :id AND id NOT IN (${newest('')}) AND id NOT IN (${newest('AND from_chat = 0')})`, { id, most: OWN_VERSIONS })
      this.update(id, { userDoc: doc }, null, true)
    })
  }
  /** newest first */
  ownVersions(id: Id): { id: Id; createdAt: number; doc: Doc }[] {
    return this.db.all<{ id: Id; created_at: number; doc: string }>('SELECT id, created_at, doc FROM own_versions WHERE note_id = :id ORDER BY created_at DESC, rowid DESC', { id }).map((r) => ({ id: r.id, createdAt: r.created_at, doc: fromJson<Doc>(r.doc, { type: 'doc' }) }))
  }
  /** A swap: the text that was there becomes a version. */
  restoreOwn(id: Id, versionId: Id): void {
    const version = this.ownVersions(id).find((v) => v.id === versionId)
    if (!version) throw new AppError('version_not_found', 'There is no such version.')
    this.rewrite(id, version.doc)
  }

  trash(ids: Id[]): void { this.setTrashed(ids, Date.now()); for (const id of ids) this.bus.emit('note.trashed', { id }) }
  restore(ids: Id[]): void { this.setTrashed(ids, null); for (const id of ids) this.bus.emit('note.restored', { id }) }
  destroy(ids: Id[]): void {
    const gone = this.db.all<{ id: string }>('DELETE FROM notes WHERE trashed_at IS NOT NULL AND id IN (SELECT value FROM json_each(:ids)) RETURNING id', { ids: JSON.stringify(ids) })
    for (const { id } of gone) this.bus.emit('note.deleted', { id })
    this.notify.notes(gone.map((g) => g.id))
  }
  /** Deletes notes that have been in the trash longer than `days`. */
  emptyOldTrash(days = 30): number {
    const old = this.db.all<{ id: string }>('SELECT id FROM notes WHERE trashed_at < :limit', { limit: Date.now() - days * 86_400_000 }).map((r) => r.id)
    if (old.length) this.destroy(old)
    return old.length
  }

  // ---- people
  /** The document with the people it mentions under the names they have now. */
  private mentions(doc: Doc): Doc {
    const known = new Map<Id, NamedPerson | null>()
    return currentMentions(doc, (id) => { if (!known.has(id)) known.set(id, this.named(id)); return known.get(id)! })
  }
  private named(id: Id): NamedPerson | null {
    const find = (id: string) => this.db.get<NamedPerson>('SELECT id, name FROM people WHERE id = :id', { id })
    const kept = () => this.merged('people_merged', 'SELECT person_id AS id FROM people_merged WHERE id = :value', id)?.id
    return find(id) ?? find(kept() ?? '') ?? null
  }
  /**
   * Brings the notes that mention these people, and their earlier versions, up to date after a rename, a merge or a deletion. Nobody
   * edited those notes, so they keep their date, and the bus says `note.mentions` instead of `note.updated`.
   */
  refreshMentions(ids: Id[]): void {
    const some = (column: string) => `${mentions(column)} AND EXISTS (SELECT 1 FROM json_each(:ids) WHERE instr(${column}, '/person/' || value || '"'))`
    const shown: BusEvents['note.mentions'][] = []
    this.db.tx(() => {
      for (const { table, doc, text, field } of MENTIONING) {
        if (!this.db.get('SELECT 1 FROM sqlite_master WHERE name = :table', { table })) continue
        for (const r of this.db.all<{ id: string; doc: string }>(`SELECT id, ${doc} AS doc FROM ${table} WHERE ${some(doc)}`, { ids: JSON.stringify(ids) })) {
          const was = fromJson<Doc | null>(r.doc, null), now = was && this.mentions(was)
          if (!now || now === was) continue
          this.db.run(`UPDATE ${table} SET ${doc} = :doc${text ? `, ${text} = :text` : ''} WHERE id = :id`, { id: r.id, doc: toJson(now), ...(text ? { text: docText(now) } : {}) })
          if (field) shown.push({ id: r.id, field, was, now })
        }
      }
    })
    for (const said of shown) {
      const { id, field } = said
      this.revs.set(id, { ...this.revisions(id), [field]: this.revisions(id)[field] + 1 })
      this.notify.doc(id, field, null)
      this.bus.emit('note.mentions', said)
    }
    if (shown.length) this.notify.notes([...new Set(shown.map((s) => s.id))])
  }
  /** Finds or creates someone. An email identifies a person; a name alone matches only someone without an email. An `id` comes before both while it exists. */
  person(input: { id?: Id | undefined; name: string; email: string | null; isMe?: boolean }): PersonRef {
    const email = input.email?.trim().toLowerCase() || null
    const name = input.name.trim() || email || ''
    const found = (input.id === undefined ? undefined : this.db.get<{ id: string }>('SELECT id FROM people WHERE id = :id', { id: input.id })) ?? (email
      ? this.db.get<{ id: string }>('SELECT id FROM people WHERE email = :email', { email }) ?? this.merged('people_emails', 'SELECT person_id AS id FROM people_emails WHERE email = :value', email)
      : this.db.get<{ id: string }>('SELECT id FROM people WHERE email IS NULL AND name = :name COLLATE NOCASE', { name }))
    const id = found?.id ?? newId()
    if (!found) {
      this.db.run('INSERT INTO people (id, name, email, company_id, is_me, created_at) VALUES (:id, :name, :email, :company, :isMe, :now)', {
        id, name, email, company: email ? this.companyFor(email) : null, isMe: input.isMe ?? false, now: Date.now(),
      })
    } else if (input.name.trim() && input.name.trim() !== email) {
      if (this.db.run('UPDATE people SET name = :name WHERE id = :id AND (name = email OR name = \'\')', { id, name })) this.refreshMentions([id])
    }
    if (input.isMe) this.db.run('UPDATE people SET is_me = 1 WHERE id = :id', { id })
    return toRef(this.db.get<PersonRow>('SELECT id, name, email, is_me FROM people WHERE id = :id', { id })!)
  }
  /** `id` says which of two people with the same name is meant. Someone who is gone by then is looked up by email or name. */
  setPeople(id: Id, people: { id?: Id | undefined; name: string; email: string | null; isMe?: boolean }[]): PersonRef[] {
    this.row(id)
    const refs = this.db.tx(() => {
      this.db.run('DELETE FROM note_people WHERE note_id = :id', { id })
      return people.map((p) => {
        const ref = this.person(p)
        this.db.run('INSERT OR IGNORE INTO note_people (note_id, person_id) VALUES (:id, :person)', { id, person: ref.id })
        return ref
      })
    })
    this.bus.emit('note.updated', { id, fields: ['people'] })
    this.notify.notes([id])
    return refs
  }

  // ---- favourites
  favorites(): NoteSummary[] {
    return this.summary(this.db.all<{ id: string }>('SELECT n.id FROM note_favorites f JOIN notes n ON n.id = f.note_id WHERE n.trashed_at IS NULL ORDER BY f.added_at DESC, f.rowid DESC').map((r) => r.id))
  }
  setFavorite(ids: Id[], on: boolean): void {
    this.db.run(on ? 'INSERT OR IGNORE INTO note_favorites (note_id, added_at) SELECT id, :now FROM notes WHERE id IN (SELECT value FROM json_each(:ids))' : 'DELETE FROM note_favorites WHERE note_id IN (SELECT value FROM json_each(:ids)) AND :now', { ids: JSON.stringify(ids), now: Date.now() })
    this.notify.favorites()
  }

  // ---- folders
  folders(): Folder[] { return this.db.all<FolderRow>('SELECT * FROM folders ORDER BY pinned DESC, position, name COLLATE NOCASE').map(toFolder) }
  saveFolder(input: { id?: Id; name: string; parentId?: Id | null; icon?: string | null; description?: string; instructions?: string; pinned?: boolean }): Folder {
    const id = input.id ?? newId()
    if (input.id) {
      const now = this.folder(input.id)
      if (input.parentId && this.isInside(input.parentId, input.id)) throw new AppError('folder_cycle', 'A folder cannot be moved into itself.')
      const next = { ...now, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as Folder
      this.db.run('UPDATE folders SET name = :name, parent_id = :parentId, icon = :icon, description = :description, instructions = :instructions, pinned = :pinned WHERE id = :id',
        { id, name: next.name, parentId: next.parentId, icon: next.icon, description: next.description, instructions: next.instructions, pinned: next.pinned })
    } else {
      this.db.run(`INSERT INTO folders (id, name, parent_id, icon, description, instructions, pinned, position, created_at)
        VALUES (:id, :name, :parentId, :icon, :description, :instructions, :pinned, (SELECT COALESCE(MAX(position), 0) + 1 FROM folders), :now)`,
      { id, name: input.name, parentId: input.parentId, icon: input.icon, description: input.description ?? '', instructions: input.instructions ?? '', pinned: input.pinned ?? false, now: Date.now() })
    }
    this.notify.folders()
    return this.folder(id)
  }
  /** Removes the folder and its subfolders. The notes inside stay. */
  deleteFolder(id: Id): void { this.db.run('DELETE FROM folders WHERE id = :id', { id }); this.notify.folders() }
  /** Returns the notes that were not in the folder yet. */
  addToFolder(ids: Id[], folderId: Id): Id[] {
    this.folder(folderId)
    const added = this.db.tx(() => ids.filter((id) => this.link(id, folderId)))
    for (const id of added) this.bus.emit('note.folderAdded', { id, folderId })
    this.notify.notes(ids)
    return added
  }
  /** Returns the notes that were in the folder itself: the ones it took out. */
  removeFromFolder(ids: Id[], folderId: Id): Id[] {
    const removed = this.db.all<{ note_id: string }>('DELETE FROM note_folders WHERE folder_id = :folderId AND note_id IN (SELECT value FROM json_each(:ids)) RETURNING note_id', { folderId, ids: JSON.stringify(ids) }).map((r) => r.note_id)
    this.notify.notes(removed)
    return removed
  }

  // ---- tags
  tags(): Tag[] { return this.db.all<Tag>('SELECT id, name, color FROM tags ORDER BY name COLLATE NOCASE') }
  saveTag(input: { id?: Id; name: string; color?: string | null }): Tag {
    const same = this.db.get<Tag>('SELECT id, name, color FROM tags WHERE name = :name', { name: input.name })
    if (same && same.id !== input.id) { if (input.id) throw new AppError('tag_exists', 'There is already a tag with this name.'); return same }
    const id = input.id ?? newId()
    this.db.run('INSERT INTO tags (id, name, color) VALUES (:id, :name, :color) ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color', { id, name: input.name, color: input.color })
    this.notify.tags()
    return { id, name: input.name, color: input.color ?? null }
  }
  deleteTag(id: Id): void { this.db.run('DELETE FROM tags WHERE id = :id', { id }); this.notify.tags() }
  tagNotes(ids: Id[], tagId: Id, on: boolean): void {
    const changed = this.db.tx(() => ids.filter((id) => this.db.run(on ? 'INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT n.id, t.id FROM notes n, tags t WHERE n.id = :id AND t.id = :tagId' : 'DELETE FROM note_tags WHERE note_id = :id AND tag_id = :tagId', { id, tagId }) > 0))
    if (on) for (const id of changed) this.bus.emit('note.tagAdded', { id, tagId })
    this.notify.notes(ids)
  }
  setTags(id: Id, tagIds: Id[]): void {
    const before = new Set(this.links([id]).tags.get(id) ?? [])
    this.db.tx(() => {
      this.db.run('DELETE FROM note_tags WHERE note_id = :id', { id })
      for (const tagId of tagIds) this.db.run('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (:id, :tagId)', { id, tagId })
    })
    for (const tagId of tagIds) if (!before.has(tagId)) this.bus.emit('note.tagAdded', { id, tagId })
    this.notify.notes([id])
  }

  // ---- internals
  private row(id: Id): NoteRow {
    const row = this.db.get<NoteRow>('SELECT * FROM notes WHERE id = :id', { id })
    if (!row) throw new AppError('note_not_found', 'This note no longer exists.')
    return row
  }
  private folder(id: Id): Folder {
    const row = this.db.get<FolderRow>('SELECT * FROM folders WHERE id = :id', { id })
    if (!row) throw new AppError('folder_not_found', 'This folder no longer exists.')
    return toFolder(row)
  }
  private isInside(id: Id, ancestor: Id): boolean {
    return !!this.db.get(`WITH RECURSIVE t(id, parent_id) AS (SELECT id, parent_id FROM folders WHERE id = :id UNION SELECT f.id, f.parent_id FROM folders f JOIN t ON f.id = t.parent_id)
      SELECT 1 FROM t WHERE id = :ancestor`, { id, ancestor })
  }
  private link(noteId: Id, folderId: Id): boolean {
    return this.db.run('INSERT OR IGNORE INTO note_folders (note_id, folder_id, added_at) VALUES (:noteId, :folderId, :now)', { noteId, folderId, now: Date.now() }) > 0
  }
  private setTrashed(ids: Id[], at: number | null): void {
    this.db.run('UPDATE notes SET trashed_at = :at WHERE id IN (SELECT value FROM json_each(:ids))', { at, ids: JSON.stringify(ids) })
    this.notify.notes(ids)
    // a note in the trash is not listed among the favourites, and comes back to them with a restore
    if (this.db.get('SELECT 1 FROM note_favorites WHERE note_id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify(ids) })) this.notify.favorites()
  }
  /** Someone or a company known by an address left behind by a merge. The tables belong to the people module and may not be there. */
  private merged(table: string, sql: string, value: string): { id: string } | undefined {
    return this.db.get('SELECT 1 FROM sqlite_master WHERE name = :table', { table }) ? this.db.get<{ id: string }>(sql, { value }) : undefined
  }
  private companyFor(email: string): Id | null {
    const domain = companyDomain(email)
    if (!domain) return null
    // a company may have been given the whole address, mail server included
    for (const d of new Set([email.split('@')[1]!, domain])) {
      const found = this.db.get<{ id: string }>('SELECT id FROM companies WHERE domain = :d', { d }) ?? this.merged('people_domains', 'SELECT company_id AS id FROM people_domains WHERE domain = :value', d)
      if (found) return found.id
    }
    const id = newId()
    const label = domain.split('.')[0]!
    this.db.run('INSERT INTO companies (id, name, domain, created_at) VALUES (:id, :name, :domain, :now)', { id, name: label.charAt(0).toUpperCase() + label.slice(1), domain, now: Date.now() })
    return id
  }
  private links(ids: Id[]) {
    const p = { ids: JSON.stringify(ids) }
    const folders = group(this.db.all<{ note_id: string; v: string }>('SELECT note_id, folder_id AS v FROM note_folders WHERE note_id IN (SELECT value FROM json_each(:ids)) ORDER BY added_at, rowid', p), (r) => r.v)
    const tags = group(this.db.all<{ note_id: string; v: string }>('SELECT note_id, tag_id AS v FROM note_tags WHERE note_id IN (SELECT value FROM json_each(:ids))', p), (r) => r.v)
    const people = group(this.db.all<PersonRow & { note_id: string }>(`SELECT np.note_id, p.id, p.name, p.email, p.is_me FROM note_people np JOIN people p ON p.id = np.person_id
      WHERE np.note_id IN (SELECT value FROM json_each(:ids)) ORDER BY p.is_me DESC, p.name COLLATE NOCASE`, p), toRef)
    return { folders, tags, people }
  }
  private summaries(rows: SummaryRow[]): NoteSummary[] {
    if (!rows.length) return []
    const { folders, tags, people } = this.links(rows.map((r) => r.id))
    return rows.map((r) => ({
      id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at, startedAt: r.started_at, endedAt: r.ended_at, eventId: r.event_id, status: r.status,
      trashedAt: r.trashed_at, source: r.source, folderIds: folders.get(r.id) ?? [], tagIds: tags.get(r.id) ?? [], people: people.get(r.id) ?? [], hasAi: !!r.has_ai,
    }))
  }
}

const mentions = (column: string): string => `instr(${column}, 'acai:/person/')`
/** An index of the few rows whose document mentions someone, so that a new name does not read every note there is. */
export const mentioning = (table: string, doc: string): string => `CREATE INDEX ${table}_mentioning_${doc} ON ${table}(id) WHERE ${mentions(doc)};`
interface NamedPerson { id: Id; name: string }
/** Where documents are stored. The versions belong to other modules, which may not be there. */
const MENTIONING: { table: string; doc: string; text?: string; field?: DocField }[] = [
  { table: 'notes', doc: 'user_doc', text: 'user_text', field: 'userDoc' }, { table: 'notes', doc: 'ai_doc', text: 'ai_text', field: 'aiDoc' },
  { table: 'own_versions', doc: 'doc' }, { table: 'own_note_versions', doc: 'doc', text: 'text' }, { table: 'note_versions', doc: 'doc', text: 'text' },
]
interface PersonRow { id: string; name: string; email: string | null; is_me: number }
const toRef = (r: PersonRow): PersonRef => ({ id: r.id, name: r.name, email: r.email, isMe: !!r.is_me })
const toFolder = (r: FolderRow): Folder => ({ id: r.id, parentId: r.parent_id, name: r.name, icon: r.icon, description: r.description, instructions: r.instructions, pinned: !!r.pinned, position: r.position, createdAt: r.created_at })
const toNote = (r: NoteRow): Note => ({
  id: r.id, title: r.title, titleSource: r.title_source, createdAt: r.created_at, updatedAt: r.updated_at, startedAt: r.started_at, endedAt: r.ended_at, eventId: r.event_id,
  userDoc: fromJson<Doc | null>(r.user_doc, null), userText: r.user_text, aiDoc: fromJson<Doc | null>(r.ai_doc, null), aiText: r.ai_text, templateId: r.template_id,
  status: r.status, summaryLanguage: r.summary_language, source: r.source, trashedAt: r.trashed_at, meta: fromJson(r.meta, {}),
})
function group<R extends { note_id: string }, V>(rows: R[], value: (r: R) => V): Map<string, V[]> {
  const out = new Map<string, V[]>()
  for (const r of rows) out.set(r.note_id, [...(out.get(r.note_id) ?? []), value(r)])
  return out
}
