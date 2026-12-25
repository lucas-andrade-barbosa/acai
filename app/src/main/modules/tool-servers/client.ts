import { readText, type Http } from '../../lib/http'
import type { ServerProblem } from '@shared/contracts/tool-servers'

/** The version of the Model Context Protocol without sessions, and those before it, newest first. */
const NOW = '2026-07-28', BEFORE = ['2025-11-25', '2025-06-18', '2025-03-26']
const ME = { name: 'Acai', version: '1' }
const HEADER_MISMATCH = -32020, NO_SUCH_VERSION = -32022
const MAX_PAGES = 5, MAX_LIST = 1_000_000, MAX_RESULT = 1_000_000

/** `sent` when the server may have done what it was asked although no answer came. The message can hold the server's own words. */
export class ServerError extends Error {
  constructor(readonly why: ServerProblem, readonly sent = false, readonly said = '') { super(`${why}${said && `: ${said}`}`); this.name = 'ServerError' }
}
type Json = Record<string, unknown>
interface Reply { status: number; headers: Headers; message: Json | null }
export const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)

/** Speaks to one server over HTTP. It follows no redirect: a key and what the person sends go to the address they typed. */
export class McpClient {
  private version: string | null = null
  private session: string | null = null
  private last = 0
  constructor(private http: Http, private to: { address: string; headers: Record<string, string> }) {}

  /** Every tool the server lists, as it describes them. */
  async list(signal: AbortSignal, ms: number): Promise<unknown[]> {
    return limited(signal, ms, async (s) => {
      let page: Json
      if (this.version && this.version !== NOW) {
        try { page = await this.pageOf(undefined, s) } catch (e) {
          // the server forgot the session
          if (!this.session || !(e instanceof ServerError) || e.why !== 'refused') throw e
          page = await this.greet(s).then(() => this.pageOf(undefined, s))
        }
      } else page = await this.meet(s)
      const out: unknown[] = []
      for (let i = 1; ; i++) {
        if (!Array.isArray(page.tools)) throw new ServerError('bad')
        out.push(...page.tools)
        const { nextCursor } = page
        if (typeof nextCursor !== 'string' || !nextCursor || i === MAX_PAGES) return out
        page = await this.pageOf(nextCursor, s)
      }
    })
  }

  /** Sent once, whatever happens. */
  async call(name: string, args: Json, headers: Record<string, string>, signal: AbortSignal, ms: number): Promise<Json> {
    if (!this.version) throw new ServerError('offline')
    const id = ++this.last
    try {
      return result(await limited(signal, ms, (s) => this.post('tools/call', { name, arguments: args }, s, MAX_RESULT, { 'Mcp-Name': headerValue(name), ...headers }, id), true))
    } catch (e) {
      // a server of the version without sessions sees the closed connection
      if (this.version !== NOW && (signal.aborted || (e instanceof ServerError && e.why === 'late'))) void this.notify('notifications/cancelled', { requestId: id }, AbortSignal.timeout(5000)).catch(() => {})
      throw e
    }
  }

  private pageOf(cursor: string | undefined, signal: AbortSignal): Promise<Json> { return this.post('tools/list', cursor === undefined ? {} : { cursor }, signal, MAX_LIST).then(result) }
  /** The first request says which version the server speaks. */
  private async meet(signal: AbortSignal): Promise<Json> {
    this.version = NOW
    this.session = null
    try {
      const r = await this.post('tools/list', {}, signal, MAX_LIST)
      const error = isObject(r.message?.error) ? r.message.error : null
      if (r.status < 400 && !error) return result(r)
      const supported = isObject(error?.data) && Array.isArray(error.data.supported) ? error.data.supported : []
      if (error?.code === HEADER_MISMATCH || (error?.code === NO_SUCH_VERSION && !supported.some((v) => BEFORE.includes(String(v))))) throw new ServerError('unsupported')
      await this.greet(signal)
      return await this.pageOf(undefined, signal)
    } catch (e) { this.version = null; throw e }
  }
  /** Opens a session with a server of an earlier version. */
  private async greet(signal: AbortSignal): Promise<void> {
    this.version = null
    this.session = null
    const r = await this.post('initialize', { protocolVersion: BEFORE[0], capabilities: {}, clientInfo: ME }, signal, MAX_LIST)
    const { protocolVersion } = result(r)
    if (!BEFORE.includes(String(protocolVersion))) throw new ServerError('unsupported')
    this.version = String(protocolVersion)
    const session = r.headers.get('mcp-session-id')
    if (session && (session.length > 1000 || !/^[\x21-\x7e]+$/.test(session))) throw new ServerError('bad')
    this.session = session
    await this.notify('notifications/initialized', {}, signal)
  }
  private async notify(method: string, params: Json, signal: AbortSignal): Promise<void> {
    const res = await this.fetch({ jsonrpc: '2.0', method, params }, {}, signal)
    await res.body?.cancel().catch(() => {})
    failed(res.status)
  }

  private async post(method: string, params: Json, signal: AbortSignal, max: number, more: Record<string, string> = {}, id = ++this.last): Promise<Reply> {
    const now = this.version === NOW
    const meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': NOW, 'io.modelcontextprotocol/clientInfo': ME, 'io.modelcontextprotocol/clientCapabilities': {} } }
    const res = await this.fetch({ jsonrpc: '2.0', id, method, params: { ...params, ...(now ? meta : {}) } }, now ? { 'Mcp-Method': method, ...more } : {}, signal)
    failed(res.status)
    let message: unknown
    try {
      message = /^text\/event-stream\b/i.test(res.headers.get('content-type') ?? '') ? await fromStream(res, id, max) : JSON.parse(await readText(res, max))
    } catch (e) {
      if (signal.aborted) throw e
      if (res.status >= 400) message = null
      else if (e instanceof SyntaxError) throw new ServerError('bad', true)
      else throw new ServerError(/too large/.test(String(e)) ? 'big' : 'offline', true)
    }
    // an error may come without a number when the server could not read ours; anything else must be the answer to this question
    const ours = isObject(message) && (message.id === id || (isObject(message.error) && (message.id === null || message.id === undefined)))
    if (!ours && res.status < 400) throw new ServerError('bad', true)
    return { status: res.status, headers: res.headers, message: ours ? message as Json : null }
  }
  private async fetch(body: Json, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
    try {
      return await this.http(this.to.address, {
        method: 'POST', redirect: 'manual', signal, body: JSON.stringify(body),
        headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(this.version ? { 'MCP-Protocol-Version': this.version } : {}), ...(this.session ? { 'Mcp-Session-Id': this.session } : {}), ...this.to.headers },
      })
    } catch (e) {
      if (signal.aborted) throw e
      // a refused connection carried nothing
      const code = (e as { cause?: { code?: string } }).cause?.code
      throw new ServerError('offline', !['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code ?? ''))
    }
  }
}

function failed(status: number): void {
  if (status >= 300 && status < 400) throw new ServerError('moved')
  if (status === 401 || status === 403) throw new ServerError('key')
  if (status === 429) throw new ServerError('busy')
  if (status >= 500) throw new ServerError('down', true)
}
function result(r: Reply): Json {
  const { message } = r
  if (isObject(message?.error)) throw new ServerError('refused', false, String(message.error.message ?? '').slice(0, 2000))
  if (r.status >= 400) throw new ServerError('refused')
  if (!isObject(message?.result)) throw new ServerError('bad', true)
  return message.result
}

/** Ends the work when the person stops it or the time is over, also when what is waited for takes no notice. */
async function limited<T>(signal: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>, sent = false): Promise<T> {
  signal.throwIfAborted()
  const own = new AbortController(), late = new ServerError('late', sent)
  const timer = setTimeout(() => own.abort(late), Math.max(0, ms)), stop = () => own.abort(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  const over = new Promise<never>((_resolve, reject) => own.signal.addEventListener('abort', () => reject(own.signal.reason as Error), { once: true }))
  try { return await Promise.race([work(own.signal), over]) } catch (e) { throw own.signal.aborted ? own.signal.reason : e } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    over.catch(() => {})
  }
}

/** Reads events until the answer to `id` comes. What else the server says or asks for meanwhile is passed over. */
async function fromStream(res: Response, id: number, max: number): Promise<unknown> {
  const text = new TextDecoder()
  let size = 0, line = '', data: string[] = [], returned = false
  for await (const chunk of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    if ((size += chunk.byteLength) > max) throw new Error('The answer is too large.')
    let piece = text.decode(chunk, { stream: true })
    // the two halves of one line break may come apart
    const half = returned && piece.startsWith('\n')
    if (half) piece = piece.slice(1)
    if (piece || half) returned = piece.endsWith('\r')
    const lines = piece.split(/\r\n|\n|\r/)
    for (const [i, part] of lines.entries()) {
      line += part
      if (i === lines.length - 1) break
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      else if (!line && data.length) {
        let message: unknown
        try { message = JSON.parse(data.join('\n')) } catch { /* not one of ours */ }
        if (isObject(message) && message.id === id && ('result' in message || 'error' in message)) return message
        data = []
      }
      line = ''
    }
  }
  throw new ServerError('offline', true)
}

/** A value as a header can carry it. */
export const headerValue = (value: string): string => (/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value) && !/^=\?base64\?.*\?=$/.test(value) ? value : `=?base64?${Buffer.from(value).toString('base64')}?=`)

/** The arguments a server wants repeated in headers, by the path to each; null when it asks for that in a way the protocol does not allow. */
export function headerParams(schema: Json): { path: string[]; name: string }[] | null {
  const out: { path: string[]; name: string }[] = [], names = new Set<string>()
  let good = true
  const count = (v: unknown): number => (Array.isArray(v) ? v.reduce<number>((n, x) => n + count(x), 0) : isObject(v) ? Object.entries(v).reduce((n, [k, x]) => n + (k === 'x-mcp-header' ? 1 : 0) + count(x), 0) : 0)
  const walk = (at: Json, path: string[]): void => {
    if (!isObject(at.properties)) return
    for (const [key, p] of Object.entries(at.properties)) {
      if (!isObject(p)) continue
      const name = p['x-mcp-header']
      if (name !== undefined) {
        const plain = String(name).toLowerCase()
        if (typeof name !== 'string' || !/^[\w!#$%&'*+.^`|~-]{1,100}$/.test(name) || names.has(plain) || !['integer', 'string', 'boolean'].includes(String(p.type))) good = false
        names.add(plain)
        out.push({ path: [...path, key], name: String(name) })
      }
      walk(p, [...path, key])
    }
  }
  walk(schema, [])
  return good && count(schema) === out.length ? out : null
}
export function paramHeaders(schema: Json, args: Json): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { path, name } of headerParams(schema) ?? []) {
    const value = path.reduce<unknown>((v, k) => (isObject(v) && Object.hasOwn(v, k) ? v[k] : undefined), args)
    if (['string', 'number', 'boolean'].includes(typeof value)) out[`Mcp-Param-${name}`] = headerValue(String(value))
  }
  return out
}
