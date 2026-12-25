/**
 * A link by which someone in a conversation asks the person recording it to stop. The server only passes the request on:
 * the app asks for it while the recording runs. Who asked is not stored, only when; the address is counted in memory, for the limit.
 */
import type { App } from './app.ts'
import { hashToken, newToken } from './crypto.ts'
import { notFound } from './errors.ts'

const HOUR = 3_600_000
/** for a recording whose end never reached the server: the app closed, or lost the network for good */
const LIFE = 12 * HOUR
/** the app asks every few seconds; quiet for this long, it is not listening */
export const DEAF_MS = 20_000
/** after the app confirmed a request, this long before another is passed on */
const APART = 60_000
/** the most requests one link passes on */
const MOST_REQUESTS = 30
/** the most one address has passed on through one link, so that one person cannot use them all up */
const MOST_FROM_ONE = 3
/** the most links one person has at a time */
const MOST_LINKS = 5

interface Row { user_id: string; name: string; heard_at: number; asked_at: number | null; received_at: number | null; requests: number }

const find = (app: App, token: string): Row | undefined => app.db.get<Row>(
  `SELECT l.user_id, u.name, l.heard_at, l.asked_at, l.received_at, l.requests FROM stop_links l JOIN users u ON u.id = l.user_id
   WHERE l.token_hash = :hash AND l.expires_at > :now`, { hash: hashToken(token), now: Date.now() })
const own = (app: App, token: string, userId: string): Row => {
  const row = find(app, token)
  if (!row || row.user_id !== userId) throw notFound()
  return row
}
const waiting = (row: Row): boolean => row.asked_at !== null && (row.received_at === null || row.received_at < row.asked_at)

export function createStopLink(app: App, userId: string): string {
  app.limiter.take(`stoplink:${userId}`, 60, HOUR)
  const token = newToken(), now = Date.now()
  app.db.run('DELETE FROM stop_links WHERE expires_at <= :now', { now })
  app.db.run(`DELETE FROM stop_links WHERE user_id = :userId AND token_hash NOT IN
    (SELECT token_hash FROM stop_links WHERE user_id = :userId ORDER BY created_at DESC, rowid DESC LIMIT :keep)`, { userId, keep: MOST_LINKS - 1 })
  app.db.run('INSERT INTO stop_links (token_hash, user_id, created_at, expires_at, heard_at) VALUES (:hash, :userId, :now, :expires, :now)', { hash: hashToken(token), userId, now, expires: now + LIFE })
  return token
}

/** The app asking: is there a request it has not confirmed? */
export function hearStopLink(app: App, token: string, userId: string): { askedAt: number | null } {
  const row = own(app, token, userId)
  app.db.run('UPDATE stop_links SET heard_at = :now WHERE token_hash = :hash', { now: Date.now(), hash: hashToken(token) })
  return { askedAt: waiting(row) ? row.asked_at : null }
}
export function confirmStopRequest(app: App, token: string, userId: string): void {
  own(app, token, userId)
  app.db.run('UPDATE stop_links SET received_at = :now WHERE token_hash = :hash AND asked_at IS NOT NULL', { now: Date.now(), hash: hashToken(token) })
}
export function endStopLink(app: App, token: string, userId: string): void {
  app.db.run('DELETE FROM stop_links WHERE token_hash = :hash AND user_id = :userId', { hash: hashToken(token), userId })
}

export interface StopView { name: string; request: 'none' | 'sent' | 'received'; listening: boolean }

/** What the page may say. Null for a link that never was and for one that ended: they look the same. */
export function viewStopLink(app: App, token: string): StopView | null {
  const row = find(app, token)
  if (!row) return null
  return { name: row.name, request: row.asked_at === null ? 'none' : waiting(row) ? 'sent' : 'received', listening: Date.now() - row.heard_at < DEAF_MS }
}

/** Why a request was not passed on: another just arrived, the link reached its limit, or the visitor's address reached its own. */
export type Dropped = 'soon' | 'limit' | 'yours'

/**
 * Passes a request on, or says why not. While one waits for the app nothing changes and nothing is dropped: it is that one.
 * Who asked is counted only in memory, for the limit.
 */
export function askToStop(app: App, token: string, ip: string): Dropped | null {
  const row = find(app, token)
  if (!row) throw notFound()
  const now = Date.now()
  if (waiting(row)) return null
  if (row.requests >= MOST_REQUESTS) return 'limit'
  if (row.received_at !== null && now - row.received_at < APART) return 'soon'
  if (app.limiter.count(`stopfrom:${hashToken(token)}:${ip}`, MOST_FROM_ONE, LIFE)) return 'yours'
  app.db.run('UPDATE stop_links SET asked_at = :now, requests = requests + 1 WHERE token_hash = :hash', { now, hash: hashToken(token) })
  return null
}
