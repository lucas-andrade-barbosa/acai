/** Groups of people in a workspace, made by its administrators. What is shared with a group reaches who is in it. */
import { z } from 'zod'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { HttpError, notFound } from './errors.ts'
import type { Group } from './protocol.ts'
import type { SpaceEntry } from './spaces.ts'
import { requireRole } from './workspaces.ts'

export const MAX_GROUPS = 200

/** A group's log entry: its name, the one before a renaming, and the ids of who came in and went out. */
export interface GroupEntry { name: string; was?: string; added?: string[]; removed?: string[] }

const entry = ({ name, was, added, removed }: { name: string; was?: string | undefined; added?: string[]; removed?: string[] }): string =>
  JSON.stringify({ name, ...(was !== undefined && was !== name ? { was } : {}), ...(added?.length ? { added } : {}), ...(removed?.length ? { removed } : {}) })

export const groupInput = z.object({
  name: z.string().max(200).transform((s) => s.replace(/\s+/g, ' ').trim().normalize('NFC')).pipe(z.string().min(1).max(60).regex(/^\P{Cc}+$/u)),
  people: z.array(z.string().max(64)).max(5000),
})

const PEOPLE = `SELECT g.group_id, g.user_id FROM group_members g JOIN users u ON u.id = g.user_id WHERE g.workspace_id = :workspaceId`
const BY_NAME = 'ORDER BY u.name COLLATE NOCASE, u.id'

export function groups(app: App, workspaceId: string): Group[] {
  const rows = app.db.all<{ id: string; name: string }>('SELECT id, name FROM user_groups WHERE workspace_id = :workspaceId ORDER BY name_key', { workspaceId })
  // gathered in one pass: going through every membership once per group takes seconds in a large workspace
  const inside = new Map<string, string[]>(rows.map((g) => [g.id, []]))
  for (const m of app.db.all<{ group_id: string; user_id: string }>(`${PEOPLE} ${BY_NAME}`, { workspaceId })) inside.get(m.group_id)!.push(m.user_id)
  return rows.map((g) => ({ id: g.id, name: g.name, people: inside.get(g.id)! }))
}

/** One group of this workspace, without reading the others. */
export function group(app: App, workspaceId: string, id: string): Group | undefined {
  const row = app.db.get<{ id: string; name: string }>('SELECT id, name FROM user_groups WHERE id = :id AND workspace_id = :workspaceId', { id, workspaceId })
  if (!row) return undefined
  const people = app.db.all<{ user_id: string }>(`${PEOPLE} AND g.group_id = :id ${BY_NAME}`, { workspaceId, id }).map((m) => m.user_id)
  return { id: row.id, name: row.name, people }
}

/** What a group is called and who is in it, as a page shows it or sends it. */
export interface GroupState { name: string; people: string[] }

/**
 * What saving a page should store: only what the person changed on it, against what it was made with. Whatever
 * another administrator did in the meantime stays, so an older page does not put back someone who was removed.
 */
export function merged(current: GroupState, seen: GroupState, sent: GroupState): GroupState {
  const had = new Set(seen.people), wants = new Set(sent.people), removed = new Set(seen.people.filter((p) => !wants.has(p)))
  return {
    name: sent.name === seen.name ? current.name : sent.name,
    people: [...new Set([...current.people.filter((p) => !removed.has(p)), ...sent.people.filter((p) => !had.has(p))])],
  }
}

/** Creates or replaces a group under an id the caller chose, so that sending it twice changes nothing. */
export function putGroup(app: App, workspaceId: string, id: string, input: z.infer<typeof groupInput>, actor: Actor & { id: string }): { created: boolean } {
  return app.db.tx(() => {
    requireRole(app, workspaceId, actor.id, 'admin')
    const have = app.db.get<{ workspace_id: string; name: string }>('SELECT workspace_id, name FROM user_groups WHERE id = :id', { id })
    if (have && have.workspace_id !== workspaceId) throw notFound()
    const { name } = input, key = name.toLowerCase()
    if (app.db.get('SELECT 1 FROM user_groups WHERE workspace_id = :workspaceId AND name_key = :key AND id <> :id', { workspaceId, key, id }))
      throw new HttpError(409, 'group_name_taken')
    if (!have && app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM user_groups WHERE workspace_id = :workspaceId', { workspaceId })!.n >= MAX_GROUPS)
      throw new HttpError(409, 'too_many_groups')

    const people = new Set(input.people)
    for (const userId of people)
      if (!app.db.get('SELECT 1 FROM members WHERE workspace_id = :workspaceId AND user_id = :userId', { workspaceId, userId })) throw new HttpError(409, 'not_member')
    const before = new Set(app.db.all<{ user_id: string }>('SELECT user_id FROM group_members WHERE group_id = :id', { id }).map((m) => m.user_id))
    const added = [...people].filter((p) => !before.has(p)), removed = [...before].filter((p) => !people.has(p))
    if (have && have.name === name && !added.length && !removed.length) return { created: false }

    app.db.run(`INSERT INTO user_groups (id, workspace_id, name, name_key, created_at) VALUES (:id, :workspaceId, :name, :key, :now)
      ON CONFLICT (id) DO UPDATE SET name = :name, name_key = :key`, { id, workspaceId, name, key, now: Date.now() })
    app.db.run('DELETE FROM group_members WHERE group_id = :id', { id })
    for (const userId of people) app.db.run('INSERT INTO group_members (group_id, workspace_id, user_id) VALUES (:id, :workspaceId, :userId)', { id, workspaceId, userId })
    audit(app.db, workspaceId, actor, have ? 'group.changed' : 'group.created', entry({ name, was: have?.name, added, removed }))
    return { created: !have }
  })
}

export function deleteGroup(app: App, workspaceId: string, id: string, actor: Actor & { id: string }): void {
  app.db.tx(() => {
    requireRole(app, workspaceId, actor.id, 'admin')
    // read first: deleting the group takes its memberships with it
    const removed = app.db.all<{ user_id: string }>('SELECT user_id FROM group_members WHERE group_id = :id AND workspace_id = :workspaceId', { id, workspaceId }).map((m) => m.user_id)
    // and its spaces, each of which is said to be gone
    const spaces = app.db.all<{ name: string }>('SELECT name FROM spaces WHERE group_id = :id AND workspace_id = :workspaceId ORDER BY name_key', { id, workspaceId })
    const gone = app.db.get<{ name: string }>('DELETE FROM user_groups WHERE id = :id AND workspace_id = :workspaceId RETURNING name', { id, workspaceId })
    if (!gone) throw notFound()
    audit(app.db, workspaceId, actor, 'group.deleted', entry({ name: gone.name, removed }))
    for (const space of spaces) audit(app.db, workspaceId, actor, 'space.deleted', JSON.stringify({ space: space.name, group: gone.name } satisfies SpaceEntry))
  })
}
