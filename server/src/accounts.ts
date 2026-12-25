import { z } from 'zod'
import type { App } from './app.ts'
import { audit, type Actor } from './audit.ts'
import { checkPassword, hashPassword, hashToken, newId, newToken } from './crypto.ts'
import { HttpError } from './errors.ts'
import { tooMany } from './limiter.ts'
import type { Role, UserRef } from './protocol.ts'
import { endSessions, type Session } from './sessions.ts'
import { workspacesOf } from './workspaces.ts'

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254))
export const passwordSchema = z.string().min(10).max(200)
export const nameSchema = z.string().trim().min(1).max(100)

const MINUTE = 60_000
const MAGIC_MINUTES = 20

/** A security event, noted in every workspace the person belongs to. */
export function auditUser(app: App, userId: string, email: string, ip: string, action: string): void {
  for (const w of workspacesOf(app, userId)) audit(app.db, w.id, { id: userId, label: email, ip }, action, email)
}

/**
 * Whether this person has signed in from this address before. One search of the index `audit_sign_ins`, which
 * never asks whether there is such an account: that would make the answer slower for those who have one.
 */
const knownAddress = (app: App, email: string, ip: string): boolean => !!app.db.get(
  "SELECT 1 FROM audit WHERE actor = :email AND ip = :ip AND action = 'auth.signed_in' AND at > :since LIMIT 1",
  { email, ip, since: Date.now() - 90 * 86_400_000 })

/**
 * Slows down guessing: by address alone, by address and account together, and by account alone. The address
 * goes first, so one that is already blocked adds no more counters. The account-wide limit does not hold back the
 * right password from an address the person has used before: otherwise anyone could lock them out by guessing from
 * many addresses. So it is returned, not thrown, and the caller refuses only after checking the password: every
 * other attempt gets the same answer after the same work, whether or not there is such an account.
 */
function throttle(app: App, email: string, ip: string): { refusal: HttpError | null; known: boolean } {
  app.limiter.take(`signin:ip:${ip}`, 60, 15 * MINUTE)
  app.limiter.take(`signin:${ip}:${email}`, 10, 15 * MINUTE)
  const wait = app.limiter.count(`signin:email:${email}`, 40, 15 * MINUTE)
  return { refusal: wait ? tooMany(wait) : null, known: knownAddress(app, email, ip) }
}

const passwordOf = (app: App, userId: string): string | null | undefined =>
  app.db.get<{ password: string | null }>('SELECT password FROM users WHERE id = :userId', { userId })?.password

export async function verifyPassword(app: App, email: string, password: string, ip: string): Promise<UserRef> {
  const { refusal, known } = throttle(app, email, ip)
  const user = app.db.get<UserRef & { password: string | null }>('SELECT id, email, name, password FROM users WHERE email = :email', { email })
  const ok = await checkPassword(password, user?.password)
  // It may have been changed while this one was being checked, and only the current password opens a session.
  // The caller creates the session without waiting on anything else, so nothing can change in between.
  if (!ok || !user || passwordOf(app, user.id) !== user.password) throw refusal ?? new HttpError(401, 'wrong_credentials')
  if (refusal && !known) throw refusal
  app.limiter.clear(`signin:${ip}:${email}`)
  return { id: user.id, email: user.email, name: user.name }
}

function newMagicToken(app: App, userId: string): string {
  const token = newToken()
  app.db.tx(() => {
    app.db.run('DELETE FROM magic_links WHERE expires_at <= :now', { now: Date.now() })
    app.db.run('INSERT INTO magic_links (token_hash, user_id, expires_at) VALUES (:hash, :userId, :expires)', { hash: hashToken(token), userId, expires: Date.now() + MAGIC_MINUTES * MINUTE })
  })
  return token
}

/** For the operator, on a server without email. */
export function signInLink(app: App, email: string): string | null {
  const user = app.db.get<{ id: string }>('SELECT id FROM users WHERE email = :email', { email })
  return user ? `${app.config.publicUrl}/magic?token=${newMagicToken(app, user.id)}` : null
}

/**
 * Emails a one-time sign-in link when there is such an account. The answer and its timing are the same
 * when there is none, so this never says who has an account: whatever depends on the account comes after the answer.
 */
export function requestMagicLink(app: App, email: string, ip: string, next = '/'): void {
  if (!app.mail.enabled) throw new HttpError(400, 'email_not_set_up')
  app.limiter.take(`magic:ip:${ip}`, 20, 60 * MINUTE)
  app.limiter.take(`magic:${ip}:${email}`, 5, 60 * MINUTE)
  // nothing above this callback can catch what it throws, and an uncaught error would end the server
  setImmediate(() => void sendMagicLink(app, email, ip, next).catch((e: unknown) => app.log('magic link failed', { error: e instanceof Error ? e.name : 'unknown' })))
}

/** Pages a sign-in link may lead back to: a shared note or folder, nothing else. */
const RETURNS = /^\/(s|folders|shared)(\/[\w-]+)*$/

async function sendMagicLink(app: App, email: string, ip: string, next: string): Promise<void> {
  const user = app.db.get<{ id: string }>('SELECT id FROM users WHERE email = :email', { email })
  if (!user) return
  // nobody can fill someone's mailbox from many addresses, nor keep them from a link where they usually sign in
  if (!knownAddress(app, email, ip) && app.limiter.count(`magic:email:${email}`, 5, 60 * MINUTE)) return app.log('magic link held back: too many for one account')
  const token = newMagicToken(app, user.id)
  const back = RETURNS.test(next) ? `&next=${encodeURIComponent(next)}` : ''
  await app.mail.send({
    to: email,
    subject: 'Seu link de acesso ao Açaí / Your Açaí sign-in link',
    text: `Para entrar, abra este endereço (vale por ${MAGIC_MINUTES} minutos, uma única vez):\n${app.config.publicUrl}/magic?token=${token}${back}\n\nNo aplicativo, cole este código: ${token}\n\nTo sign in, open the address above, or paste the code into the app. If you did not ask for this, ignore this message.\n`,
  })
}

/** Spends a magic link. */
export function redeemMagicLink(app: App, token: string, ip: string): UserRef {
  app.limiter.take(`redeem:${ip}`, 20, 15 * MINUTE)
  const spent = app.db.get<{ user_id: string }>('DELETE FROM magic_links WHERE token_hash = :hash AND expires_at > :now RETURNING user_id', { hash: hashToken(token), now: Date.now() })
  if (!spent) throw new HttpError(400, 'link_expired')
  return app.db.get<UserRef>('SELECT id, email, name FROM users WHERE id = :id', { id: spent.user_id })!
}

interface InviteRow { id: string; workspace_id: string; workspace: string; email: string; role: Role }

export interface InvitePreview { workspace: string; email: string; role: Role; hasAccount: boolean; hasPassword: boolean }

function findInvite(app: App, token: string): InviteRow {
  const row = app.db.get<InviteRow>(`SELECT i.id, i.workspace_id, w.name AS workspace, i.email, i.role FROM invites i JOIN workspaces w ON w.id = i.workspace_id
    WHERE i.token_hash = :hash AND i.expires_at > :now`, { hash: hashToken(token), now: Date.now() })
  if (!row) throw new HttpError(400, 'link_expired')
  return row
}

export function previewInvite(app: App, token: string): InvitePreview {
  const invite = findInvite(app, token)
  const user = app.db.get<{ password: string | null }>('SELECT password FROM users WHERE email = :email', { email: invite.email })
  return { workspace: invite.workspace, email: invite.email, role: invite.role, hasAccount: !!user, hasPassword: !!user?.password }
}

/**
 * Joins the workspace. An address that already has an account is only added after proving it is theirs, by
 * being signed in to it or by its password: an invitation never changes an existing account.
 */
export async function acceptInvite(app: App, input: { token: string; name?: string | undefined; password?: string | undefined; session: Session | null; ip: string }): Promise<UserRef> {
  app.limiter.take(`invite:${input.ip}`, 30, 15 * MINUTE)
  const invite = findInvite(app, input.token)
  const existing = app.db.get<UserRef & { password: string | null }>('SELECT id, email, name, password FROM users WHERE email = :email', { email: invite.email })
  let user: UserRef
  let newPassword: string | null = null
  if (existing) {
    if (input.session?.userId !== existing.id) {
      if (!existing.password || !input.password) throw new HttpError(401, 'sign_in_first')
      await verifyPassword(app, invite.email, input.password, input.ip)
    }
    user = { id: existing.id, email: existing.email, name: existing.name }
  } else {
    const name = nameSchema.safeParse(input.name), password = passwordSchema.safeParse(input.password)
    if (!name.success) throw new HttpError(400, 'name_required')
    if (!password.success) throw new HttpError(400, 'weak_password')
    newPassword = await hashPassword(password.data)
    user = { id: newId(), email: invite.email, name: name.data }
  }
  app.db.tx(() => {
    // the invitation may have been used or cancelled while the password was being hashed
    if (!app.db.run('DELETE FROM invites WHERE id = :id', { id: invite.id })) throw new HttpError(400, 'link_expired')
    if (newPassword) {
      if (app.db.get('SELECT 1 FROM users WHERE email = :email', { email: user.email })) throw new HttpError(401, 'sign_in_first')
      app.db.run('INSERT INTO users (id, email, name, password, created_at) VALUES (:id, :email, :name, :password, :now)', { ...user, password: newPassword, now: Date.now() })
    }
    app.db.run('INSERT OR IGNORE INTO members (workspace_id, user_id, role, created_at) VALUES (:workspaceId, :userId, :role, :now)',
      { workspaceId: invite.workspace_id, userId: user.id, role: invite.role, now: Date.now() })
    audit(app.db, invite.workspace_id, { id: user.id, label: user.email, ip: input.ip }, 'member.joined', user.email)
  })
  return user
}

/** Changes the password and signs out everywhere else. */
export async function changePassword(app: App, session: Session, current: string | undefined, next: string, ip: string): Promise<void> {
  const parsed = passwordSchema.safeParse(next)
  if (!parsed.success) throw new HttpError(400, 'weak_password')
  const user = app.db.get<{ password: string | null }>('SELECT password FROM users WHERE id = :id', { id: session.userId })!
  // someone who just proved they own the address may set a password without knowing the old one
  const justProved = session.via === 'magic' && Date.now() - session.createdAt < 15 * MINUTE
  if (user.password && !justProved) {
    const { refusal, known } = throttle(app, session.email, ip)
    if (!(await checkPassword(current ?? '', user.password))) throw refusal ?? new HttpError(401, 'wrong_password')
    if (refusal && !known) throw refusal
  }
  const hash = await hashPassword(parsed.data)
  app.db.tx(() => {
    // while the hashing ran, another change may have been made or this session ended: the first one wins
    if (!app.db.get('SELECT 1 FROM sessions WHERE token_hash = :session', { session: session.hash }) || passwordOf(app, session.userId) !== user.password)
      throw new HttpError(401, 'sign_in')
    app.db.run('UPDATE users SET password = :hash WHERE id = :id', { hash, id: session.userId })
    app.db.run('DELETE FROM magic_links WHERE user_id = :id', { id: session.userId })
    endSessions(app.db, session.userId, session.hash)
    auditUser(app, session.userId, session.email, ip, 'auth.password_changed')
  })
}
