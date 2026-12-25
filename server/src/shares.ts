import { z } from 'zod'
import { dropAnswered } from './access-requests.ts'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { newId, newToken } from './crypto.ts'
import { forbidden, HttpError, notFound } from './errors.ts'
import { endGuests, pauseGuests } from './guests.ts'
import { DAY, policyOf } from './policy.ts'
import type { Doc, Share, SharedItem, SharedNote, TranscriptLine, Visibility } from './protocol.ts'
import { assertRoom, SHARE_BYTES } from './quota.ts'
import { docSchema } from './richdoc.ts'
import { atLeast, requireRole } from './workspaces.ts'

const timeZone = z.string().max(64).refine((zone) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false } })
const fields = {
  title: z.string().max(500),
  doc: docSchema,
  transcript: z.array(z.object({ speaker: z.string().max(120).nullable(), startMs: z.number().int().min(0), text: z.string().max(10_000) })).max(20_000).nullable(),
  meetingAt: z.number().int().min(0).max(8e15).nullable(),
  timeZone: timeZone.nullable(),
  visibility: z.enum(['private', 'workspace', 'public']),
  expiresAt: z.number().int().min(0).max(8e15).nullable(),
  people: z.array(z.string().trim().toLowerCase().max(254)).max(200),
}
const stamp = { revision: z.number().int().min(1).optional(), base: z.number().int().min(0).default(0), hash: z.string().max(100).default('') }
type Stamp = { revision?: number | undefined; base: number; hash: string }
export const shareId = z.uuid()
export const newShare = z.object({
  noteId: z.string().min(1).max(128), title: fields.title, doc: fields.doc, visibility: fields.visibility,
  // left out means none: a transcript is only ever shared on purpose
  transcript: fields.transcript.default(null), meetingAt: fields.meetingAt.default(null), timeZone: fields.timeZone.default(null),
  // left out keeps what the share already had; a new one does not expire unless a rule says so
  expiresAt: fields.expiresAt.optional(), people: fields.people.default([]), ...stamp,
})
export const shareChange = z.object(fields).partial().extend(stamp)

interface Row {
  id: string; token: string; workspace_id: string; owner_id: string; note_id: string; title: string; doc: string; transcript: string | null
  meeting_at: number | null; time_zone: string | null; visibility: Visibility; expires_at: number | null; created_at: number; updated_at: number
  revision: number; hash: string
}

export const shareUrl = (app: App, token: string): string => `${app.config.publicUrl}/s/${token}`

/** What a list shows. Note bodies and transcripts are never read just to be thrown away. */
interface Listed {
  id: string; token: string; workspace_id: string; note_id: string; title: string; visibility: Visibility
  has_transcript: number; expires_at: number | null; created_at: number; updated_at: number; revision: number; hash: string
}
const LISTED = 'id, token, workspace_id, note_id, title, visibility, octet_length(transcript) IS NOT NULL AS has_transcript, expires_at, created_at, updated_at, revision, hash'

const peopleOf = (app: App, shareId: string): string[] =>
  app.db.all<{ email: string }>('SELECT u.email FROM share_people p JOIN users u ON u.id = p.user_id WHERE p.share_id = :shareId ORDER BY u.email', { shareId }).map((r) => r.email)

function toShare(app: App, r: Listed): Share {
  return {
    id: r.id, workspaceId: r.workspace_id, noteId: r.note_id, title: r.title, visibility: r.visibility, url: shareUrl(app, r.token),
    hasTranscript: !!r.has_transcript, expiresAt: r.expires_at, createdAt: r.created_at, updatedAt: r.updated_at, people: peopleOf(app, r.id),
    revision: r.revision, hash: r.hash,
  }
}

const listed = (app: App, shareId: string): Share => toShare(app, app.db.get<Listed>(`SELECT ${LISTED} FROM shares WHERE id = :shareId`, { shareId })!)

/** Holds the share against its owner's storage limit. */
function fits(app: App, userId: string, shareId: string, doc: string, transcript: string | null): void {
  const was = app.db.get<{ n: number }>(`SELECT ${SHARE_BYTES} AS n FROM shares WHERE id = :shareId`, { shareId })?.n ?? 0
  assertRoom(app, userId, Buffer.byteLength(doc) + Buffer.byteLength(transcript ?? ''), was)
}

/** Only members of the workspace can be named on a private share. */
function setPeople(app: App, shareId: string, workspaceId: string, emails: string[]): void {
  app.db.run('DELETE FROM share_people WHERE share_id = :shareId', { shareId })
  for (const email of new Set(emails)) {
    const member = app.db.get<{ id: string }>('SELECT u.id FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = :workspaceId AND u.email = :email', { workspaceId, email })
    if (!member) throw new HttpError(400, 'not_a_member')
    app.db.run('INSERT INTO share_people (share_id, user_id) VALUES (:shareId, :userId)', { shareId, userId: member.id })
  }
}

/** Applies the workspace's rules to what is about to be stored. */
function allowed(app: App, workspaceId: string, input: { visibility: Visibility; transcript: TranscriptLine[] | null; expiresAt: number | null }, previousExpiry?: number | null) {
  const policy = policyOf(app, workspaceId)
  if (input.visibility === 'public' && !policy.publicLinks) throw new HttpError(403, 'public_links_off')
  if (input.transcript && !policy.transcripts) throw new HttpError(403, 'transcripts_off')
  let expiresAt = input.expiresAt
  // counted from now for a new date; an unchanged one keeps the limit it already had
  if (policy.maxExpiryDays !== null && expiresAt !== previousExpiry) expiresAt = Math.min(expiresAt ?? Number.MAX_SAFE_INTEGER, Date.now() + policy.maxExpiryDays * DAY)
  return { expiresAt }
}

/** The revision a change makes, or 'repeat' when it was already made. One that arrives late is refused. */
function follow(row: Pick<Row, 'revision' | 'hash'> | undefined, change: Stamp): { revision: number; hash: string } | 'repeat' {
  // a sender that keeps no count: whoever does will notice that the share moved on
  if (change.revision === undefined) return { revision: (row?.revision ?? 0) + 1, hash: '' }
  if (row && change.revision === row.revision && change.hash && change.hash === row.hash) return 'repeat'
  if (change.base !== (row?.revision ?? 0) || change.revision <= change.base) throw new HttpError(409, 'share_changed')
  return { revision: change.revision, hash: change.hash }
}

/** A given id belongs to one note of one person, for good: revoked, it is never used again. */
function assertFree(app: App, id: string, userId: string, workspaceId: string, noteId: string, old: Row | undefined): void {
  if (app.db.get('SELECT 1 FROM ended_shares WHERE owner_id = :userId AND id = :id', { userId, id })) throw new HttpError(410, 'share_ended')
  if (old && old.id !== id) throw new HttpError(409, 'share_exists')
  if (!old && app.db.get('SELECT 1 FROM shares WHERE id = :id', { id })) throw new HttpError(409, 'share_id_taken')
}

/** What a change to a share means for the people outside who were invited to read it. */
function guestsAfter(app: App, was: Row, now: { visibility: Visibility; expiresAt: number | null }, actor: Actor): void {
  if (was.visibility !== 'private' && now.visibility === 'private') endGuests(app, was.workspace_id, was.id, actor)
  else if (was.expires_at !== null && was.expires_at <= Date.now() && (now.expiresAt === null || now.expiresAt > Date.now())) pauseGuests(app, was.workspace_id, was.id, actor)
}

/** Shares a note, under the id given if there is one. Sharing the same note again updates that share and keeps its link. */
export function saveShare(app: App, workspaceId: string, userId: string, input: z.output<typeof newShare>, actor: Actor, given?: string): Share {
  requireRole(app, workspaceId, userId, 'member')
  const saved = app.db.tx(() => {
    const old = app.db.get<Row>('SELECT * FROM shares WHERE owner_id = :userId AND workspace_id = :workspaceId AND note_id = :noteId', { userId, workspaceId, noteId: input.noteId })
    if (given) assertFree(app, given, userId, workspaceId, input.noteId, old)
    const next = follow(old, input)
    if (next === 'repeat') return listed(app, old!.id)
    const asked = input.expiresAt === undefined ? old?.expires_at ?? null : input.expiresAt
    const { expiresAt } = allowed(app, workspaceId, { ...input, expiresAt: asked }, old?.expires_at)
    // sharing again must give a link that opens: an ended one needs a new date
    if (expiresAt !== null && expiresAt <= Date.now()) throw new HttpError(409, 'share_expired')
    const id = old?.id ?? given ?? newId(), now = Date.now()
    const doc = JSON.stringify(input.doc), transcript = input.transcript ? JSON.stringify(input.transcript) : null
    fits(app, userId, id, doc, transcript)
    app.db.run(`INSERT INTO shares (id, token, workspace_id, owner_id, note_id, title, doc, transcript, meeting_at, time_zone, visibility, expires_at, created_at, updated_at, revision, hash)
      VALUES (:id, :token, :workspaceId, :userId, :noteId, :title, :doc, :transcript, :meetingAt, :timeZone, :visibility, :expiresAt, :now, :now, :revision, :hash)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, doc = excluded.doc, transcript = excluded.transcript, meeting_at = excluded.meeting_at,
        time_zone = excluded.time_zone, visibility = excluded.visibility, expires_at = excluded.expires_at, updated_at = excluded.updated_at,
        revision = excluded.revision, hash = excluded.hash`,
    {
      id, token: old?.token ?? newToken(), workspaceId, userId, noteId: input.noteId, title: input.title, doc, transcript, meetingAt: input.meetingAt, timeZone: input.timeZone, visibility: input.visibility, expiresAt, now, ...next,
    })
    setPeople(app, id, workspaceId, input.people)
    if (old) guestsAfter(app, old, { visibility: input.visibility, expiresAt }, actor)
    dropAnswered(app, id)
    audit(app.db, workspaceId, actor, old ? `share.updated.${input.visibility}` : `share.created.${input.visibility}`, id)
    return listed(app, id)
  })
  app.db.scrub()
  return saved
}

function own(app: App, shareId: string, userId: string): Row {
  const row = app.db.get<Row>('SELECT * FROM shares WHERE id = :shareId', { shareId })
  // someone else's share answers like a missing one
  if (!row || row.owner_id !== userId) throw notFound()
  return row
}

/** Whether a change can only reduce who sees what. */
const narrows = (change: z.output<typeof shareChange>): boolean => Object.entries(change).every(([key, value]) =>
  value === undefined || key in stamp || (key === 'visibility' && value === 'private') || (key === 'transcript' && value === null) || (key === 'people' && (value as string[]).length === 0))

export function updateShare(app: App, shareId: string, userId: string, change: z.output<typeof shareChange>, actor: Actor): Share {
  const updated = app.db.tx(() => {
    const row = own(app, shareId, userId)
    // a viewer cannot share, but can still take back what they shared before being demoted
    if (!atLeast(requireRole(app, row.workspace_id, userId), 'member') && !narrows(change)) throw forbidden()
    const mark = follow(row, change)
    if (mark === 'repeat') return listed(app, shareId)
    const next = {
      title: change.title ?? row.title,
      doc: change.doc ? JSON.stringify(change.doc) : row.doc,
      transcript: change.transcript === undefined ? (row.transcript ? JSON.parse(row.transcript) as TranscriptLine[] : null) : change.transcript,
      meetingAt: change.meetingAt === undefined ? row.meeting_at : change.meetingAt,
      timeZone: change.timeZone === undefined ? row.time_zone : change.timeZone,
      visibility: change.visibility ?? row.visibility,
      expiresAt: change.expiresAt === undefined ? row.expires_at : change.expiresAt,
    }
    const { expiresAt } = allowed(app, row.workspace_id, next, row.expires_at)
    const transcript = next.transcript ? JSON.stringify(next.transcript) : null
    fits(app, userId, shareId, next.doc, transcript)
    app.db.run(`UPDATE shares SET title = :title, doc = :doc, transcript = :transcript, meeting_at = :meetingAt, time_zone = :timeZone,
      visibility = :visibility, expires_at = :expiresAt, updated_at = :now, revision = :revision, hash = :hash WHERE id = :id`,
    { ...next, ...mark, transcript, expiresAt, now: Date.now(), id: shareId })
    if (change.people) setPeople(app, shareId, row.workspace_id, change.people)
    guestsAfter(app, row, { visibility: next.visibility, expiresAt }, actor)
    dropAnswered(app, shareId)
    if (next.visibility !== row.visibility) audit(app.db, row.workspace_id, actor, `share.updated.${next.visibility}`, shareId)
    return listed(app, shareId)
  })
  app.db.scrub()
  return updated
}

/** Remembers an id as revoked, so that a request still on its way cannot make it. Only the newest are kept: the list has an end. */
const MOST_ENDED = 5000
export function end(app: App, ownerId: string, id: string): void {
  if (!shareId.safeParse(id).success) return
  app.db.run('INSERT INTO ended_shares (owner_id, id, at) VALUES (:ownerId, :id, :now) ON CONFLICT DO UPDATE SET at = excluded.at', { ownerId, id, now: Date.now() })
  app.db.run('DELETE FROM ended_shares WHERE owner_id = :ownerId AND at < (SELECT at FROM ended_shares WHERE owner_id = :ownerId ORDER BY at DESC LIMIT 1 OFFSET :most)', { ownerId, most: MOST_ENDED })
}

/**
 * Revokes the link and deletes the copy. The owner may, and so may an admin of the workspace. An id that is not
 * there is remembered all the same, as the request that makes it may be late; the answer says that it was. Someone
 * else's share gets the same answer.
 */
export function deleteShare(app: App, shareId: string, userId: string, actor: Actor): void {
  const row = app.db.get<{ workspace_id: string; owner_id: string }>('SELECT workspace_id, owner_id FROM shares WHERE id = :shareId', { shareId })
  const role = row && app.db.get<{ role: 'owner' | 'admin' | 'member' | 'viewer' }>('SELECT role FROM members WHERE workspace_id = :workspaceId AND user_id = :userId', { workspaceId: row.workspace_id, userId })
  if (!row || (row.owner_id !== userId && !(role && atLeast(role.role, 'admin')))) {
    end(app, userId, shareId)
    throw new HttpError(404, 'share_ended')
  }
  app.db.tx(() => {
    endGuests(app, row.workspace_id, shareId, actor)
    app.db.run('DELETE FROM shares WHERE id = :shareId', { shareId })
    end(app, row.owner_id, shareId)
    audit(app.db, row.workspace_id, actor, 'share.deleted', shareId)
  })
  app.db.scrub()
}

/** Every share of this person, a thousand at a time: `after` is the last id of the page before. */
export function myShares(app: App, userId: string, after = ''): Share[] {
  return app.db.all<Listed>(`SELECT ${LISTED} FROM shares WHERE owner_id = :userId AND id > :after ORDER BY id LIMIT 1000`, { userId, after }).map((r) => toShare(app, r))
}

// who has a right to read: the owner, the workspace, or the people named; always members.
// A public link is not one of these: what opens it is the link itself (its token), never knowing the share's id.
export const IN_MY_SPACES = `s.id IN (SELECT n.share_id FROM space_notes n JOIN spaces sp ON sp.id = n.space_id
  JOIN group_members gm ON gm.group_id = sp.group_id WHERE gm.user_id = :userId)`
const READABLE = `s.workspace_id IN (SELECT workspace_id FROM members WHERE user_id = :userId)
  AND (s.owner_id = :userId OR s.visibility = 'workspace' OR s.id IN (SELECT share_id FROM share_people WHERE user_id = :userId) OR ${IN_MY_SPACES})`
const LIVE = '(s.expires_at IS NULL OR s.expires_at > :now)'

const item = (app: App, r: Pick<Row, 'id' | 'token' | 'workspace_id' | 'title' | 'updated_at'> & { owner: string }): SharedItem =>
  ({ id: r.id, workspaceId: r.workspace_id, title: r.title, owner: r.owner, updatedAt: r.updated_at, url: shareUrl(app, r.token) })
const note = (app: App, r: Row & { owner: string }): SharedNote => ({
  ...item(app, r), doc: JSON.parse(r.doc) as Doc, transcript: r.transcript ? JSON.parse(r.transcript) as TranscriptLine[] : null,
  meetingAt: r.meeting_at, timeZone: r.time_zone,
})

/** Other people's notes shared with this person or with a workspace they are in. */
export function sharedWithMe(app: App, userId: string): SharedItem[] {
  return app.db.all<Row & { owner: string }>(`SELECT s.id, s.token, s.workspace_id, s.title, s.updated_at, u.name AS owner FROM shares s JOIN users u ON u.id = s.owner_id
    WHERE s.owner_id <> :userId AND ${LIVE} AND s.workspace_id IN (SELECT workspace_id FROM members WHERE user_id = :userId)
      AND (s.visibility = 'workspace' OR s.id IN (SELECT share_id FROM share_people WHERE user_id = :userId) OR ${IN_MY_SPACES})
    ORDER BY s.updated_at DESC LIMIT 500`, { userId, now: Date.now() }).map((r) => item(app, r))
}

/**
 * The title and owner of a share the person may read, without loading the note. The id of a public share opens nothing
 * by itself: a member who has its link shows it with `token`.
 */
export function readableShare(app: App, shareId: string, userId: string, token = ''): { title: string; ownerId: string } {
  const row = app.db.get<{ title: string; ownerId: string }>(`SELECT s.title, s.owner_id AS ownerId FROM shares s WHERE s.id = :shareId AND ${LIVE}
    AND s.workspace_id IN (SELECT workspace_id FROM members WHERE user_id = :userId)
    AND ((${READABLE}) OR (s.visibility = 'public' AND s.token = :token))`, { shareId, userId, token, now: Date.now() })
  if (!row) throw notFound()
  return row
}

/** A share by id, for someone signed in. Anything they may not read does not exist. */
export function readShare(app: App, shareId: string, userId: string): SharedNote {
  const row = app.db.get<Row & { owner: string }>(`SELECT s.*, u.name AS owner FROM shares s JOIN users u ON u.id = s.owner_id
    WHERE s.id = :shareId AND ${LIVE} AND ${READABLE}`, { shareId, userId, now: Date.now() })
  if (!row) throw notFound()
  return note(app, row)
}

/**
 * A share by its link. `'sign_in'` means only that someone signed in might read it: the same answer for every
 * link that is not public, existing or not.
 */
export function readLink(app: App, token: string, userId: string | null): (SharedNote & { visibility: Visibility; ownerId: string }) | 'sign_in' {
  // SQLite refuses parameters a query does not name, so only the second one gets the person
  const found = (where: string, person: { userId?: string } = {}) => app.db.get<Row & { owner: string }>(`SELECT s.*, u.name AS owner FROM shares s JOIN users u ON u.id = s.owner_id
    WHERE s.token = :token AND ${LIVE} AND ${where}`, { token, now: Date.now(), ...person })
  const row = found("s.visibility = 'public'") ?? (userId ? found(READABLE, { userId }) : undefined)
  if (row) return { ...note(app, row), visibility: row.visibility, ownerId: row.owner_id }
  if (userId) throw notFound()
  return 'sign_in'
}
