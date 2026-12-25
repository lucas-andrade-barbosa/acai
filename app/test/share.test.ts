import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { notesContract } from '@shared/contracts/notes'
import { shareContract } from '@shared/contracts/share'
import { markdownToDoc } from '@shared/doc'
import notesModule from '@main/modules/notes'
import shareModule from '@main/modules/share'
import { call, serverAddress } from '@main/modules/share/client'
import { testHost } from './helpers'
import { accept, localServer, type LocalServer } from './server'

const PASSWORD = 'test-password-only'
let t: ReturnType<typeof testHost>
let server: LocalServer
let invite: string

beforeEach(async () => {
  server = await localServer()
  invite = server.workspace('Equipe', 'ana@example.com')
  t = testHost([notesModule, shareModule])
}, 30_000)
afterEach(async () => { await t.dispose(); await server.close() })

const api = () => t.client(shareContract)
const save = async (input: Parameters<ReturnType<typeof api>['save']>[0]) => (await api().save(input))!
const notes = () => t.client(notesContract)

async function signedIn() {
  await api().connect({ url: server.url })
  return api().useLink({ link: invite, name: 'Ana', password: PASSWORD })
}
async function noteWith(text: string) {
  const note = await notes().create({ title: 'Plano' })
  await notes().setUserDoc({ id: note.id, doc: markdownToDoc(text) })
  t.host.db.run(`INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES ('s1', :id, 'mic', 1000, 2000, 'fala gravada', 1)`, { id: note.id })
  return note.id
}
/** The text of the page behind a public link, or its status when it does not open. */
const page = async (url: string): Promise<string | number> => {
  const r = await fetch(url, { redirect: 'manual' })
  return r.status === 200 ? r.text() : r.status
}

describe('server connection', () => {
  it('asks for https anywhere but this computer', () => {
    expect(serverAddress('acai.example.org/anything?x=1', false)).toBe('https://acai.example.org')
    expect(serverAddress('http://localhost:8787', false)).toBe('http://localhost:8787')
    for (const bad of ['http://acai.example.org', 'ftp://example.org', 'https://user:pw@example.org', 'file:///etc', ''])
      expect(() => serverAddress(bad, false)).toThrow()
    expect(() => serverAddress('https://acai.example.org', true)).toThrow(/Demo mode/)
  })

  it('reads again when the connection it reused had just been closed, but never writes twice', async () => {
    let requests = 0
    const flaky = createServer((req, res) => { if (++requests % 2) req.socket.destroy(); else res.end('{"ok":true}') })
    await new Promise<void>((resolve) => flaky.listen(0, '127.0.0.1', resolve))
    const target = { url: `http://127.0.0.1:${(flaky.address() as AddressInfo).port}`, token: null }
    await expect(call(target, 'GET', '/x')).resolves.toEqual({ ok: true })
    await expect(call(target, 'POST', '/x', {})).rejects.toMatchObject({ code: 'server_offline' })
    expect(requests).toBe(3)
    flaky.closeAllConnections()
    flaky.close()
  })

  it('signs in with an invitation and keeps the token out of reach of the interface', async () => {
    const status = await signedIn()
    expect(status).toMatchObject({ url: server.url, user: { email: 'ana@example.com' }, workspaces: [{ name: 'Equipe', role: 'owner' }] })
    const token = JSON.parse(t.host.secrets.get('share.token')!).token as string
    expect(JSON.stringify([status, t.host.db.all('SELECT * FROM share_account'), t.host.settings.all(), t.sent])).not.toContain(token)
    expect((await api().signOut()).user).toBeNull()
    expect(t.host.secrets.get('share.token')).toBeNull()
    await expect(server.api('GET', '/api/v1/me', token)).rejects.toThrow('401')
    expect((await api().signIn({ email: 'ana@example.com', password: PASSWORD })).user?.name).toBe('Ana')
  })

  it('refuses a link that belongs to another server, and a wrong password', async () => {
    await api().connect({ url: server.url })
    await expect(api().useLink({ link: 'https://evil.example/invite?token=AAAAAAAAAAAAAAAAAAAAAAAA' })).rejects.toMatchObject({ code: 'server_other_link' })
    await expect(api().signIn({ email: 'ana@example.com', password: 'nope' })).rejects.toMatchObject({ code: 'server_wrong_credentials' })
  })
})

// these wait for the real upload that happens a few seconds after the last edit, against a real server
describe('sharing a note', { timeout: 20_000 }, () => {
  it('keeps the expiry date exactly when asked to', async () => {
    const workspaceId = (await signedIn()).workspaces[0]!.id
    const id = await noteWith('texto')
    const { expiresAt } = await save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 7 })
    expect(expiresAt).toBeGreaterThan(Date.now())
    expect((await save({ noteId: id, workspaceId, visibility: 'workspace', expiresInDays: 'keep' })).expiresAt).toBe(expiresAt)
  })

  it('lists who was invited from outside, and gives access back after a renewal', async () => {
    const workspaceId = (await signedIn()).workspaces[0]!.id
    const noteId = await noteWith('texto')
    expect(await api().guests({ noteId, workspaceId })).toEqual([])
    await save({ noteId, workspaceId, visibility: 'private', expiresInDays: 7 })
    const token = (JSON.parse(t.host.secrets.get('share.token')!) as { token: string }).token
    const [{ id }] = await server.api<[{ id: string }]>('GET', '/api/v1/shares', token)
    const { link } = await server.api<{ link: string }>('POST', `/api/v1/shares/${id}/guests`, token, { email: 'cliente@example.org' })
    expect(await api().guests({ noteId, workspaceId })).toEqual([{ email: 'cliente@example.org', paused: false }])
    // the date passes and a new one is chosen
    await server.api('PUT', `/api/v1/shares/${id}`, token, { expiresAt: Date.now() + 500 })
    await new Promise((done) => setTimeout(done, 700))
    await server.api('PUT', `/api/v1/shares/${id}`, token, { expiresAt: null })
    expect(await api().guests({ noteId, workspaceId })).toEqual([{ email: 'cliente@example.org', paused: true }])
    expect((await fetch(link)).status).toBe(404)
    await api().resumeGuests({ noteId, workspaceId })
    expect((await fetch(link)).status).toBe(200)
    await server.stop()
    expect(await api().guests({ noteId, workspaceId })).toBeNull()
  })

  it('lets someone demoted to viewer take back what they shared, and nothing more', async () => {
    const owner = await accept(server, invite, 'Dona')
    const [{ id: workspaceId }] = (await server.api<{ workspaces: [{ id: string }] }>('GET', '/api/v1/me', owner.token)).workspaces
    const { link } = await server.api<{ link: string }>('POST', `/api/v1/workspaces/${workspaceId}/invites`, owner.token, { email: 'bia@example.com', role: 'member' })
    await api().connect({ url: server.url })
    const me = (await api().useLink({ link, name: 'Bia', password: PASSWORD })).user!
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
    await server.api('PATCH', `/api/v1/workspaces/${workspaceId}/members/${me.id}`, owner.token, { role: 'viewer' })
    const base = { noteId: id, workspaceId, expiresInDays: 'keep' as const }
    await expect(save({ ...base, visibility: 'workspace', transcript: true })).rejects.toMatchObject({ code: 'server_forbidden' })
    await expect(save({ ...base, visibility: 'public', transcript: true })).rejects.toMatchObject({ code: 'server_forbidden' })
    const narrowed = await save({ ...base, visibility: 'private', transcript: false })
    expect([narrowed.visibility, narrowed.transcript, narrowed.stale]).toEqual(['private', false, false])
    expect(await page(url)).not.toContain('texto')
  })

  it('shares without the transcript unless asked, follows edits and ends with the note', async () => {
    const workspaceId = (await signedIn()).workspaces[0]!.id
    const id = await noteWith('Orçamento **aprovado**')
    const shared = await save({ noteId: id, workspaceId, visibility: 'public' })
    expect(shared).toMatchObject({ visibility: 'public', transcript: false, stale: false, pendingRemoval: false })
    expect(await page(shared.url)).toContain('<strong>aprovado</strong>')
    expect(await page(shared.url)).not.toContain('fala gravada')

    await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
    expect(await page(shared.url)).toContain('fala gravada')

    await notes().setUserDoc({ id, doc: markdownToDoc('Orçamento revisto') })
    expect((await api().get({ noteId: id }))?.stale).toBe(true)
    await expect.poll(() => page(shared.url), { timeout: 10_000 }).toContain('Orçamento revisto')

    await notes().trash({ ids: [id] })
    await expect.poll(() => page(shared.url), { timeout: 10_000 }).not.toContain('revisto')
    await expect.poll(() => api().get({ noteId: id })).toBeNull()
  })

  it('keeps a revocation made offline until the server hears it', async () => {
    const workspaceId = (await signedIn()).workspaces[0]!.id
    const id = await noteWith('segredo comercial')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    await server.stop()
    expect(await api().remove({ noteId: id })).toMatchObject({ pendingRemoval: true })
    await server.start()
    expect(await page(url)).toContain('segredo')
    await api().signIn({ email: 'ana@example.com', password: PASSWORD })
    await expect.poll(() => api().get({ noteId: id }), { timeout: 10_000 }).toBeNull()
    expect(await page(url)).not.toContain('segredo')
  })

  it('forgets a link revoked on the server', async () => {
    const workspaceId = (await signedIn()).workspaces[0]!.id
    const id = await noteWith('texto')
    await save({ noteId: id, workspaceId, visibility: 'workspace' })
    const token = JSON.parse(t.host.secrets.get('share.token')!).token as string
    const [mine] = await server.api<{ id: string }[]>('GET', '/api/v1/shares', token)
    await server.api('DELETE', `/api/v1/shares/${mine!.id}`, token)
    await notes().setUserDoc({ id, doc: markdownToDoc('outro texto') })
    await expect.poll(() => api().get({ noteId: id }), { timeout: 10_000 }).toBeNull()
  })
})
