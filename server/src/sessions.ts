import { hashToken, newToken } from './crypto.ts'
import type { Db } from './db.ts'

/** `app` sessions travel in `Authorization`, `web` sessions in a cookie; neither works the other way. */
export type SessionKind = 'app' | 'web'
export type SignInMethod = 'password' | 'magic' | 'invite'
export interface Session { hash: string; userId: string; email: string; name: string; kind: SessionKind; via: SignInMethod; csrf: string; createdAt: number }

export const SESSION_DAYS = 30
/** However much it is used, a session ends this long after signing in. */
export const SESSION_MAX_DAYS = 180
const DAY = 86_400_000

export function startSession(db: Db, userId: string, kind: SessionKind, via: SignInMethod): { token: string; csrf: string } {
  const token = newToken(), csrf = newToken(), now = Date.now()
  db.run(`INSERT INTO sessions (token_hash, user_id, kind, via, csrf, created_at, expires_at, seen_at)
    VALUES (:hash, :userId, :kind, :via, :csrf, :now, :expires, :now)`, { hash: hashToken(token), userId, kind, via, csrf, now, expires: now + SESSION_DAYS * DAY })
  return { token, csrf }
}

/** The session a token stands for. Each use pushes its end forward. */
export function findSession(db: Db, token: string, kind: SessionKind): Session | null {
  const hash = hashToken(token), now = Date.now()
  const row = db.get<{ user_id: string; email: string; name: string; via: SignInMethod; csrf: string; created_at: number; seen_at: number }>(
    `SELECT s.user_id, u.email, u.name, s.via, s.csrf, s.created_at, s.seen_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = :hash AND s.kind = :kind AND s.expires_at > :now AND s.created_at > :oldest`, { hash, kind, now, oldest: now - SESSION_MAX_DAYS * DAY })
  if (!row) return null
  if (now - row.seen_at > 300_000) db.run('UPDATE sessions SET seen_at = :now, expires_at = :expires WHERE token_hash = :hash', { hash, now, expires: now + SESSION_DAYS * DAY })
  return { hash, userId: row.user_id, email: row.email, name: row.name, kind, via: row.via, csrf: row.csrf, createdAt: row.created_at }
}

export function endSession(db: Db, hash: string): void { db.run('DELETE FROM sessions WHERE token_hash = :hash', { hash }) }
export function endSessions(db: Db, userId: string, except = ''): void {
  db.run('DELETE FROM sessions WHERE user_id = :userId AND token_hash <> :except', { userId, except })
}
