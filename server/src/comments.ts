/** Comments on a shared note (a link or a note in a shared folder), and mentions of the people who can read it. */
import { z } from 'zod'
import type { App } from './app.ts'
import { newId } from './crypto.ts'
import { forbidden, HttpError, notFound } from './errors.ts'
import { folderReaders, openFolder } from './folders.ts'
import type { Comment, Mention } from './protocol.ts'
import { readableShare } from './shares.ts'

/** `id` is chosen by the sender, so that sending again after a lost answer does not post twice. */
export const commentBody = z.object({ body: z.string().trim().min(1).max(4000), id: z.uuid().optional() })

/** Where a comment hangs. Every use first checks that the person can read the note itself. */
export type Target = { share: string; /** the link, for someone who reads the note only by holding it */ token?: string } | { folder: string; note: string }

interface Row { id: string; share_id: string | null; folder_id: string | null; note_id: string | null; author_id: string; author: string; body: string; created_at: number; resolved_at: number | null }

/** Whether the person moderates the note: the owner of the share or of the folder. Throws if they cannot read it. */
function access(app: App, target: Target, userId: string): { moderator: boolean; title: string } {
  if ('share' in target) {
    const note = readableShare(app, target.share, userId, target.token)
    return { moderator: note.ownerId === userId, title: note.title }
  }
  const { role } = openFolder(app, target.folder, userId)
  const note = app.db.get<{ title: string }>('SELECT title FROM folder_notes WHERE folder_id = :folder AND id = :note AND deleted = 0', { folder: target.folder, note: target.note })
  if (!note) throw notFound()
  return { moderator: role === 'owner', title: note.title }
}

const SELECT = 'SELECT c.*, u.name AS author FROM comments c JOIN users u ON u.id = c.author_id'
const where = (t: Target) => ('share' in t ? { sql: 'c.share_id = :share', params: { share: t.share } } : { sql: 'c.folder_id = :folder AND c.note_id = :note', params: { folder: t.folder, note: t.note } })
const toComment = (r: Row, userId: string, moderator: boolean): Comment =>
  ({ id: r.id, author: r.author, mine: r.author_id === userId, body: r.body, createdAt: r.created_at, resolved: !!r.resolved_at, canDelete: moderator || r.author_id === userId })

export function comments(app: App, target: Target, userId: string): Comment[] {
  const { moderator } = access(app, target, userId)
  const at = where(target)
  return app.db.all<Row>(`${SELECT} WHERE ${at.sql} ORDER BY c.created_at, c.rowid LIMIT 1000`, at.params).map((r) => toComment(r, userId, moderator))
}

/** People who can read the note the comment is on without being handed its link: a public one opens only by that. */
function readers(app: App, target: Target): { id: string; email: string; name: string }[] {
  if ('folder' in target) return folderReaders(app, target.folder)
  return app.db.all<{ id: string; email: string; name: string }>(`SELECT u.id, u.email, u.name FROM shares s JOIN members m ON m.workspace_id = s.workspace_id JOIN users u ON u.id = m.user_id
    WHERE s.id = :id AND (u.id = s.owner_id OR s.visibility = 'workspace' OR u.id IN (SELECT user_id FROM share_people WHERE share_id = s.id)
      OR u.id IN (SELECT gm.user_id FROM space_notes n JOIN spaces sp ON sp.id = n.space_id JOIN group_members gm ON gm.group_id = sp.group_id WHERE n.share_id = s.id))`, { id: target.share })
}

/** `@` followed by a reader's email or full name. Longer names are matched first, so "@Ana Lima" is not also "@Ana". */
export function mentioned<P extends { email: string; name: string }>(body: string, people: P[]): P[] {
  let rest = body.toLocaleLowerCase()
  const found = new Set<P>()
  const keys = people.flatMap((p) => [{ p, key: `@${p.email.toLocaleLowerCase()}` }, { p, key: `@${p.name.toLocaleLowerCase()}` }]).sort((a, b) => b.key.length - a.key.length)
  for (const { p, key } of keys) {
    for (let at = rest.indexOf(key); at >= 0; at = rest.indexOf(key, at + 1)) {
      if (/[\p{L}\p{N}]/u.test(rest[at + key.length] ?? '')) continue
      found.add(p)
      rest = rest.slice(0, at) + ' '.repeat(key.length) + rest.slice(at + key.length)
    }
  }
  return [...found]
}

function linkTo(app: App, target: Target): string {
  if ('folder' in target) return `${app.config.publicUrl}/folders/${target.folder}/${target.note}`
  return `${app.config.publicUrl}/s/${app.db.get<{ token: string }>('SELECT token FROM shares WHERE id = :id', { id: target.share })!.token}`
}

export function addComment(app: App, target: Target, userId: string, body: string, given?: string): Comment {
  const { moderator } = access(app, target, userId)
  app.limiter.take(`comment:${userId}`, 60, 10 * 60_000)
  const id = given ?? newId(), now = Date.now()
  const sent = given ? app.db.get<Row>(`${SELECT} WHERE c.id = :id`, { id }) : undefined
  if (sent) {
    const same = sent.author_id === userId && ('share' in target ? sent.share_id === target.share : sent.folder_id === target.folder && sent.note_id === target.note)
    if (!same) throw new HttpError(409, 'conflict')
    return toComment(sent, userId, moderator)
  }
  const named = mentioned(body, readers(app, target)).filter((p) => p.id !== userId)
  app.db.tx(() => {
    app.db.run('INSERT INTO comments (id, share_id, folder_id, note_id, author_id, body, created_at) VALUES (:id, :share, :folder, :note, :userId, :body, :now)',
      { id, share: 'share' in target ? target.share : null, folder: 'folder' in target ? target.folder : null, note: 'folder' in target ? target.note : null, userId, body, now })
    for (const p of named) app.db.run('INSERT OR IGNORE INTO mentions (comment_id, user_id) VALUES (:id, :userId)', { id, userId: p.id })
  })
  const row = app.db.get<Row>(`${SELECT} WHERE c.id = :id`, { id })!
  // the message says that there is a mention and where, never what the note or the comment says
  if (app.mail.enabled) for (const p of named) void app.mail.send({
    to: p.email, subject: 'Mencionaram você no Açaí / You were mentioned in Açaí',
    text: `${row.author} mencionou você em um comentário:\n${linkTo(app, target)}\n\n${row.author} mentioned you in a comment. Open the address above.\n`,
  }).catch(() => app.log('mail failed', { kind: 'mention' }))
  return toComment(row, userId, moderator)
}

function find(app: App, commentId: string, userId: string, token?: string): { row: Row; moderator: boolean } {
  const row = app.db.get<Row>(`${SELECT} WHERE c.id = :commentId`, { commentId })
  if (!row) throw notFound()
  const target: Target = row.share_id ? { share: row.share_id, ...(token ? { token } : {}) } : { folder: row.folder_id!, note: row.note_id! }
  return { row, moderator: access(app, target, userId).moderator }
}

/** Anyone who can read the note can mark a thread as dealt with, or open it again. */
export function resolveComment(app: App, commentId: string, userId: string, resolved: boolean, token?: string): void {
  find(app, commentId, userId, token)
  app.db.run('UPDATE comments SET resolved_at = :at WHERE id = :commentId', { commentId, at: resolved ? Date.now() : null })
}

export function deleteComment(app: App, commentId: string, userId: string, token?: string): void {
  const { row, moderator } = find(app, commentId, userId, token)
  if (!moderator && row.author_id !== userId) throw forbidden()
  app.db.run('DELETE FROM comments WHERE id = :commentId', { commentId })
  app.db.scrub()
}

/** Mentions of this person on notes they can still read. */
export function mentions(app: App, userId: string): Mention[] {
  const rows = app.db.all<Row & { read_at: number | null }>(`SELECT c.*, u.name AS author, m.read_at FROM mentions m JOIN comments c ON c.id = m.comment_id JOIN users u ON u.id = c.author_id
    WHERE m.user_id = :userId ORDER BY c.created_at DESC LIMIT 100`, { userId })
  return rows.flatMap((r) => {
    const target: Target = r.share_id ? { share: r.share_id } : { folder: r.folder_id!, note: r.note_id! }
    let title: string
    // lost access since: the mention is not shown
    try { title = access(app, target, userId).title } catch { return [] }
    return [{ commentId: r.id, author: r.author, title, body: r.body, createdAt: r.created_at, url: linkTo(app, target), read: !!r.read_at }]
  })
}

export function markMentionsRead(app: App, userId: string): void {
  app.db.run('UPDATE mentions SET read_at = :now WHERE user_id = :userId AND read_at IS NULL', { userId, now: Date.now() })
}
