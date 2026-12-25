import { AppError } from '@shared/contract'
import { EFFORTS } from '@shared/ai-models'
import { apiError, events, interrupted, listed, parseArgs, request, sendWithLess } from './http'
import { roomFor, type Adapter, type Endpoint, type Exchange, type StartOptions, type StepReply } from './types'

type Block = Record<string, unknown> & { type: string }
type Message = { role: 'user' | 'assistant'; content: string | Block[] }
const VERSION = '2026-10-21'
/** models whose safety checks may decline an ordinary meeting by mistake; the service then answers with a sibling model */
const HAS_FALLBACK = /^claude-(opus-5|sonnet-5-[56]|fable-5)/
/** errors inside a stream arrive without a status */
const STATUS: Record<string, number> = { invalid_request_error: 400, authentication_error: 401, billing_error: 402, permission_error: 403, not_found_error: 404, request_too_large: 413, rate_limit_error: 429, overloaded_error: 529 }

/** Anthropic's Messages API. */
export const anthropic = (given: Endpoint): Adapter => {
  const to: Endpoint = { ...given, key: null, headers: { 'x-api-key': given.key ?? '', 'anthropic-version': VERSION, ...given.headers } }
  return {
    start: (o) => new MessagesExchange(to, o),
    async models(signal) {
      const data = await listed<{ id: string; display_name?: string; capabilities?: { effort?: Record<string, { supported?: boolean } | boolean | undefined> } | null }>(to, await request(to, '/v1/models?limit=100', { method: 'GET', signal }))
      return data.map((m) => {
        const says = m.capabilities?.effort
        return { id: m.id, name: m.display_name ?? m.id, efforts: says && EFFORTS.filter((e) => (says[e] as { supported?: boolean } | undefined)?.supported) }
      })
    },
  }
}

class MessagesExchange implements Exchange {
  private messages: Message[]
  /** the effort the person chose, until the service refuses it */
  private picked: boolean
  constructor(private to: Endpoint, private o: StartOptions) {
    this.picked = o.picked
    this.messages = o.messages.map((m): Message => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.images?.length ? [...m.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } })), { type: 'text', text: m.content }] : m.content,
    }))
  }

  answer(results: Parameters<Exchange['answer']>[0]): void {
    // all results of one step travel in one message
    this.messages.push({ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text || '(empty)', is_error: r.failed })) })
  }

  async step(): Promise<StepReply> {
    const { model, system, tools, maxTokens, effort, json, signal, onText } = this.o
    const adaptive = () => (this.o.picked ? this.picked : !/haiku-4|sonnet-4-5|opus-4-[15]|claude-3/.test(model))
    const fallback = HAS_FALLBACK.test(model)
    const send = () => request(fallback ? { ...this.to, headers: { ...this.to.headers, 'anthropic-beta': 'server-side-fallback-2026-07-01' } } : this.to, '/v1/messages', { signal, body: {
      model, messages: this.messages, stream: true,
      max_tokens: maxTokens ? roomFor(maxTokens, effort) : roomFor(32_000, effort === 'low' ? 'medium' : effort),
      cache_control: { type: 'ephemeral' },
      ...(system ? { system } : {}),
      ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: toolSchema(t.input) })) } : {}),
      ...(adaptive() || json ? { output_config: { ...(adaptive() ? { effort } : {}), ...(json ? { format: { type: 'json_schema', schema: plainSchema(json.schema) } } : {}) } } : {}),
      ...(fallback ? { fallbacks: 'default' } : {}),
    } })
    const res = await sendWithLess(send, { effort: () => this.picked && !(this.picked = false), without: this.o.withoutEffort })

    const blocks: Block[] = []
    const args = new Map<number, string>()
    let text = '', stop: string | null = null
    for await (const e of events(this.to.name, res, signal)) {
      const i = e.index as number
      if (e.type === 'content_block_start') { blocks[i] = { ...(e.content_block as Block) }; if (blocks[i].type === 'tool_use') args.set(i, '') }
      else if (e.type === 'content_block_delta') {
        const d = e.delta as { type: string; text?: string; partial_json?: string; thinking?: string; signature?: string }
        const b = blocks[i]
        if (!b) continue
        if (d.type === 'text_delta') { b.text = `${String(b.text ?? '')}${d.text}`; text += d.text!; onText(d.text!) }
        else if (d.type === 'input_json_delta') args.set(i, (args.get(i) ?? '') + d.partial_json!)
        else if (d.type === 'thinking_delta') b.thinking = `${String(b.thinking ?? '')}${d.thinking}`
        else if (d.type === 'signature_delta') b.signature = d.signature
      } else if (e.type === 'message_delta') stop = (e.delta as { stop_reason?: string }).stop_reason ?? stop
      else if (e.type === 'error') { const err = e.error as { type?: string; message?: string }; throw apiError(this.to, STATUS[err.type ?? ''] ?? 500, err.message ?? '', err.type) }
    }
    if (!stop) throw interrupted(this.to.name)
    if (stop === 'refusal') throw new AppError('ai_refused', `${this.to.name}: the model declined to answer`)
    if (stop === 'schema_enforcement_failed') throw new AppError('ai_bad_answer', `${this.to.name}: the answer did not have the expected shape`)

    // a cut answer can end in half a call that still parses
    const from = blocks.findLastIndex((b) => b?.type === 'fallback')
    const calls = stop !== 'tool_use' ? [] : [...args].filter(([i]) => i > from).map(([i, raw]) => {
      const parsed = parseArgs(raw)
      blocks[i]!.input = parsed.broken === undefined ? parsed.input : {}
      return { id: String(blocks[i]!.id), name: String(blocks[i]!.name), ...parsed }
    })
    this.messages.push({ role: 'assistant', content: toEcho(blocks.filter(Boolean)) })
    return { text, calls, stopped: stop === 'max_tokens' || stop === 'model_context_window_exceeded' ? 'length' : 'end' }
  }
}

/** When a sibling model took over halfway, what the first one was thinking or calling must not be sent back. */
function toEcho(content: Block[]): Block[] {
  const at = content.findLastIndex((b) => b.type === 'fallback')
  return at < 0 ? content : content.filter((b, i) => i >= at || b.type === 'text')
}

const LIMITS = new Set(['$schema', 'default', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems'])
/** The part of JSON Schema the service can enforce; our own check of the answer covers the rest. */
export function plainSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(plainSchema)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'properties') out[k] = Object.fromEntries(Object.entries(v as object).map(([name, s]) => [name, plainSchema(s)]))
    // "one of these" is refused; "any of these" is the nearest
    else if (!LIMITS.has(k)) out[k === 'oneOf' ? 'anyOf' : k] = plainSchema(v)
  }
  if (out.type === 'object') out.additionalProperties = false
  return out
}

/** Tools of other programs may use alternatives at the top of their schema, which is refused; the tool checks its input itself. */
function toolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { oneOf: _one, anyOf: _any, allOf: _all, ...rest } = schema
  return { ...rest, type: 'object' }
}
