/** Note templates and chat recipes that someone offers to colleagues. Each of them takes a copy of their own: nothing here reaches what they have. */
import { z } from 'zod'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { forbidden, HttpError, notFound } from './errors.ts'
import type { Offer, OfferAudience, OfferedText, OfferKind } from './protocol.ts'
import { assertRoom, OFFER_BYTES } from './quota.ts'
import { end } from './shares.ts'
import { atLeast, requireRole } from './workspaces.ts'

/** As many as one person may offer in a workspace. */
export const MAX_OFFERS = 200

const template = z.strictObject({
  context: z.string().max(4000), sections: z.array(z.strictObject({ title: z.string().min(1).max(120), instructions: z.string().max(2000) })).max(20),
  style: z.strictObject({ length: z.enum(['short', 'full']).optional(), shape: z.literal('text').optional(), tone: z.enum(['formal', 'plain']).optional(), language: z.string().max(20).optional() }),
})
const recipe = z.strictObject({ description: z.string().max(200), prompt: z.string().min(1).max(8000), scope: z.enum(['any', 'note', 'folder', 'library']) })
const name = (max: number) => z.string().trim().min(1).max(max)
/** What a person can see of a name: without the characters that take no room. */
const seen = (s: string): string => s.replace(/[\p{C}\p{Z}\p{DI}\u2800]/gu, '')
const common = {
  itemId: z.string().min(1).max(128),
  audience: z.enum(['workspace', 'groups']), groups: z.array(z.string().max(64)).max(200).default([]),
  /** the revision the sender last saw; 0 for a new offer */
  base: z.number().int().min(0), mark: z.string().max(100).default(''),
}
export const offerId = z.uuid()
export const offerInput = z.discriminatedUnion('kind', [z.object({ ...common, kind: z.literal('template'), name: name(80).refine((s) => seen(s) !== ''), text: template }), z.object({ ...common, kind: z.literal('recipe'), // a recipe is called by its name in the chat, which takes a letter or a number
  name: name(60).refine((s) => /[\p{L}\p{N}]/u.test(seen(s))), text: recipe })])
  .refine((o) => o.audience === 'workspace' || o.groups.length > 0)

interface Row {
  id: string; workspace_id: string; owner_id: string; owner: string; kind: OfferKind; item_id: string; name: string; audience: OfferAudience; mark: string
  version: number; revision: number; created_at: number; updated_at: number; role: 'owner' | 'admin' | 'member' | 'viewer'
}
// who may read: whoever made it, everyone in the workspace, or the people of the groups chosen; always members, asked again on every request
const FROM = `FROM offers o JOIN users u ON u.id = o.owner_id JOIN members m ON m.workspace_id = o.workspace_id AND m.user_id = :userId
  WHERE (o.owner_id = :userId OR o.audience = 'workspace' OR o.id IN (SELECT g.offer_id FROM offer_groups g JOIN group_members p ON p.group_id = g.group_id AND p.user_id = :userId))`
const LISTED = 'o.id, o.workspace_id, o.owner_id, u.name AS owner, o.kind, o.item_id, o.name, o.audience, o.mark, o.version, o.revision, o.created_at, o.updated_at, m.role'

const groupsOf = (app: App, id: string): string[] => app.db.all<{ group_id: string }>('SELECT group_id FROM offer_groups WHERE offer_id = :id ORDER BY group_id', { id }).map((g) => g.group_id)
function toOffer(app: App, r: Row, userId: string): Offer {
  const mine = r.owner_id === userId
  return {
    id: r.id, workspaceId: r.workspace_id, kind: r.kind, name: r.name, owner: r.owner, audience: r.audience, version: r.version, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at,
    mine, removable: mine || atLeast(r.role, 'admin'),
    // which groups were chosen, and which of their own texts this is, is for whoever offers it
    ...(mine ? { itemId: r.item_id, groups: groupsOf(app, r.id), mark: r.mark } : {}),
  }
}

/** What this person offers and what others offer to them, in all their workspaces, without the texts. */
export function offers(app: App, userId: string): Offer[] {
  return app.db.all<Row>(`SELECT ${LISTED} ${FROM} ORDER BY o.name COLLATE NOCASE, o.id LIMIT 5000`, { userId }).map((r) => toOffer(app, r, userId))
}

/** One offer whole. Anything they may not read does not exist. */
export function readOffer(app: App, id: string, userId: string): OfferedText {
  const row = app.db.get<Row & { body: string; email: string }>(`SELECT ${LISTED}, o.body, u.email ${FROM} AND o.id = :id`, { id, userId })
  if (!row) throw notFound()
  return { ...toOffer(app, row, userId), ownerEmail: row.email, text: JSON.parse(row.body) as OfferedText['text'] } as OfferedText
}

/** Makes an offer, or puts a new version in its place, under an id the caller chose: sent twice it counts once, and sent late it is refused. */
export function saveOffer(app: App, workspaceId: string, id: string, input: z.output<typeof offerInput>, actor: Actor & { id: string }): Offer {
  app.db.tx(() => {
    requireRole(app, workspaceId, actor.id, 'member')
    const userId = actor.id, { kind, itemId, name, audience } = input, body = JSON.stringify(input.text)
    if (app.db.get('SELECT 1 FROM ended_shares WHERE owner_id = :userId AND id = :id', { userId, id })) throw new HttpError(410, 'offer_ended')
    const old = app.db.get<{ workspace_id: string; owner_id: string; kind: string; item_id: string; name: string; audience: string; revision: number; body: string }>('SELECT * FROM offers WHERE id = :id', { id })
    // an id belongs to one text of one person in one workspace; someone else's answers like a missing one
    if (old && (old.owner_id !== userId || old.workspace_id !== workspaceId || old.kind !== kind || old.item_id !== itemId)) throw notFound()
    if (!old && app.db.get('SELECT 1 FROM offers WHERE owner_id = :userId AND workspace_id = :workspaceId AND kind = :kind AND item_id = :itemId', { userId, workspaceId, kind, itemId })) throw new HttpError(409, 'offer_changed')
    const groups = audience === 'groups' ? [...new Set(input.groups)].sort() : []
    const words = !!old && old.name === name && old.body === body
    if (words && old.audience === audience && JSON.stringify(groupsOf(app, id)) === JSON.stringify(groups)) return
    if (input.base !== (old?.revision ?? 0)) throw new HttpError(409, 'offer_changed')
    for (const groupId of groups) if (!app.db.get('SELECT 1 FROM user_groups WHERE id = :groupId AND workspace_id = :workspaceId', { groupId, workspaceId })) throw new HttpError(409, 'offer_group_gone')
    if (!old && app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM offers WHERE owner_id = :userId AND workspace_id = :workspaceId', { userId, workspaceId })!.n >= MAX_OFFERS) throw new HttpError(409, 'too_many_offers')
    fits(app, userId, id, body)

    app.db.run(`INSERT INTO offers (id, workspace_id, owner_id, kind, item_id, name, audience, mark, version, revision, created_at, updated_at, body)
      VALUES (:id, :workspaceId, :userId, :kind, :itemId, :name, :audience, :mark, 1, 1, :now, :now, :body)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, audience = excluded.audience, mark = excluded.mark, body = excluded.body, version = version + :more, revision = revision + 1, updated_at = CASE WHEN :more THEN excluded.updated_at ELSE updated_at END`,
    { id, workspaceId, userId, kind, itemId, name, audience, mark: input.mark, body, now: Date.now(), more: Number(!words) })
    app.db.run('DELETE FROM offer_groups WHERE offer_id = :id', { id })
    for (const groupId of groups) app.db.run('INSERT INTO offer_groups (offer_id, workspace_id, group_id) VALUES (:id, :workspaceId, :groupId)', { id, workspaceId, groupId })
    audit(app.db, workspaceId, actor, `offer.${old ? 'updated' : 'created'}.${audience}`, id)
  })
  app.db.scrub()
  const { text: _, ownerEmail: __, ...offer } = readOffer(app, id, actor.id)
  return offer
}

/** The same limit as for shared notes and folders, and counted together with them. */
function fits(app: App, userId: string, id: string, body: string): void {
  assertRoom(app, userId, Buffer.byteLength(body), app.db.get<{ n: number }>(`SELECT ${OFFER_BYTES} AS n FROM offers WHERE id = :id`, { id })?.n)
}

/**
 * Stops offering it and deletes the text here; the copies colleagues took are theirs and stay. For whoever made it, also as a
 * viewer, and for administrators. An id that is not there is remembered, as the request that makes it may be late.
 */
export function deleteOffer(app: App, id: string, actor: Actor & { id: string }): void {
  const gone = app.db.tx(() => {
    const row = app.db.get<{ workspace_id: string; owner_id: string; role: Row['role'] | null }>(`SELECT o.workspace_id, o.owner_id, m.role FROM offers o
      LEFT JOIN members m ON m.workspace_id = o.workspace_id AND m.user_id = :userId WHERE o.id = :id`, { id, userId: actor.id })
    if (!row?.role || (row.owner_id !== actor.id && !atLeast(row.role, 'admin'))) {
      // a colleague can see it, and is told that it is not theirs to remove
      if (row && app.db.get(`SELECT 1 ${FROM} AND o.id = :id`, { id, userId: actor.id })) throw forbidden()
      end(app, actor.id, id)
      return false
    }
    app.db.run('DELETE FROM offers WHERE id = :id', { id })
    end(app, row.owner_id, id)
    audit(app.db, row.workspace_id, actor, 'offer.deleted', id)
    return true
  })
  app.db.scrub()
  if (!gone) throw new HttpError(404, 'offer_ended')
}

/** What an administrator learns about an offer they may not read: whose it is, what it is and who sees it. Not its name. */
export interface OfferSeen { id: string; owner: string; kind: OfferKind; audience: OfferAudience; updated_at: number }
export const offersIn = (app: App, workspaceId: string, from: number, limit: number): OfferSeen[] =>
  app.db.all<OfferSeen>(`SELECT o.id, u.name AS owner, o.kind, o.audience, o.updated_at FROM offers o JOIN users u ON u.id = o.owner_id
    WHERE o.workspace_id = :workspaceId ORDER BY o.updated_at DESC, o.id LIMIT :limit OFFSET :from`, { workspaceId, limit, from })
