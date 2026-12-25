import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { hashToken, newId, newToken } from './crypto.ts'
import { HttpError, notFound } from './errors.ts'
import { policyOf } from './policy.ts'
import type { SharedNote } from './protocol.ts'
import { readShare, shareUrl } from './shares.ts'
import { requireRole } from './workspaces.ts'

/** People from outside the workspace, invited by email to read one note through an address of their own. */
export const MAX_GUESTS = 50

export interface Guest { id: string; email: string; createdAt: number; /** the share expired and was renewed: no access until the owner gives it back */ paused: boolean }
export interface Invited {
  /** the person is in the workspace: they were named on the note and read it with their account */
  member: boolean
  /** the address for the owner to send: only when no message went */
  link: string | null
}

interface Owned { workspace_id: string; token: string; expires_at: number | null }

function own(app: App, shareId: string, userId: string): Owned {
  const row = app.db.get<Owned & { owner_id: string }>('SELECT workspace_id, owner_id, token, expires_at FROM shares WHERE id = :shareId', { shareId })
  if (!row || row.owner_id !== userId) throw notFound()
  return row
}

export function guestsOf(app: App, shareId: string, userId: string): Guest[] {
  own(app, shareId, userId)
  return app.db.all<Omit<Guest, 'paused'> & { paused: number }>('SELECT id, email, created_at AS createdAt, paused FROM share_guests WHERE share_id = :shareId ORDER BY email', { shareId })
    .map((g) => ({ ...g, paused: !!g.paused }))
}

// the note's title is left out: whoever invites chooses it, and this is mail to an address they also choose
const mail = (from: string, link: string, personal: boolean) => ({
  subject: 'Uma nota foi compartilhada com você / A note was shared with you',
  text: `${from} compartilhou uma nota com você no Açaí:\n${link}\n${personal ? 'O endereço é só seu: quem o tiver consegue ler a nota.\n' : ''}\n${from} shared a note with you in Açaí. Open the address above to read it.${personal ? ' The address is yours alone: whoever has it can read the note.' : ''}\n`,
})

export async function inviteGuest(app: App, shareId: string, userId: string, email: string, actor: Actor): Promise<Invited> {
  const share = own(app, shareId, userId)
  // a viewer cannot share
  requireRole(app, share.workspace_id, userId, 'member')
  if (share.expires_at !== null && share.expires_at <= Date.now()) throw new HttpError(400, 'link_expired')
  app.limiter.take(`guest:${userId}`, 20, 3_600_000)
  const member = app.db.get<{ id: string }>('SELECT u.id FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = :workspaceId AND u.email = :email',
    { workspaceId: share.workspace_id, email })
  if (member) return nameMember(app, shareId, share, userId, member.id, email, actor)
  // letting someone outside read is what the rule about open links is there to stop
  if (!policyOf(app, share.workspace_id).publicLinks) throw new HttpError(403, 'guests_off')
  if (app.mail.enabled) takeMail(app, email)
  const id = newId(), secret = newToken()
  // put back if the message with the new address cannot go: the one sent before keeps working
  const old = app.db.get<Record<'id' | 'share_id' | 'email' | 'token_hash', string> & { created_at: number; paused: number }>('SELECT * FROM share_guests WHERE share_id = :shareId AND email = :email', { shareId, email })
  app.db.tx(() => {
    const { others } = app.db.get<{ others: number }>('SELECT COUNT(*) AS others FROM share_guests WHERE share_id = :shareId AND email <> :email', { shareId, email })!
    if (others >= MAX_GUESTS) throw new HttpError(400, 'too_many_people')
    // inviting again replaces the address sent before
    app.db.run('DELETE FROM share_guests WHERE share_id = :shareId AND email = :email', { shareId, email })
    app.db.run('INSERT INTO share_guests (id, share_id, email, token_hash, created_at) VALUES (:id, :shareId, :email, :hash, :now)',
      { id, shareId, email, hash: hashToken(secret), now: Date.now() })
    audit(app.db, share.workspace_id, actor, 'share.guest_invited', email)
  })
  const link = `${app.config.publicUrl}/g/${secret}`
  if (!app.mail.enabled) return { member: false, link }
  try {
    await app.mail.send({ to: email, ...mail(actor.label, link, true) })
  } catch {
    app.db.tx(() => {
      // gone meanwhile, with the share or by a rule: then nothing comes back
      if (app.db.get('DELETE FROM share_guests WHERE id = :id RETURNING id', { id }) && old)
        app.db.run('INSERT INTO share_guests (id, share_id, email, token_hash, created_at, paused) VALUES (:id, :share_id, :email, :token_hash, :created_at, :paused)', old)
    })
    throw new HttpError(502, 'mail_failed')
  }
  return { member: false, link: null }
}

/** One address is not filled with invitations, whoever sends them. */
const takeMail = (app: App, email: string): void => app.limiter.take(`guestmail:${email}`, 3, 3_600_000)

/** Someone of the workspace needs no address of their own: they are named on the note. */
async function nameMember(app: App, shareId: string, share: Owned, userId: string, memberId: string, email: string, actor: Actor): Promise<Invited> {
  if (memberId === userId) throw new HttpError(400, 'invalid_input')
  if (app.mail.enabled) takeMail(app, email)
  app.db.tx(() => {
    const { named } = app.db.get<{ named: number }>('SELECT COUNT(*) AS named FROM share_people WHERE share_id = :shareId AND user_id <> :memberId', { shareId, memberId })!
    if (named >= 200) throw new HttpError(400, 'too_many_people')
    // they read with their account now: an address from before must not outlast their place in the workspace
    app.db.run('DELETE FROM share_guests WHERE share_id = :shareId AND email = :email', { shareId, email })
    app.db.run('INSERT OR IGNORE INTO share_people (share_id, user_id) VALUES (:shareId, :memberId)', { shareId, memberId })
    // they read with their account now: an address from before must not outlast their place in the workspace
    dropGuests(app, share.workspace_id, actor, 'share_id = :shareId AND email = :email', { shareId, email })
    app.db.run('DELETE FROM access_requests WHERE share_id = :shareId AND user_id = :memberId', { shareId, memberId })
    audit(app.db, share.workspace_id, actor, 'share.guest_invited', email)
  })
  const link = shareUrl(app, share.token)
  // they are named either way: a message that could not be sent takes nothing back
  const sent = app.mail.enabled && await app.mail.send({ to: email, ...mail(actor.label, link, false) }).then(() => true, () => { app.log('invitation mail failed'); return false })
  return { member: true, link: sent ? null : link }
}

export function removeGuest(app: App, shareId: string, guestId: string, userId: string, actor: Actor): void {
  const share = own(app, shareId, userId)
  const gone = app.db.get<{ email: string }>('DELETE FROM share_guests WHERE id = :guestId AND share_id = :shareId RETURNING email', { guestId, shareId })
  if (!gone) throw notFound()
  audit(app.db, share.workspace_id, actor, 'share.guest_removed', gone.email)
  app.db.scrub()
}

/** Gives back the access of someone whose invitation waited since the share expired. Their address is the same. */
export function resumeGuest(app: App, shareId: string, guestId: string, userId: string, actor: Actor): void {
  const share = own(app, shareId, userId)
  requireRole(app, share.workspace_id, userId, 'member')
  if (share.expires_at !== null && share.expires_at <= Date.now()) throw new HttpError(400, 'link_expired')
  if (!policyOf(app, share.workspace_id).publicLinks) throw new HttpError(403, 'guests_off')
  const back = app.db.get<{ email: string }>('UPDATE share_guests SET paused = 0 WHERE id = :guestId AND share_id = :shareId RETURNING email', { guestId, shareId })
  if (!back) throw notFound()
  audit(app.db, share.workspace_id, actor, 'share.guest_resumed', back.email)
}

/** A note made private ends what was given to people outside. */
export const endGuests = (app: App, workspaceId: string, shareId: string, actor: Actor): void =>
  dropGuests(app, workspaceId, actor, 'share_id = :shareId', { shareId })

/** Ends the invitations of this workspace's shares that match, with a line for each person in the log. */
export function dropGuests(app: App, workspaceId: string, actor: Actor, where: string, params: Record<string, string | number>): void {
  const gone = app.db.all<{ email: string }>(`DELETE FROM share_guests WHERE share_id IN (SELECT id FROM shares WHERE workspace_id = :workspaceId) AND (${where}) RETURNING email`, { ...params, workspaceId })
  for (const { email } of gone) audit(app.db, workspaceId, actor, 'share.guest_removed', email)
}
/** A share renewed after it expired does not open again by itself to people outside. */
export function pauseGuests(app: App, workspaceId: string, shareId: string, actor: Actor): void {
  for (const { email } of app.db.all<{ email: string }>('UPDATE share_guests SET paused = 1 WHERE share_id = :shareId AND paused = 0 RETURNING email', { shareId }))
    audit(app.db, workspaceId, actor, 'share.guest_paused', email)
}

/** The note behind a guest's address. A removed guest, an ended link and a wrong address are the same: nothing there. */
export function readGuest(app: App, secret: string): SharedNote {
  const row = app.db.get<{ share_id: string; owner_id: string }>(`SELECT g.share_id, s.owner_id FROM share_guests g JOIN shares s ON s.id = g.share_id
    WHERE g.token_hash = :hash AND g.paused = 0`, { hash: hashToken(secret) })
  if (!row) throw notFound()
  // as the owner reads it: the same rules on expiry and membership apply
  return readShare(app, row.share_id, row.owner_id)
}
