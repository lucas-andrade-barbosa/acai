import { AppError } from '@shared/contract'
import { knownEfforts } from '@shared/ai-models'
import { chatCompletions } from './chat-completions'
import { openaiEfforts } from './efforts'
import { apiError, events, interrupted, listed, parseArgs, request, sendWithLess } from './http'
import { roomFor, type Adapter, type Endpoint, type Exchange, type StartOptions, type StepReply } from './types'

type Item = Record<string, unknown> & { type?: string }
interface ResponseBody { status?: string; output?: Item[]; error?: { message?: string; code?: string } | null; incomplete_details?: { reason?: string } | null }

/** OpenAI's own service. Its current models only call tools through the Responses API, so this does not use chat completions. */
export const openai = (to: Endpoint): Adapter => ({
  start: (o) => new ResponsesExchange(to, o),
  async models(signal) {
    const all = await chatCompletions(to).models(signal)
    return all.filter((m) => /^(gpt-|o\d)/.test(m.id) && !/audio|realtime|transcribe|tts|image|search|instruct|live|codex|cyber/.test(m.id))
  },
})

/** OpenAI's service on the person's own ChatGPT plan: the same requests, a list of models of its own. */
export const chatgpt = (to: Endpoint): Adapter => ({
  start: (o) => new ResponsesExchange(to, o, true),
  async models(signal) {
    const all = await listed<{ slug: string; display_name?: string; visibility?: string; supported_reasoning_levels?: { effort?: string }[] }>(to, await request(to, '/models', { method: 'GET', signal }), 'models')
    return all.filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, name: m.display_name ?? m.slug, efforts: m.supported_reasoning_levels && knownEfforts(m.supported_reasoning_levels.map((l) => l.effort)) }))
  },
})

class ResponsesExchange implements Exchange {
  private input: Item[]
  private shaped: boolean
  /** the effort the person chose, until the service refuses it */
  private picked: boolean
  constructor(private to: Endpoint, private o: StartOptions, private plan = false) {
    this.shaped = !!o.json
    this.picked = o.picked
    this.input = o.messages.map((m) => ({
      role: m.role,
      content: m.role === 'user' && m.images?.length
        ? [...m.images.map((i) => ({ type: 'input_image', image_url: `data:${i.mime};base64,${i.base64}` })), { type: 'input_text', text: m.content }] : m.content,
    }))
  }

  answer(results: Parameters<Exchange['answer']>[0]): void {
    for (const r of results) this.input.push({ type: 'function_call_output', call_id: r.id, output: r.failed ? `Error: ${r.text}` : r.text })
  }

  async step(): Promise<StepReply> {
    const { model, system, tools, maxTokens, effort, json, signal, onText } = this.o
    const accepted = openaiEfforts(model)
    const functions = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input, strict: false }))
    const send = () => request(this.to, '/responses', { signal, body: {
      model, input: this.input, stream: true,
      // notes stay out of the provider's stored history
      store: false,
      ...(system ? { instructions: system } : {}),
      // nothing is stored there, so the reasoning to send back with a tool's result has to come in full
      ...((this.o.picked ? this.picked : accepted.includes(effort)) ? { reasoning: { effort } } : {}),
      ...(tools.length && (this.o.picked || accepted.length) ? { include: ['reasoning.encrypted_content'] } : {}),
      // a plan has limits of its own, and its service takes fewer fields
      ...(maxTokens && !this.plan ? { max_output_tokens: roomFor(maxTokens, effort) } : {}),
      // on a plan, functions are only taken inside a namespace
      ...(tools.length ? { tools: this.plan ? [{ type: 'namespace', name: 'acai', description: 'Tools of the Açaí app.', tools: functions }] : functions } : {}),
      ...(json && this.shaped ? { text: { format: { type: 'json_schema', name: json.name, schema: json.schema, strict: false } } } : {}),
    } })
    const res = await sendWithLess(send, {
      // a plan may not take a shape for the answer; the prompt asks for it as well
      shape: () => this.plan && this.shaped && !(this.shaped = false),
      effort: () => this.picked && !(this.picked = false),
      without: this.o.withoutEffort,
    })
    let text = '', refused = false
    let final: ResponseBody | null = null
    for await (const e of events(this.to.name, res, signal)) {
      if (e.type === 'response.output_text.delta') { text += String(e.delta); onText(String(e.delta)) }
      else if (e.type === 'response.refusal.delta') refused = true
      else if (e.type === 'error') throw apiError(this.to, 500, String(e.message ?? ''), String(e.code ?? ''))
      else if (e.type === 'response.failed') { const { error } = e.response as ResponseBody; throw apiError(this.to, 500, error?.message ?? '', error?.code ?? '') }
      else if (e.type === 'response.completed' || e.type === 'response.incomplete') final = e.response as ResponseBody
    }
    if (!final) throw interrupted(this.to.name)
    if (refused || final.incomplete_details?.reason === 'content_filter') throw new AppError('ai_refused', `${this.to.name}: the model declined to answer`)
    const output = final.output ?? []
    // reasoning items go back untouched, or the next step fails
    this.input.push(...output)
    const cut = final.status === 'incomplete'
    const calls = cut ? [] : output.filter((i) => i.type === 'function_call').map((i) => ({ id: String(i.call_id), name: String(i.name), ...parseArgs(String(i.arguments ?? '')) }))
    return { text, calls, stopped: cut ? 'length' : 'end' }
  }
}
