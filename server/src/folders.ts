/**
 * Shared folders. Each note in one has a version: an edit names the version it started from and is refused
 * when someone else got there first, so the app can keep both.
 */
import { z } from 'zod'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { newId } from './crypto.ts'
import { forbidden, HttpError, notFound } from './errors.ts'
import type { Doc, FolderNote, FolderNoteState, FolderPerson, FolderRole, FolderVisibility, Role, TeamFolder } from './protocol.ts'
import { assertRoom, FOLDER_BYTES } from './quota.ts'
import { docSchema } from './richdoc.ts'
import { atLeast, requireRole } from './workspaces.ts'

const people = z.array(z.object({ email: z.string().trim().toLowerCase().max(254), role: z.enum(['editor', 'viewer']) })).max(500)
/** The whole of what the owner wants. `rev` grows with every change, so a request that arrives late changes nothing. */
export const folderState = z.object({ name: z.string().trim().min(1).max(120), visibility: z.enum(['members', 'workspace']), people: people.default([]), rev: z.number().int().min(1).max(8e15) })
export const noteWrite = z.object({
  /** the version this edit started from; 0 for a note the folder does not have yet */
  base: z.number().int().min(0),
  title: z.string().max(500), userDoc: docSchema.nullable(), aiDoc: docSchema.nullable(),
  meetingAt: z.number().int().min(0).max(8e15).nullable().default(null), timeZone: z.string().max(64).nullable().default(null),
})
const MAX_NOTES = 2000

interface FolderRow { id: string; workspace_id: string; owner_id: string; owner: string; name: string; visibility: FolderVisibility; rev: number }
interface NoteRow {
  id: string; version: number; deleted: number; title: string; user_doc: string | null; ai_doc: string | null; meeting_at: number | null; time_zone: string | null
  created_by: string; updated_by: string; updated_at: number; editor: string | null
}

const SELECT_FOLDER = 'SELECT f.*, u.name AS owner FROM folders f JOIN users u ON u.id = f.owner_id'

/** What this person may do in the folder, or null. Always only inside a workspace they belong to. */
function roleIn(app: App, folder: FolderRow, userId: string): FolderRole | null {
  const member = app.db.get<{ role: Role }>('SELECT role FROM members WHERE workspace_id = :ws AND user_id = :userId', { ws: folder.workspace_id, userId })
  if (!member) return null
  const given = folder.owner_id === userId ? 'owner' : app.db.get<{ role: 'editor' | 'viewer' }>('SELECT role FROM folder_members WHERE folder_id = :id AND user_id = :userId', { id: folder.id, userId })?.role
    ?? (folder.visibility === 'workspace' ? 'editor' : null)
  if (!given) return null
  // a viewer of the workspace only ever reads
  return atLeast(member.role, 'member') ? given : 'viewer'
}

export interface Access { folder: FolderRow; role: FolderRole }

/** The folder, if the person may see it; otherwise it does not exist. */
export function openFolder(app: App, folderId: string, userId: string, min: 'viewer' | 'editor' | 'owner' = 'viewer'): Access {
  const folder = app.db.get<FolderRow>(`${SELECT_FOLDER} WHERE f.id = :folderId`, { folderId })
  const role = folder && roleIn(app, folder, userId)
  if (!folder || !role) throw notFound()
  if ((min === 'owner' && role !== 'owner') || (min === 'editor' && role === 'viewer')) throw forbidden()
  return { folder, role }
}

/** Who may read the folder, for naming in comments. */
export function folderReaders(app: App, folderId: string): { id: string; email: string; name: string }[] {
  const folder = app.db.get<FolderRow>(`${SELECT_FOLDER} WHERE f.id = :folderId`, { folderId })
  if (!folder) return []
  return app.db.all<{ id: string; email: string; name: string }>('SELECT u.id, u.email, u.name FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = :ws', { ws: folder.workspace_id })
    .filter((u) => roleIn(app, folder, u.id))
}

function describe(app: App, folder: FolderRow, role: FolderRole): TeamFolder {
  return {
    id: folder.id, workspaceId: folder.workspace_id, name: folder.name, visibility: folder.visibility, role, owner: folder.owner, rev: folder.rev,
    people: app.db.all<FolderPerson>('SELECT u.email, p.role FROM folder_members p JOIN users u ON u.id = p.user_id WHERE p.folder_id = :id ORDER BY u.email', { id: folder.id }),
  }
}

export function myFolders(app: App, userId: string): TeamFolder[] {
  return app.db.all<FolderRow>(`${SELECT_FOLDER} WHERE f.workspace_id IN (SELECT workspace_id FROM members WHERE user_id = :userId) ORDER BY f.name COLLATE NOCASE`, { userId })
    .flatMap((f) => { const role = roleIn(app, f, userId); return role ? [describe(app, f, role)] : [] })
}

function setPeople(app: App, folderId: string, workspaceId: string, ownerId: string, list: FolderPerson[]): void {
  app.db.run('DELETE FROM folder_members WHERE folder_id = :folderId', { folderId })
  for (const p of list) {
    const member = app.db.get<{ id: string }>('SELECT u.id FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = :workspaceId AND u.email = :email', { workspaceId, email: p.email })
    if (!member) throw new HttpError(400, 'not_a_member')
    if (member.id !== ownerId) app.db.run('INSERT OR REPLACE INTO folder_members (folder_id, user_id, role) VALUES (:folderId, :userId, :role)', { folderId, userId: member.id, role: p.role })
  }
}

/**
 * Creates the folder under the id its owner's app chose, or brings it to the state sent. Repeating a request is
 * harmless, an older one is ignored, and nothing brings back a folder that was stopped.
 */
export function putFolder(app: App, workspaceId: string, id: string, userId: string, input: z.output<typeof folderState>, actor: Actor): { folder: TeamFolder; created: boolean } {
  requireRole(app, workspaceId, userId, 'member')
  const created = app.db.tx(() => {
    if (app.db.get('SELECT 1 FROM stopped_folders WHERE id = :id AND owner_id = :userId', { id, userId })) throw new HttpError(409, 'folder_stopped')
    const old = app.db.get<{ workspace_id: string; owner_id: string; rev: number }>('SELECT workspace_id, owner_id, rev FROM folders WHERE id = :id', { id })
    // someone else's id, or the same one in another workspace, is not told apart from one that does not exist
    if (old && (old.owner_id !== userId || old.workspace_id !== workspaceId)) throw notFound()
    if (old && input.rev < old.rev) return false
    app.db.run(`INSERT INTO folders (id, workspace_id, owner_id, name, visibility, rev, created_at) VALUES (:id, :workspaceId, :userId, :name, :visibility, :rev, :now)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, visibility = excluded.visibility, rev = excluded.rev`,
    { id, workspaceId, userId, name: input.name, visibility: input.visibility, rev: input.rev, now: Date.now() })
    setPeople(app, id, workspaceId, userId, input.people)
    if (!old || input.rev > old.rev) audit(app.db, workspaceId, actor, old ? 'folder.changed' : 'folder.created', id)
    return !old
  })
  const { folder, role } = openFolder(app, id, userId)
  return { folder: describe(app, folder, role), created }
}

/**
 * Stops sharing: the server's copy goes, and the id is remembered so that a late or repeated create cannot bring
 * it back. That also holds when the create has not arrived yet. The owner may, and so may an admin of the workspace.
 */
export function deleteFolder(app: App, folderId: string, userId: string, actor: Actor): void {
  const folder = app.db.get<FolderRow>(`${SELECT_FOLDER} WHERE f.id = :folderId`, { folderId })
  const member = folder && app.db.get<{ role: Role }>('SELECT role FROM members WHERE workspace_id = :ws AND user_id = :userId', { ws: folder.workspace_id, userId })
  if (folder && !member) throw notFound()
  if (folder && !atLeast(member!.role, 'admin') && folder.owner_id !== userId) { openFolder(app, folderId, userId); throw forbidden() }
  // an id that is not there yet leaves a row behind, so nobody may name them without end
  if (!folder) app.limiter.take(`stop:${userId}`, 200, 60 * 60_000)
  app.db.tx(() => {
    // kept under the owner's name, so that nobody can close an id to somebody else
    app.db.run('INSERT OR IGNORE INTO stopped_folders (id, owner_id, created_at) VALUES (:folderId, :owner, :now)', { folderId, owner: folder?.owner_id ?? userId, now: Date.now() })
    if (!folder) return
    app.db.run('DELETE FROM folders WHERE id = :folderId', { folderId })
    audit(app.db, folder.workspace_id, actor, 'folder.deleted', folderId)
  })
  app.db.scrub()
}

/** Someone added to a folder takes themselves out. */
export function leaveFolder(app: App, folderId: string, userId: string, actor: Actor): void {
  const { folder } = openFolder(app, folderId, userId)
  if (!app.db.run('DELETE FROM folder_members WHERE folder_id = :folderId AND user_id = :userId', { folderId, userId })) throw new HttpError(409, 'cannot_leave')
  audit(app.db, folder.workspace_id, actor, 'folder.left', folderId)
}

const SELECT_NOTE = 'SELECT n.*, u.name AS editor FROM folder_notes n LEFT JOIN users u ON u.id = n.updated_by'
const state = (r: NoteRow, userId: string): FolderNoteState =>
  ({ id: r.id, version: r.version, deleted: !!r.deleted, mine: r.created_by === userId, updatedBy: r.editor ?? '', updatedAt: r.updated_at })
const full = (r: NoteRow, userId: string): FolderNote => ({
  ...state(r, userId), title: r.title, userDoc: r.user_doc ? JSON.parse(r.user_doc) as Doc : null, aiDoc: r.ai_doc ? JSON.parse(r.ai_doc) as Doc : null,
  meetingAt: r.meeting_at, timeZone: r.time_zone,
})

/** Which notes the folder has and at which version, without their text. */
export function folderNotes(app: App, folderId: string, userId: string): FolderNoteState[] {
  openFolder(app, folderId, userId)
  return app.db.all<NoteRow>(`SELECT n.id, n.version, n.deleted, n.created_by, n.updated_at, u.name AS editor
    FROM folder_notes n LEFT JOIN users u ON u.id = n.updated_by WHERE n.folder_id = :folderId`, { folderId }).map((r) => state(r, userId))
}
const noteRow = (app: App, folderId: string, noteId: string): NoteRow | undefined =>
  app.db.get<NoteRow>(`${SELECT_NOTE} WHERE n.folder_id = :folderId AND n.id = :noteId`, { folderId, noteId })

export function folderNote(app: App, folderId: string, noteId: string, userId: string): FolderNote {
  openFolder(app, folderId, userId)
  const row = noteRow(app, folderId, noteId)
  if (!row || row.deleted) throw notFound()
  return full(row, userId)
}
export interface NoteListing { id: string; title: string; updatedBy: string; updatedAt: number }
/** The folder's page: what each note is called and who touched it last. */
export function noteList(app: App, folderId: string, userId: string): NoteListing[] {
  openFolder(app, folderId, userId)
  return app.db.all<NoteListing>(`SELECT n.id, n.title, COALESCE(u.name, '') AS updatedBy, n.updated_at AS updatedAt FROM folder_notes n LEFT JOIN users u ON u.id = n.updated_by
    WHERE n.folder_id = :folderId AND n.deleted = 0 ORDER BY COALESCE(n.meeting_at, n.updated_at) DESC`, { folderId })
}

export function writeNote(app: App, folderId: string, noteId: string, userId: string, input: z.output<typeof noteWrite>): FolderNoteState {
  const written = app.db.tx(() => {
    openFolder(app, folderId, userId, 'editor')
    const old = noteRow(app, folderId, noteId)
    if (input.base !== (old?.version ?? 0) || old?.deleted) throw new HttpError(409, 'conflict')
    if (!old && app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM folder_notes WHERE folder_id = :folderId', { folderId })!.n >= MAX_NOTES) throw new HttpError(409, 'folder_full')
    const userDoc = input.userDoc ? JSON.stringify(input.userDoc) : null, aiDoc = input.aiDoc ? JSON.stringify(input.aiDoc) : null
    const was = app.db.get<{ n: number }>(`SELECT ${FOLDER_BYTES} AS n FROM folder_notes WHERE folder_id = :folderId AND id = :noteId`, { folderId, noteId })?.n ?? 0
    // the text counts against whoever wrote it last, so only their own earlier text is already on their account
    const mine = !!app.db.get('SELECT 1 FROM folder_notes WHERE folder_id = :folderId AND id = :noteId AND updated_by = :userId', { folderId, noteId, userId })
    assertRoom(app, userId, Buffer.byteLength(userDoc ?? '') + Buffer.byteLength(aiDoc ?? ''), was, mine ? was : 0)
    app.db.run(`INSERT INTO folder_notes (folder_id, id, version, title, user_doc, ai_doc, meeting_at, time_zone, created_by, updated_by, updated_at)
      VALUES (:folderId, :noteId, 1, :title, :userDoc, :aiDoc, :meetingAt, :timeZone, :userId, :userId, :now)
      ON CONFLICT(folder_id, id) DO UPDATE SET version = version + 1, title = excluded.title, user_doc = excluded.user_doc, ai_doc = excluded.ai_doc,
        meeting_at = excluded.meeting_at, time_zone = excluded.time_zone, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    {
      folderId, noteId, userId, now: Date.now(), title: input.title, meetingAt: input.meetingAt, timeZone: input.timeZone, userDoc, aiDoc,
    })
    return state(noteRow(app, folderId, noteId)!, userId)
  })
  app.db.scrub()
  return written
}

/** Takes a note out of the folder for everyone. Whoever put it there may, and so may the folder's owner. */
export function removeNote(app: App, folderId: string, noteId: string, userId: string, base: number): void {
  app.db.tx(() => {
    const { role } = openFolder(app, folderId, userId, 'editor')
    const row = noteRow(app, folderId, noteId)
    // sent and not yet arrived: remembered as removed, so that it does not appear afterwards
    if (!row && base === 0) {
      if (app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM folder_notes WHERE folder_id = :folderId', { folderId })!.n >= MAX_NOTES) throw new HttpError(409, 'folder_full')
      app.db.run(`INSERT INTO folder_notes (folder_id, id, version, deleted, title, created_by, updated_by, updated_at) VALUES (:folderId, :noteId, 1, 1, '', :userId, :userId, :now)`,
        { folderId, noteId, userId, now: Date.now() })
      return
    }
    if (!row) throw notFound()
    if (row.deleted) return
    if (row.created_by !== userId && role !== 'owner') throw forbidden()
    if (row.version !== base) throw new HttpError(409, 'conflict')
    app.db.run(`UPDATE folder_notes SET deleted = 1, version = version + 1, title = '', user_doc = NULL, ai_doc = NULL, updated_by = :userId, updated_at = :now
      WHERE folder_id = :folderId AND id = :noteId`, { folderId, noteId, userId, now: Date.now() })
    app.db.run('DELETE FROM comments WHERE folder_id = :folderId AND note_id = :noteId', { folderId, noteId })
  })
  app.db.scrub()
}
