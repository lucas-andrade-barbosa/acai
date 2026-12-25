import { request } from 'node:http'
import { connect, createServer, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apiContract } from '@shared/contracts/api'
import aiModule from '@main/modules/ai'
import notesModule from '@main/modules/notes'
import profileModule from '@main/modules/profile'
import tasksModule from '@main/modules/tasks'
import { apiModule } from '@main/modules/api'
import { SAMPLE } from '@main/modules/notes/sample'
import { LINGER, MAX_BODY, MAX_IDLE, sameToken } from '@main/modules/api/http'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import type { CalendarEvent } from '@shared/types'
import type { MainModule } from '@main/core/module'
import { testHost } from './helpers'

const freePort = (): Promise<number> => new Promise((resolve) => {
  const s = createServer()
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) })
})

interface Answer { status: number; headers: Record<string, unknown>; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any
/** `node:http`, so that the test decides the `Host` and `Origin` headers. */
function call(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string; address?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: opts.address ?? '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers, agent: false }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (d: string) => { text += d })
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text ? JSON.parse(text) : null }))
    })
    req.on('error', reject)
    req.end(opts.body)
  })
}

function app(extra: MainModule[] = []) {
  const copied: string[] = []
  const host = testHost([notesModule, apiModule((text) => { copied.push(text) }), ...extra])
  const ctx = host.host.ctx('test')
  return { ...host, ctx, copied, api: host.client(apiContract), service: ctx.use('notes') }
}

let t: ReturnType<typeof app>
let port: number
let token: string
async function turnOn(on = t, writes = false): Promise<void> {
  port = await freePort()
  on.ctx.settings.set('api.port', port)
  on.ctx.settings.set('api.allowWrites', writes)
  on.ctx.settings.set('api.enabled', true)
  expect(await on.api.status()).toMatchObject({ running: true, error: '', url: `http://127.0.0.1:${port}` })
  token = await on.api.token()
}
const get = (path: string) => call(port, path, { headers: { authorization: `Bearer ${token}` } })
const send = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(port, path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })

beforeEach(() => { t = app() })
afterEach(() => t.dispose())

describe('the door', () => {
  it('gives the profile only when the person lets it be read', async () => {
    const on = app([aiModule, profileModule])
    try {
      await turnOn(on, true)
      on.ctx.settings.set('profile.name', 'Joana Prado'); on.ctx.settings.set('profile.people', [{ name: 'Rui', about: 'sócio' }])
      expect(await get('/v1/profile')).toMatchObject({ status: 403, body: { error: { code: 'profile_disabled' } } })
      on.ctx.settings.set('api.readProfile', true)
      expect((await get('/v1/profile')).body.profile).toEqual({ name: 'Joana Prado', role: '', company: '', work: '', people: [{ name: 'Rui', about: 'sócio' }], words: [] })
      expect((await send('PATCH', '/v1/profile', {})).status).toBe(405)
    } finally { await on.dispose() }
  })
  it('lists the tasks of the notes, nearest date first, without the trash and the sample', async () => {
    const on = app([tasksModule])
    try {
      await turnOn(on)
      const note = on.service.create({ title: 'Obra' }), trashed = on.service.create({}), sample = on.service.create({ ...SAMPLE })
      on.service.setPeople(note.id, [{ name: 'Ana', email: 'ana@acme.example' }])
      on.service.setUserDoc(note.id, markdownToDoc('- [ ] piso\n- [ ] Ana: tinta\n- [x] luz'))
      for (const n of [trashed, sample]) on.service.setUserDoc(n.id, markdownToDoc('- [ ] de fora'))
      on.service.trash([trashed.id])
      on.host.db.run("UPDATE tasks SET due_at = 86400000 WHERE title = 'Ana: tinta'")
      const { body } = await get('/v1/tasks')
      expect(body.tasks).toMatchObject([
        { title: 'Ana: tinta', done: false, dueAt: '1970-01-02T00:00:00.000Z', noteId: note.id, owner: { name: 'Ana', email: 'ana@acme.example' } }, { title: 'piso', dueAt: null, owner: null },
      ])
      expect(body.tasks).toHaveLength(2)
      expect((await get(`/v1/tasks?status=done&note=${note.id}`)).body.tasks).toMatchObject([{ title: 'luz', done: true }])
      expect((await get(`/v1/tasks?note=${trashed.id}`)).status).toBe(404)
      expect((await get('/v1/tasks?status=all')).status).toBe(400)
    } finally { await on.dispose() }
  })
  it('takes no changes while a backup is being restored', async () => {
    await turnOn(t, true)
    const hold = t.host.db.hold(new Error('restoring'))
    try {
      expect(await send('POST', '/v1/notes', { title: 'no meio' })).toMatchObject({ status: 503, body: { error: { code: 'restoring' } } })
    } finally { hold.release() }
    expect((await send('POST', '/v1/notes', { title: 'depois' })).status).toBe(201)
  })
  it('is closed until turned on, and closes again', async () => {
    await t.host.start()
    expect(await t.api.status()).toMatchObject({ running: false, url: 'http://127.0.0.1:4817' })
    await turnOn()
    expect(token).toMatch(/^acai_[\w-]{43}$/)
    expect((await get('/v1/notes')).status).toBe(200)
    t.ctx.settings.set('api.enabled', false)
    expect(await t.api.status()).toMatchObject({ running: false })
    await expect(get('/v1/notes')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })
  it('listens on this computer only', async () => {
    await turnOn()
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)
    if (lan) await expect(call(port, '/v1/notes', { address: lan.address, headers: { authorization: `Bearer ${token}`, host: `127.0.0.1:${port}` } })).rejects.toThrow()
    expect((await call(port, '/v1/notes', { headers: { authorization: `Bearer ${token}`, host: `localhost:${port}` } })).status).toBe(200)
  })
  it('refuses other hosts, web pages and wrong tokens', async () => {
    await turnOn()
    const auth = { authorization: `Bearer ${token}` }
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', `[::1]:${port}`]) {
      expect((await call(port, '/v1/notes', { headers: { ...auth, host } })).body.error.code).toBe('forbidden_host')
    }
    for (const origin of ['https://evil.example', 'null', `http://127.0.0.1:${port}`]) {
      const answer = await call(port, '/v1/notes', { headers: { ...auth, origin } })
      expect([answer.status, answer.body.error.code, answer.headers['access-control-allow-origin']]).toEqual([403, 'forbidden_origin', undefined])
    }
    expect((await call(port, '/v1/notes', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status).toBe(403)
    for (const authorization of ['', 'Bearer nope', `Basic ${token}`, `Bearer ${token.slice(0, -1)}`]) {
      const answer = await call(port, '/v1/notes', { headers: authorization ? { authorization } : {} })
      expect([answer.status, answer.headers['www-authenticate']]).toEqual([401, 'Bearer'])
    }
    expect([sameToken('a', 'a'), sameToken('a', 'aa')]).toEqual([true, false])
  })
  it('drops the old token when a new one is made, and copies without showing', async () => {
    await turnOn()
    const old = token
    await t.api.copy({ what: 'token' })
    await t.api.copy({ what: 'example' })
    expect(t.copied[0]).toBe(old)
    expect(t.copied[1]).toContain(`Bearer ${old}" "http://127.0.0.1:${port}/v1/notes`)
    expect((await t.api.status()).example).not.toContain(old)
    token = await t.api.regenerate()
    expect(token).not.toBe(old)
    expect((await get('/v1/notes')).status).toBe(200)
    expect((await call(port, '/v1/notes', { headers: { authorization: `Bearer ${old}` } })).status).toBe(401)
    expect(t.host.db.all<{ value: Uint8Array }>('SELECT value FROM secrets').map((r) => Buffer.from(r.value).toString())).not.toContain(token)
  })
  it('lets others in however many connections sit idle', async () => {
    await turnOn()
    const sockets: Socket[] = []
    let closed = 0
    try {
      for (let i = 0; i < MAX_IDLE * 2; i++) {
        const socket = connect(port, '127.0.0.1')
        socket.on('error', () => {}).on('close', () => { closed++ })
        sockets.push(socket)
        await new Promise((resolve) => socket.once('connect', resolve))
      }
      expect((await get('/v1/notes')).status).toBe(200)
      await expect.poll(() => closed).toBeGreaterThanOrEqual(MAX_IDLE)
    } finally { for (const s of sockets) s.destroy() }
  })
  /** what arrives for a request written by hand, from a client that never closes; `closed` settles when the server does */
  function byHand(request: string) {
    const socket = connect(port, '127.0.0.1')
    let got = ''
    socket.setEncoding('utf8')
    socket.on('error', () => {}).on('data', (d: string) => { got += d })
    const closed = new Promise<number>((resolve) => { const from = Date.now(); socket.on('close', () => resolve(Date.now() - from)) })
    socket.write(request)
    return { socket, got: () => got, closed, whole: () => expect.poll(() => got.endsWith('\r\n0\r\n\r\n'), { timeout: 5000 }).toBe(true) }
  }
  const head = (line: string, more = '') => `${line}\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\n${more}\r\n`
  /** the body put together again from its chunks, which are plain text here */
  const unchunked = (got: string) => got.slice(got.indexOf('\r\n\r\n') + 4).split('\r\n').filter((_, i) => i % 2 === 1).join('')

  it('leaves the closing to a client that asks for it, so a large answer arrives whole', async () => {
    await turnOn()
    const { id } = t.service.create({ title: 'Obra' })
    t.service.update(id, { userDoc: markdownToDoc('telhado '.repeat(20_000)) })
    const ask = head(`GET /v1/notes/${id} HTTP/1.1`, 'Connection: close\r\n')
    const one = byHand(ask)
    try {
      await one.whole()
      expect(one.got()).toContain('Connection: keep-alive')
      expect(unchunked(one.got()).length).toBeGreaterThan(65_536)
      expect(JSON.parse(unchunked(one.got()))).toMatchObject({ id })
      // it never closes, so the server does, a little later
      expect(await one.closed).toBeLessThan(LINGER + 3000)
    } finally { one.socket.destroy() }
    // turning it off, as quitting does, waits for none of them
    const two = byHand(ask)
    try {
      await two.whole()
      t.ctx.settings.set('api.enabled', false)
      expect(await t.api.status()).toMatchObject({ running: false })
      expect(await two.closed).toBeLessThan(LINGER)
    } finally { two.socket.destroy() }
  }, 20_000)
  it('closes at once after answering a client of HTTP/1.0, which is told no length', async () => {
    await turnOn()
    const old = byHand(head('GET /v1/notes HTTP/1.0'))
    try {
      expect(await old.closed).toBeLessThan(LINGER)
      expect(old.got()).toContain('Connection: close')
    } finally { old.socket.destroy() }
  })
  it('refuses a body over the limit that states no length, and goes on answering', async () => {
    await turnOn(t, true)
    const big = 'x'.repeat(MAX_BODY + 1)
    const sent = byHand(`${head('POST /v1/notes HTTP/1.1', 'Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n')}${big.length.toString(16)}\r\n${big}\r\n0\r\n\r\n`)
    try {
      await sent.closed
      expect(sent.got()).toMatch(/^HTTP\/1\.1 413 /)
    } finally { sent.socket.destroy() }
    expect((await get('/v1/notes')).status).toBe(200)
    expect(t.service.list({})).toHaveLength(0)
  })
  it('says when the port is taken, and recovers on another one', async () => {
    const taken = createServer()
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve))
    t.ctx.settings.set('api.port', (taken.address() as { port: number }).port)
    t.ctx.settings.set('api.enabled', true)
    expect(await t.api.status()).toMatchObject({ running: false, error: 'port_in_use' })
    t.ctx.settings.set('api.port', await freePort())
    expect(await t.api.status()).toMatchObject({ running: true, error: '' })
    taken.close()
  })
  it('starts with the app when it was left on', async () => {
    port = await freePort()
    t.ctx.settings.set('api.port', port)
    t.host.db.run("INSERT INTO settings (key, value) VALUES ('api.enabled', 'true')")
    await t.host.start()
    expect(await t.api.status()).toMatchObject({ running: true })
  })
})

describe('reading', () => {
  it('pages, searches and filters notes without skipping any', async () => {
    const folder = t.service.saveFolder({ name: 'Clientes' })
    const sub = t.service.saveFolder({ name: 'Acme', parentId: folder.id })
    for (let i = 0; i < 3; i++) t.service.create({ title: `igual ${i}`, createdAt: 5000 })
    t.service.create({ title: 'Reunião de orçamento', createdAt: 9000, folderId: sub.id })
    const trashed = t.service.create({ title: 'orçamento velho', createdAt: 1 })
    t.service.trash([trashed.id])
    await turnOn()
    const seen: string[] = []
    let cursor = ''
    do {
      const page = (await get(`/v1/notes?limit=2${cursor ? `&cursor=${cursor}` : ''}`)).body
      seen.push(...page.notes.map((n: { title: string }) => n.title))
      cursor = page.nextCursor ?? ''
    } while (cursor)
    expect(seen).toHaveLength(4)
    expect(seen[0]).toBe('Reunião de orçamento')
    expect(new Set(seen).size).toBe(4)
    expect((await get('/v1/notes?q=orcamento')).body.notes.map((n: { title: string }) => n.title)).toEqual(['Reunião de orçamento'])
    expect((await get(`/v1/notes?q=${encodeURIComponent('"(NEAR* OR')}`)).status).toBe(200)
    expect((await get('/v1/notes?q=%2B%2B')).body.notes).toEqual([])
    expect((await get(`/v1/notes?folder=${folder.id}`)).body.notes).toHaveLength(1)
    for (const bad of ['limit=0', 'limit=999', 'cursor=abc']) expect((await get(`/v1/notes?${bad}`)).status).toBe(400)
  })
  it('gives one note, its transcript, folders, tags and people', async () => {
    const note = t.service.create({ title: 'N' })
    t.service.setPeople(note.id, [{ name: 'Ana', email: 'ana@acme.com' }])
    const tag = t.service.saveTag({ name: 'vendas' })
    t.host.db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text, redacted) VALUES ('a', :id, 'mic', 'Ana', 0, 1, 'oi', 0), ('b', :id, 'mic', NULL, 2, 3, 'segredo', 1)", { id: note.id })
    await turnOn()
    expect((await get(`/v1/notes/${note.id}`)).body).toMatchObject({ title: 'N', markdown: '', externalId: null, people: [{ name: 'Ana', email: 'ana@acme.com' }] })
    const lines = (await get(`/v1/notes/${note.id}/transcript`)).body.segments
    expect(lines.map((s: { text: string; redacted: boolean }) => [s.text, s.redacted])).toEqual([['oi', false], ['', true]])
    t.host.db.run("UPDATE segments SET hidden = 1 WHERE id = 'a'")
    expect((await get(`/v1/notes/${note.id}/transcript`)).body.segments).toHaveLength(1)
    expect((await get('/v1/tags')).body.tags).toMatchObject([{ id: tag.id, name: 'vendas' }])
    expect((await get('/v1/people')).body.people).toMatchObject([{ name: 'Ana', company: 'Acme' }])
    expect((await get('/v1/folders')).body.folders).toEqual([])
    t.service.trash([note.id])
    // someone known only from a trashed note is gone with it
    expect((await get('/v1/people')).body.people).toEqual([])
    for (const path of [`/v1/notes/${note.id}`, `/v1/notes/${note.id}/transcript`, '/v1/notes/nope', '/v1/nothing', '/v1/events']) expect((await get(path)).status).toBe(404)
    expect((await send('PUT', `/v1/notes/${note.id}`, {})).status).toBe(405)
  })
  it('does not list or hand out the sample note', async () => {
    const real = t.service.create({ title: 'real' })
    const sample = t.service.create({ title: 'Exemplo', ...SAMPLE })
    await turnOn(t, true)
    expect((await get('/v1/notes')).body.notes.map((n: { id: string }) => n.id)).toEqual([real.id])
    expect((await get('/v1/notes?q=Exemplo')).body.notes).toEqual([])
    for (const path of [`/v1/notes/${sample.id}`, `/v1/notes/${sample.id}/transcript`]) expect((await get(path)).status).toBe(404)
    expect((await send('PATCH', `/v1/notes/${sample.id}`, { title: 'x', updatedAt: sample.updatedAt })).status).toBe(404)
  })
  it('lists calendar events when the calendar feature is there', async () => {
    const event: CalendarEvent = {
      id: 'e1', accountId: 'a', calendarId: 'c', title: 'Demo', startsAt: 2000, endsAt: 3000, allDay: false, location: null, joinUrl: null, description: 'interno',
      seriesId: null, status: 'confirmed', attendees: [{ name: 'Ana', email: 'ana@acme.com', self: false, organizer: true, response: null }],
    }
    const asked: { from: number; to: number }[] = []
    const calendar: MainModule = { id: 'calendar', setup: (ctx) => ctx.provide('calendar', { upcoming: (o) => { asked.push(o); return [event] }, event: () => null, current: () => null }) }
    const other = app([calendar])
    try {
      await turnOn(other)
      const answer = await get('/v1/events?from=1000&to=1970-01-02T00:00:00Z')
      expect(answer.body.events).toMatchObject([{ id: 'e1', title: 'Demo', startsAt: '1970-01-01T00:00:02.000Z', attendees: [{ email: 'ana@acme.com' }] }])
      expect(asked).toEqual([{ from: 1000, to: 86_400_000 }])
      expect((await get('/v1/events?from=5&to=1')).status).toBe(400)
      expect((await get('/v1/events')).status).toBe(200)
    } finally { await other.dispose() }
  })
})

describe('the app lock', () => {
  it('closes reading and writing while locked', async () => {
    let locked = true
    const privacy: MainModule = { id: 'privacy', setup: (ctx) => (ctx.provide as (name: string, value: unknown) => void)('privacy', { locked: () => locked }) }
    const other = app([privacy])
    try {
      const note = other.service.create({ title: 'Segredo' })
      await turnOn(other, true)
      for (const path of ['/v1/notes', `/v1/notes/${note.id}`, `/v1/notes/${note.id}/transcript`, '/v1/people', '/v1/folders', '/v1/tags']) {
        const answer = await get(path)
        expect([answer.status, answer.body.error.code]).toEqual([423, 'locked'])
      }
      expect((await send('POST', '/v1/notes', { title: 'x' })).status).toBe(423)
      expect(other.service.list({})).toHaveLength(1)
      locked = false
      expect((await get(`/v1/notes/${note.id}`)).status).toBe(200)
    } finally { await other.dispose() }
  })
})

describe('a lock that comes while the body is arriving', () => {
  it.each(['POST', 'PATCH'])('still stops a %s', async (method) => {
    let locked = false
    let asked = 0
    const privacy: MainModule = { id: 'privacy', setup: (ctx) => (ctx.provide as (name: string, value: unknown) => void)('privacy', { locked: () => { asked++; return locked } }) }
    const other = app([privacy])
    try {
      const note = other.service.create({ title: 'Antes' })
      await turnOn(other, true)
      const body = JSON.stringify({ title: 'Depois', updatedAt: other.service.get(note.id).updatedAt })
      const path = method === 'POST' ? '/v1/notes' : `/v1/notes/${note.id}`
      const req = request({ host: '127.0.0.1', port, path, method, agent: false, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } })
      const status = new Promise<number>((resolve, reject) => { req.on('response', (res) => { res.resume(); resolve(res.statusCode!) }); req.on('error', reject) })
      req.write(body.slice(0, 5))
      // both checks made before the body is read have passed
      await expect.poll(() => asked).toBe(2)
      locked = true
      req.end(body.slice(5))
      expect(await status).toBe(423)
      expect(other.service.list({}).map((n) => n.title)).toEqual(['Antes'])
    } finally { await other.dispose() }
  })
})

describe('writing', () => {
  it('is refused until allowed', async () => {
    const note = t.service.create({ title: 'N' })
    await turnOn()
    for (const [method, path] of [['POST', '/v1/notes'], ['PATCH', `/v1/notes/${note.id}`]] as const) {
      expect((await send(method, path, { title: 'x' })).body.error.code).toBe('writes_disabled')
    }
    expect(t.service.list({})).toHaveLength(1)
    t.ctx.settings.set('api.allowWrites', true)
    const { updatedAt } = (await get(`/v1/notes/${note.id}`)).body
    expect((await send('PATCH', `/v1/notes/${note.id}`, { updatedAt, title: 'Novo', markdown: '- um\u2028# dois' })).body).toMatchObject({ title: 'Novo', markdown: '- um\n\n# dois' })
  })
  it('does not write over what changed since it was read', async () => {
    const note = t.service.create({ title: 'N' })
    await turnOn(t, true)
    const { updatedAt } = (await get(`/v1/notes/${note.id}`)).body
    expect((await send('PATCH', `/v1/notes/${note.id}`, { markdown: 'sem updatedAt' })).status).toBe(400)
    await new Promise((resolve) => setTimeout(resolve, 5))
    t.service.setUserDoc(note.id, markdownToDoc('o que a pessoa digitou'))
    const answer = await send('PATCH', `/v1/notes/${note.id}`, { updatedAt, markdown: 'do script' })
    expect([answer.status, answer.body.error.code]).toEqual([409, 'conflict'])
    expect(t.service.get(note.id).userText).toBe('o que a pessoa digitou')
    const fresh = (await get(`/v1/notes/${note.id}`)).body.updatedAt
    expect((await send('PATCH', `/v1/notes/${note.id}`, { updatedAt: fresh, markdown: 'do script' })).status).toBe(200)
  })
  it('gives the words of mentions and links to notes, never their ids, and keeps them in lines that come back as they were', async () => {
    const note = t.service.create({ title: 'Obra' }), [ana] = t.service.setPeople(note.id, [{ name: 'Ana Lima', email: 'ana@exemplo.test' }])
    const mention = `[Ana Lima](acai:/person/${ana!.id})`, link = `[Orçamento](acai:/note/${note.id})`
    const typed = `Falar com ${mention} amanhã\n\n- ver ${link}\n- pagar`
    t.service.update(note.id, { userDoc: markdownToDoc(typed), aiDoc: markdownToDoc(`- ${mention} envia`) })
    await turnOn(t, true)
    const read = (await get(`/v1/notes/${note.id}`)).body
    expect(read).toMatchObject({ markdown: 'Falar com Ana Lima amanhã\n\n- ver Orçamento\n- pagar', aiMarkdown: '- Ana Lima envia' })
    // sent back as it was read
    const same = await send('PATCH', `/v1/notes/${note.id}`, { updatedAt: read.updatedAt, markdown: read.markdown })
    expect(same.body.markdown).toBe(read.markdown)
    expect(docToMarkdown(t.service.get(note.id).userDoc)).toBe(typed)
    // and with one line changed and one more
    const more = await send('PATCH', `/v1/notes/${note.id}`, { updatedAt: same.body.updatedAt, markdown: `${read.markdown.replace('pagar', 'pagar hoje')}\n\nFim` })
    expect(more.status).toBe(200)
    expect(docToMarkdown(t.service.get(note.id).userDoc)).toBe(`${typed.replace('pagar', 'pagar hoje')}\n\nFim`)
  })
  it('takes text made to be slow to read', () => {
    const before = Date.now()
    for (const md of ['['.repeat(200_000), '[x]('.repeat(50_000), `# a${' '.repeat(200_000)}b`, '# a\u2028b', '**'.repeat(100_000), '~~a'.repeat(60_000)]) markdownToDoc(md)
    expect(Date.now() - before).toBeLessThan(5_000)
    expect(markdownToDoc('veja [1 e [o site](https://a.example/x) aqui').content![0]!.content!.map((n) => n.text)).toEqual(['veja [1 e ', 'o site', ' aqui'])
  })
  it('creates once per external id, with a transcript', async () => {
    await turnOn(t, true)
    const body = { title: 'Do CRM', markdown: '## Pauta\n\nitem', externalId: 'crm-1', transcript: [{ speaker: 'Ana', text: 'oi' }, { text: 'tchau' }] }
    const first = await send('POST', '/v1/notes', body)
    expect([first.status, first.body.created]).toEqual([201, true])
    const again = await send('POST', '/v1/notes', body)
    expect([again.status, again.body]).toEqual([200, { id: first.body.id, created: false }])
    expect(t.service.list({})).toHaveLength(1)
    expect(t.service.get(first.body.id)).toMatchObject({ source: 'import', userText: 'Pauta\nitem' })
    expect((await get(`/v1/notes/${first.body.id}/transcript`)).body.segments).toMatchObject([{ speaker: 'Ana', startMs: 0, source: 'import' }, { speaker: null, startMs: 1 }])
    expect((await get(`/v1/notes/${first.body.id}`)).body.externalId).toBe('crm-1')
    const dated = await Promise.all([1, 2].map(() => send('POST', '/v1/notes', { title: 'd', createdAt: '2026-01-05T12:00:00Z' })))
    expect(new Set(dated.map((d) => t.service.get(d.body.id).createdAt)).size).toBe(2)
  })
  it('refuses what it cannot take', async () => {
    await turnOn(t, true)
    expect((await send('POST', '/v1/notes', '{')).body.error.code).toBe('invalid_json')
    expect((await send('POST', '/v1/notes', { nope: 1 })).status).toBe(400)
    expect((await send('POST', '/v1/notes', { title: 'x', folderId: 'gone' })).status).toBe(400)
    expect((await send('POST', '/v1/notes', 'title=x', { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await send('POST', '/v1/notes', { title: 'x', markdown: 'a'.repeat(200_001) })).status).toBe(400)
    const huge = await send('POST', '/v1/notes', 'x'.repeat(MAX_BODY + 1)).catch((e: NodeJS.ErrnoException) => ({ status: e.code === 'ECONNRESET' || e.code === 'EPIPE' ? 413 : 0 }))
    expect(huge.status).toBe(413)
    expect(t.service.list({})).toHaveLength(0)
  })
})
