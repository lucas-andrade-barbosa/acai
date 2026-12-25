import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ToolCallSeen { method: string; params: Record<string, unknown>; headers: IncomingMessage['headers'] }
export type Answer = Record<string, unknown> | { error: { code: number; message: string; data?: unknown } } | ((res: ServerResponse, id: number) => void)
export interface Script {
  tools?: unknown[]
  /** what a tool gives back; a function takes over the whole answer, to hang, lie or break off */
  answer?: (name: string, args: Record<string, unknown>) => Answer
  /** the same for any other request */
  other?: (method: string, params: Record<string, unknown>) => Answer | undefined
  /** asks for this header */
  key?: [name: string, value: string]
  /** speaks only the version with sessions */
  before?: boolean
}
const text = (t: string) => ({ content: [{ type: 'text', text: t }] })
export const says = text

/** A server of the Model Context Protocol on this computer, which does what the test tells it, also what no honest one would. */
export async function fakeToolServer(script: Script) {
  const seen: ToolCallSeen[] = []
  const now = { ...script }
  const sessions = new Set<string>()
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d: Buffer) => { raw += d.toString() })
    req.on('end', () => {
      const { id, method = '', params = {} } = (raw ? JSON.parse(raw) : {}) as { id: number; method: string; params: Record<string, unknown> }
      seen.push({ method, params, headers: req.headers })
      const send = (status: number, body: unknown, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body === undefined ? '' : JSON.stringify(body)) }
      const give = (a: Answer) => (typeof a === 'function' ? a(res, id) : send(200, { jsonrpc: '2.0', id, ...('error' in a ? a : { result: a }) }))
      if (now.key && req.headers[now.key[0].toLowerCase()] !== now.key[1]) return send(401, { error: 'no' })
      const session = String(req.headers['mcp-session-id'] ?? '')
      if (now.before) {
        if (method === 'initialize') { const made = `s-${sessions.size + 1}`; sessions.add(made); return send(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } }, { 'mcp-session-id': made }) }
        if (!session) return send(400, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Bad Request: Server not initialized' } })
        if (!sessions.has(session)) return send(404, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } })
        if (id === undefined) return send(202, undefined)
      }
      const other = now.other?.(method, params)
      if (other) return give(other)
      if (method === 'tools/list') return give({ tools: now.tools ?? [] })
      if (method === 'tools/call') return give(now.answer?.(String(params.name), params.arguments as Record<string, unknown>) ?? text('ok'))
      send(404, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen, now, sessions,
    calls: () => seen.filter((s) => s.method === 'tools/call').map((s) => ({ name: s.params.name, args: s.params.arguments })),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
