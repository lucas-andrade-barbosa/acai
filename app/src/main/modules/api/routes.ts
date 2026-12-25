/** What each address answers. Reading goes to the shared tables; writing goes through the notes service only. */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import type { NoteDetail } from '@shared/contracts/notes'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { dropSources } from '@shared/sources'
import type { Id, NoteSummary } from '@shared/types'
import type { Ctx } from '../../core/module'
import { HttpError, type Reply, type Request } from './http'
import { isSample, sampleSql } from '../notes/sample'
import { rebuild } from '../chat/rebuild'

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())
/** a time as ISO 8601 text or epoch milliseconds */
const time = z.union([z.number().int().min(0).max(4_102_444_800_000), z.iso.datetime({ offset: true }).transform((s) => Date.parse(s))])

// one kind of line break, which is all the Markdown reader knows, and no absurdly deep quoting
export const markdown = z.string().max(200_000).transform((s) => s.replace(/\r\n?|\u2028|\u2029/g, '\n').replace(/^(?:[ \t]*>){20,}/gm, '>'))
export const title = z.string().max(500)

const newNote = z.strictObject({
  title: title.default(''), markdown: markdown.optional(), folderId: z.string().optional(), createdAt: time.optional(),
  externalId: z.string().min(1).max(200).optional(),
  transcript: z.array(z.strictObject({
    speaker: z.string().max(200).nullish(), text: z.string().min(1).max(20_000),
    startMs: z.number().int().min(0).max(1_000_000_000).optional(), endMs: z.number().int().min(0).max(1_000_000_000).optional(),
  })).max(20_000).optional(),
})
// `updatedAt` as the script read it: without it, what the person typed meanwhile would be written over
const changes = z.strictObject({ updatedAt: time, title: title.optional(), markdown: markdown.optional() })
  .refine((c) => c.title !== undefined || c.markdown !== undefined, 'Send a title or markdown.')

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  // the fields and what is wrong with them, never the values
  const problems = result.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
  throw new HttpError(400, 'invalid_input', problems)
}

const notFound = () => new HttpError(404, 'not_found', 'There is nothing here.')

function summary(n: NoteSummary) {
  return {
    id: n.id, title: n.title, createdAt: iso(n.createdAt), updatedAt: iso(n.updatedAt), source: n.source, status: n.status,
    folderIds: n.folderIds, tagIds: n.tagIds, people: n.people.map((p) => ({ name: p.name, email: p.email })),
  }
}
function detail(n: NoteDetail) {
  const external = (n.meta['api'] as { externalId?: unknown } | undefined)?.externalId
  return {
    id: n.id, title: n.title, createdAt: iso(n.createdAt), updatedAt: iso(n.updatedAt), startedAt: iso(n.startedAt), endedAt: iso(n.endedAt), source: n.source, status: n.status,
    folderIds: n.folderIds, tagIds: n.tagIds, people: n.people.map((p) => ({ name: p.name, email: p.email })),
    // links into the app lead nowhere outside it: their words stay
    markdown: dropSources(docToMarkdown(n.userDoc)), aiMarkdown: dropSources(docToMarkdown(n.aiDoc)), externalId: typeof external === 'string' ? external : null,
  }
}

/** A note that is not in the trash. */
export function live(ctx: Ctx, id: Id): NoteDetail {
  try {
    const note = ctx.use('notes').get(id)
    // the sample is not one of the person's meetings: to a script it is not there
    if (note.trashedAt === null && !isSample(note)) return note
  } catch (e) { if (!(e instanceof AppError)) throw e }
  throw notFound()
}

export const cursorOf = (at: number, id: Id): string => Buffer.from(JSON.stringify([at, id])).toString('base64url')
export function readCursor(value: string): { at: number; id: string } {
  try {
    const [at, id] = parse(z.tuple([z.number(), z.string()]), JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return { at, id }
  } catch { throw new HttpError(400, 'invalid_input', 'cursor: not a cursor of this API') }
}

/** Newest first, paged by (createdAt, id): two notes can share a millisecond. */
function listNotes(ctx: Ctx, query: URLSearchParams): Reply {
  const limit = parse(z.coerce.number().int().min(1).max(200), query.get('limit') ?? 50)
  const where = ['n.trashed_at IS NULL', `NOT ${sampleSql()}`]
  const params: Record<string, string | number> = { limit: limit + 1 }
  const cursor = query.get('cursor')
  if (cursor) {
    Object.assign(params, readCursor(cursor))
    where.push('(n.created_at, n.id) < (:at, :id)')
  }
  const q = query.get('q')
  if (q?.trim()) {
    // each word quoted, so what is typed is never read as search syntax
    const words = q.slice(0, 500).match(/[\p{L}\p{N}_]+/gu)
    if (!words) return { body: { notes: [], nextCursor: null } }
    params.q = words.map((w) => `"${w}"*`).join(' ')
    where.push('n.rowid IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH :q)')
  }
  const folder = query.get('folder')
  if (folder) {
    params.folder = folder
    where.push(`n.id IN (WITH RECURSIVE t(id) AS (SELECT :folder UNION SELECT c.id FROM folders c JOIN t ON c.parent_id = t.id)
      SELECT note_id FROM note_folders WHERE folder_id IN (SELECT id FROM t))`)
  }
  const rows = ctx.db.all<{ id: string; created_at: number }>(`SELECT n.id, n.created_at FROM notes n WHERE ${where.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT :limit`, params)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return { body: { notes: ctx.use('notes').summary(page.map((r) => r.id)).map(summary), nextCursor: rows.length > limit && last ? cursorOf(last.created_at, last.id) : null } }
}

function transcript(ctx: Ctx, id: Id): Reply {
  live(ctx, id)
  const rows = ctx.db.all<{ id: string; source: string; speaker: string | null; start_ms: number; end_ms: number; text: string; final: number; redacted: number }>(
    'SELECT id, source, speaker, start_ms, end_ms, text, final, redacted FROM segments WHERE note_id = :id AND hidden = 0 ORDER BY start_ms, rowid', { id })
  return {
    body: {
      segments: rows.map((r) => ({
        id: r.id, source: r.source, speaker: r.speaker, startMs: r.start_ms, endMs: r.end_ms,
        // what was redacted does not leave the app
        text: r.redacted ? '' : r.text, final: !!r.final, redacted: !!r.redacted,
      })),
    },
  }
}

/** Creating twice with the same `externalId` gives the first note back. No `await` in here, so two requests cannot both create. */
/** Lists page by it, so no two notes have the same. */
export function freeTime(ctx: Ctx, createdAt = Date.now()): number {
  while (ctx.db.get('SELECT 1 FROM notes WHERE created_at = :createdAt', { createdAt })) createdAt++
  return createdAt
}
function createNote(ctx: Ctx, body: unknown): Reply {
  const input = parse(newNote, body)
  const notes = ctx.use('notes')
  if (input.externalId) {
    const found = ctx.db.get<{ id: string }>("SELECT id FROM notes WHERE json_valid(meta) AND json_extract(meta, '$.api.externalId') = :external", { external: input.externalId })
    if (found) return { status: 200, body: { id: found.id, created: false } }
  }
  if (input.folderId && !notes.folders().some((f) => f.id === input.folderId)) throw new HttpError(400, 'invalid_input', 'folderId: no such folder')
  const createdAt = freeTime(ctx, input.createdAt)
  const id = ctx.db.tx(() => {
    const note = notes.create({
      title: input.title, titleSource: input.title ? 'user' : 'none', createdAt,
      // brought from outside, like a file: automations leave imported notes alone, so a script cannot loop on itself
      source: 'import',
      meta: input.externalId ? { api: { externalId: input.externalId } } : {}, ...(input.folderId ? { folderId: input.folderId } : {}),
    })
    if (input.markdown?.trim()) notes.setUserDoc(note.id, markdownToDoc(input.markdown))
    let at = 0
    for (const [i, s] of (input.transcript ?? []).entries()) {
      // lines without times keep their order as 0, 1, 2… milliseconds
      const startMs = s.startMs ?? Math.max(at, i)
      at = startMs
      ctx.db.run('INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES (:id, :noteId, \'import\', :speaker, :startMs, :endMs, :text)',
        { id: randomUUID(), noteId: note.id, speaker: s.speaker || null, startMs, endMs: Math.max(startMs, s.endMs ?? startMs), text: s.text })
    }
    return note.id
  })
  return { status: 201, body: { id, created: true } }
}

/** What was read has only the words of mentions and other links into the app: the lines that come back as they were stay as they are in the note. */
function changeNote(ctx: Ctx, id: Id, body: unknown): Reply {
  const input = parse(changes, body)
  const note = live(ctx, id)
  if (note.updatedAt !== input.updatedAt) throw new HttpError(409, 'conflict', 'The note changed since it was read. Read it again.')
  const notes = ctx.use('notes')
  notes.byProgram(id, () => notes.update(id, {
    ...(input.title !== undefined ? { title: input.title, titleSource: input.title ? 'user' as const : 'none' as const } : {}),
    ...(input.markdown !== undefined ? { userDoc: rebuild(input.markdown, note.userDoc, { exact: true, parse: markdownToDoc }) } : {}),
  }))
  return { body: detail(live(ctx, id)) }
}

function events(ctx: Ctx, query: URLSearchParams): Reply {
  // the calendar is another feature: without it this address does not exist
  let calendar
  try { calendar = ctx.use('calendar') } catch { throw notFound() }
  const moment = (name: string, fallback: number): number => {
    const value = query.get(name)
    return value === null ? fallback : parse(time, /^\d+$/.test(value) ? Number(value) : value)
  }
  const from = moment('from', Date.now())
  const to = moment('to', from + 7 * 86_400_000)
  if (to < from || to - from > 366 * 86_400_000) throw new HttpError(400, 'invalid_input', 'to: up to a year after from')
  return {
    body: {
      events: calendar.upcoming({ from, to }).map((e) => ({
        id: e.id, title: e.title, startsAt: iso(e.startsAt), endsAt: iso(e.endsAt), allDay: e.allDay, location: e.location, joinUrl: e.joinUrl, status: e.status,
        attendees: e.attendees.map((a) => ({ name: a.name, email: a.email })),
      })),
    },
  }
}

/** Action items of the notes, those with the nearest date first. */
function tasks(ctx: Ctx, query: URLSearchParams): Reply {
  const status = parse(z.enum(['open', 'done']), query.get('status') ?? 'open')
  const limit = parse(z.coerce.number().int().min(1).max(1000), query.get('limit') ?? 200)
  const note = query.get('note')
  if (note) live(ctx, note)
  const rows = ctx.db.all<{ id: Id; title: string; status: string; due_at: number | null; note_id: Id; owner: Id | null; name: string | null; email: string | null }>(
    `SELECT t.id, t.title, t.status, t.due_at, t.note_id, p.id AS owner, p.name, p.email FROM tasks t JOIN notes n ON n.id = t.note_id LEFT JOIN people p ON p.id = t.owner_id
     WHERE n.trashed_at IS NULL AND NOT ${sampleSql()} AND t.status ${status === 'open' ? '=' : '<>'} 'open' AND (:note IS NULL OR t.note_id = :note)
     ORDER BY t.due_at IS NULL, t.due_at, t.created_at, t.rowid LIMIT :limit`, { note, limit })
  return { body: { tasks: rows.map((t) => ({ id: t.id, title: t.title, done: t.status !== 'open', dueAt: iso(t.due_at), noteId: t.note_id, owner: t.owner && { id: t.owner, name: t.name, email: t.email } })) } }
}

/** The app lock is another feature: without it nothing is ever locked. */
export function locked(ctx: Ctx): boolean {
  let privacy
  try { privacy = (ctx as unknown as { use(name: string): { locked(): boolean } }).use('privacy') } catch { return false }
  return privacy.locked()
}

export async function route(ctx: Ctx, request: Request): Promise<Reply> {
  const { method, path } = request
  const allow = (...methods: string[]): void => {
    if (!methods.includes(method)) throw new HttpError(405, 'method_not_allowed', 'Method not allowed.', { allow: methods.join(', ') })
  }
  const unlocked = (): void => {
    if (locked(ctx)) throw new HttpError(423, 'locked', 'Açaí is locked.')
  }
  const writing = (): void => {
    unlocked() // asked again after the body arrives: the app may have locked meanwhile
    if (!ctx.db.writable) throw new HttpError(503, 'restoring', 'A backup is being restored. Try again when it ends.', { 'retry-after': '30' })
    if (!ctx.settings.get<boolean>('api.allowWrites')) throw new HttpError(403, 'writes_disabled', 'Changes through the API are turned off in Açaí.')
  }
  unlocked()
  const note = /^\/v1\/notes\/([\w-]{1,100})(\/transcript)?$/.exec(path)

  if (path === '/v1/notes') {
    allow('GET', 'POST')
    if (method === 'GET') return listNotes(ctx, request.query)
    writing()
    const body = await request.json()
    writing() // it may have been turned off while the body arrived
    return createNote(ctx, body)
  }
  if (note) {
    const [, id, sub] = note
    if (sub) { allow('GET'); return transcript(ctx, id!) }
    allow('GET', 'PATCH')
    if (method === 'GET') return { body: detail(live(ctx, id!)) }
    writing()
    const body = await request.json()
    writing()
    return changeNote(ctx, id!, body)
  }
  if (path === '/v1/folders') {
    allow('GET')
    return { body: { folders: ctx.use('notes').folders().map((f) => ({ id: f.id, parentId: f.parentId, name: f.name, description: f.description })) } }
  }
  if (path === '/v1/tasks') { allow('GET'); return tasks(ctx, request.query) }
  if (path === '/v1/tags') { allow('GET'); return { body: { tags: ctx.use('notes').tags() } } }
  if (path === '/v1/people') {
    allow('GET')
    const rows = ctx.db.all<{ id: string; name: string; email: string | null; is_me: number; company: string | null; job_title: string | null }>(
      // someone who only appears in trashed notes is in the trash with them
      `SELECT p.id, p.name, p.email, p.is_me, p.job_title, c.name AS company FROM people p LEFT JOIN companies c ON c.id = p.company_id
       WHERE p.is_me = 1 OR NOT EXISTS (SELECT 1 FROM note_people np WHERE np.person_id = p.id)
         OR EXISTS (SELECT 1 FROM note_people np JOIN notes n ON n.id = np.note_id WHERE np.person_id = p.id AND n.trashed_at IS NULL)
       ORDER BY p.name COLLATE NOCASE, p.id`)
    return { body: { people: rows.map((p) => ({ id: p.id, name: p.name, email: p.email, isMe: !!p.is_me, company: p.company, jobTitle: p.job_title })) } }
  }
  if (path === '/v1/profile') {
    allow('GET')
    if (!ctx.settings.get<boolean>('api.readProfile')) throw new HttpError(403, 'profile_disabled', 'Reading the profile is turned off in Açaí.')
    return { body: { profile: ctx.use('profile').facts() } }
  }
  if (path === '/v1/events') { allow('GET'); return events(ctx, request.query) }
  throw notFound()
}
