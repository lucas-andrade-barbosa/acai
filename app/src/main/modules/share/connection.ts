import type { z } from 'zod'
import { AppError } from '@shared/contract'
import type { ServerStatus, UserRef, WorkspaceRef } from '@shared/contracts/share'
import type { Me, SignedIn } from '../../../../../server/src/protocol'
import { fromJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { call, serverAddress } from './client'
import * as shapes from './shapes'

const TOKEN = 'share.token'
/** The first server that lets the app name a link and number its changes. Before it, a late request could undo a newer one. */
const MODERN = [0, 2] as const
const MINUTES = 60_000
interface Account { url: string; version: string; email_enabled: number; user: string | null; workspaces: string }

const recent = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  return major > MODERN[0] || (major === MODERN[0] && minor >= MODERN[1])
}

/** The one server this app talks to, and who is signed in to it. Offered to other modules as `server`. */
export class ServerConnection {
  private reachable = true
  private asked = { url: '', at: 0 }
  private listeners = new Set<() => void>()
  constructor(private ctx: Ctx) {}

  private account(): Account | undefined { return this.ctx.db.get<Account>('SELECT url, version, email_enabled, user, workspaces FROM share_account WHERE id = 1') }

  url(): string | null { return this.account()?.url ?? null }
  user(): UserRef | null { return this.token() ? fromJson<UserRef | null>(this.account()?.user, null) : null }
  workspaces(): WorkspaceRef[] { return this.token() ? fromJson<WorkspaceRef[]>(this.account()?.workspaces, []) : [] }

  status(): ServerStatus {
    const account = this.account()
    return { url: account?.url ?? null, user: this.user(), workspaces: this.workspaces(), email: !!account?.email_enabled, reachable: this.reachable }
  }

  onChange(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private changed(): void { for (const l of this.listeners) l() }

  /** The token is stored with the address it belongs to, so it is never sent to another. */
  private token(): string | null {
    const saved = fromJson<{ url: string; token: string } | null>(this.ctx.secrets.get(TOKEN), null)
    return saved && saved.url === this.url() ? saved.token : null
  }

  /** A call as the signed-in person. */
  async request<T>(method: string, path: string, body?: unknown, shape?: z.ZodType<T>): Promise<T> {
    const url = this.url(), token = this.token()
    if (!url || !token) throw new AppError('server_sign_in', 'Sign in to the server first.')
    try {
      const result = await call<T>({ url, token }, method, path, body, shape)
      this.setReachable(true)
      return result
    } catch (e) {
      if (e instanceof AppError && e.code === 'server_offline') this.setReachable(false)
      // the session ended on the server: forget it here too
      if (e instanceof AppError && e.code === 'server_sign_in') { this.ctx.secrets.delete(TOKEN); this.changed() }
      throw e
    }
  }

  /** Whether this server can be trusted with new links. Asked again now and then: servers are updated, and put back. */
  async modern(): Promise<boolean> {
    const url = this.server()
    if (this.asked.url !== url || Date.now() - this.asked.at > 10 * MINUTES || !recent(this.account()!.version)) {
      try {
        const { version } = await call({ url, token: null }, 'GET', '/api/v1/server', undefined, shapes.serverInfo)
        this.ctx.db.run('UPDATE share_account SET version = :version WHERE url = :url', { version, url })
        this.asked = { url, at: Date.now() }
        this.setReachable(true)
        return recent(version)
      } catch (e) {
        if (e instanceof AppError && e.code === 'server_offline') this.setReachable(false)
        throw e
      }
    }
    return true
  }

  private setReachable(value: boolean): void {
    if (this.reachable === value) return
    this.reachable = value
    this.changed()
  }

  async connect(input: string): Promise<ServerStatus> {
    const url = serverAddress(input, this.ctx.fake)
    const info = await call({ url, token: null }, 'GET', '/api/v1/server', undefined, shapes.serverInfo)
    if (url !== this.url()) this.ctx.secrets.delete(TOKEN)
    this.ctx.db.run(`INSERT INTO share_account (id, url, version, email_enabled) VALUES (1, :url, :version, :email)
      ON CONFLICT(id) DO UPDATE SET url = excluded.url, version = excluded.version, email_enabled = excluded.email_enabled,
        user = CASE WHEN share_account.url = excluded.url THEN share_account.user END, workspaces = CASE WHEN share_account.url = excluded.url THEN share_account.workspaces ELSE '[]' END`,
    { url, version: info.version, email: info.email })
    this.asked = { url, at: Date.now() }
    this.reachable = true
    this.changed()
    return this.status()
  }

  async disconnect(): Promise<ServerStatus> {
    await this.signOut()
    this.ctx.db.run('DELETE FROM share_account')
    this.changed()
    return this.status()
  }

  private keep(url: string, signed: SignedIn): ServerStatus {
    this.ctx.secrets.set(TOKEN, JSON.stringify({ url, token: signed.token }))
    this.remember(signed)
    this.changed()
    return this.status()
  }
  private remember(me: Me): void {
    this.ctx.db.run('UPDATE share_account SET user = :user, workspaces = :workspaces WHERE id = 1', { user: JSON.stringify(me.user), workspaces: JSON.stringify(me.workspaces) })
  }

  private server(): string {
    const url = this.url()
    if (!url) throw new AppError('server_sign_in', 'Connect to a server first.')
    return url
  }

  async signIn(email: string, password: string): Promise<ServerStatus> {
    const url = this.server()
    return this.keep(url, await call({ url, token: null }, 'POST', '/api/v1/auth/login', { email, password }, shapes.signedIn))
  }

  async magicLink(email: string): Promise<void> {
    await call({ url: this.server(), token: null }, 'POST', '/api/v1/auth/magic', { email })
  }

  /** Signs in with what was emailed: a magic link, an invitation link, or the code alone. */
  async useLink(input: { link: string; name?: string | undefined; password?: string | undefined }): Promise<ServerStatus> {
    const url = this.server()
    const text = input.link.trim()
    const link = URL.canParse(text) ? new URL(text) : null
    // a link from somewhere else is never followed
    if (link && link.origin !== url) throw new AppError('server_other_link', 'This link belongs to another server.')
    const token = link ? link.searchParams.get('token') ?? '' : text
    const invite = link?.pathname === '/invite'
    const path = invite ? '/api/v1/auth/accept-invite' : '/api/v1/auth/magic/verify'
    return this.keep(url, await call({ url, token: null }, 'POST', path, invite ? { token, name: input.name, password: input.password } : { token }, shapes.signedIn))
  }

  /** Ends the session here even when the server cannot be told. */
  async signOut(): Promise<ServerStatus> {
    try { if (this.token()) await this.request('POST', '/api/v1/auth/logout') } catch { /* signed out here all the same */ }
    this.ctx.secrets.delete(TOKEN)
    this.changed()
    return this.status()
  }

  /** Workspaces and roles change on the server, so they are read again. */
  async refresh(): Promise<void> {
    if (!this.token()) return
    const before = JSON.stringify(this.status())
    this.remember(await this.request('GET', '/api/v1/me', undefined, shapes.me))
    if (JSON.stringify(this.status()) !== before) this.changed()
  }
}
