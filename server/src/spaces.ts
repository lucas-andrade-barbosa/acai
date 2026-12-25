/**
 * Places notes are put in. The team space is what the whole workspace can see and is not stored: it is the shares
 * visible to the workspace. A group's space is made by an administrator; putting a note in one lets its group read it.
 */
import { z } from 'zod'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { newId } from './crypto.ts'
import { HttpError, notFound } from './errors.ts'
import type { Role, SharedItem } from './protocol.ts'
import { shareUrl } from './shares.ts'
import { atLeast, requireRole } from './workspaces.ts'

export const MAX_SPACES = 100
export const MAX_NOTES = 500

export const spaceInput = z.object({
  name: z.string().max(200).transform((s) => s.replace(/\s+/g, ' ').trim().normalize('NFC')).pipe(z.string().min(1).max(60).regex(/^\P{Cc}+$/u)),
  groupId: z.string().min(1).max(64),
})

/** What the administration log keeps about a space: its name, the group it lets in and, for a note, which share. */
export interface SpaceEntry { space: string; group: string; share?: string }
const entry = ({ name, group }: { name: string; group: string }, share?: string): string =>
  JSON.stringify({ space: name, group, ...(share ? { share } : {}) } satisfies SpaceEntry)

export interface Space { id: string; workspaceId: string; name: string; groupId: string; group: string; notes: number }

const SPACE = `SELECT sp.id, sp.workspace_id AS workspaceId, sp.name, sp.group_id AS groupId, g.name AS "group",
  (SELECT COUNT(*) FROM space_notes n JOIN shares s ON s.id = n.share_id
    WHERE n.space_id = sp.id AND (s.expires_at IS NULL OR s.expires_at > :now)) AS notes FROM spaces sp JOIN user_groups g ON g.id = sp.group_id`
const MINE = 'sp.group_id IN (SELECT group_id FROM group_members WHERE user_id = :userId)'

/** Every space of a workspace, for its administrators. */
export const allSpaces = (app: App, workspaceId: string): Space[] =>
  app.db.all<Space>(`${SPACE} WHERE sp.workspace_id = :workspaceId ORDER BY sp.name_key`, { workspaceId, now: Date.now() })

/** The spaces of the groups this person is in. */
export const mySpaces = (app: App, userId: string): Space[] => app.db.all<Space>(`${SPACE} WHERE ${MINE} ORDER BY sp.name_key`, { userId, now: Date.now() })

/** What a workspace's administrator sees is every space; anyone else, those of their groups. */
export function workspaceSpaces(app: App, workspaceId: string, userId: string): Space[] {
  const role = requireRole(app, workspaceId, userId)
  return atLeast(role, 'admin') ? allSpaces(app, workspaceId) : mySpaces(app, userId).filter((s) => s.workspaceId === workspaceId)
}

export function createSpace(app: App, workspaceId: string, input: z.output<typeof spaceInput>, actor: Actor & { id: string }): { id: string } {
  return app.db.tx(() => {
    requireRole(app, workspaceId, actor.id, 'admin')
    const group = app.db.get<{ name: string }>('SELECT name FROM user_groups WHERE id = :id AND workspace_id = :workspaceId', { id: input.groupId, workspaceId })
    if (!group) throw notFound()
    const key = input.name.toLowerCase()
    if (app.db.get('SELECT 1 FROM spaces WHERE workspace_id = :workspaceId AND name_key = :key', { workspaceId, key })) throw new HttpError(409, 'space_name_taken')
    if (app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM spaces WHERE workspace_id = :workspaceId', { workspaceId })!.n >= MAX_SPACES) throw new HttpError(409, 'too_many_spaces')
    const id = newId()
    app.db.run('INSERT INTO spaces (id, workspace_id, group_id, name, name_key, created_at) VALUES (:id, :workspaceId, :groupId, :name, :key, :now)',
      { id, workspaceId, groupId: input.groupId, name: input.name, key, now: Date.now() })
    audit(app.db, workspaceId, actor, 'space.created', entry({ name: input.name, group: group.name }))
    return { id }
  })
}

/** The space goes; the notes that were in it stay with whoever shared them. */
export function deleteSpace(app: App, spaceId: string, actor: Actor & { id: string }): void {
  app.db.tx(() => {
    const found = app.db.get<{ workspace_id: string; name: string; group: string }>(`SELECT sp.workspace_id, sp.name, g.name AS "group"
      FROM spaces sp JOIN user_groups g ON g.id = sp.group_id WHERE sp.id = :spaceId`, { spaceId })
    if (!found) throw notFound()
    // an outsider must not learn that the space exists
    requireRole(app, found.workspace_id, actor.id, 'admin')
    app.db.run('DELETE FROM spaces WHERE id = :spaceId', { spaceId })
    audit(app.db, found.workspace_id, actor, 'space.deleted', entry(found))
  })
}

/** A space, for someone of its group. For anyone else it does not exist, administrators included. */
export function spaceOf(app: App, spaceId: string, userId: string): Space {
  const found = app.db.get<Space>(`${SPACE} WHERE sp.id = :spaceId AND ${MINE}`, { spaceId, userId, now: Date.now() })
  if (!found) throw notFound()
  return found
}

type Listed = Omit<SharedItem, 'url'> & { token: string }
const LIST = `SELECT s.id, s.token, s.workspace_id AS workspaceId, s.title, s.updated_at AS updatedAt, u.name AS owner
  FROM shares s JOIN users u ON u.id = s.owner_id`
const LIVE = '(s.expires_at IS NULL OR s.expires_at > :now)'
/** The newest notes, and whether there are older ones left out. One row more than is shown is asked for. */
export interface Notes { items: SharedItem[]; more: boolean }
const notes = (app: App, rows: Listed[]): Notes =>
  ({ items: rows.slice(0, MAX_NOTES).map(({ token, ...r }) => ({ ...r, url: shareUrl(app, token) })), more: rows.length > MAX_NOTES })

export function spaceNotes(app: App, spaceId: string, userId: string): Space & Notes {
  const space = spaceOf(app, spaceId, userId)
  return { ...space, ...notes(app, app.db.all<Listed>(`${LIST} JOIN space_notes n ON n.share_id = s.id WHERE n.space_id = :spaceId AND ${LIVE}
    ORDER BY s.updated_at DESC LIMIT ${MAX_NOTES + 1}`, { spaceId, now: Date.now() })) }
}

/** The team space: what anyone in the workspace can see. */
export function teamNotes(app: App, workspaceId: string, userId: string): Notes {
  requireRole(app, workspaceId, userId)
  return notes(app, app.db.all<Listed>(`${LIST} WHERE s.workspace_id = :workspaceId AND s.visibility = 'workspace' AND ${LIVE}
    ORDER BY s.updated_at DESC LIMIT ${MAX_NOTES + 1}`, { workspaceId, now: Date.now() }))
}

function shared(app: App, shareId: string): { workspace_id: string; owner_id: string } {
  const row = app.db.get<{ workspace_id: string; owner_id: string }>('SELECT workspace_id, owner_id FROM shares WHERE id = :shareId', { shareId })
  if (!row) throw notFound()
  return row
}

/** Only its owner puts a note in a space, and only in one of their own groups. */
export function addToSpace(app: App, spaceId: string, shareId: string, userId: string, actor: Actor): void {
  app.db.tx(() => {
    const share = shared(app, shareId)
    if (share.owner_id !== userId) throw notFound()
    const space = spaceOf(app, spaceId, userId)
    if (space.workspaceId !== share.workspace_id) throw notFound()
    // a viewer cannot share
    requireRole(app, share.workspace_id, userId, 'member')
    if (app.db.get('SELECT 1 FROM space_notes WHERE space_id = :spaceId AND share_id = :shareId', { spaceId, shareId })) return
    if (space.notes >= MAX_NOTES) throw new HttpError(409, 'space_full')
    app.db.run('INSERT INTO space_notes (space_id, share_id, added_at) VALUES (:spaceId, :shareId, :now)', { spaceId, shareId, now: Date.now() })
    // whoever was asking and can read now is no longer asking
    app.db.run(`DELETE FROM access_requests WHERE share_id = :shareId AND user_id IN (SELECT user_id FROM group_members WHERE group_id = :groupId)`, { shareId, groupId: space.groupId })
    audit(app.db, share.workspace_id, actor, 'space.note_added', entry(space, shareId))
  })
}

/**
 * The owner takes their note out, and so may an administrator of the workspace. For whoever may, the answer is the
 * same whether the note was there or not, so it says nothing about an id they got from somewhere else.
 */
export function removeFromSpace(app: App, spaceId: string, shareId: string, userId: string, actor: Actor): void {
  app.db.tx(() => {
    const space = app.db.get<{ workspaceId: string; name: string; group: string }>(`SELECT sp.workspace_id AS workspaceId, sp.name, g.name AS "group"
      FROM spaces sp JOIN user_groups g ON g.id = sp.group_id WHERE sp.id = :spaceId`, { spaceId })
    if (!space) throw notFound()
    const own = app.db.get('SELECT 1 FROM shares WHERE id = :shareId AND owner_id = :userId AND workspace_id = :workspaceId', { shareId, userId, workspaceId: space.workspaceId })
    if (!own) {
      const role = app.db.get<{ role: Role }>('SELECT role FROM members WHERE workspace_id = :workspaceId AND user_id = :userId', { workspaceId: space.workspaceId, userId })?.role
      if (!role || !atLeast(role, 'admin')) throw notFound()
    }
    if (app.db.run('DELETE FROM space_notes WHERE space_id = :spaceId AND share_id = :shareId', { spaceId, shareId }))
      audit(app.db, space.workspaceId, actor, 'space.note_removed', entry(space, shareId))
  })
}

/** For the owner's page of a note: the spaces it can be in, and whether it is. */
export function spaceChoices(app: App, shareId: string, userId: string): (Space & { has: boolean })[] {
  const share = shared(app, shareId)
  if (share.owner_id !== userId) throw notFound()
  const inside = new Set(app.db.all<{ space_id: string }>('SELECT space_id FROM space_notes WHERE share_id = :shareId', { shareId }).map((r) => r.space_id))
  // one the owner has since left stays listed while the note is in it, so that they can take it out
  return app.db.all<Space>(`${SPACE} WHERE sp.workspace_id = :workspaceId AND (${MINE} OR sp.id IN (SELECT space_id FROM space_notes WHERE share_id = :shareId)) ORDER BY sp.name_key`,
    { workspaceId: share.workspace_id, userId, shareId, now: Date.now() }).map((s) => ({ ...s, has: inside.has(s.id) }))
}
