import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { z } from 'zod'
import type { App } from './app.ts'
import { sameText } from './crypto.ts'
import { HttpError, notFound } from './errors.ts'
import { findSession, type Session } from './sessions.ts'
import { visitorOf } from './visitor.ts'
import { errorPage } from './web/layout.ts'
import { pickLang, type Lang } from './web/i18n.ts'

export interface Reply { status?: number; type?: string; body?: string; headers?: Record<string, string | string[]> }

export interface Call {
  app: App
  params: Record<string, string>
  query: URLSearchParams
  ip: string
  lang: Lang
  /** present on every route that is not `open` */
  session: Session | null
  /** the decoded JSON body of an API call */
  json: unknown
  /** the fields of a web form */
  form: URLSearchParams
}

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** `/things/:id`. Under `/api/` it speaks JSON and reads the bearer token; elsewhere it is a web page and reads the cookie. */
  path: string
  /** reachable without signing in; every other route refuses anonymous callers before reading their body */
  open?: boolean
  /** largest body accepted, in bytes */
  maxBody?: number
  run(call: Call): Reply | Promise<Reply>
}

export const SESSION_COOKIE = 'acai_session'
const OPEN_BODY = 32 * 1024
const DEFAULT_BODY = 256 * 1024

export const json = (value: unknown, status = 200): Reply => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(value) })
export const noContent = (): Reply => ({ status: 204 })
export const page = (body: string, status = 200): Reply => ({ status, type: 'text/html; charset=utf-8', body })
export const redirect = (to: string, headers: Record<string, string | string[]> = {}): Reply => ({ status: 303, headers: { Location: to, ...headers } })

/** Only paths of this site, so a crafted `next=` cannot send someone elsewhere after signing in. */
export function safeNext(next: string | null | undefined): string {
  return next && /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : '/'
}

export function sessionCookie(app: App, token: string, maxAgeSeconds: number): string {
  const secure = app.config.publicUrl.startsWith('https:') ? '; Secure' : ''
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`
}

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=')
    if (k === name && v) return v
  }
  return null
}

/** Who is asking, as every limit counts it: a whole /64 of IPv6 is one visitor. */
function clientIp(app: App, req: IncomingMessage): string {
  if (app.config.trustProxy) {
    // the last entry is the one our own proxy added; earlier ones are whatever the client claimed
    const last = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim()
    if (last) return visitorOf(last)
  }
  return visitorOf(req.socket.remoteAddress ?? 'unknown')
}

/** A form may only be posted by our own pages. */
function sameOrigin(app: App, req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (origin) return origin === app.config.publicUrl
  return req.headers['sec-fetch-site'] === 'same-origin'
}

/** How much of an oversized body is read and thrown away, so the client gets the answer instead of a reset. */
const DRAIN = 2 * 1024 * 1024

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new HttpError(413, 'too_large')
    if (Number(req.headers['content-length'] ?? 0) > limit + DRAIN) return reject(tooLarge())
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= limit) return void chunks.push(chunk)
      chunks.length = 0
      if (size > limit + DRAIN) { req.removeAllListeners('data'); req.resume(); reject(tooLarge()) }
    })
    req.on('end', () => (size > limit ? reject(tooLarge()) : resolve(Buffer.concat(chunks).toString('utf8'))))
    req.on('error', reject)
  })
}

interface Compiled { route: Route; parts: string[] }
function match(compiled: Compiled[], path: string): { found: Compiled; params: Record<string, string> }[] {
  const given = path.split('/')
  return compiled.flatMap((found) => {
    if (found.parts.length !== given.length) return []
    const params: Record<string, string> = {}
    for (const [i, part] of found.parts.entries()) {
      // ids and tokens are letters, digits, dash and underscore; anything else is no route at all
      if (part.startsWith(':')) { if (!/^[\w-]{1,128}$/.test(given[i]!)) return []; params[part.slice(1)] = given[i]! }
      else if (part !== given[i]) return []
    }
    return [{ found, params }]
  })
}

function securityHeaders(app: App): Record<string, string> {
  return {
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    // not `no-referrer`: that would blank the Origin header our forms are checked by
    'Referrer-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Cache-Control': 'no-store',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    ...(app.config.publicUrl.startsWith('https:') ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  }
}

export function createHttpServer(app: App, routes: Route[]): Server {
  const compiled: Compiled[] = routes.map((route) => ({ route, parts: route.path.split('/') }))
  let warnedOfProxy = false

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now()
    let label = 'unmatched'
    let isApi = false
    let lang: Lang = 'pt-BR'
    let reply: Reply
    try {
      if (!warnedOfProxy && !app.config.trustProxy && req.headers['x-forwarded-for']) {
        warnedOfProxy = true
        app.log('warning: a request carries X-Forwarded-For but ACAI_TRUST_PROXY is not 1. Behind a proxy, every visitor then counts as one address')
      }
      const ip = clientIp(app, req)
      app.limiter.take(`all:${ip}`, 1200, 60_000)
      // a second slash, or a backslash read as one, would make the rest a host name
      if (!req.url || !/^\/(?![/\\])/.test(req.url) || !URL.canParse(req.url, 'http://server')) throw notFound()
      const url = new URL(req.url, 'http://server')
      const path = url.pathname
      isApi = path === '/api' || path.startsWith('/api/')
      lang = pickLang(url.searchParams.get('lang'), req.headers['accept-language'])
      const method = req.method === 'HEAD' ? 'GET' : req.method
      const here = match(compiled, path)
      if (!here.length) throw notFound()
      const hit = here.find((h) => h.found.route.method === method)
      if (!hit) throw new HttpError(405, 'method_not_allowed')
      const { route } = hit.found
      label = `${route.method} ${route.path}`

      const token = isApi ? /^Bearer ([\w-]{20,200})$/.exec(req.headers.authorization ?? '')?.[1] ?? null : cookie(req, SESSION_COOKIE)
      const lookUp = () => (token ? findSession(app.db, token, isApi ? 'app' : 'web') : null)
      const session = lookUp()
      if (!session && !route.open) {
        if (isApi || method !== 'GET') throw new HttpError(401, 'sign_in')
        reply = redirect(`/login?next=${encodeURIComponent(path)}`)
      } else {
        const call: Call = { app, params: hit.params, query: url.searchParams, ip, lang, session, json: undefined, form: new URLSearchParams() }
        if (method !== 'GET') {
          const limit = session ? route.maxBody ?? DEFAULT_BODY : OPEN_BODY
          if (!isApi && !sameOrigin(app, req)) throw new HttpError(403, 'cross_site')
          const body = await readBody(req, limit)
          // a slow body can outlive the session it arrived with: signed out in the meantime is signed out
          call.session = session && lookUp()
          if (!call.session && !route.open) throw new HttpError(401, 'sign_in')
          if (isApi) {
            if (body) {
              if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'json_only')
              try { call.json = JSON.parse(body) } catch { throw new HttpError(400, 'invalid_input') }
            }
          } else {
            call.form = new URLSearchParams(body)
            if (call.session && !sameText(call.form.get('csrf') ?? '', call.session.csrf)) throw new HttpError(403, 'cross_site')
          }
        }
        reply = await route.run(call)
      }
    } catch (e) {
      const known = e instanceof HttpError ? e : e instanceof z.ZodError ? new HttpError(400, 'invalid_input') : null
      // the message of an unexpected error may quote data, so only its kind is logged
      if (!known) app.log('request failed', { route: label, error: e instanceof Error ? e.name : 'unknown' })
      const error = known ?? new HttpError(500, 'internal')
      reply = isApi ? json({ error: { code: error.code } }, error.status) : page(errorPage(lang, error.code), error.status)
      if (error.retryAfter) reply.headers = { 'Retry-After': String(error.retryAfter) }
      // a body left unread would otherwise be taken for the next request
      if (!req.complete) reply.headers = { ...reply.headers, Connection: 'close' }
    }
    const body = reply.body ?? ''
    res.writeHead(reply.status ?? 200, {
      ...securityHeaders(app),
      ...(reply.type ? { 'Content-Type': reply.type } : {}),
      'Content-Length': Buffer.byteLength(body),
      ...reply.headers,
    })
    res.end(req.method === 'HEAD' ? undefined : body)
    app.log('request', { route: label, status: reply.status ?? 200, ms: Date.now() - started })
  }

  const server = createServer((req, res) => { void handle(req, res).catch(() => res.destroy()) })
  server.headersTimeout = 15_000
  server.requestTimeout = 60_000
  server.maxHeadersCount = 60
  return server
}
