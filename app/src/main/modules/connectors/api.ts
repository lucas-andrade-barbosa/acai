import type { Http } from '../../lib/http'
import { readText } from '../../lib/http'
import { DeliveryError, type Api, type Request } from './provider'

/** errors that happen before the request leaves this computer */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])

/**
 * The service's short name for what went wrong, such as `validation_error`, and nothing else of its answer: a server
 * that echoes the request would put note text and the token into the history. Letters only, which no token is.
 */
export function errorName(value: unknown): string {
  return typeof value === 'string' && /^[a-z]{1,30}(_[a-z]{1,30}){0,4}$/i.test(value) ? value : ''
}
function named(text: string): string {
  try {
    const body = JSON.parse(text) as { code?: unknown; error?: unknown; category?: unknown; type?: unknown }
    const nested = (body.error ?? {}) as { code?: unknown; type?: unknown; status?: unknown }
    return errorName(body.code) || errorName(body.error) || errorName(nested.status) || errorName(nested.code) || errorName(nested.type) || errorName(body.category)
  } catch { return '' }
}

export function createApi(http: Http, now: () => number): Api {
  async function raw(url: string, request: Request = {}): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'Acai', ...request.headers }
    let body = request.body
    if (request.json !== undefined) { headers['content-type'] ??= 'application/json'; body = JSON.stringify(request.json) }
    if (request.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(request.form).toString() }
    const method = request.method ?? (body === undefined ? 'GET' : 'POST')
    let res: Response
    try {
      // a redirect is not followed: the request would carry the token somewhere else
      res = await http(url, { method, headers, ...(body === undefined ? {} : { body }), redirect: 'manual' })
    } catch (e) {
      const code = (e as { cause?: { code?: string } }).cause?.code
      const unsent = method === 'GET' || (code !== undefined && NEVER_SENT.has(code))
      throw new DeliveryError('unreachable', 'The service could not be reached.', unsent ? 'yes' : 'maybe')
    }
    if (res.status < 300) return res
    const name = named(await readText(res, 100_000).catch(() => ''))
    const after = Number(res.headers.get('retry-after'))
    const wait = Number.isFinite(after) && after > 0 ? after * 1000 : undefined
    if (res.status === 401) throw new DeliveryError('auth_expired', 'The service no longer accepts this access. Connect again.')
    if (res.status === 403) throw new DeliveryError('forbidden', 'The account is not allowed to do this.')
    if (res.status === 404) throw new DeliveryError('not_found', 'The destination no longer exists.')
    if (res.status === 429) throw new DeliveryError('rate_limited', 'Too many requests for the service right now.', 'yes', wait)
    if (res.status === 502 || res.status === 503 || res.status === 504) throw new DeliveryError('service_down', `The service is unavailable (${res.status}).`, method === 'GET' || res.status === 503 ? 'yes' : 'maybe', wait)
    if (res.status >= 500) throw new DeliveryError('service_down', `The service failed (${res.status}).`, method === 'GET' ? 'yes' : 'maybe')
    throw new DeliveryError('rejected', `HTTP ${res.status}${name ? ` ${name}` : ''}`)
  }
  return {
    raw,
    now,
    async json<T>(url: string, request: Request = {}): Promise<T> {
      const res = await raw(url, request)
      let text: string
      try { text = await readText(res) } catch {
        // the service took the request: what it wrote may be there, although its answer did not arrive whole
        const read = (request.method ?? (request.json === undefined && request.form === undefined && request.body === undefined ? 'GET' : 'POST')) === 'GET'
        throw new DeliveryError('unreachable', 'The connection dropped while the service was answering.', read ? 'yes' : 'maybe')
      }
      if (!text.trim()) return {} as T
      try { return JSON.parse(text) as T } catch { throw new DeliveryError('bad_answer', 'The service sent an answer that could not be read.', 'maybe') }
    },
  }
}
