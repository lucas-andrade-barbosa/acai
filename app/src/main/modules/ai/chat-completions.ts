import { AppError } from '@shared/contract'
import { EFFORTS, knownEfforts, type Effort } from '@shared/ai-models'
import { apiError, events, interrupted, listed, parseArgs, request, sendWithLess } from './http'
import { roomFor, type Adapter, type Endpoint, type Exchange, type Listed, type StartOptions, type StepReply } from './types'

type Message =
  | { role: 'system' | 'user'; content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] }
  | { role: 'assistant'; content: string | Part[] | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: unknown }[]; [reasoning: string]: unknown }
  | { role: 'tool'; tool_call_id: string; content: string }
/** Mistral's reasoning models send the content as parts while they think */
interface Part { type?: string; text?: string; thinking?: unknown[] }
interface Delta { content?: string | Part[] | null; reasoning_content?: string | null; reasoning_details?: unknown[]; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[] }
interface Chunk { choices?: { delta?: Delta; finish_reason?: string | null; error?: { message?: string; code?: number } }[]; error?: { message?: string; code?: number | string } | string }

/** The chat completions shape shared by OpenRouter, Groq, Ollama, LM Studio, vLLM and many others. */
export const chatCompletions = (to: Endpoint, sent: (effort: Effort) => object = (effort) => ({ reasoning_effort: effort })): Adapter => ({
  start: (o) => new ChatExchange(to, o, sent),
  async models(signal) {
    const data = await listed<Entry>(to, await request(to, '/models', { method: 'GET', signal }))
    // a list that tells of some says of the others that they have none
    const tells = data.some((m) => effortsIn(m))
    // Google names its models `models/…` in this list
    return data.filter((m) => m.capabilities?.completion_chat !== false).map((m) => ({ id: m.id.replace(/^models\//, ''), name: m.name ?? m.id.replace(/^models\//, ''), efforts: effortsIn(m) ?? (tells && !m.reasoning ? [] : null) }))
  },
})
interface Entry { id: string; name?: string; capabilities?: { /** Grok */ reasoning_effort?: string[] | null; /** Mistral */ completion_chat?: boolean } | null; /** OpenRouter; `null` means every level */ reasoning?: { supported_efforts?: string[] | null } | null }
function effortsIn({ capabilities, reasoning }: Entry): Effort[] | undefined {
  if (Array.isArray(capabilities?.reasoning_effort)) return knownEfforts(capabilities.reasoning_effort)
  if (reasoning?.supported_efforts === null) return [...EFFORTS]
  return reasoning?.supported_efforts && knownEfforts(reasoning.supported_efforts)
}

/** OpenRouter has one field for the effort of every maker's models. */
export const openrouter = (to: Endpoint): Adapter => chatCompletions(to, (effort) => ({ reasoning: { effort } }))

/** more than this many, and asking about each would hold up the list */
const MOST_SHOWN = 40
/** What it said, by server and model, so that opening the menu does not ask about each one again. */
const told = new Map<string, { until: number; efforts: Effort[] }>()
const TOLD_MS = 60 * 60_000
/** Ollama, which says how a model can think only when asked about that one. */
export const ollama = (to: Endpoint): Adapter => {
  const shared = chatCompletions(to), root: Endpoint = { ...to, url: to.url.replace(/\/v1\/*$/, '') }
  return {
    ...shared,
    async models(signal) {
      const all = await shared.models(signal)
      return Promise.all(all.map(async (m, i): Promise<Listed> => {
        if (i >= MOST_SHOWN) return m
        const key = `${root.url} ${m.id}`, known = told.get(key)
        if (known && known.until > Date.now()) return { ...m, efforts: known.efforts }
        const about = await request(root, '/api/show', { signal, body: { model: m.id } }).then((r) => r.json(), () => null) as { thinking?: { values?: unknown[] } } | null
        // not known, and asked again the next time
        if (!about) return m
        const efforts = knownEfforts(about.thinking?.values ?? [])
        told.set(key, { until: Date.now() + TOLD_MS, efforts })
        return { ...m, efforts }
      }))
    },
  }
}

class ChatExchange implements Exchange {
  private messages: Message[]
  private json: boolean
  /** the effort the person chose, until the service refuses it */
  private picked: boolean
  constructor(private to: Endpoint, private o: StartOptions, private sent: (effort: Effort) => object) {
    this.json = !!o.json
    this.picked = o.picked
    this.messages = [
      ...(o.system ? [{ role: 'system' as const, content: o.system }] : []),
      ...o.messages.map((m): Message => m.role === 'assistant' ? { role: 'assistant', content: m.content }
        : { role: 'user', content: m.images?.length ? [...m.images.map((i) => ({ type: 'image_url' as const, image_url: { url: `data:${i.mime};base64,${i.base64}` } })), { type: 'text', text: m.content }] : m.content }),
    ]
  }

  answer(results: Parameters<Exchange['answer']>[0]): void {
    for (const r of results) this.messages.push({ role: 'tool', tool_call_id: r.id, content: r.failed ? `Error: ${r.text}` : r.text })
  }

  private async open(): Promise<Response> {
    const { model, tools, maxTokens, effort, picked, signal } = this.o
    const send = () => request(this.to, '/chat/completions', { signal, body: {
      model, messages: this.messages, stream: true,
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input } })) } : {}),
      ...(this.picked ? this.sent(effort) : {}),
      ...(maxTokens ? { max_tokens: roomFor(maxTokens, picked ? effort : 'low') } : {}),
      ...(this.json ? { response_format: { type: 'json_object' } } : {}),
    } })
    return sendWithLess(send, {
      // some servers do not know this field; the prompt asks for JSON as well
      shape: () => this.json && !(this.json = false),
      effort: () => this.picked && !(this.picked = false),
      without: this.o.withoutEffort,
    })
  }

  async step(): Promise<StepReply> {
    const { signal, onText } = this.o
    const res = await this.open()
    let text = '', thought = '', finish: string | null = null
    const calls = new Map<number, { id: string; name: string; args: string; extra?: unknown }>()
    const reasoning: unknown[] = []
    let pondered: Part | undefined
    for await (const raw of events(this.to.name, res, signal)) {
      const chunk = raw as Chunk
      const failed = chunk.error ?? chunk.choices?.[0]?.error
      if (failed) throw typeof failed === 'string' ? apiError(this.to, 500, failed) : apiError(this.to, Number(failed.code) || 500, failed.message ?? '')
      const choice = chunk.choices?.[0]
      if (!choice) continue
      const piece = choice.delta?.content
      let said = typeof piece === 'string' ? piece : ''
      if (Array.isArray(piece)) for (const part of piece) {
        if (part.type === 'text') said += part.text ?? ''
        // to be sent back as it came, or the next step of a tool call is worse or refused
        else if (part.type === 'thinking') pondered = { ...pondered, ...part, thinking: [...(pondered?.thinking ?? []), ...(part.thinking ?? [])] }
      }
      if (said) { text += said; onText(said) }
      if (choice.delta?.reasoning_details) reasoning.push(...choice.delta.reasoning_details)
      thought += choice.delta?.reasoning_content ?? ''
      for (const [i, c] of (choice.delta?.tool_calls ?? []).entries()) {
        const at = c.index ?? calls.size + i
        const call = calls.get(at) ?? { id: '', name: '', args: '' }
        if (c.id) call.id = c.id
        if (c.function?.name) call.name = c.function.name
        call.args += c.function?.arguments ?? ''
        // Gemini signs its reasoning here and refuses the next step without it
        if (c.extra_content) call.extra = c.extra_content
        calls.set(at, call)
      }
      if (choice.finish_reason) finish = choice.finish_reason
    }
    if (!finish) throw interrupted(this.to.name)
    if (finish === 'content_filter') throw new AppError('ai_refused', `${this.to.name}: the model declined to answer`)
    // a cut answer can end in half a call that still parses
    const asked = finish === 'length' ? [] : [...calls.values()].filter((c) => c.name).map((c, i) => ({ ...c, id: c.id || `call_${this.messages.length}_${i}` }))
    this.messages.push({
      role: 'assistant', content: pondered ? [pondered, ...(text ? [{ type: 'text', text }] : [])] : text || null, ...(reasoning.length ? { reasoning_details: reasoning } : {}),
      // DeepSeek, Kimi and others refuse the next step of a tool call without the reasoning that led to it
      ...(thought && asked.length ? { reasoning_content: thought } : {}),
      ...(asked.length ? { tool_calls: asked.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.args || '{}' }, ...(c.extra ? { extra_content: c.extra } : {}) })) } : {}),
    })
    return { text, calls: asked.map((c) => ({ id: c.id, name: c.name, ...parseArgs(c.args) })), stopped: finish === 'length' ? 'length' : 'end' }
  }
}
