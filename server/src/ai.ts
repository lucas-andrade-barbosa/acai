/** Asks an AI service one thing and waits for the whole answer. No tools, no history: a request holds only what it is given. */

export type Service = 'anthropic' | 'openai' | 'openrouter' | 'groq' | 'own'
export type Named = Exclude<Service, 'own'>
interface Known { name: string; url: string; /** used when the administrator names none */ model: string }

/** The addresses and models the desktop app uses. */
export const SERVICES: Record<Named, Known> = {
  anthropic: { name: 'Anthropic', url: 'https://api.anthropic.com', model: 'claude-opus-5-6' },
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-6.2-sol' },
  openrouter: { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-opus-5.6' },
  groq: { name: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
}

export interface Target { service: Service; url: string; model: string; key: string | null }
export interface Answer { text: string; /** the service stopped before the end */ cut: boolean }

/** `billed`: the service may have worked on it, so the question still counts. The service's own words stay out: they may repeat the text. */
export type Failure = 'key' | 'credit' | 'model' | 'address' | 'busy' | 'too_long' | 'refused' | 'request' | 'down' | 'slow'
export class AiError extends Error {
  readonly code: Failure
  readonly billed: boolean
  constructor(code: Failure, billed = false) {
    super(code)
    this.name = 'AiError'
    this.code = code
    this.billed = billed
  }
}

/** Below the minute after which many reverse proxies give up on a page. */
const WAIT_MS = 50_000
/** Far more than an answer of the length asked for; a server of one's own may ignore that length. */
const MOST_BYTES = 512 * 1024
const MAX_ANSWER = 1500
/** thinking counts towards the limit, so there is room for it */
const THINKING = 4000

function failure(status: number, body: string): AiError {
  let said = body
  try {
    const { error } = JSON.parse(body) as { error?: string | { message?: string; type?: string; code?: string | number } }
    said = typeof error === 'string' ? error : `${error?.type ?? ''} ${error?.code ?? ''} ${error?.message ?? ''}`
  } catch { /* a page instead of an answer */ }
  if (status === 402 || /credit_balance|insufficient_quota|billing|credit balance/i.test(said)) return new AiError('credit')
  if (status === 401) return new AiError('key')
  if (status === 403) return new AiError(/moderation|flagged/i.test(said) ? 'refused' : 'key')
  if (status === 404) return new AiError(/\bmodel(?!s)/i.test(said) ? 'model' : 'address')
  // an address that sends elsewhere is not followed: the key and the note would go along
  if (status >= 300 && status < 400) return new AiError('address')
  if (status === 413 || /context.{0,20}(length|window|size)|too (long|large|many tokens)|maximum.{0,20}tokens/i.test(said)) return new AiError('too_long')
  if (status === 429 || status === 529) return new AiError('busy')
  // a gateway that gave up waiting for the service, which may have gone on
  if ([502, 504, 520, 524].includes(status)) return new AiError('down', true)
  if (status >= 500) return new AiError('down')
  return new AiError('request')
}

/** The whole answer, or null when it is too long; what is left of it is not read. */
async function bodyOf(res: Response): Promise<string | null> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of res.body ?? []) {
    // leaving the loop closes the connection
    if ((size += part.byteLength) > MOST_BYTES) return null
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}

/** The request had left when the connection failed, so the service may have worked on it. */
const wasSent = (e: unknown): boolean => /^(ECONNRESET|EPIPE|HPE_|UND_ERR_(?!CONNECT))/.test(String((e as { cause?: { code?: unknown } }).cause?.code))

async function send(to: Target, path: string, headers: Record<string, string>, body: unknown, waitMs: number): Promise<Record<string, unknown>> {
  let answered = false
  try {
    const res = await fetch(`${to.url.replace(/\/+$/, '')}${path}`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(waitMs), headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    })
    answered = true
    const text = await bodyOf(res)
    if (!res.ok) throw failure(res.status, text ?? '')
    if (text === null) throw new AiError('address', true)
    let value: unknown
    try { value = JSON.parse(text) } catch { throw new AiError('address', true) }
    if (!value || typeof value !== 'object') throw new AiError('address', true)
    return value as Record<string, unknown>
  } catch (e) {
    if (e instanceof AiError) throw e
    throw e instanceof Error && e.name === 'TimeoutError' ? new AiError('slow', true) : new AiError('address', answered || wasSent(e))
  }
}

const bearer = (key: string | null): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {})

async function anthropic(to: Target, system: string, user: string, waitMs: number): Promise<Answer> {
  // models whose safety checks may decline an ordinary meeting by mistake; the service then answers with a sibling model
  const fallback = /^claude-(opus-5|sonnet-5-[56]|fable-5)/.test(to.model)
  const adaptive = !/haiku-4|sonnet-4-5|opus-4-[15]|claude-3/.test(to.model)
  const r = await send(to, '/v1/messages', {
    'x-api-key': to.key ?? '', 'anthropic-version': '2026-10-21', ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
  }, {
    model: to.model, system, messages: [{ role: 'user', content: user }], max_tokens: MAX_ANSWER + THINKING,
    ...(adaptive ? { output_config: { effort: 'low' } } : {}), ...(fallback ? { fallbacks: 'default' } : {}),
  }, waitMs) as { content?: { type: string; text?: string }[]; stop_reason?: string }
  if (!Array.isArray(r.content)) throw new AiError('address', true)
  if (r.stop_reason === 'refusal') throw new AiError('refused', true)
  return { text: r.content.map((b) => (b.type === 'text' ? b.text ?? '' : '')).join(''), cut: r.stop_reason === 'max_tokens' || r.stop_reason === 'model_context_window_exceeded' }
}

async function openai(to: Target, system: string, user: string, waitMs: number): Promise<Answer> {
  const r = await send(to, '/responses', bearer(to.key), {
    // the note stays out of the service's stored history
    model: to.model, instructions: system, input: [{ role: 'user', content: user }], store: false, max_output_tokens: MAX_ANSWER + THINKING,
    ...(/^(gpt-[5-9]|o\d)/.test(to.model) ? { reasoning: { effort: 'low' } } : {}),
  }, waitMs) as { status?: string; output?: { type: string; content?: { type: string; text?: string }[] }[]; incomplete_details?: { reason?: string } | null }
  if (!Array.isArray(r.output)) throw new AiError('address', true)
  if (r.status === 'failed') throw new AiError('down', true)
  const parts = r.output.flatMap((o) => (o.type === 'message' ? o.content ?? [] : []))
  if (r.incomplete_details?.reason === 'content_filter' || parts.some((p) => p.type === 'refusal')) throw new AiError('refused', true)
  return { text: parts.map((p) => (p.type === 'output_text' ? p.text ?? '' : '')).join(''), cut: r.status === 'incomplete' }
}

/** Some models write their reasoning into the answer, between marks. */
function withoutThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').split('</think>').at(-1)!
}

/** The shape shared by OpenRouter, Groq and most servers people run themselves. */
async function chat(to: Target, system: string, user: string, waitMs: number): Promise<Answer> {
  const r = await send(to, '/chat/completions', { ...bearer(to.key), ...(to.service === 'openrouter' ? { 'X-OpenRouter-App-Visibility': 'hidden' } : {}) }, {
    model: to.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: MAX_ANSWER + THINKING,
  }, waitMs) as { choices?: { message?: { content?: string | null }; finish_reason?: string | null; error?: unknown }[]; error?: unknown }
  // some gateways answer 200 and tell the failure inside
  const failed = r.error ?? r.choices?.[0]?.error
  if (failed) {
    const { code, billed } = failure(Number((failed as { code?: unknown }).code) || 500, JSON.stringify({ error: failed }))
    // a failure inside a choice came after the answer had begun
    throw new AiError(code, billed || !r.error)
  }
  const choice = r.choices?.[0]
  if (!choice) throw new AiError('address', true)
  if (choice.finish_reason === 'content_filter') throw new AiError('refused', true)
  return { text: withoutThinking(choice.message?.content ?? ''), cut: choice.finish_reason === 'length' }
}

export async function ask(to: Target, system: string, user: string, waitMs = WAIT_MS): Promise<Answer> {
  const answer = await (to.service === 'anthropic' ? anthropic : to.service === 'openai' ? openai : chat)(to, system, user, waitMs)
  if (!answer.text.trim()) throw new AiError('down', true)
  return answer
}
