/**
 * Providers are tested over real sockets: a local server answers in the service's place, from the same stand-in the
 * provider ships for demo runs, and records every request so a test can check the contract.
 */
import { setSystemLocale } from '@main/language'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectorsContract } from '@shared/contracts/connectors'
import { markdownToDoc } from '@shared/doc'
import type { MainModule } from '@main/core/module'
import { connectorsModule } from '@main/modules/connectors'
import { modules } from '@main/modules/connectors/registry'
import type { Connectors } from '@main/modules/connectors/service'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { testHost } from '../helpers'

export interface Seen { method: string; host: string; path: string; query: URLSearchParams; headers: Record<string, string>; body: string; json: any }
type Answer = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } | 'hang' | 'cut' | null

export async function fakeServer() {
  const seen: Seen[] = []
  const state: { override: ((r: Seen) => Answer) | null } = { override: null }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      // the path starts with the host the provider really meant
      const [, host = '', ...rest] = (req.url ?? '/').split('/')
      const url = new URL(`https://${host}/${rest.join('/')}`)
      const body = Buffer.concat(chunks).toString('utf8')
      let json: unknown
      try { json = JSON.parse(body) } catch { json = undefined }
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]))
      const request: Seen = { method: req.method ?? 'GET', host: url.host, path: url.pathname, query: url.searchParams, headers, body, json }
      seen.push(request)
      let answer = state.override?.(request) ?? null
      if (answer === 'hang') { req.socket.destroy(); return }
      // the service accepts and the connection drops before its answer is whole
      if (answer === 'cut') { res.writeHead(201, { 'content-type': 'application/json', 'content-length': '100' }); res.write('{"id":', () => req.socket.destroy()); return }
      for (const m of modules) {
        if (answer) break
        answer = m.fake?.({ method: request.method, url, headers, body }) ?? null
      }
      answer ??= { status: 404, json: { message: 'no stand-in' } }
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...answer.headers })
      res.end(answer.status === 204 ? undefined : answer.text ?? JSON.stringify(answer.json ?? {}))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    seen, state,
    http: (url: string, init?: RequestInit) => { const u = new URL(url); return fetch(`${base}/${u.host}${u.pathname}${u.search}`, init) },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

/** An app with the connectors pointed at the fake server, and one finished meeting note. */
export async function setup(extra: MainModule[] = []) {
  // what these tests read is in Portuguese, whatever the language of the computer they run on
  setSystemLocale('pt-BR')
  const server = await fakeServer()
  const folder = mkdtempSync(join(tmpdir(), 'acai-out-'))
  const clock = { at: Date.now() }
  const t = testHost([notesModule, oauthModule, connectorsModule({ http: server.http, now: () => clock.at, open: () => undefined, pickFolder: async () => folder }), ...extra])
  const notes = t.host.ctx('test').use('notes')
  const note = notes.create({ title: 'Kickoff Aurora' })
  notes.update(note.id, {
    aiDoc: markdownToDoc('## Decisões\n\n- Começar em **março**\n\n- [ ] Enviar proposta\n- [x] Marcar sala'),
    userDoc: markdownToDoc('Cliente prefere quinta.'),
  })
  notes.setPeople(note.id, [{ name: 'Eu Mesmo', email: 'eu@exemplo.com.br', isMe: true }, { name: 'Marina Alves', email: 'marina@cliente.com.br' }])
  t.host.db.run(`INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES ('s1', :id, 'system', 'Marina', 65000, 68000, 'Fechado para março.')`, { id: note.id })
  await t.host.start()
  const service = t.host.ctx('test').use('connectors') as Connectors
  const api = t.client(connectorsContract)
  return {
    t, api, service, server, folder, clock, noteId: note.id, notes,
    /** sends and waits until the queue is quiet */
    async send(connectionId: string, action: string, options: Record<string, string> = {}, include = { summary: true, notes: true, transcript: false, people: true }) {
      const { hash } = await api.preview({ noteId: note.id, connectionId, action, options, include })
      const { deliveryId } = await api.send({ noteId: note.id, connectionId, action, options, include, previewHash: hash })
      await service.idle()
      return (await api.delivery({ id: deliveryId }))!
    },
    async dispose() {
      await t.dispose()
      await server.close()
      rmSync(folder, { recursive: true, force: true })
    },
  }
}
export type World = Awaited<ReturnType<typeof setup>>
