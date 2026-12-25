/**
 * Sign-in for installed apps: authorization code with PKCE, received on a one-shot loopback server.
 * The person signs in on the service's own page in their browser; Açaí never sees a password.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AppError } from '@shared/contract'
import type { Secrets } from '../core/secrets'
import type { Http } from './http'
import { PAGE_HEADERS, signInPage } from './oauth-page'

export interface OAuthConfig {
  authUrl: string
  tokenUrl: string
  clientId: string
  /** some providers issue one to desktop apps and expect it back; it is not treated as confidential */
  clientSecret?: string | null
  scopes: string[]
  authParams?: Record<string, string>
  /** sent with every request for tokens, renewals included */
  tokenParams?: Record<string, string>
  /** the host written in the redirect address; the server always listens on the loopback interface */
  redirectHost?: '127.0.0.1' | 'localhost'
  /** fixed port for providers that require a registered redirect address */
  port?: number
}
export interface Tokens {
  accessToken: string; refreshToken: string | null; expiresAt: number
  /** the client they were given to, which alone can renew them; absent in those saved before this was written down */
  clientId?: string
  /** whose they are, to show the person which account is connected */
  account?: string
  /** the service's own name for that account, which unlike the e-mail never changes */
  subject?: string
}
export interface TokenAnswer { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string; [k: string]: unknown }

const base64url = (b: Buffer): string => b.toString('base64url')
export const pkce = (): { verifier: string; challenge: string } => {
  const verifier = base64url(randomBytes(48))
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) }
}

/** the address of this page carries the code, which is nobody else's business */
const QUIET = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }

/** how long the last page can still be asked for */
const PAGE_MS = 5000

export interface AuthorizeOptions { open(url: string): void | Promise<void>; http: Http; signal?: AbortSignal; timeoutMs?: number }

export interface Loopback {
  state: string
  redirectHost?: '127.0.0.1' | 'localhost' | undefined
  port?: number | undefined
  signal?: AbortSignal | undefined
  timeoutMs?: number | undefined
  /** the service leaves `state` out of a refusal, so one without it counts; it can only end the wait */
  denialUnsigned?: boolean
  /** where the answer is received; `/callback` is what most services have registered */
  path?: string | undefined
  /**
   * What is still to be done before the sign-in counts. The browser waits for it: its page says that it worked only once this
   * is done, and an address given back is where it goes on to.
   */
  finish?(back: Back): Promise<string | undefined>
}
export interface Back {
  code: string; redirect: string; params: URLSearchParams
  /** the browser no longer waits for its page */
  left(): boolean
}

/** The token address said no. What it said is kept in words that can be logged: never its description, which can quote what was sent. */
export class TokenRefusal extends AppError {
  constructor(code: string, message: string, readonly status: number, readonly reason: string | null, readonly requestId: string | null) { super(code, message) }
}
/** The page came back saying no. */
export class SignInDenied extends AppError {
  constructor(message: string, readonly reason: string | null) { super('oauth_denied', message) }
}
/** An error word of OAuth, or null for anything that could be something else, such as a code sent back. */
export const errorWord = (said: unknown): string | null => (typeof said === 'string' && /^[a-z]+(_[a-z0-9]{1,20}){0,8}$/.test(said) && said.length <= 80 ? said : null)

/**
 * Listens on this computer for one answer from a sign-in page. `go` opens that page, given the address to come back to;
 * only an answer that carries `state` counts.
 */
export async function receiveCode(opts: Loopback, go: (redirect: string) => void | Promise<void>): Promise<{ code: string; redirect: string; params: URLSearchParams }> {
  let done!: (params: URLSearchParams) => void, fail!: (e: Error) => void
  const answered = new Promise<URLSearchParams>((resolve, reject) => { done = resolve; fail = reject })
  answered.catch(() => undefined)
  const path = opts.path ?? '/callback'
  let redirect = '', taken = false
  /** the browser's request while the rest is done */
  let waiting = null as { res: ServerResponse } | null
  /** The page is shown at an address of its own, so that the one with the code does not stay in the browser's bar or history. */
  let shown: { at: string; worked: boolean } | null = null
  const say = (res: ServerResponse, worked: boolean): void => {
    shown = { at: worked ? '/signed-in' : '/not-signed-in', worked }
    res.writeHead(302, { location: shown.at, connection: 'close', ...QUIET }).end()
  }

  const listener = (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (shown && req.method === 'GET' && url.pathname === shown.at) {
      res.once('finish', () => { for (const s of servers) s.close() })
      res.writeHead(200, { ...PAGE_HEADERS, connection: 'close' }).end(signInPage(shown.worked, req.headers['accept-language']))
      return
    }
    if (req.method !== 'GET' || url.pathname !== path || taken || shown) { res.writeHead(404).end(); return }
    // an answer that does not carry our state is not from the page we opened, so it is ignored
    const refusal = !!opts.denialUnsigned && !url.searchParams.has('state') && url.searchParams.has('error')
    if (url.searchParams.get('state') !== opts.state && !refusal) { res.writeHead(400).end(); return }
    const value = url.searchParams.get('code')
    if (value && opts.finish) {
      taken = true
      waiting = { res }
      const answer = (how: () => void): void => { if (waiting) { waiting = null; how() } }
      opts.finish({ code: value, redirect, params: url.searchParams, left: () => res.destroyed }).then(
        (next) => { answer(() => { if (next) res.writeHead(302, { location: next, connection: 'close', ...QUIET }).end(); else say(res, true) }); done(url.searchParams) },
        (e: Error) => { answer(() => say(res, false)); fail(e) },
      )
      return
    }
    say(res, !!value)
    if (value) done(url.searchParams)
    else fail(new SignInDenied(url.searchParams.get('error_description') ?? url.searchParams.get('error') ?? 'Access was not granted.', errorWord(url.searchParams.get('error'))))
  }
  const { servers, port } = await listen(listener, opts.port, opts.redirectHost === 'localhost')
  const end = (): void => { for (const s of servers) { s.close(); s.closeAllConnections() } }
  redirect = `http://${opts.redirectHost ?? '127.0.0.1'}:${port}${path}`
  const timer = setTimeout(() => fail(new AppError('oauth_timeout', 'Sign-in took too long.')), opts.timeoutMs ?? 300_000)
  const onAbort = (): void => fail(new AppError('oauth_cancelled', 'Sign-in was cancelled.'))
  opts.signal?.addEventListener('abort', onAbort)
  try {
    if (opts.signal?.aborted) onAbort()
    else await go(redirect)
    const params = await answered
    return { code: params.get('code')!, redirect, params }
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
    // given up on, or too late, while the browser waited
    if (waiting) { const { res } = waiting; waiting = null; say(res, false) }
    // the browser still has to come for its page
    if (shown) setTimeout(end, PAGE_MS).unref()
    else end()
  }
}

/**
 * Listens on this computer only. A browser may try `localhost` at the newer kind of address (`::1`) first, so there it listens
 * at both: another program at the other one could answer in its place.
 */
async function listen(listener: RequestListener, wanted: number | undefined, both: boolean): Promise<{ servers: Server[]; port: number }> {
  const open = (port: number, host: string): Promise<Server> => new Promise((resolve, reject) => {
    const server = createServer(listener)
    server.once('error', reject).listen(port, host, () => resolve(server))
  })
  for (let tries = 0; ; tries++) {
    const servers: Server[] = []
    try {
      servers.push(await open(wanted ?? 0, '127.0.0.1'))
      const { port } = servers[0]!.address() as AddressInfo
      if (both) await open(port, '::1').then((s) => { servers.push(s) }, (e: NodeJS.ErrnoException) => {
        // a computer without that kind of address has nobody there either
        if (e.code !== 'EADDRNOTAVAIL' && e.code !== 'EAFNOSUPPORT') throw e
      })
      return { servers, port }
    } catch {
      for (const s of servers) s.close()
      if (wanted || tries >= 4) throw new AppError('oauth_port', `Port ${wanted ?? 'for the answer'} is in use.`)
    }
  }
}

export async function authorize(config: OAuthConfig, opts: AuthorizeOptions): Promise<{ tokens: Tokens; raw: Record<string, unknown> }> {
  if (!config.clientId) throw new AppError('oauth_no_client', 'Set the client id first.')
  const state = base64url(randomBytes(16))
  const { verifier, challenge } = pkce()
  const { code, redirect } = await receiveCode({ state, redirectHost: config.redirectHost, port: config.port, signal: opts.signal, timeoutMs: opts.timeoutMs }, async (redirect) => {
    const url = new URL(config.authUrl)
    const params = {
      client_id: config.clientId, response_type: 'code', redirect_uri: redirect, state, code_challenge: challenge, code_challenge_method: 'S256',
      ...(config.scopes.length ? { scope: config.scopes.join(' ') } : {}), ...config.authParams,
    }
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    await opts.open(url.href)
  })
  const answer = await tokenRequest(config, opts.http, { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier })
  return { tokens: { ...toTokens(answer, null), clientId: config.clientId }, raw: answer }
}

export async function tokenRequest(config: OAuthConfig, http: Http, fields: Record<string, string>): Promise<TokenAnswer> {
  const body = new URLSearchParams({ client_id: config.clientId, ...fields, ...config.tokenParams, ...(config.clientSecret ? { client_secret: config.clientSecret } : {}) })
  const res = await http(config.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString() })
  const answer = (await res.json().catch(() => ({}))) as TokenAnswer
  if (!res.ok || !answer.access_token) {
    // the reason is a word, or an object holding one
    const reason = typeof answer.error === 'string' ? answer.error : (answer.error as { code?: string } | undefined)?.code
    const over = /^(invalid_grant|invalid_refresh_token|token_expired|refresh_token_(expired|invalidated|reused))$/.test(reason ?? '')
    throw new TokenRefusal(over ? 'auth_expired' : 'oauth_failed', answer.error_description ?? reason ?? `Sign-in failed (${res.status}).`, res.status, errorWord(reason), /^[\w-]{1,80}$/.exec(res.headers.get('x-request-id') ?? '')?.[0] ?? null)
  }
  return answer
}

export function toTokens(a: TokenAnswer, previousRefresh: string | null): Tokens {
  return { accessToken: a.access_token!, refreshToken: a.refresh_token ?? previousRefresh, expiresAt: Date.now() + (a.expires_in ?? 3600) * 1000 }
}

/** Tokens of one account, encrypted at rest and renewed shortly before they expire. */
export class TokenStore {
  private renewing: Promise<string> | null = null
  /** renewed while a restore had the database: saved when it takes changes again */
  private held: { stored: string; owner: string | null; tokens: Tokens } | null = null
  private retry: NodeJS.Timeout | undefined
  /** `owner` says which account the tokens belong to now, or null when there is none */
  constructor(private secrets: Secrets, private key: string, private config: (issuedTo: string | undefined) => OAuthConfig, private http: Http, private owner: () => string | null = () => null) {}

  /** Saves renewed tokens, now or once the database takes changes again. */
  private settle(): void {
    clearTimeout(this.retry)
    const held = this.held
    if (!held) return
    try {
      // removed, signed in again or replaced by a restore: never written over another
      if (this.secrets.get(this.key) === held.stored && this.owner() === held.owner) this.save(held.tokens)
      this.held = null
    } catch (e) {
      const restoring = (e as { code?: string }).code === 'restoring'
      // kept until they are saved: the refresh token that is stored may already be spent. Nobody hears an error thrown from a timer
      this.retry = setTimeout(() => { try { this.settle() } catch { /* tried again */ } }, restoring ? 2_000 : 30_000).unref()
      if (!restoring) throw e
    }
  }

  save(tokens: Tokens): void { this.secrets.set(this.key, JSON.stringify(tokens)) }
  clear(): void { this.held = null; this.secrets.delete(this.key) }

  /** A usable access token. `force` renews it, for when the service refused the current one. */
  async access(force = false): Promise<string> {
    this.settle()
    const stored = this.secrets.get(this.key)
    if (!stored) throw new AppError('auth_expired', 'Sign in again.')
    // while newer ones wait to be saved they are the ones to use: the stored refresh token may already be spent
    const tokens = this.held?.stored === stored ? this.held.tokens : JSON.parse(stored) as Tokens
    if (!force && tokens.expiresAt - 60_000 > Date.now()) return tokens.accessToken
    if (!tokens.refreshToken) throw new AppError('auth_expired', 'Sign in again.')
    // one renewal at a time: some services replace the refresh token every time it is used
    const owner = this.owner()
    const config = this.config(tokens.clientId)
    this.renewing ??= tokenRequest(config, this.http, { grant_type: 'refresh_token', refresh_token: tokens.refreshToken })
      .then((answer) => {
        // the account may have been removed or signed in again while this was on its way: never write over that
        if (this.secrets.get(this.key) !== stored || this.owner() !== owner) throw new AppError('auth_expired', 'Sign in again.')
        const next = { ...toTokens(answer, tokens.refreshToken), clientId: config.clientId, ...(tokens.account ? { account: tokens.account } : {}), ...(tokens.subject ? { subject: tokens.subject } : {}) }
        this.held = { stored, owner, tokens: next }
        this.settle()
        return next.accessToken
      })
      .finally(() => { this.renewing = null })
    return this.renewing
  }
}

/**
 * Whether the person allowed a permission, which can be less than what was asked. An answer that does not say means
 * all of it. Services name one with or without their address in front, in any case.
 */
export function grantedScopes(asked: string[], answer: Record<string, unknown>): (name: string) => boolean {
  const scopes = (typeof answer.scope === 'string' ? answer.scope.split(/\s+/) : asked).map((s) => s.toLowerCase())
  return (name) => scopes.some((s) => s === name || s.endsWith(`/${name}`))
}
