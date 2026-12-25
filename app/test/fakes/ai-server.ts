import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** What the pretend service does with one request. */
export type Reply =
  | { text?: string; calls?: { name: string; input: unknown }[]; thinking?: boolean; stop?: 'end' | 'length' | 'refused' | 'window'; /** drops the connection after this many pieces */ cutAfter?: number; /** waits between pieces */ slowMs?: number; /** does not end the answer before this resolves: the text is all sent */ hold?: Promise<unknown>; /** sends one byte at a time */ bytes?: boolean; /** reports a failure after this many pieces */ failAfter?: number }
  | { status: number; type?: string; message: string; retryAfter?: number }
export interface Seen { method: string; path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }

/** A local server that answers in the wire format of the Anthropic Messages, OpenAI Responses and chat completions APIs. */
export async function fakeAiServer(script: Reply[] | ((seen: Seen) => Reply) = []) {
  const seen: Seen[] = []
  const queue = Array.isArray(script) ? [...script] : null
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d: Buffer) => { raw += d.toString() })
    req.on('end', () => {
      const at: Seen = { method: req.method!, path: req.url!.split('?')[0]!, headers: req.headers, body: raw ? JSON.parse(raw) as Record<string, unknown> : {} }
      const wrong = complaint(at)
      if (wrong) { res.writeHead(wrong.status, { 'content-type': wrong.body.startsWith('<') ? 'text/html' : 'application/json', ...(wrong.status === 302 ? { location: '/v1' } : {}) }); return res.end(wrong.body) }
      if (at.path.endsWith('/models')) return sendModels(at, res)
      seen.push(at)
      const reply = queue ? queue.shift() ?? { text: 'OK' } : (script as (s: Seen) => Reply)(at)
      if ('status' in reply) {
        res.writeHead(reply.status, { 'content-type': 'application/json', ...(reply.retryAfter ? { 'retry-after': String(reply.retryAfter) } : {}) })
        return res.end(JSON.stringify(at.path.endsWith('/messages') ? { type: 'error', error: { type: reply.type ?? 'api_error', message: reply.message } } : { error: { message: reply.message, type: reply.type ?? null, code: reply.type ?? null } }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const frames = at.path.endsWith('/messages') ? messages(reply, at) : at.path.endsWith('/responses') ? responses(reply, at) : completions(reply, at)
      void stream(res, frames, reply, at.path)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen,
    push: (...r: Reply[]) => { queue?.push(...r) }, pending: () => queue?.length ?? 0, drop: () => { queue?.shift() },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

const PATHS = /^(\/v1)?\/(messages|responses|chat\/completions|models)$/
/** What the real services refuse: unknown paths, missing headers and schemas outside what they support. */
function complaint(at: Seen): { status: number; body: string } | null {
  if (at.path.startsWith('/moved/')) return { status: 302, body: '' }
  if (at.path.startsWith('/page/')) return { status: 200, body: '<html>hello</html>' }
  if (!PATHS.test(at.path)) return { status: 404, body: '404 page not found' }
  if (!at.path.endsWith('/messages')) return null
  const no = (message: string) => ({ status: 400, body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }) })
  if (!at.path.startsWith('/v1/') || !at.headers['anthropic-version'] || !at.headers['x-api-key'] || at.headers.authorization) return no('bad path or headers')
  if (at.body.temperature !== undefined || at.body.thinking !== undefined) return no('unsupported parameter')
  for (const t of (at.body.tools ?? []) as { input_schema: Record<string, unknown> }[]) if (t.input_schema.type !== 'object' || ['oneOf', 'anyOf', 'allOf'].some((k) => k in t.input_schema)) return no('input_schema does not support oneOf, allOf, or anyOf at the top level')
  const format = JSON.stringify((at.body.output_config as { format?: unknown } | undefined)?.format ?? null)
  return /"(oneOf|minimum|maximum|minLength|maxLength|minItems|maxItems|pattern)":/.test(format) ? no('output_config.format.schema: unsupported keyword') : null
}

async function stream(res: ServerResponse, frames: string[], r: Ok, path: string) {
  for (const [i, f] of frames.entries()) {
    if (r.failAfter !== undefined && i >= r.failAfter) {
      const e = { type: 'overloaded_error', message: 'too busy' }
      res.end(path.endsWith('/messages') ? `event: error\ndata: ${JSON.stringify({ type: 'error', error: e })}\n\n` : path.endsWith('/responses') ? `data: ${JSON.stringify({ type: 'error', code: 'server_error', message: e.message })}\n\n` : `data: ${JSON.stringify({ error: { message: e.message, code: 502 } })}\n\n`)
      return
    }
    if (r.bytes) { for (const b of Buffer.from(f)) res.write(Buffer.of(b)); await new Promise((resolve) => setTimeout(resolve, 0)); continue }
    if (r.cutAfter !== undefined && i >= r.cutAfter) { res.destroy(); return }
    // the last pieces are the end of the answer
    if (r.hold && i === frames.length - 2) await r.hold
    if (res.destroyed) return
    res.write(f)
    await new Promise((resolve) => setTimeout(resolve, r.slowMs ?? 0))
  }
  res.end()
}
function sendModels(at: Seen, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'application/json' })
  const ids = at.headers['x-api-key'] ? ['claude-opus-5-6', 'claude-haiku-5-5'] : ['gpt-6.2-sol', 'gpt-6-luna', 'text-embedding-3-large', 'gemma4:e4b']
  res.end(JSON.stringify(at.headers['x-api-key']
    ? { data: ids.map((id) => ({ type: 'model', id, display_name: id.toUpperCase(), created_at: '2026-01-01T00:00:00Z' })), has_more: false, first_id: ids[0], last_id: ids.at(-1) }
    : { object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }))
}
type Ok = Exclude<Reply, { status: number }>
const pieces = (t = ''): string[] => t.match(/[\s\S]{1,7}/g) ?? []
let n = 0

function messages(r: Ok, at: Seen): string[] {
  const out: string[] = []
  const send = (type: string, data: object) => out.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  send('message_start', { message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: at.body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
  let index = 0
  if (r.thinking) {
    send('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } })
    send('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'signed-thought' } })
    send('content_block_stop', { index: index++ })
  }
  if (r.text) {
    send('content_block_start', { index, content_block: { type: 'text', text: '' } })
    for (const p of pieces(r.text)) send('content_block_delta', { index, delta: { type: 'text_delta', text: p } })
    send('content_block_stop', { index: index++ })
  }
  for (const c of r.calls ?? []) {
    send('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${++n}`, name: c.name, input: {} } })
    for (const p of pieces(JSON.stringify(c.input))) send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: p } })
    send('content_block_stop', { index: index++ })
  }
  const stop = r.stop === 'refused' ? 'refusal' : r.stop === 'length' ? 'max_tokens' : r.stop === 'window' ? 'model_context_window_exceeded' : r.calls ? 'tool_use' : 'end_turn'
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } })
  send('message_stop', {})
  return out
}

function responses(r: Ok, at: Seen): string[] {
  const out: string[] = []
  const send = (type: string, data: object) => out.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  const output: object[] = []
  send('response.created', { response: { id: `resp_${++n}`, status: 'in_progress' } })
  if (r.thinking) output.push({ type: 'reasoning', id: `rs_${++n}`, summary: [], encrypted_content: 'sealed-thought' })
  if (r.text) {
    for (const p of pieces(r.text)) send(r.stop === 'refused' ? 'response.refusal.delta' : 'response.output_text.delta', { delta: p, output_index: output.length, content_index: 0 })
    output.push({ type: 'message', id: `msg_${++n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: r.text, annotations: [] }] })
  }
  for (const c of r.calls ?? []) output.push({ type: 'function_call', id: `fc_${++n}`, call_id: `call_${n}`, name: c.name, arguments: JSON.stringify(c.input), status: 'completed' })
  const cut = r.stop === 'length'
  send(cut ? 'response.incomplete' : 'response.completed', { response: { id: `resp_${n}`, model: at.body.model, status: cut ? 'incomplete' : 'completed', incomplete_details: cut ? { reason: 'max_output_tokens' } : null, output } })
  return out
}

function completions(r: Ok, at: Seen): string[] {
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: at.body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  const out = [': waiting\n\n', chunk({ role: 'assistant', content: '' })]
  for (const p of pieces(r.text)) out.push(chunk({ content: p }))
  for (const [index, c] of (r.calls ?? []).entries()) {
    out.push(chunk({ tool_calls: [{ index, id: `call_${++n}`, type: 'function', function: { name: c.name, arguments: '' } }] }))
    for (const p of pieces(JSON.stringify(c.input))) out.push(chunk({ tool_calls: [{ index, function: { arguments: p } }] }))
  }
  out.push(chunk({}, r.stop === 'refused' ? 'content_filter' : r.stop === 'length' ? 'length' : r.calls ? 'tool_calls' : 'stop'), 'data: [DONE]\n\n')
  return out
}
