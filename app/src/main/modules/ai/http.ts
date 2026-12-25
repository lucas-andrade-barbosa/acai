import { setTimeout as sleep } from 'node:timers/promises'
import { AppError } from '@shared/contract'
import type { Endpoint, NoEffort } from './types'

const RETRY = new Set([408, 409, 429, 500, 502, 503, 504, 529])
const ATTEMPTS = 3
/** a local server may need minutes to load a model before its first byte */
const IDLE_MS = 5 * 60_000

/** Turns a failed answer into an error a person can act on. `detail` is the provider's own words, without the key if it repeats it. */
export function apiError({ name, secret }: Endpoint, status: number, detail: string, type = ''): AppError {
  const text = (secret ? detail.replaceAll(secret, '•••') : detail).replace(/\s+/g, ' ').trim().slice(0, 300)
  const say = (code: string, what: string) => new AppError(code, text ? `${name}: ${what} (${text})` : `${name}: ${what}`)
  if (/subscription_sharing_usage_limit/.test(type)) return say('ai_limit', 'the plan has reached its limit')
  if (/subscription_sharing_user_not_eligible|chatpass_/.test(type)) return say('ai_plan', 'this plan cannot be used here')
  // Grok and Gemini answer a wrong key with 400
  if (status === 401 || (status === 400 && /api[ _-]?key (is )?(not valid|invalid)|(incorrect|invalid) api[ _-]?key|API_KEY_INVALID|valid api[ _-]?key|invalid auth key/i.test(`${type} ${text}`))) return say('ai_key', 'the key was refused')
  if (status === 403) return /moderation|flagged/i.test(text) ? say('ai_refused', 'the text was refused') : say('ai_forbidden', 'the request is not allowed')
  if (status >= 300 && status < 400) return say('ai_address', 'the address sends to another one')
  if (status === 402 || /credit_balance|insufficient_quota|billing|credit balance/i.test(`${type} ${text}`)) return say('ai_credit', 'there is no credit left')
  // OpenRouter: the address and the model are right, but the model reads no pictures or calls no tools
  if (status === 404 && /no endpoints found that support/i.test(text)) return say('ai_refused_request', 'the request was not accepted')
  if (status === 404) return /\bmodel(?!s)/i.test(`${type} ${text}`) ? say('ai_model', 'this model was not found') : say('ai_address', 'nothing answers at this address')
  if (status === 413 || /context.{0,20}(length|window|size)|too (long|large|many tokens)|maximum.{0,20}tokens/i.test(text)) return say('ai_too_long', 'the text is too long for this model')
  if (status === 429) return say('ai_busy', 'too many requests')
  if (status >= 500) return say('ai_down', 'the service is unavailable')
  return say('ai_refused_request', 'the request was not accepted')
}
export const offline = (name: string): AppError => new AppError('ai_offline', `${name}: no connection`)
/** The list in an answer to "which models"; anything else means the address is not that of an API. */
export async function listed<T>(to: Endpoint, res: Response, field = 'data'): Promise<T[]> {
  const list = (await res.json().catch(() => null) as Record<string, unknown> | null)?.[field]
  if (!Array.isArray(list)) throw apiError(to, 404, '')
  return list as T[]
}
export const interrupted = (name: string): AppError => new AppError('ai_interrupted', `${name}: the answer was cut off`)

function parseError(body: string): { detail: string; type: string } {
  try {
    type Answer = { error?: string | { message?: string; type?: string; code?: string | number } }
    const answer = JSON.parse(body) as Answer | Answer[]
    // Gemini puts it in a list
    const e = (Array.isArray(answer) ? answer[0] : answer)?.error
    if (typeof e === 'string') return { detail: e, type: '' }
    return { detail: e?.message ?? '', type: `${e?.type ?? ''} ${e?.code ?? ''}` }
  } catch { return { detail: '', type: '' } }
}

/** Sends a request, retrying what may pass on a second try. Aborting rejects with the signal's reason. */
export async function request(to: Endpoint, path: string, init: { method?: string; body?: unknown; signal: AbortSignal }): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let wait = 400 * 3 ** (attempt - 1)
    try {
      const res = await fetch(`${to.url.replace(/\/+$/, '')}${path}`, {
        method: init.method ?? 'POST', signal: init.signal, redirect: 'manual',
        headers: { ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...(to.key ? { authorization: `Bearer ${to.key}` } : {}), ...to.headers },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      // a web page where an API should be
      if (res.ok && /text\/html/.test(res.headers.get('content-type') ?? '')) throw apiError(to, 404, '')
      if (res.ok) return res
      const { detail, type } = parseError(await res.text())
      const error = apiError(to, res.status, detail, type)
      if (attempt >= ATTEMPTS || !RETRY.has(res.status) || error.code === 'ai_credit' || error.code === 'ai_limit') throw error
      const after = Number(res.headers.get('retry-after'))
      if (after > 20) throw error
      if (after > 0) wait = after * 1000
    } catch (e) {
      if (init.signal.aborted) throw init.signal.reason
      if (e instanceof AppError) throw e
      if (attempt >= ATTEMPTS) throw offline(to.name)
    }
    await sleep(wait, undefined, { signal: init.signal })
  }
}

/** What the app gives up when a request is not accepted. Each drop says whether there was anything to give up. */
interface Less {
  /** the field that asks for JSON */
  shape?: () => boolean
  effort: () => boolean
  /** the service accepted the request only without the effort */
  without(why: NoEffort): void
}
/**
 * Sends, and each time the request is not accepted gives up one more of what a service may not take. The person chose the
 * effort, so it goes last, unless the refusal is about it. At most three requests.
 */
export async function sendWithLess(send: () => Promise<Response>, { shape = () => false, effort, without }: Less): Promise<Response> {
  let why: NoEffort | null = null
  for (;;) {
    try {
      const res = await send()
      if (why) without(why)
      return res
    } catch (e) {
      if (!(e instanceof AppError) || e.code !== 'ai_refused_request') throw e
      const aboutShape = /response_format|json|schema/i.test(e.message)
      // the words may stand in the name of a model too, as in `kimi-k2-thinking`
      const first = !aboutShape && /(?<![-/:a-z])(effort|reasoning|thinking)/i.test(e.message)
      if (first && effort()) {
        // one that does not go together with tools is taken without them
        why = /effort/i.test(e.message) && !/\btools?\b|function/i.test(e.message) ? 'refused' : 'unsure'
      } else if (shape()) {
        // the effort alone was not what stood in the way
        if (why) why = 'unsure'
      } else if (effort()) why = 'unsure'
      else throw e
    }
  }
}

/** The JSON payloads of a server-sent event stream. */
export async function* events(name: string, res: Response, signal: AbortSignal): AsyncGenerator<Record<string, unknown>> {
  if (!res.body) throw interrupted(name)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      let timer: NodeJS.Timeout | undefined
      const idle = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(interrupted(name)), IDLE_MS) })
      const { done, value } = await Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer))
      buffer += value ?? ''
      const lines = buffer.split(/\r?\n/)
      buffer = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data) continue
        if (data === '[DONE]') return
        let parsed: unknown
        try { parsed = JSON.parse(data) } catch { continue }
        if (parsed && typeof parsed === 'object') yield parsed as Record<string, unknown>
      }
      if (done) return
    }
  } catch (e) {
    if (signal.aborted) throw signal.reason
    throw e instanceof AppError ? e : interrupted(name)
  } finally { void reader.cancel().catch(() => undefined) }
}

export function parseArgs(raw: string): { input: unknown; broken?: string } {
  if (!raw.trim()) return { input: {} }
  try { return { input: JSON.parse(raw) as unknown } } catch { return { input: null, broken: raw.slice(0, 2000) } }
}
