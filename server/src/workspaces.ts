import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { hashToken, newId, newToken } from './crypto.ts'
import { forbidden, HttpError, notFound } from './errors.ts'
import { dropGuests } from './guests.ts'
import type { Invite, InviteCreated, Member, Role, WorkspaceRef } from './protocol.ts'

export const ROLES: readonly Role[] = ['owner', 'admin', 'member', 'viewer']
const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 }
export const atLeast = (role: Role, min: Role): boolean => RANK[role] >= RANK[min]
const INVITE_DAYS = 7

export function workspacesOf(app: App, userId: string): WorkspaceRef[] {
  return app.db.all<WorkspaceRef>(`SELECT w.id, w.name, m.role FROM members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = :userId ORDER BY w.name COLLATE NOCASE`, { userId })
}

/**
 * The person's role in a workspace, checked on every request. A workspace they do not belong to answers
 * exactly like one that does not exist.
 */
export function requireRole(app: App, workspaceId: string, userId: string, min: Role = 'viewer'): Role {
  const row = app.db.get<{ role: Role }>('SELECT role FROM members WHERE workspace_id = :workspaceId AND user_id = :userId', { workspaceId, userId })
  if (!row) throw notFound()
  if (!atLeast(row.role, min)) throw forbidden()
  return row.role
}

export function createWorkspace(app: App, name: string): string {
  const id = newId()
  app.db.run('INSERT INTO workspaces (id, name, created_at) VALUES (:id, :name, :now)', { id, name, now: Date.now() })
  return id
}

export function members(app: App, workspaceId: string): Member[] {
  return app.db.all<Member>(`SELECT u.id, u.email, u.name, m.role, m.created_at AS joinedAt FROM members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = :workspaceId ORDER BY u.name COLLATE NOCASE`, { workspaceId })
}

export function invites(app: App, workspaceId: string): Invite[] {
  return app.db.all<Invite>(`SELECT id, email, role, created_at AS createdAt, expires_at AS expiresAt FROM invites
    WHERE workspace_id = :workspaceId AND expires_at > :now ORDER BY created_at DESC`, { workspaceId, now: Date.now() })
}

/** Makes an invitation. Without `actorRole` it is the operator, from the command line. */
export async function invite(app: App, input: { workspaceId: string; email: string; role: Role; actor: Actor; actorRole?: Role }): Promise<InviteCreated> {
  const { workspaceId, role, actor } = input
  const email = input.email.toLowerCase()
  if (input.actorRole && role === 'owner' && input.actorRole !== 'owner') throw forbidden()
  if (app.db.get('SELECT 1 FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = :workspaceId AND u.email = :email', { workspaceId, email }))
    throw new HttpError(409, 'already_member')
  // an administrator does not replace an invitation an owner (or the operator) made: it would kill the link and could lower the role
  if (input.actorRole === 'admin' && app.db.get(`SELECT 1 FROM invites i LEFT JOIN members m ON m.workspace_id = i.workspace_id AND m.user_id = i.invited_by
    WHERE i.workspace_id = :workspaceId AND i.email = :email AND i.expires_at > :now AND (i.role = 'owner' OR i.invited_by IS NULL OR m.role = 'owner')`,
  { workspaceId, email, now: Date.now() })) throw new HttpError(409, 'invited_by_owner')
  const id = newId(), token = newToken(), now = Date.now()
  app.db.tx(() => {
    app.db.run('DELETE FROM invites WHERE workspace_id = :workspaceId AND (email = :email OR expires_at <= :now)', { workspaceId, email, now })
    app.db.run(`INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, created_at, expires_at)
      VALUES (:id, :workspaceId, :email, :role, :hash, :by, :now, :expires)`,
    { id, workspaceId, email, role, hash: hashToken(token), by: actor.id, now, expires: now + INVITE_DAYS * 86_400_000 })
    audit(app.db, workspaceId, actor, 'member.invited', email)
  })
  const link = `${app.config.publicUrl}/invite?token=${token}`
  // With email set up, the link goes only to the address invited: whoever invites cannot open an account in that name.
  if (!app.mail.enabled) return { id, link }
  const workspace = app.db.get<{ name: string }>('SELECT name FROM workspaces WHERE id = :workspaceId', { workspaceId })!
  try {
    await app.mail.send({
      to: email,
      subject: 'Convite para o Açaí / Açaí invitation',
      text: `Você foi convidado para "${workspace.name}". Abra este endereço para entrar (vale por ${INVITE_DAYS} dias):\n${link}\n\nYou were invited to "${workspace.name}". Open the address above to join (valid for ${INVITE_DAYS} days).\n`,
    })
  } catch {
    app.db.run('DELETE FROM invites WHERE id = :id', { id })
    throw new HttpError(502, 'mail_failed')
  }
  return { id, link: null }
}

export function cancelInvite(app: App, workspaceId: string, inviteId: string, actor: Actor): void {
  const gone = app.db.get<{ email: string }>('DELETE FROM invites WHERE id = :inviteId AND workspace_id = :workspaceId RETURNING email', { inviteId, workspaceId })
  if (!gone) throw notFound()
  audit(app.db, workspaceId, actor, 'invite.cancelled', gone.email)
}

function target(app: App, workspaceId: string, userId: string): { role: Role; email: string } {
  const row = app.db.get<{ role: Role; email: string }>(`SELECT m.role, u.email FROM members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = :workspaceId AND m.user_id = :userId`, { workspaceId, userId })
  if (!row) throw notFound()
  return row
}
function keepAnOwner(app: App, workspaceId: string, leaving: Role): void {
  if (leaving !== 'owner') return
  const { n } = app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM members WHERE workspace_id = :workspaceId AND role = 'owner'", { workspaceId })!
  if (n <= 1) throw new HttpError(409, 'last_owner')
}

/**
 * An invitation is only as good as the standing of whoever made it: otherwise an admin could invite a second
 * address of their own and walk back in after being removed or demoted. `role` is what they are left with.
 */
function withdrawInvites(app: App, workspaceId: string, userId: string, role: Role | null, actor: Actor): void {
  if (role === 'owner') return
  const gone = app.db.all<{ email: string }>(`DELETE FROM invites WHERE workspace_id = :workspaceId AND invited_by = :userId
    ${role === 'admin' ? "AND role = 'owner'" : ''} RETURNING email`, { workspaceId, userId })
  for (const { email } of gone) audit(app.db, workspaceId, actor, 'invite.cancelled', email)
}

export function setRole(app: App, workspaceId: string, userId: string, role: Role, actor: Actor & { id: string }): void {
  app.db.tx(() => {
    const mine = requireRole(app, workspaceId, actor.id, 'admin')
    const theirs = target(app, workspaceId, userId)
    // only an owner makes or unmakes owners
    if ((role === 'owner' || theirs.role === 'owner') && mine !== 'owner') throw forbidden()
    if (role !== 'owner') keepAnOwner(app, workspaceId, theirs.role)
    app.db.run('UPDATE members SET role = :role WHERE workspace_id = :workspaceId AND user_id = :userId', { role, workspaceId, userId })
    audit(app.db, workspaceId, actor, `member.role.${role}`, theirs.email)
    withdrawInvites(app, workspaceId, userId, role, actor)
  })
}

/**
 * Nobody left behind could revoke a departed person's links, so their shares go with them. Shared folders are
 * the team's work: they pass to the longest-standing owner of the workspace.
 */
function dropMemberContent(app: App, workspaceId: string, userId: string, email: string, actor: Actor): void {
  // their own shares' guests, and the addresses they were given to read other people's notes from outside
  dropGuests(app, workspaceId, actor, 'share_id IN (SELECT id FROM shares WHERE owner_id = :userId) OR email = :email', { userId, email })
  app.db.run('DELETE FROM shares WHERE workspace_id = :workspaceId AND owner_id = :userId', { workspaceId, userId })
  app.db.run('DELETE FROM share_people WHERE user_id = :userId AND share_id IN (SELECT id FROM shares WHERE workspace_id = :workspaceId)', { workspaceId, userId })
  app.db.run('DELETE FROM folder_members WHERE user_id = :userId AND folder_id IN (SELECT id FROM folders WHERE workspace_id = :workspaceId)', { workspaceId, userId })
  app.db.run(`UPDATE folders SET owner_id = (SELECT user_id FROM members WHERE workspace_id = :workspaceId AND role = 'owner' ORDER BY created_at, user_id LIMIT 1)
    WHERE workspace_id = :workspaceId AND owner_id = :userId`, { workspaceId, userId })
  app.db.run('DELETE FROM folder_members WHERE (folder_id, user_id) IN (SELECT id, owner_id FROM folders WHERE workspace_id = :workspaceId)', { workspaceId })
  app.db.run(`DELETE FROM mentions WHERE user_id = :userId AND comment_id IN (SELECT c.id FROM comments c
    LEFT JOIN shares s ON s.id = c.share_id LEFT JOIN folders f ON f.id = c.folder_id WHERE COALESCE(s.workspace_id, f.workspace_id) = :workspaceId)`, { workspaceId, userId })
}

/** An admin removes someone, or a person leaves. Their access ends with the next request. */
export function removeMember(app: App, workspaceId: string, userId: string, actor: Actor & { id: string }): void {
  app.db.tx(() => {
    const mine = requireRole(app, workspaceId, actor.id)
    const leaving = userId === actor.id
    if (!leaving && !atLeast(mine, 'admin')) throw forbidden()
    const theirs = target(app, workspaceId, userId)
    if (theirs.role === 'owner' && mine !== 'owner') throw forbidden()
    keepAnOwner(app, workspaceId, theirs.role)
    app.db.run('DELETE FROM members WHERE workspace_id = :workspaceId AND user_id = :userId', { workspaceId, userId })
    dropMemberContent(app, workspaceId, userId, theirs.email, actor)
    audit(app.db, workspaceId, actor, leaving ? 'member.left' : 'member.removed', theirs.email)
    withdrawInvites(app, workspaceId, userId, null, actor)
  })
  app.db.scrub()
}
