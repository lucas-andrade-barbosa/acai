/**
 * Connecting by signing in, for the services that let an app on this computer do so: ChatGPT, where the requests then
 * count against the person's own plan, and OpenRouter, which hands the app a key of the person's account.
 * The person types their password on the service's own page, in their browser; Açaí never sees it.
 */
import { createPublicKey, randomBytes, verify, type JsonWebKey } from 'node:crypto'
import { AppError } from '@shared/contract'
import type { Http } from '../../lib/http'
import { grantedScopes, pkce, receiveCode, SignInDenied, TokenRefusal, tokenRequest, toTokens, type OAuthConfig, type Tokens } from '../../lib/oauth'
import type { ProviderId } from '@shared/contracts/ai'
import type { Command, Program } from './programs'

export interface AccountDeps {
  http: Http
  open(url: string): void | Promise<void>
  /** the providers' own programs that can answer */
  programs: Partial<Record<ProviderId, Program>>
  terminal(at: Command, args: string[]): void
}

export const AUTH = { chatgpt: 'https://auth.openai.com', openrouter: 'https://openrouter.ai' }
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', PLAN_SCOPE]
/** what a first sign-in sends before the service has given this installation an id of its own */
const REGISTER = 'dynamic_agent_client'

const random = (): string => randomBytes(16).toString('base64url')

export const chatgptConfig = (auth: string, api: string, clientId: string): OAuthConfig => ({
  authUrl: `${auth}/api/accounts/authorize`,
  tokenUrl: `${auth}/api/accounts/oauth/token`,
  clientId,
  scopes: SCOPES,
  tokenParams: { resource: api },
})

/** What has to be known, and done, while the person is on the service's page. */
export interface Registration {
  /** the id this installation was given before, or empty to register anew: an id belongs to the account that was given it */
  clientId: string
  /** the account that is connected with that id; another may not take its place without the person asking for it */
  subject: string | undefined
  host: string
  /** where the answer comes back to: a registered id takes only the path it was registered with */
  path: string
  /** the id it was given, before the code is exchanged: a code can be refused, and the id still holds */
  issued(clientId: string): void
  /** the first exchange was refused, and the page is open again */
  again(refusal: TokenRefusal): void
  /** tokens were issued and are not going to be kept; `theirs` when they are of another account than the one connected */
  dropped(clientId: string, refreshToken: string, theirs: boolean): void
}
export const CALLBACK = '/auth/callback'
/** an answer that names the plan, or the person, as what is not allowed */
const PLAN_WORDS = /not_eligible|plan|subscription|unsupported_(user|account|workspace)/
/** the service answered nothing that says anything about this sign-in, so trying again as it is makes sense */
export const PASSING = new Set(['ai_offline', 'ai_down', 'ai_busy'])

/**
 * Follows https://developers.openai.com/siwc/token-sharing-open-source/sign-in. A first sign-in registers this installation and
 * is given an id of its own. When the exchange that follows is refused, the page is opened once more with that id, as the
 * documentation says; there the person is told by OpenAI what is missing, a paid plan for one.
 */
export async function signInChatGPT(at: { auth: string; api: string }, reg: Registration, deps: AccountDeps, signal: AbortSignal): Promise<{ tokens: Tokens; clientId: string }> {
  type Signed = { tokens: Tokens; clientId: string }
  const attempt = async (known: string, path: string, open: (url: string) => void | Promise<void>): Promise<Signed> => {
    const state = random(), nonce = random()
    const { verifier, challenge } = pkce()
    let signed: Promise<Signed> | undefined
    await receiveCode({
      state, path, signal,
      finish: async ({ code, redirect, params, left }) => {
        const clientId = issuedTo(params, known, at.auth)
        if (!known) reg.issued(clientId)
        const config = chatgptConfig(at.auth, at.api, clientId)
        let answer
        try {
          answer = await tokenRequest(config, (url, init) => deps.http(url, init).catch(() => { throw new AppError('ai_offline', 'ChatGPT did not answer.') }), { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier })
        } catch (e) {
          if (!(e instanceof TokenRefusal) || known || signal.aborted || e.reason !== 'invalid_grant') throw e
          reg.again(e)
          // the tab that is waiting goes on to the page; one that was closed is opened again
          let next: string | undefined
          await new Promise<void>((resolve, reject) => {
            signed = attempt(clientId, path, async (url) => { if (left()) await browse(deps, url); else next = url; resolve() })
            signed.catch(reject)
          })
          return next
        }
        let claims: ReturnType<typeof checkIdentity>, theirs = false
        try {
          await checkSignature(answer.id_token, at.auth, deps.http)
          claims = checkIdentity(answer.id_token, { issuer: at.auth, clientId, nonce })
          if (known && reg.subject && claims.sub !== reg.subject) { theirs = true; throw new AppError('oauth_failed', 'Another account answered.') }
          // RFC 6749 (5.1) lets a service leave the scope out when it is what was asked for. OpenAI's documentation says that the
          // answer returns the granted scopes and that this one has to be looked for there, so one that names none is not a yes.
          // Nor is it a no: the plan is not given as the reason
          if (typeof answer.scope !== 'string') throw new AppError('oauth_failed', 'ChatGPT did not say what it allowed.')
          if (!grantedScopes(config.scopes, answer)(PLAN_SCOPE)) throw new AppError('ai_plan', 'ChatGPT did not allow the plan to be used here.')
        } catch (e) {
          // tokens that are not kept are not left alive either
          if (typeof answer.refresh_token === 'string') reg.dropped(clientId, answer.refresh_token, theirs)
          throw e
        }
        const account = [claims.email, claims.name].find((v) => typeof v === 'string' && v.trim())
        signed = Promise.resolve({ clientId, tokens: { ...toTokens(answer, null), clientId, subject: claims.sub, ...(account ? { account: account.trim().slice(0, 200) } : {}) } })
        return undefined
      },
    }, async (redirect) => {
      const url = new URL(chatgptConfig(at.auth, at.api, '').authUrl)
      const params = {
        client_id: known || REGISTER, response_type: 'code', redirect_uri: redirect, scope: SCOPES.join(' '), resource: at.api, state, nonce,
        code_challenge_method: 'S256', code_challenge: challenge, ext_agent_host_id: reg.host, ...(known ? {} : { agent_name_hint: 'Açaí' }),
      }
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
      await open(url.href)
    })
    return signed!
  }
  try { return await attempt(reg.clientId, reg.path, (url) => browse(deps, url)) } catch (e) { throw reasonOf(e) }
}

/** The id an answer is for. A first one has to name it, and no answer may name another than the one that was asked for. */
function issuedTo(params: URLSearchParams, known: string, issuer: string): string {
  const iss = params.get('iss'), given = params.get('client_id')
  if (iss !== null && iss.replace(/\/$/, '') !== new URL(issuer).origin) throw new AppError('oauth_failed', 'The answer came from another service.')
  const id = given ?? known
  if (!/^[\w-]{1,200}$/.test(id) || id === REGISTER || (known && id !== known)) throw new AppError('oauth_failed', 'The service did not register this app.')
  return id
}

/** What the person is told. The plan is given as the reason only when the service named it. */
function reasonOf(e: unknown): unknown {
  const said = (code: string, message: string) => (e instanceof TokenRefusal ? new TokenRefusal(code, message, e.status, e.reason, e.requestId) : new AppError(code, message))
  if (e instanceof TokenRefusal) {
    if (PLAN_WORDS.test(e.reason ?? '')) return said('ai_plan', 'ChatGPT did not allow this plan.')
    if (e.code === 'auth_expired') return said('ai_not_released', 'ChatGPT did not finish the sign-in.')
    if (e.status === 429) return said('ai_busy', 'ChatGPT is limiting requests.')
    if (e.status >= 500) return said('ai_down', 'ChatGPT is unavailable.')
    return said('oauth_failed', `Sign-in failed (${e.status}).`)
  }
  // left, or turned down, by the person: that is what is told, also after a first refusal
  return e instanceof SignInDenied && PLAN_WORDS.test(e.reason ?? '') ? said('ai_plan', 'ChatGPT did not allow this plan.') : e
}

/** An address from what the service publishes about itself. Only one of its own is taken. */
async function published(auth: string, name: 'jwks_uri' | 'revocation_endpoint', http: Http): Promise<string> {
  const found = await (await http(`${auth}/.well-known/openid-configuration`, { redirect: 'error' })).json() as Record<string, unknown> | null
  const to = found?.[name]
  if (typeof to !== 'string' || !URL.canParse(to) || new URL(to).origin !== new URL(auth).origin) throw new Error(`no ${name}`)
  return to
}

/**
 * That the identity token was signed by the service, with a key it publishes now. RS256 is the one its documentation names, and
 * the token has no say in it. Keys that cannot be read end the sign-in: nothing is connected without this.
 */
async function checkSignature(token: unknown, auth: string, http: Http): Promise<void> {
  try {
    const [head = '', body = '', signature = '', ...more] = String(token).split('.')
    const { alg, kid, crit } = JSON.parse(Buffer.from(head, 'base64url').toString()) as { alg?: unknown; kid?: unknown; crit?: unknown }
    if (alg !== 'RS256' || typeof kid !== 'string' || !kid || crit !== undefined || more.length) throw new Error('not a token of the service')
    const answer = await http(await published(auth, 'jwks_uri', http), { redirect: 'error' })
    if (!answer.ok) throw new Error('no keys')
    const { keys } = await answer.json() as { keys: (JsonWebKey & { kid?: string; use?: string; alg?: string })[] }
    const [jwk, ...others] = keys.filter((k) => k.kid === kid)
    if (!jwk || others.length || jwk.kty !== 'RSA' || (jwk.use ?? 'sig') !== 'sig' || (jwk.alg ?? 'RS256') !== 'RS256') throw new Error('no such key')
    const key = createPublicKey({ key: jwk, format: 'jwk' })
    // RFC 7518 (3.3) asks for no less
    if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('weak key')
    if (!verify('RSA-SHA256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url'))) throw new Error('wrong signature')
  } catch { throw new AppError('oauth_failed', 'The signature of the identity could not be checked.') }
}

/** The claims of the identity token, whose signature was checked. */
function checkIdentity(token: unknown, expected: { issuer: string; clientId: string; nonce: string }): { sub: string; email?: string; name?: string } {
  let claims: { iss?: string; sub?: unknown; aud?: string | string[]; azp?: string; exp?: number; iat?: unknown; nonce?: string; email?: string; name?: string } = {}
  try { claims = JSON.parse(Buffer.from(String(token).split('.')[1] ?? '', 'base64url').toString()) as typeof claims } catch { /* refused below */ }
  const issuer = URL.canParse(claims.iss ?? '') ? new URL(claims.iss!).origin : ''
  const audience = [claims.aud].flat()
  // a token for several apps has to say which of them asked
  const meantForUs = audience.includes(expected.clientId) && (audience.length === 1 && claims.azp === undefined || claims.azp === expected.clientId)
  const { sub } = claims
  if (issuer !== new URL(expected.issuer).origin || !meantForUs || claims.nonce !== expected.nonce || !(Number(claims.exp) * 1000 > Date.now())
    // both are always there; when it was issued is not held against this computer's clock, which can be wrong
    || typeof claims.iat !== 'number' || typeof sub !== 'string' || !sub) {
    throw new AppError('oauth_failed', 'The answer to the sign-in could not be trusted.')
  }
  return { ...claims, sub }
}

/** Tells the service to forget the sign-in. Failing changes nothing here: the tokens are erased either way. */
export async function revokeChatGPT(auth: string, clientId: string, refreshToken: string, http: Http): Promise<void> {
  const to = await published(auth, 'revocation_endpoint', http)
  const answer = await http(to, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }).toString(),
  })
  if (!answer.ok) throw new Error(`revocation refused: ${answer.status}`)
}

/** Opens the page of the service, or says that no browser did. */
async function browse(deps: AccountDeps, url: string): Promise<void> {
  try { await deps.open(url) } catch { throw new AppError('oauth_no_browser', 'The browser did not open.') }
}

export async function signInOpenRouter(at: { auth: string; api: string }, deps: AccountDeps, signal: AbortSignal): Promise<string> {
  const state = random()
  const { verifier, challenge } = pkce()
  const { code } = await receiveCode({ state, redirectHost: 'localhost', signal, denialUnsigned: true }, async (redirect) => {
    const url = new URL(`${at.auth}/auth`)
    const params = { callback_url: redirect, code_challenge: challenge, code_challenge_method: 'S256', state, key_label: 'Açaí' }
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    await browse(deps, url.href)
  })
  const res = await deps.http(`${at.api}/auth/keys`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }) })
    .catch(() => { throw new AppError('ai_offline', 'OpenRouter did not answer.') })
  const { key } = (await res.json().catch(() => ({}))) as { key?: string }
  if (!res.ok || !key) throw new AppError('oauth_failed', `Sign-in failed (${res.status}).`)
  return key
}
