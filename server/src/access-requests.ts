import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { newId } from './crypto.ts'
import { forbidden, HttpError, notFound } from './errors.ts'
import { IN_MY_SPACES } from './shares.ts'
import { atLeast, requireRole } from './workspaces.ts'

/** Asking for access to a private note, by someone of its workspace who has the link but is not named on it. */

export interface AccessRequest { id: string; title: string; name: string; email: string; createdAt: number }

/** As many people as a change to a share may name; one more and the owner's app could no longer send the list back. */
const MAX_PEOPLE = 200

const LIVE = '(s.expires_at IS NULL OR s.expires_at > :now)'

/**
 * Records that someone wants to read the note behind a link. Returns nothing on purpose: a link that does not exist,
 * has ended, belongs to another workspace, is already readable or was already asked about must all look the same.
 */
export function requestAccess(app: App, token: string, userId: string, asker: string): void {
  const asked = app.db.tx(() => {
    const share = app.db.get<{ id: string; workspace_id: string; owner: string; ownerId: string }>(`SELECT s.id, s.workspace_id, s.owner_id AS ownerId, u.email AS owner
      FROM shares s JOIN users u ON u.id = s.owner_id
      JOIN members m ON m.workspace_id = s.workspace_id AND m.user_id = :userId
      WHERE s.token = :token AND ${LIVE} AND s.visibility = 'private' AND s.owner_id <> :userId
        AND s.id NOT IN (SELECT share_id FROM share_people WHERE user_id = :userId) AND NOT ${IN_MY_SPACES}
        AND s.id NOT IN (SELECT share_id FROM access_requests WHERE user_id = :userId)`, { token, userId, now: Date.now() })
    if (!share) return null
    app.db.run('INSERT INTO access_requests (id, share_id, workspace_id, user_id, created_at) VALUES (:id, :shareId, :workspaceId, :userId, :now)',
      { id: newId(), shareId: share.id, workspaceId: share.workspace_id, userId, now: Date.now() })
    // not in the log: an entry would appear only for a real note, and an admin who holds a link could tell which it is
    return share
  })
  if (!asked || !app.mail.enabled || app.limiter.count(`ask-mail:${asked.ownerId}`, 10, 3_600_000)) return
  // not waited for, so the answer takes no longer for a link that exists; only the address goes, never a chosen name or a title
  void app.mail.send({
    to: asked.owner,
    subject: 'Pedido de acesso no Açaí / Access request in Açaí',
    text: `${asker} pediu acesso a uma nota que você compartilhou. Responda em:\n${app.config.publicUrl}/shared\n\n${asker} asked for access to a note you shared. Answer at the address above.\n`,
  }).catch(() => app.log('mail failed', { kind: 'access request' }))
}

/**
 * Forgets the requests that a change by the owner has answered: whoever is now named, and, once the note is no longer
 * private, everyone still waiting. A refusal stays through that, so that asking again is not opened by it.
 */
export function dropAnswered(app: App, shareId: string): void {
  app.db.run(`DELETE FROM access_requests WHERE share_id = :shareId AND (user_id IN (SELECT user_id FROM share_people WHERE share_id = :shareId)
    OR (declined = 0 AND (SELECT visibility FROM shares WHERE id = :shareId) <> 'private'))`, { shareId })
}

/** What this person has been asked about, oldest first. */
export function accessRequests(app: App, ownerId: string): AccessRequest[] {
  return app.db.all<AccessRequest>(`SELECT r.id, s.title, u.name, u.email, r.created_at AS createdAt
    FROM access_requests r JOIN shares s ON s.id = r.share_id JOIN users u ON u.id = r.user_id
    WHERE s.owner_id = :ownerId AND r.declined = 0 AND ${LIVE}
      -- someone who has since joined the group of a space the note is in reads it already
      AND NOT EXISTS (SELECT 1 FROM space_notes n JOIN spaces sp ON sp.id = n.space_id JOIN group_members gm ON gm.group_id = sp.group_id
        WHERE n.share_id = s.id AND gm.user_id = r.user_id)
    ORDER BY r.created_at LIMIT 100`, { ownerId, now: Date.now() })
}

/** The owner of the note says yes or no. A no is kept, so the same person cannot ask over and over. */
export function answerRequest(app: App, requestId: string, ownerId: string, allow: boolean, actor: Actor): void {
  app.db.tx(() => {
    const row = app.db.get<{ share_id: string; workspace_id: string; user_id: string }>(`SELECT r.share_id, r.workspace_id, r.user_id
      FROM access_requests r JOIN shares s ON s.id = r.share_id
      WHERE r.id = :requestId AND r.declined = 0 AND s.owner_id = :ownerId AND ${LIVE}`, { requestId, ownerId, now: Date.now() })
    // someone else's request answers like a missing one
    if (!row) throw notFound()
    if (!allow) app.db.run('UPDATE access_requests SET declined = 1 WHERE id = :requestId', { requestId })
    else {
      // letting someone in widens who reads, which a viewer may not do
      if (!atLeast(requireRole(app, row.workspace_id, ownerId), 'member')) throw forbidden()
      const { named } = app.db.get<{ named: number }>('SELECT COUNT(*) AS named FROM share_people WHERE share_id = :shareId', { shareId: row.share_id })!
      if (named >= MAX_PEOPLE) throw new HttpError(409, 'too_many_people')
      app.db.run('INSERT OR IGNORE INTO share_people (share_id, user_id) VALUES (:shareId, :userId)', { shareId: row.share_id, userId: row.user_id })
      app.db.run('DELETE FROM access_requests WHERE id = :requestId', { requestId })
    }
    audit(app.db, row.workspace_id, actor, allow ? 'share.access_granted' : 'share.access_declined', row.share_id)
  })
}
