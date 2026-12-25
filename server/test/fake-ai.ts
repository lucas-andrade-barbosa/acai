import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Seen { path: string; headers: Record<string, string | string[] | undefined>; body: any; raw: string }
export type Say = { text?: string; stop?: 'length' | 'refused'; status?: number; error?: { message: string; type?: string; code?: string | number }; location?: string; page?: boolean; hang?: boolean; /** the connection is cut before, or in the middle of, the answer */ cut?: 'before' | 'within'; before?: () => void | Promise<void> }

/** A stand-in for the AI services, speaking the three shapes they use. It answers what `say` holds and keeps what it was sent. */
export async function fakeAi() {
  const seen: Seen[] = []
  const state: { say: Say } = { say: { text: 'ok' } }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8'), path = req.url!, { say } = state
      seen.push({ path, headers: req.headers, raw, body: raw ? JSON.parse(raw) : null })
      const reply = (status: number, value: unknown, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof value === 'string' ? value : JSON.stringify(value)) }
      if (say.hang) return
      await say.before?.()
      if (say.cut === 'before') return res.destroy()
      if (say.cut) { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' }); res.write('{'); setTimeout(() => res.destroy(), 20); return }
      if (say.location) return reply(302, '', { location: say.location })
      if (say.page) return reply(200, '<html>hello</html>')
      if (say.status) return reply(say.status, { error: say.error ?? { message: 'no' } })
      const text = say.text ?? ''
      if (path.endsWith('/messages')) return reply(200, { type: 'message', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text }], stop_reason: say.stop === 'length' ? 'max_tokens' : say.stop === 'refused' ? 'refusal' : 'end_turn' })
      if (path.endsWith('/responses')) return reply(200, {
        status: say.stop === 'length' ? 'incomplete' : 'completed', incomplete_details: say.stop === 'length' ? { reason: 'max_output_tokens' } : null,
        output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: say.stop === 'refused' ? [{ type: 'refusal', refusal: 'no' }] : [{ type: 'output_text', text }] }],
      })
      if (path.endsWith('/chat/completions')) return reply(200, { ...(say.error ? { error: say.error } : {}), choices: [{ message: { role: 'assistant', content: text }, finish_reason: say.stop === 'length' ? 'length' : say.stop === 'refused' ? 'content_filter' : 'stop' }] })
      return reply(404, '404 page not found')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    say(next: Say) { state.say = next },
    close: () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) },
  }
}
export type FakeAi = Awaited<ReturnType<typeof fakeAi>>
