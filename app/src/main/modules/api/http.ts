/**
 * The local server and its defences: loopback only, no web pages (foreign `Host` or any `Origin` is refused, which also
 * stops DNS rebinding), a bearer token compared in constant time, and a size limit on what is sent.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'

export const ADDRESS = '127.0.0.1'
export const MAX_BODY = 2_000_000
/** connections with no request under way; past this the oldest is dropped, so they never keep others out */
export const MAX_IDLE = 32
/** how long a client that asked for the connection to close has to close it, once its answer went */
export const LINGER = 2_000

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly headers: Record<string, string> = {}) { super(message) }
}

export interface Request {
  method: string
  path: string
  query: URLSearchParams
  headers: Record<string, string>
  /** the token it came with, already accepted */
  token: string
  /** reads and parses a JSON body */
  json(): Promise<unknown>
}
/** without a `body`, nothing is sent but the status */
export interface Reply { status?: number; body?: unknown }

export interface ServerOptions {
  /** whether this token opens this address; asked on every request, so a new or removed one counts at once */
  opens(path: string, token: string): boolean
  handle(request: Request): Reply | Promise<Reply>
  /** told the name of an unexpected error, never its message: messages can carry note text */
  failed(name: string): void
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest()
/** Equal-length digests, so neither the content nor the length of the token shows in the timing. */
export const sameToken = (given: string, expected: string): boolean => timingSafeEqual(digest(given), digest(expected))

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'unsupported_media_type', 'Send the body as application/json.')
  const tooLarge = () => new HttpError(413, 'too_large', 'The body is too large.', { connection: 'close' })
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) throw tooLarge()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw tooLarge()
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new HttpError(400, 'invalid_json', 'The body is not valid JSON.') }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent || res.destroyed) return
  // no length is given, so it goes in chunks: security programs that check what assistants exchange have been seen to announce
  // chunks themselves while passing on a whole body, which no client can read
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

export function apiServer(options: ServerOptions): Server {
  const server = createServer((req, res) => {
    void (async () => {
      const port = req.socket.localPort
      const host = (req.headers.host ?? '').toLowerCase()
      if (host !== `${ADDRESS}:${port}` && host !== `localhost:${port}`) throw new HttpError(403, 'forbidden_host', 'This address is not accepted.')
      // browsers send Origin on every cross-site request that can carry a header; programs do not
      if (req.headers.origin !== undefined) throw new HttpError(403, 'forbidden_origin', 'Web pages cannot use this API.')
      let url: URL
      try { url = new URL(req.url ?? '/', `http://${ADDRESS}`) } catch { throw new HttpError(400, 'bad_request', 'Bad address.') }
      const given = /^Bearer +(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1]
      if (!given || !options.opens(url.pathname, given)) throw new HttpError(401, 'unauthorized', 'Missing or wrong token.', { 'www-authenticate': 'Bearer' })
      const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])))
      const reply = await options.handle({ method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers, token: given, json: () => readBody(req) })
      send(res, reply.status ?? 200, reply.body)
    })().catch((e: unknown) => {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } }, e.headers)
      options.failed(e instanceof Error ? e.name : typeof e)
      send(res, 500, { error: { code: 'internal', message: 'Something went wrong.' } })
    })
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000
  server.maxHeadersCount = 50
  server.maxConnections = 128
  const idle = new Set<Socket>()
  const rest = (socket: Socket): void => {
    if (socket.destroyed) return
    idle.add(socket)
    if (idle.size <= MAX_IDLE) return
    const [oldest] = idle
    idle.delete(oldest!)
    oldest!.destroy()
  }
  server.on('connection', (socket) => {
    socket.once('close', () => idle.delete(socket))
    rest(socket)
  })
  server.prependListener('request', (req, res) => {
    // kept: reading a body that is too large takes `req.socket` away
    const { socket } = req
    idle.delete(socket)
    // Closing right after the last piece was seen to lose it: a security program on the way held it back, and an answer over
    // 64 KB never ended. So a client that asked to close does it itself, once it has the whole answer, or is closed a little later.
    const closes = req.httpVersion === '1.1' && !res.shouldKeepAlive
    if (closes) res.shouldKeepAlive = true
    res.once('finish', () => {
      rest(socket)
      if (!closes) return
      const late = setTimeout(() => socket.destroy(), LINGER)
      socket.once('close', () => clearTimeout(late))
    })
  })
  return server
}
