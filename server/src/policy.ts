import { z } from 'zod'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { dropGuests } from './guests.ts'
import type { Policy } from './protocol.ts'

const days = z.number().int().min(1).max(3650).nullable()
export const policySchema = z.object({ publicLinks: z.boolean(), transcripts: z.boolean(), maxExpiryDays: days, retentionDays: days })

const DEFAULT: Policy = { publicLinks: true, transcripts: true, maxExpiryDays: null, retentionDays: null }
export const DAY = 86_400_000
/** Who the log names for what time alone ends. */
const SERVER: Actor = { id: null, label: 'server', ip: '' }

export function policyOf(app: App, workspaceId: string): Policy {
  const row = app.db.get<{ policy: string }>('SELECT policy FROM workspaces WHERE id = :workspaceId', { workspaceId })
  return { ...DEFAULT, ...(row ? JSON.parse(row.policy) as Partial<Policy> : {}) }
}

export function setPolicy(app: App, workspaceId: string, policy: Policy, actor: Actor): void {
  app.db.tx(() => {
    const before = policyOf(app, workspaceId)
    const changed = (Object.keys(policy) as (keyof Policy)[]).filter((k) => policy[k] !== before[k])
    app.db.run('UPDATE workspaces SET policy = :policy WHERE id = :workspaceId', { workspaceId, policy: JSON.stringify(policy) })
    applyPolicy(app, workspaceId, policy, actor)
    audit(app.db, workspaceId, actor, 'policy.changed', changed.map((k) => `${k}=${before[k] ?? 'none'}>${policy[k] ?? 'none'}`).join(' '))
  })
  app.db.scrub()
}

/** A rule made stricter takes back what was already shared more openly. */
function applyPolicy(app: App, workspaceId: string, policy: Policy, actor: Actor): void {
  if (!policy.publicLinks) app.db.run("UPDATE shares SET visibility = 'private' WHERE workspace_id = :workspaceId AND visibility = 'public'", { workspaceId })
  if (!policy.publicLinks) dropGuests(app, workspaceId, actor, '1', {})
  if (!policy.transcripts) app.db.run('UPDATE shares SET transcript = NULL WHERE workspace_id = :workspaceId', { workspaceId })
  if (policy.maxExpiryDays !== null) {
    const limit = Date.now() + policy.maxExpiryDays * DAY
    app.db.run('UPDATE shares SET expires_at = :limit WHERE workspace_id = :workspaceId AND (expires_at IS NULL OR expires_at > :limit)', { workspaceId, limit })
  }
  if (policy.retentionDays !== null) retire(app, workspaceId, policy.retentionDays, Date.now(), actor)
}

function retire(app: App, workspaceId: string, days: number, now: number, actor: Actor): number {
  const limit = now - days * DAY
  dropGuests(app, workspaceId, actor, 'share_id IN (SELECT id FROM shares WHERE updated_at < :limit)', { limit })
  return app.db.run('DELETE FROM shares WHERE workspace_id = :workspaceId AND updated_at < :limit', { workspaceId, limit })
}

/** Deletes what retention and expiry say should no longer be kept. */
export function sweep(app: App, now = Date.now()): number {
  let removed = 0
  app.db.tx(() => {
    // an expired link stays a while, so its owner can extend it instead of sharing again
    for (const { id } of app.db.all<{ id: string }>('SELECT id FROM workspaces'))
      dropGuests(app, id, SERVER, 'share_id IN (SELECT id FROM shares WHERE expires_at < :limit)', { limit: now - 30 * DAY })
    removed += app.db.run('DELETE FROM shares WHERE expires_at < :limit', { limit: now - 30 * DAY })
    for (const { id } of app.db.all<{ id: string }>('SELECT id FROM workspaces')) {
      const keep = policyOf(app, id).retentionDays
      if (keep !== null) removed += retire(app, id, keep, now, SERVER)
    }
    app.db.run('DELETE FROM ended_shares WHERE at < :limit', { limit: now - 30 * DAY })
    app.db.run('DELETE FROM question_people WHERE day < :day', { day: new Date(now).toISOString().slice(0, 10) })
    app.db.run('DELETE FROM sessions WHERE expires_at <= :now', { now })
    app.db.run('DELETE FROM invites WHERE expires_at <= :now', { now })
    app.db.run('DELETE FROM magic_links WHERE expires_at <= :now', { now })
    app.db.run('DELETE FROM stop_links WHERE expires_at <= :now', { now })
  })
  app.db.scrub()
  return removed
}
