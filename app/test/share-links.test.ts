/** What happens to a link when things go wrong on the way: slow answers, lost answers, signed out, a bad server. */
import { rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { notesContract } from '@shared/contracts/notes'
import { shareContract, shareLabel } from '@shared/contracts/share'
import { lineHref, ownNotesHref } from '@shared/sources'
import { markdownToDoc } from '@shared/doc'
import { privacyContract } from '@shared/contracts/privacy'
import type { Doc } from '@shared/types'
import { apiContract } from '@shared/contracts/api'
import { chatContract } from '@shared/contracts/chat'
import { enhanceContract } from '@shared/contracts/enhance'
import { mcpContract } from '@shared/contracts/mcp'
import aiModule from '@main/modules/ai'
import { apiModule } from '@main/modules/api'
import { Changes as ProgramChanges } from '@main/modules/api/changes'
import chatModule from '@main/modules/chat'
import { Changes as ChatChanges } from '@main/modules/chat/changes'
import enhanceModule from '@main/modules/enhance'
import { fingerprint } from '@main/fingerprint'
import notesModule from '@main/modules/notes'
import { createMask } from '@main/modules/privacy/mask'
import { privacyModule } from '@main/modules/privacy/privacy'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import { defineModule } from '@main/core/module'
import shareModule from '@main/modules/share'
import tasksModule from '@main/modules/tasks'
import { transferModule } from '@main/modules/transfer'
import { createBackup, restoreBackup } from '@main/modules/transfer/backup'
import { between } from './between'
import { fakeAiServer } from './fakes/ai-server'
import { testHost } from './helpers'
import { accept, localServer, type LocalServer } from './server'

const PASSWORD = 'test-password-only'

/** Making a link, and changing one. */
const MAKE = /^PUT .*\/workspaces\/.*\/shares\//, CHANGE = /^PUT \/api\/v1\/shares\//

const freePort = (): Promise<number> => new Promise((resolve) => {
  const s = createServer()
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)) })
})

let t: ReturnType<typeof testHost>
let server: LocalServer
let proxy: Awaited<ReturnType<typeof between>>
let owner: string
let workspaceId: string

const api = () => t.client(shareContract)
const notes = () => t.client(notesContract)
const save = async (input: Parameters<ReturnType<typeof api>['save']>[0]) => (await api().save(input))!
const links = () => server.api<{ id: string; visibility: string; workspaceId: string; hasTranscript: boolean }[]>('GET', '/api/v1/shares', owner)
const label = async (noteId: string) => { const s = await api().get({ noteId }); return s && shareLabel(s) }
const flush = () => t.host.ctx('test').use('shareLinks').flush()
const signIn = () => api().signIn({ email: 'ana@example.com', password: PASSWORD })
const sent = (match: RegExp) => expect.poll(() => proxy.seen.some((line) => match.test(line)), { timeout: 10_000 }).toBe(true)

beforeEach(async () => {
  server = await localServer()
  owner = (await accept(server, server.workspace('Equipe', 'ana@example.com'), 'Ana')).token
  workspaceId = (await server.api<{ workspaces: [{ id: string }] }>('GET', '/api/v1/me', owner)).workspaces[0].id
  proxy = await between(() => server.url)
  t = testHost([notesModule, shareModule])
  await api().connect({ url: proxy.url })
  await signIn()
}, 30_000)
afterEach(async () => { await t.dispose(); await proxy.close(); await server.close() }, 30_000)

async function noteWith(text: string): Promise<string> {
  const note = await notes().create({ title: 'Plano' })
  await notes().setUserDoc({ id: note.id, doc: markdownToDoc(text) })
  return note.id
}
/** The text of the page behind a public link. One that does not open asks to sign in: 303, whether it exists or not. */
const page = async (url: string): Promise<string | number> => {
  const r = await fetch(url, { redirect: 'manual' })
  return r.status === 200 ? r.text() : r.status
}
const summary = (noteId: string, text: string): Doc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [
    { type: 'text', text: `${text} ` },
    { type: 'text', text: '02:13', marks: [{ type: 'link', attrs: { href: lineHref(noteId, 'segment-1') } }] },
    { type: 'text', text: ' ✎', marks: [{ type: 'link', attrs: { href: ownNotesHref(noteId) } }] },
  ] }],
})

// against a real server, through a proxy, with the real delays before an upload
describe('a link when the answer is slow or lost', { timeout: 30_000 }, () => {
  it('stays stopped when stop is pressed while an edit is uploading', async () => {
    const id = await noteWith('primeira versão')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    const release = proxy.gate(/^PUT /)
    await notes().setUserDoc({ id, doc: markdownToDoc('segunda versão') })
    await sent(/^PUT /)
    const stopped = api().remove({ noteId: id })
    release()
    expect(await stopped).toBeNull()
    expect(await links()).toEqual([])
    expect(await page(url)).toBe(303)
  })

  it('stays stopped when the note is trashed during the first upload', async () => {
    const id = await noteWith('texto')
    const release = proxy.gate(MAKE)
    const saving = api().save({ noteId: id, workspaceId, visibility: 'public' })
    await sent(MAKE)
    await notes().trash({ ids: [id] })
    release()
    await saving
    await expect.poll(links, { timeout: 10_000 }).toEqual([])
    await expect.poll(() => api().get({ noteId: id })).toBeNull()
  })

  it('says once that a link was made, when the server has it and someone else can open it', async () => {
    const told: string[] = []
    t.host.ctx('test').bus.on('note.shared', ({ id }) => { told.push(id) })
    const noteId = await noteWith('Primeira versão.')
    const wanted = { noteId, workspaceId, transcript: false, expiresInDays: null, people: [] }
    await save({ ...wanted, visibility: 'private' })
    expect(told).toEqual([])
    proxy.lose = CHANGE
    await save({ ...wanted, visibility: 'workspace' })
    expect(told).toEqual([])
    proxy.lose = null
    await flush()
    await expect.poll(() => told).toEqual([noteId])
    await notes().setUserDoc({ id: noteId, doc: markdownToDoc('Segunda versão.') })
    await flush()
    await save({ ...wanted, visibility: 'public' })
    await new Promise((r) => setTimeout(r, 20))
    expect(told).toEqual([noteId])
  })

  it('knows whether someone else can open the link, also before the server heard that it was closed', async () => {
    const noteId = await noteWith('Primeira versão.')
    const others = () => t.host.ctx('test').use('shareLinks').openToOthers(noteId)
    const wanted = { noteId, workspaceId, transcript: false, expiresInDays: null, people: [] }
    expect(others()).toBe(false)
    await save({ ...wanted, visibility: 'public' })
    expect(others()).toBe(true)
    proxy.refuse = CHANGE
    await save({ ...wanted, visibility: 'private' })
    expect(others()).toBe(false)
    proxy.refuse = null
    await save({ ...wanted, visibility: 'workspace' })
    expect(others()).toBe(true)
    t.host.db.run('UPDATE share_links SET expires_at = 1')
    expect(others()).toBe(false)
    t.host.db.run('UPDATE share_links SET expires_at = NULL')
    proxy.refuse = /^DELETE /
    await api().remove({ noteId })
    expect(others()).toBe(false)
  })

  it('keeps track of a first link whose answer was lost, and removes it with the note', async () => {
    const id = await noteWith('texto')
    proxy.lose = MAKE
    expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ url: '', visibility: 'public', confirmed: false, pendingRemoval: false })
    expect(await label(id)).toBe('maybe.public')
    expect(await links()).toHaveLength(1)
    proxy.lose = null
    await notes().trash({ ids: [id] })
    await expect.poll(links, { timeout: 10_000 }).toEqual([])
    await expect.poll(() => api().get({ noteId: id })).toBeNull()
  })

  it('learns the address of a lost link, and what a lost change did', async () => {
    const id = await noteWith('texto')
    proxy.lose = MAKE
    await save({ noteId: id, workspaceId, visibility: 'workspace' })
    proxy.lose = null
    await signIn()
    await expect.poll(async () => (await api().get({ noteId: id }))?.url, { timeout: 10_000 }).toContain('/s/')

    proxy.lose = CHANGE
    await save({ noteId: id, workspaceId, visibility: 'public' })
    proxy.lose = null
    await signIn()
    await expect.poll(() => label(id), { timeout: 10_000 }).toBe('public')
  })

  it('remembers the old workspace’s link until the server has removed it', async () => {
    const invite = server.workspace('Outra', 'ana@example.com')
    await server.api('POST', '/api/v1/auth/accept-invite', undefined, { token: new URL(invite).searchParams.get('token'), password: PASSWORD })
    await signIn()
    const other = (await api().status()).workspaces.find((w) => w.name === 'Outra')!.id
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    proxy.refuse = /^DELETE /
    const moved = await save({ noteId: id, workspaceId: other, visibility: 'public' })
    expect(moved).toMatchObject({ workspaceId: other, pendingRemoval: false, others: [{ visibility: 'public', pendingRemoval: true, signedOut: false }] })
    expect(await page(url)).toContain('texto')
    proxy.refuse = null
    await signIn()
    await expect.poll(() => page(url), { timeout: 10_000 }).toBe(303)
    expect((await links()).map((l) => l.workspaceId)).toEqual([other])
    await expect.poll(() => api().get({ noteId: id })).toMatchObject({ others: [], confirmed: true })
  })

  it('keeps showing a link that only signing in can stop', async () => {
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    await api().signOut()
    expect(await api().get({ noteId: id })).toMatchObject({ signedOut: true, pendingRemoval: false, url, account: 'ana@example.com' })
    await notes().trash({ ids: [id] })
    await expect.poll(() => api().get({ noteId: id })).toMatchObject({ signedOut: true, pendingRemoval: true })
    expect(await api().waiting()).toBe(1)
    await expect.poll(() => t.sent.filter((m) => m.channel.includes('removalWaiting')).map((m) => m.payload)).toEqual([{ signedOut: true }])
    expect(await page(url)).toContain('texto')
    await signIn()
    await expect.poll(() => page(url), { timeout: 10_000 }).toBe(303)
    await expect.poll(() => api().waiting()).toBe(0)
  })

  it('does not report success when asked to keep a date that has passed', async () => {
    const id = await noteWith('texto')
    await save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 1 })
    t.host.db.run('UPDATE share_links SET expires_at = 1')
    await expect(api().save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 'keep' })).rejects.toMatchObject({ code: 'server_share_expired' })
  })
})

describe('what is shared', { timeout: 30_000 }, () => {
  it('sends the summary without its links back into the app', async () => {
    const id = await noteWith('minhas notas')
    await notes().setAiDoc({ id, doc: summary(id, 'Resumo combinado') })
    const { url, source } = await save({ noteId: id, workspaceId, visibility: 'public' })
    expect(source).toBe('ai')
    const html = await page(url)
    expect(html).toContain('Resumo combinado')
    for (const inside of ['02:13', '✎', 'acai:', 'segment-1']) expect(html).not.toContain(inside)
    const [mine] = await links()
    expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${mine!.id}`, owner))).not.toMatch(/acai:|segment-1/)
  })

  it('shows the new name of someone it mentions, though nobody edited the note', async () => {
    const id = await noteWith('x'), [ana] = await notes().setPeople({ id, people: [{ name: 'Ana Lima', email: null }] })
    await notes().setUserDoc({ id, doc: markdownToDoc(`Falar com [Ana Lima](acai:/person/${ana!.id})`) })
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    // the page is up to date and nothing about the note is waiting to go
    await new Promise((resolve) => setTimeout(resolve, 3_500)); await flush()
    expect(await page(url)).toContain('Falar com Ana Lima')
    t.host.db.run("UPDATE people SET name = 'Ana Souza'"); t.host.ctx('test').use('notes').refreshMentions([ana!.id])
    await expect.poll(() => page(url), { timeout: 10_000 }).toContain('Falar com Ana Souza')
    expect(await page(url)).not.toMatch(/Ana Lima|acai:/)
  })

  it('keeps file names and addresses of this computer here', async () => {
    const id = await noteWith('x')
    const text = (value: string, href?: string) => ({ type: 'text', text: value, ...(href ? { marks: [{ type: 'bold' }, { type: 'link', attrs: { href } }] } : {}) })
    await notes().setUserDoc({ id, doc: { type: 'doc', content: [
      { type: 'image', attrs: { src: 'acai-file://attachment/abc123', alt: 'demissao-joao.png', title: 'demissao-joao.png' } },
      { type: 'image', attrs: { src: 'https://example.com/logo.png', alt: 'Logotipo' } },
      { type: 'paragraph', content: [text('contrato', 'file:///C:/Users/ana/contrato.pdf'), text(' e '), text('conversa', 'acai:/chat/segredo'), text(' e '), text('site', 'https://example.com/a')] },
      { type: 'paragraph', content: [text('file:///C:/Users/ana/salario.xlsx', 'file:///C:/Users/ana/salario.xlsx')] },
    ] } })
    const { id: share, url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    const stored = JSON.stringify(await server.api('GET', `/api/v1/shares/${share}`, owner)), read = await page(url)
    for (const local of ['demissao', 'abc123', 'acai', 'file:', 'C:/', 'segredo', 'salario']) expect(stored.replace(/"url":"[^"]*"/, ''), local).not.toContain(local)
    expect(read).not.toContain('demissao')
    for (const kept of ['contrato', 'conversa', 'Logotipo', 'href="https://example.com/a"']) expect(read).toContain(kept)
  })

  it('keeps the person’s own notes when a summary arrives', async () => {
    const id = await noteWith('minhas notas')
    const { url, source } = await save({ noteId: id, workspaceId, visibility: 'public' })
    expect(source).toBe('mine')
    await notes().setAiDoc({ id, doc: summary(id, 'Resumo combinado') })
    await notes().setUserDoc({ id, doc: markdownToDoc('minhas notas revistas') })
    await expect.poll(() => page(url), { timeout: 10_000 }).toContain('minhas notas revistas')
    expect(await page(url)).not.toContain('Resumo combinado')
  })

  it('never publishes the own notes in place of a summary that was withdrawn', async () => {
    const id = await noteWith('anotação particular')
    await notes().setAiDoc({ id, doc: summary(id, 'Resumo combinado') })
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    t.host.db.run('UPDATE notes SET ai_doc = NULL WHERE id = :id', { id })
    await notes().setTitle({ id, title: 'Plano novo' })
    await expect.poll(() => page(url), { timeout: 10_000 }).toContain('Plano novo')
    expect(await page(url)).toContain('Resumo combinado')
    expect(await page(url)).not.toContain('anotação particular')
    expect(await api().get({ noteId: id })).toMatchObject({ held: true, stale: false, source: 'ai' })
    expect(await label(id)).toBe('held')
    await expect(api().save({ noteId: id, workspaceId, visibility: 'public' })).rejects.toMatchObject({ code: 'share_no_summary' })
    // closing it further needs no text
    expect(await save({ noteId: id, workspaceId, visibility: 'workspace' })).toMatchObject({ visibility: 'workspace', confirmed: true, held: true })
    const changed = await save({ noteId: id, workspaceId, visibility: 'public', source: 'mine' })
    expect(changed).toMatchObject({ source: 'mine', held: false })
    expect(await page(url)).toContain('anotação particular')
  })
})

// each of these once left a link open that the screen did not show, or showed as closed
describe('a link and what the screen says about it', { timeout: 30_000 }, () => {
  /** Another member of the workspace, signed in on this computer. */
  async function asBia(): Promise<void> {
    const { link } = await server.api<{ link: string }>('POST', `/api/v1/workspaces/${workspaceId}/invites`, owner, { email: 'bia@example.com', role: 'member' })
    await api().signOut()
    await api().useLink({ link: link.replace(server.url, proxy.url), name: 'Bia', password: PASSWORD })
  }

  it('says both parts may show when a change between them got no answer, then the right one', async () => {
    const id = await noteWith('anotação particular')
    await notes().setAiDoc({ id, doc: markdownToDoc('resumo combinado') })
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai' })
    proxy.lose = CHANGE
    expect(await save({ noteId: id, workspaceId, visibility: 'public', source: 'mine' })).toMatchObject({ confirmed: false, parts: ['ai', 'mine'] })
    proxy.lose = null
    await flush()
    expect(await api().get({ noteId: id })).toMatchObject({ confirmed: true, parts: ['mine'], source: 'mine', stale: false })
    expect(await page(url)).toContain('anotação particular')
  })

  it('takes back text that went out unanswered, even when the note is again as it was', async () => {
    const id = await noteWith('versão limpa')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    await notes().setUserDoc({ id, doc: markdownToDoc('segredo colado por engano') })
    proxy.lose = CHANGE
    await t.host.ctx('test').use('shareLinks').update(id)
    expect(await page(url)).toContain('segredo')
    await notes().setUserDoc({ id, doc: markdownToDoc('versão limpa') })
    expect(await api().get({ noteId: id })).toMatchObject({ confirmed: false })
    proxy.lose = null
    await flush()
    expect(await page(url)).toContain('versão limpa')
    expect(await api().get({ noteId: id })).toMatchObject({ confirmed: true, stale: false })
  })

  it('stays stopped when the link had ended on the server and was being made again', async () => {
    const id = await noteWith('texto')
    await save({ noteId: id, workspaceId, visibility: 'public' })
    await server.api('DELETE', `/api/v1/shares/${(await links())[0]!.id}`, owner)
    const release = proxy.gate(CHANGE)
    const saving = api().save({ noteId: id, workspaceId, visibility: 'public' })
    await sent(CHANGE)
    const stopping = api().remove({ noteId: id })
    release()
    await saving
    expect(await stopping).toBeNull()
    expect(await links()).toEqual([])
  })

  it('keeps a link that the server makes late, or refuses it once stopped', async () => {
    const id = await noteWith('texto')
    proxy.late = MAKE
    expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ confirmed: false })
    proxy.refuse = MAKE
    await flush()
    expect([await links(), await label(id)]).toEqual([[], 'maybe.public'])
    // stopped before it arrives: the server answers that it will never be made
    await notes().trash({ ids: [id] })
    await expect.poll(() => api().get({ noteId: id }), { timeout: 10_000 }).toBeNull()
    await proxy.deliver()
    expect(await links()).toEqual([])

    const second = await noteWith('outro texto')
    await save({ noteId: second, workspaceId, visibility: 'public' })
    await proxy.deliver()
    expect(await label(second)).toBe('maybe.public')
    await flush()
    expect(await label(second)).toBe('maybe.public')
    proxy.late = proxy.refuse = null
    await flush()
    expect([(await links()).length, await label(second)]).toEqual([1, 'public'])
  })

  describe('when a link was ended before this one heard that it existed', () => {
    const made = async (transcript = false) => {
      const id = await noteWith('texto')
      if (transcript) t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES ('s', :id, 'mic', 0, 1, 'fala', 1)", { id })
      proxy.lose = MAKE
      // nor may it learn of the link from the list, when it tries again by itself
      proxy.refuse = /^GET .*shares/
      expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript })).toMatchObject({ confirmed: false })
      const [link] = await links()
      t.sent.length = 0
      await server.api('DELETE', `/api/v1/shares/${link!.id}`, owner)
      proxy.lose = null
      proxy.refuse = null
      return { id, ended: link!.id }
    }

    it('makes a new one for what the person asks next', async () => {
      const { id, ended } = await made()
      const saved = await save({ noteId: id, workspaceId, visibility: 'workspace' })
      expect(saved).toMatchObject({ visibility: 'workspace', confirmed: true, others: [] })
      expect(saved.id).not.toBe(ended)
      expect((await links()).map((l) => [l.id, l.visibility])).toEqual([[saved.id, 'workspace']])
    })

    it('does not open it again for a date chosen while nothing answered, nor its transcript', async () => {
      const { id } = await made(true)
      proxy.refuse = /./
      expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, expiresInDays: 7 })).toMatchObject({ confirmed: false })
      proxy.refuse = null
      await flush()
      expect(t.sent).toContainEqual(expect.objectContaining({ channel: 'share:refused', payload: { code: 'server_share_ended' } }))
      expect([await links(), await api().get({ noteId: id })]).toEqual([[], null])
    })

    it('nor for a text written meanwhile, which goes when the person asks for a link', async () => {
      const { id, ended } = await made(true)
      proxy.refuse = /./
      await notes().setUserDoc({ id, doc: markdownToDoc('escrito depois') })
      await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
      proxy.refuse = null
      await flush()
      expect(t.sent).toContainEqual(expect.objectContaining({ channel: 'share:refused', payload: { code: 'server_share_ended' } }))
      expect([await links(), await api().get({ noteId: id })]).toEqual([[], null])
      const now = await save({ noteId: id, workspaceId, visibility: 'public' })
      expect(now.id).not.toBe(ended)
      expect(await page(now.url)).toContain('escrito depois')
    })

    it('does not open it again by itself, says so, and makes one when asked', async () => {
      const { id } = await made()
      await flush()
      expect(t.sent).toContainEqual(expect.objectContaining({ channel: 'share:refused', payload: { code: 'server_share_ended' } }))
      // nothing is left that would still say it may open
      expect(await api().get({ noteId: id })).toBeNull()
      expect(await links()).toEqual([])
      expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ confirmed: true })
    })
  })

  it('says that a link was refused also when stopping an earlier one is what sent it', async () => {
    const id = await noteWith('texto')
    await save({ noteId: id, workspaceId, visibility: 'workspace' })
    await api().signOut()
    await api().connect({ url: proxy.url })
    const shares = t.host.ctx('test').use('shareLinks') as unknown as { sync: (id: string, asked?: boolean) => Promise<string | null> }
    const real = shares.sync
    shares.sync = async () => 'server_forbidden'
    t.sent.length = 0
    await api().remove({ noteId: id })
    shares.sync = real
    expect(t.sent).toContainEqual(expect.objectContaining({ channel: 'share:refused', payload: { code: 'server_forbidden' } }))
  })

  it('does not take a failure for a refusal', async () => {
    const id = await noteWith('texto')
    proxy.fail = MAKE
    expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ confirmed: false })
    expect([(await links()).length, await label(id)]).toEqual([1, 'maybe.public'])
    proxy.fail = /^DELETE /
    expect(await api().remove({ noteId: id })).toMatchObject({ pendingRemoval: true })
    proxy.fail = null
    await flush()
    expect(await api().get({ noteId: id })).toBeNull()
  })

  it('shows the more open of two states until the server answers', async () => {
    const id = await noteWith('texto')
    await save({ noteId: id, workspaceId, visibility: 'private' })
    proxy.lose = CHANGE
    await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
    proxy.lose = null
    proxy.refuse = /./
    expect(await label(id)).toBe('maybe.public')
    expect(await save({ noteId: id, workspaceId, visibility: 'private' })).toMatchObject({ visibility: 'public', transcript: true, wanted: { visibility: 'private', transcript: false } })
    proxy.refuse = null
    await flush()
    expect(await label(id)).toBe('private')
    expect((await links())[0]).toMatchObject({ visibility: 'private', hasTranscript: false })
  })

  it('names a link of another account on the same note, and stops it when that account is back', async () => {
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    await asBia()
    expect(await save({ noteId: id, workspaceId, visibility: 'private' })).toMatchObject({ account: 'bia@example.com', visibility: 'private', open: 'public', others: [{ account: 'ana@example.com', visibility: 'public', signedOut: true, pendingRemoval: false }] })
    expect(await label(id)).toBe('other.public')
    expect(await api().remove({ noteId: id })).toMatchObject({ account: 'ana@example.com', signedOut: true, pendingRemoval: true })
    expect(await page(url)).toContain('texto')
    await signIn()
    await expect.poll(() => api().get({ noteId: id }), { timeout: 10_000 }).toBeNull()
    expect(await page(url)).toBe(303)
  })

  it('follows the last thing asked for when it is asked in quick succession', async () => {
    const id = await noteWith('texto')
    const share = (visibility: 'public' | 'private' | 'workspace') => api().save({ noteId: id, workspaceId, visibility })
    await Promise.all([share('public'), api().remove({ noteId: id }), share('workspace'), api().remove({ noteId: id })])
    expect([await links(), await label(id)]).toEqual([[], null])
    await Promise.all([share('public'), api().remove({ noteId: id }), share('private')])
    expect([(await links()).map((l) => l.visibility), await label(id)]).toEqual([['private'], 'private'])
  })

  it('publishes nothing when stop comes before the request has gone out', async () => {
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'private' })
    // makes the app ask the server's version again before the next change
    t.host.db.run("UPDATE share_account SET version = '0.1.0'")
    proxy.seen.length = 0
    const release = proxy.gate(/^GET \/api\/v1\/server$/)
    const saving = api().save({ noteId: id, workspaceId, visibility: 'public' })
    await sent(/^GET \/api\/v1\/server$/)
    const stopping = api().remove({ noteId: id })
    release()
    await saving
    expect(await stopping).toBeNull()
    expect(proxy.seen.filter((line) => CHANGE.test(line))).toEqual([])
    expect(await page(url)).toBe(303)
  })

  it('carries on after the app was closed halfway', async () => {
    const id = await noteWith('texto'), stopped = await noteWith('outro')
    await save({ noteId: stopped, workspaceId, visibility: 'public' })
    proxy.refuse = /^DELETE /
    await api().remove({ noteId: stopped })
    const release = proxy.gate(MAKE)
    const saving = api().save({ noteId: id, workspaceId, visibility: 'public' }).catch(() => undefined)
    await sent(MAKE)
    await t.host.stop()
    release()
    await saving
    t = testHost([notesModule, shareModule], { dir: t.dir })
    expect([await label(id), await label(stopped)]).toEqual(['maybe.public', 'removing'])
    proxy.refuse = null
    await flush()
    expect([await label(id), await label(stopped), (await links()).length]).toEqual(['public', null, 1])
  })

  it('keeps a stop that waits, and the account, when a backup is restored', async () => {
    const app = async () => { await t.host.stop(); t = testHost([notesModule, shareModule, transferModule({ open: async () => [], save: async () => null })], { dir: t.dir }) }
    await app()
    const id = await noteWith('texto'), gone = await noteWith('outro')
    await save({ noteId: id, workspaceId, visibility: 'public' })
    const path = join(t.dir, 'copia.zip')
    await createBackup(t.host.ctx('test'), path, { audio: false })
    // neither the account nor the links are in it
    await save({ noteId: gone, workspaceId, visibility: 'public' })
    proxy.refuse = /^DELETE /
    await api().remove({ noteId: id })
    await asBia()
    await restoreBackup(t.host.ctx('test'), path)
    expect((await api().status()).user).toMatchObject({ email: 'bia@example.com' })
    expect(await api().get({ noteId: id })).toMatchObject({ account: 'ana@example.com', pendingRemoval: true, signedOut: true, open: 'public' })
    proxy.refuse = null
    await signIn()
    await flush()
    expect(await label(id)).toBeNull()
    expect((await links()).length).toBe(1)
  })

  it('does not take the text a restore puts back for a program’s change that was undone', async () => {
    await t.host.stop()
    t = testHost([notesModule, shareModule, transferModule({ open: async () => [], save: async () => null })], { dir: t.dir })
    const id = await noteWith('texto da pessoa')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    proxy.refuse = CHANGE
    await notes().setUserDoc({ id, doc: markdownToDoc('edição que esperava') })
    await flush()
    const path = join(t.dir, 'copia.zip')
    await createBackup(t.host.ctx('test'), path, { audio: false })
    const service = t.host.ctx('test').use('notes')
    service.byProgram(id, () => service.update(id, { userDoc: markdownToDoc('texto do programa') }))
    await restoreBackup(t.host.ctx('test'), path)
    proxy.refuse = null
    await flush()
    expect(await page(url)).toContain('texto da pessoa')
    expect(await api().get({ noteId: id })).toMatchObject({ older: true, byProgram: false })
  })

  describe('after a backup is restored', () => {
    const lines = () => t.host.db.all<{ id: string; text: string }>('SELECT id, text FROM segments')
    /** A shared note, a backup of it, and then newer text with a line taken out. */
    async function restored(between = async (_id: string, _third: string): Promise<void> => undefined) {
      await t.host.stop()
      const recording = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup: () => undefined })
      const modules = [notesModule, shareModule, recording, transferModule({ open: async () => [], save: async () => null })]
      t = testHost(modules, { dir: t.dir })
      const id = await noteWith('texto velho'), same = await noteWith('igual'), third = await noteWith('nunca saiu')
      for (const [key, text] of [['a', 'fala que fica'], ['b', 'fala retirada']] as const) {
        t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES (:key, :id, 'mic', 0, 1, :text, 1)", { key, id, text })
      }
      const { url } = await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
      await save({ noteId: same, workspaceId, visibility: 'public' })
      const path = join(t.dir, 'copia.zip')
      await createBackup(t.host.ctx('test'), path, { audio: false })
      t.host.db.run("DELETE FROM segments WHERE id = 'b'")
      await notes().setUserDoc({ id, doc: markdownToDoc('texto novo') })
      await flush()
      expect(await page(url)).toContain('texto novo')
      expect(await page(url)).not.toContain('fala retirada')
      await between(id, third)
      proxy.seen.length = 0
      await restoreBackup(t.host.ctx('test'), path)
      expect(lines()).toHaveLength(2)
      return { id, same, third, url, modules }
    }
    const wrote = () => proxy.seen.filter((line) => line.startsWith('PUT'))

    it('publishes nothing by itself, says the page is newer, and follows the note again once it is edited', async () => {
      const { id, same, url } = await restored()
      t.host.bus.emit('library.restored', {})
      // what other parts of the app store is not the person
      t.host.bus.emit('note.updated', { id, fields: ['transcript'] })
      t.host.ctx('test').use('notes').update(id, { title: 'Nome dado por outra parte' })
      // the editor saves the empty line it adds when a note is opened
      await notes().setUserDoc({ id, doc: { type: 'doc', content: [...markdownToDoc('texto velho').content!, { type: 'paragraph' }] } })
      await new Promise((resolve) => setTimeout(resolve, 4000))
      await flush()
      expect(wrote()).toEqual([])
      expect(await page(url)).toContain('texto novo')
      expect(await api().get({ noteId: id })).toMatchObject({ older: true, stale: false, confirmed: true })
      expect(await api().get({ noteId: same })).toMatchObject({ older: false })
      // in step with its page, and still what is written there next is not the person's
      t.host.ctx('test').use('notes').update(same, { userDoc: markdownToDoc('escrito por outra parte') })
      await flush()
      expect(wrote()).toEqual([])
      expect(await api().get({ noteId: same })).toMatchObject({ older: true })
      // the summary is not what this link shows
      await notes().setAiDoc({ id, doc: markdownToDoc('resumo') })
      await flush()
      expect(wrote()).toEqual([])
      await notes().setUserDoc({ id, doc: markdownToDoc('texto editado depois') })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('texto editado depois')
      // the page has it before the answer is back here
      await expect.poll(() => api().get({ noteId: id }), { timeout: 5000 }).toMatchObject({ stale: false, confirmed: true, differs: ['title', 'transcript'] })
      // the backup has the line again, but the person edited something else
      expect(await page(url)).not.toContain('fala retirada')
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito por outra parte depois') })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('escrito por outra parte depois')
      expect(await page(url)).not.toContain('fala retirada')
    })

    it('still publishes nothing when the app closed right after, and does when the person says so', async () => {
      const { id, url, modules } = await restored()
      await t.host.stop()
      t = testHost(modules, { dir: t.dir })
      await flush()
      expect([wrote(), (await api().get({ noteId: id }))!.older]).toEqual([[], true])
      // who may open it and until when, and nothing of the text
      expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, expiresInDays: 30 })).toMatchObject({ older: true, confirmed: true })
      expect(await page(url)).toContain('texto novo')
      expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, text: true })).toMatchObject({ older: false, confirmed: true })
      expect(await page(url)).toContain('texto velho')
    })

    it('closes a link that was to be closed, without the text', async () => {
      const { id, url } = await restored(async (id) => {
        proxy.refuse = CHANGE
        await save({ noteId: id, workspaceId, visibility: 'private', transcript: true })
      })
      proxy.refuse = null
      await flush()
      expect(await page(url)).toBe(303)
      expect(await api().get({ noteId: id })).toMatchObject({ visibility: 'private', confirmed: true, older: true })
      const { id: share } = (await api().get({ noteId: id }))!
      const kept = JSON.stringify(await server.api('GET', `/api/v1/shares/${share}`, owner))
      expect(kept).toContain('texto novo')
      expect(kept).not.toContain('fala retirada')
    })

    it('on a new computer, puts nothing over the newer page either until the person edits', async () => {
      const id = await noteWith('texto velho')
      const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
      const path = join(t.dir, 'copia.zip')
      await createBackup(t.host.ctx('test'), path, { audio: false })
      await notes().setUserDoc({ id, doc: markdownToDoc('texto novo') })
      await flush()
      await t.host.stop()
      const old = t.dir
      try {
        // nothing of the first computer but the backup: the links are not in it
        t = testHost([notesModule, shareModule, transferModule({ open: async () => [], save: async () => null })])
        await t.host.start()
        await restoreBackup(t.host.ctx('test'), path)
        t.host.bus.emit('library.restored', {})
        proxy.seen.length = 0
        await api().connect({ url: proxy.url })
        await signIn()
        await flush()
        expect(await api().get({ noteId: id })).toMatchObject({ url, visibility: 'public', elsewhere: true, older: true })
        t.host.ctx('test').use('notes').update(id, { title: 'Nome dado pelo app', userDoc: markdownToDoc('escrito pelo app') })
        await new Promise((resolve) => setTimeout(resolve, 4000))
        await flush()
        expect(wrote()).toEqual([])
        expect(await page(url)).toContain('texto novo')
        expect(await api().get({ noteId: id })).toMatchObject({ older: true, stale: false })
        await notes().setUserDoc({ id, doc: markdownToDoc('texto editado aqui') })
        await expect.poll(() => page(url), { timeout: 10_000 }).toContain('texto editado aqui')
        // the name the app gave here still stays here
        await expect.poll(() => api().get({ noteId: id }), { timeout: 5000 }).toMatchObject({ elsewhere: true, stale: false, differs: ['title'] })
        expect(await page(url)).not.toContain('Nome dado pelo app')
        await notes().setTitle({ id, title: 'Título daqui' })
        await expect.poll(() => api().get({ noteId: id }), { timeout: 10_000 }).toMatchObject({ older: false, elsewhere: false, stale: false })
        expect(await page(url)).toContain('Título daqui')
      } finally { rmSync(old, { recursive: true, force: true }) }
    })

    describe('made while the AI was writing', () => {
      let ai: Awaited<ReturnType<typeof fakeAiServer>>
      afterEach(() => ai.close())
      /** A link that shows the summary, and a backup of the note as it is halfway through writing another one. */
      async function halfway(connected: boolean, meanwhile = async (_id: string): Promise<void> => undefined) {
        await t.host.stop()
        ai = await fakeAiServer([{ text: '### Resumo\n- escrito sem ninguém pedir' }, { text: 'Nome' }])
        const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup: () => undefined })
        const recording = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup: () => undefined })
        t = testHost([notesModule, shareModule, recording, aiModule, enhanceModule, language, transferModule({ open: async () => [], save: async () => null })], { dir: t.dir, fake: connected })
        const id = await noteWith('o que foi combinado na conversa'), old = markdownToDoc('resumo velho')
        await notes().setAiDoc({ id, doc: old })
        const { url } = await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai' })
        // as the writer leaves it when the app ends in the middle: what was there before, and half of the new text
        const half = markdownToDoc('metade do')
        const pending = { options: {}, before: { doc: old, templateId: null, model: null, written: '', until: 0, retold: false, choice: null }, attempt: 1 }
        t.host.db.run('INSERT INTO enhance_state (note_id, last, pending) VALUES (:id, :last, :pending)', { id, last: fingerprint(half), pending: JSON.stringify(pending) })
        t.host.ctx('test').use('notes').update(id, { aiDoc: half, status: 'processing' })
        const path = join(t.dir, 'copia.zip')
        await createBackup(t.host.ctx('test'), path, { audio: false })
        t.host.db.run('UPDATE enhance_state SET pending = NULL')
        t.host.ctx('test').use('notes').update(id, { aiDoc: old, status: 'ready' })
        await meanwhile(id)
        await flush()
        if (connected) {
          t.host.settings.set('ai.urls', { custom: ai.url })
          for (const key of ['ai.smart', 'ai.fast']) t.host.settings.set(key, 'custom/big')
        }
        const settings = t.host.db.all<{ key: string; value: string }>('SELECT key, value FROM settings')
        proxy.seen.length = 0
        await restoreBackup(t.host.ctx('test'), path)
        // the connection is of this computer
        for (const s of settings) t.host.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (:key, :value)', { ...s })
        t.host.bus.emit('library.restored', {})
        return { id, url }
      }
      const quiet = async () => { await new Promise((resolve) => setTimeout(resolve, 4000)); await flush() }
      const summary = async (id: string) => JSON.stringify((await notes().get({ id })).aiDoc)

      it('does not put the old summary over the newer one', async () => {
        const { id, url } = await halfway(false, async (id) => { await notes().setAiDoc({ id, doc: markdownToDoc('resumo corrigido') }) })
        await quiet()
        expect(await summary(id)).toContain('resumo velho')
        expect(wrote()).toEqual([])
        expect(await page(url)).toContain('resumo corrigido')
        expect(await api().get({ noteId: id })).toMatchObject({ older: true })
      })

      it.each([['when the page has a newer one', 'resumo corrigido'], ['when the page has the same as the note', null]])('does not publish the summary it writes again, %s', async (_name, newer) => {
        const { id, url } = await halfway(true, async (id) => { if (newer) await notes().setAiDoc({ id, doc: markdownToDoc(newer) }) })
        await expect.poll(() => summary(id), { timeout: 10_000 }).toContain('escrito sem ninguém pedir')
        await quiet()
        expect(wrote()).toEqual([])
        expect(await page(url)).toContain(newer ?? 'resumo velho')
        expect(await api().get({ noteId: id })).toMatchObject({ older: true, stale: false })
        // and the person still decides
        await notes().setAiDoc({ id, doc: markdownToDoc('resumo que eu revi') })
        await expect.poll(() => page(url), { timeout: 10_000 }).toContain('resumo que eu revi')
      })
    })

    it('does not make a link that had not gone out yet', async () => {
      const { third } = await restored(async (_id, third) => {
        proxy.refuse = MAKE
        await save({ noteId: third, workspaceId, visibility: 'public' })
      })
      proxy.refuse = null
      await flush()
      expect([wrote(), (await links()).length]).toEqual([[], 2])
      expect(await api().get({ noteId: third })).toMatchObject({ older: true, confirmed: false })
      expect(await save({ noteId: third, workspaceId, visibility: 'public' })).toMatchObject({ older: false, confirmed: true })
    })
  })

  describe('what the person takes or puts back counts as their edit', () => {
    /** A link of the text `source`, held after a restore. The page says "texto novo". */
    async function held(source: 'mine' | 'ai') {
      await t.host.stop()
      const recording = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup: () => undefined })
      t = testHost([notesModule, aiModule, enhanceModule, chatModule, recording, shareModule, transferModule({ open: async () => [], save: async () => null })], { dir: t.dir })
      await t.host.start()
      const id = await noteWith('minhas de antes'), ctx = t.host.ctx('test')
      await notes().setAiDoc({ id, doc: markdownToDoc('resumo de antes') })
      ctx.use('notes').rewrite(id, markdownToDoc('minhas de agora'))
      ctx.use('enhance').replace(id, markdownToDoc('resumo de agora'))
      const { url } = await save({ noteId: id, workspaceId, visibility: 'public', source })
      const path = join(t.dir, 'copia.zip')
      await createBackup(ctx, path, { audio: false })
      const edit = { id, doc: markdownToDoc('texto novo') }
      await (source === 'ai' ? notes().setAiDoc(edit) : notes().setUserDoc(edit))
      await flush()
      await restoreBackup(ctx, path)
      t.host.bus.emit('library.restored', {})
      expect(await api().get({ noteId: id })).toMatchObject({ older: true, byProgram: false })
      return { id, url }
    }
    const older = async (id: string) => (await api().get({ noteId: id }))!.older
    /** A change the chat proposed for one of the two texts. */
    async function proposed(id: string, field: 'userDoc' | 'aiDoc') {
      t.host.db.run("INSERT INTO chat_threads (id, title, scope, created_at, updated_at) VALUES ('t', '', :scope, 1, 1)", { scope: JSON.stringify({ kind: 'note', noteId: id }) })
      t.host.db.run("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m', 't', 'assistant', '', 1)")
      return new ChatChanges(t.host.ctx('test'), () => undefined).propose('m', { noteId: id, field, base: (await notes().get({ id }))[field]!, doc: markdownToDoc('texto aceito') })
    }

    it.each([['mine', 'minhas de antes'], ['ai', 'resumo de antes']] as const)('an earlier version of what is shared (%s) goes to the page, and one of the other text does not', async (source, text) => {
      const { id, url } = await held(source)
      const own = async () => notes().restoreOwn({ id, versionId: (await notes().ownVersions({ id }))[0]!.id }), ai = () => t.client(enhanceContract).restore({ noteId: id })
      await (source === 'ai' ? own() : ai())
      await flush()
      expect([await older(id), await page(url)]).toEqual([true, expect.stringContaining('texto novo')])
      await (source === 'ai' ? ai() : own())
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain(text)
      // the server has the page before this app has its answer, and until then the note cannot be said to be up to date
      await expect.poll(() => older(id), { timeout: 10_000 }).toBe(false)
    })

    it.each(['mine', 'ai'] as const)('a change accepted in the chat goes to the page when it is of what is shared (%s)', async (source) => {
      const { id, url } = await held(source)
      const shown = source === 'ai' ? 'aiDoc' : 'userDoc'
      const other = await proposed(id, source === 'ai' ? 'userDoc' : 'aiDoc')
      await t.client(chatContract).acceptChange({ id: other })
      await t.client(chatContract).reopenChange({ id: other })
      await flush()
      expect([await older(id), await page(url)]).toEqual([true, expect.stringContaining('texto novo')])
      const change = new ChatChanges(t.host.ctx('test'), () => undefined).propose('m', { noteId: id, field: shown, base: (await notes().get({ id }))[shown]!, doc: markdownToDoc('texto aceito') })
      // refused, and open again: the note did not change
      await t.client(chatContract).refuseChange({ id: change })
      await t.client(chatContract).reopenChange({ id: change })
      expect(await older(id)).toBe(true)
      await t.client(chatContract).acceptChange({ id: change })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('texto aceito')
      await t.client(chatContract).reopenChange({ id: change })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('de agora')
    })
  })

  it.each([['a program changed the note', false], ['a backup was restored', true]])('takes the transcript off the page once it is deleted here for its age, after %s', async (_name, restored) => {
    await t.host.stop()
    const ports = {
      pickFolder: async () => null, openFolder: async () => undefined, clearWebData: async () => undefined, relaunch: () => undefined,
      idleSeconds: () => 0, onScreenLock: () => () => undefined, now: () => Date.now(),
    }
    const recording = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup: () => undefined })
    t = testHost([notesModule, shareModule, recording, privacyModule(() => ports)], { dir: t.dir })
    await t.host.start()
    const id = await noteWith('texto da pessoa')
    t.host.db.run('UPDATE notes SET created_at = :at WHERE id = :id', { id, at: Date.now() - 90 * 86_400_000 })
    t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES ('velha', :id, 'mic', 0, 1000, 'fala antiga', 1)", { id })
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
    expect(await page(url)).toContain('fala antiga')
    if (restored) t.host.db.run("UPDATE share_links SET older = 7, given = 0, carried = 0, agreed = ''")
    const service = t.host.ctx('test').use('notes')
    service.byProgram(id, () => service.update(id, { userDoc: markdownToDoc('texto do programa') }))
    expect(await t.client(privacyContract).setRetention({ kind: 'transcripts', period: '1m' })).toMatchObject({ notes: 1 })
    await flush()
    const shown = String(await page(url))
    expect([shown.includes('fala antiga'), shown.includes('texto do programa'), shown.includes('texto da pessoa')]).toEqual([false, false, true])
  })

  describe('a note that a program changes', () => {
    let changes: ProgramChanges
    async function shared(source: 'mine' | 'ai' = 'mine') {
      await t.host.stop()
      const lock = defineModule({ id: 'privacy', setup: (ctx) => { ctx.provide('privacy', { locked: () => false, mask: () => null, markers: createMask } as never) } })
      const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
      t = testHost([language, lock, notesModule, aiModule, enhanceModule, tasksModule, shareModule, apiModule(() => undefined)], { dir: t.dir })
      await t.host.start()
      changes = new ProgramChanges(t.host.ctx('test'), () => undefined)
      const id = await noteWith('texto da pessoa')
      await notes().setAiDoc({ id, doc: markdownToDoc('resumo da pessoa') })
      const { url } = await save({ noteId: id, workspaceId, visibility: 'public', source })
      return { id, url }
    }
    const writes = (id: string, text: string, field: 'userDoc' | 'aiDoc' = 'userDoc') =>
      changes.make('Claude', id, field === 'aiDoc' ? 'ai' : 'own', () => t.host.ctx('test').use('notes').update(id, { [field]: markdownToDoc(text) }))
    const swap = async () => t.client(mcpContract).swap({ id: (await t.client(mcpContract).changes())[0]!.id })
    const state = async (id: string) => { const s = (await api().get({ noteId: id }))!; return { older: s.older, byProgram: s.byProgram, stale: s.stale } }
    const HELD = { older: true, byProgram: true, stale: false }, FOLLOWS = { older: false, byProgram: false, stale: false }

    it('waits for the person, who sends it with one click', async () => {
      const { id, url } = await shared()
      writes(id, 'texto do programa')
      expect(await state(id)).toEqual(HELD)
      // past the usual wait, and the look every minute
      await new Promise((resolve) => setTimeout(resolve, 4000))
      await flush()
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('texto da pessoa')])
      await save({ noteId: id, workspaceId, visibility: 'public', text: true })
      expect([await state(id), await page(url)]).toEqual([FOLLOWS, expect.stringContaining('texto do programa')])
    })

    it('goes out once the person edits what is shared, and not for the other text', async () => {
      const { id, url } = await shared()
      writes(id, 'resumo do programa', 'aiDoc')
      expect(await state(id)).toEqual(FOLLOWS)
      writes(id, 'texto do programa')
      await notes().setAiDoc({ id, doc: markdownToDoc('resumo editado') })
      expect(await state(id)).toEqual(HELD)
      await notes().setUserDoc({ id, doc: markdownToDoc('texto do programa, revisto') })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('texto do programa, revisto')
    })

    it('waits as well where the change reached the other text, by a task that is in both', async () => {
      const { id, url } = await shared('ai')
      await notes().setUserDoc({ id, doc: markdownToDoc('- [ ] Enviar o contrato') })
      await notes().setAiDoc({ id, doc: markdownToDoc('- [ ] Enviar o contrato') })
      await flush()
      writes(id, '- [x] Enviar o contrato ao programa')
      expect(JSON.stringify((await notes().get({ id })).aiDoc)).toContain('ao programa')
      expect(await state(id)).toEqual(HELD)
      await flush()
      expect(await page(url)).toContain('Enviar o contrato')
      expect(await page(url)).not.toContain('ao programa')
    })

    it('follows the note again once the change is undone, and holds it when it is put back', async () => {
      const { id, url } = await shared()
      writes(id, 'texto do programa')
      await swap()
      await flush()
      expect(await state(id)).toEqual(FOLLOWS)
      // nothing of the program is left in it, so what the app writes goes out as always
      t.host.ctx('test').use('notes').update(id, { title: 'Nome dado pelo app' })
      await flush()
      expect(await page(url)).toContain('Nome dado pelo app')
      await swap()
      await flush()
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('texto da pessoa')])
    })

    it('undone after it was sent, the page has the person\'s text again', async () => {
      const { id, url } = await shared()
      writes(id, 'texto do programa')
      await save({ noteId: id, workspaceId, visibility: 'public', text: true })
      await swap()
      await flush()
      expect([await state(id), await page(url)]).toEqual([FOLLOWS, expect.stringContaining('texto da pessoa')])
    })

    it('does not go in the place of an edit that was still waiting', async () => {
      const { id, url } = await shared()
      proxy.refuse = CHANGE
      await notes().setUserDoc({ id, doc: markdownToDoc('editado pela pessoa') })
      await flush()
      writes(id, 'texto do programa')
      proxy.refuse = null
      await flush()
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('texto da pessoa')])
    })

    it.each([['arrives', false], ['is lost', true]])('does not follow an edit that is on its way, which %s', async (_name, lost) => {
      const { id, url } = await shared()
      proxy.seen.length = 0
      const open = proxy.gate(CHANGE)
      if (lost) proxy.refuse = CHANGE
      await notes().setUserDoc({ id, doc: markdownToDoc('editado pela pessoa') })
      const going = flush()
      if (!lost) await expect.poll(() => proxy.seen.some((l) => CHANGE.test(l)), { timeout: 8000 }).toBe(true)
      writes(id, 'texto do programa')
      proxy.refuse = null
      open()
      await going
      await flush()
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining(lost ? 'texto da pessoa' : 'editado pela pessoa')])
    })

    it('goes no further than what the person asked for, when more of it comes before the server answers', async () => {
      const { id, url } = await shared()
      writes(id, 'texto do programa')
      proxy.refuse = CHANGE
      await save({ noteId: id, workspaceId, visibility: 'public', text: true })
      writes(id, 'outro texto do programa')
      proxy.refuse = null
      await flush()
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('texto da pessoa')])
    })

    it('lets the title the person wrote go alone', async () => {
      const { id, url } = await shared()
      writes(id, 'texto do programa')
      await notes().setTitle({ id, title: 'Título da pessoa' })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('Título da pessoa')
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('texto da pessoa')])
    })

    it.each([['its text', false], ['the title', true]])('lets go once its change of %s is undone, also when an edit was still waiting', async (_name, title) => {
      const { id, url } = await shared()
      proxy.refuse = CHANGE
      await notes().setUserDoc({ id, doc: markdownToDoc('editado pela pessoa') })
      await notes().setTitle({ id, title: 'Título da pessoa' })
      await flush()
      if (title) changes.make('Claude', id, 'title', () => t.host.ctx('test').use('notes').update(id, { title: 'Nome do programa' }))
      else for (const text of ['texto do programa', 'outro texto do programa']) writes(id, text)
      for (const { undone } of await t.client(mcpContract).changes()) if (!undone) await swap()
      if (!title) t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('editado pela pessoa') })
      proxy.refuse = null
      await flush()
      expect([await state(id), await page(url)]).toEqual([FOLLOWS, expect.stringContaining('editado pela pessoa')])
      expect(await page(url)).toContain('Título da pessoa')
    })

    it.each([['is made again for a title the person wrote', true], ['stays ended', false]])('does not go when the server ended the link, which %s', async (_name, title) => {
      const { id } = await shared()
      proxy.refuse = CHANGE
      if (title) await notes().setTitle({ id, title: 'Título da pessoa' })
      await save({ noteId: id, workspaceId, visibility: 'workspace' })
      writes(id, 'texto do programa')
      await server.api('DELETE', `/api/v1/shares/${(await api().get({ noteId: id }))!.id}`, owner)
      proxy.refuse = null
      await flush()
      expect(await links()).toHaveLength(0)
      const now = await api().get({ noteId: id })
      if (title) expect(now).toMatchObject({ byProgram: true, confirmed: false })
      else expect(now).toBeNull()
      // the person sees the note as it is, and asks for the link
      await save({ noteId: id, workspaceId, visibility: 'workspace' })
      expect([await links(), await state(id)]).toEqual([[expect.anything()], FOLLOWS])
    })

    it.each([['', false], [', with an edit of the others between', true]])('does not go when other notes are chosen and then these again%s', async (_name, edit) => {
      const { id, url } = await shared('ai')
      writes(id, 'resumo do programa', 'aiDoc')
      proxy.refuse = CHANGE
      await save({ noteId: id, workspaceId, visibility: 'public', source: 'mine', text: true })
      if (edit) await notes().setUserDoc({ id, doc: markdownToDoc('editado pela pessoa') })
      await flush()
      await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai' })
      proxy.refuse = null
      await flush()
      expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('resumo da pessoa')])
    })

    it('does not go when the server says no to the other notes', async () => {
      const { id } = await shared('ai')
      await save({ noteId: id, workspaceId, visibility: 'workspace' })
      writes(id, 'resumo do programa', 'aiDoc')
      proxy.refuse = CHANGE
      await save({ noteId: id, workspaceId, visibility: 'public', source: 'mine' })
      await notes().setUserDoc({ id, doc: markdownToDoc('editado pela pessoa') })
      await server.api('PUT', `/api/v1/workspaces/${workspaceId}/policy`, owner, { publicLinks: false, transcripts: true, maxExpiryDays: null, retentionDays: null })
      proxy.refuse = null
      await flush()
      const link = (await api().get({ noteId: id }))!
      expect(link).toMatchObject({ source: 'ai', wanted: { visibility: 'workspace' }, byProgram: true, stale: false })
      expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${link.id}`, owner))).not.toContain('programa')
    })

    it('does not go when a choice of other notes that a program then changed is saved again', async () => {
      const { id, url } = await shared()
      proxy.refuse = CHANGE
      await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai' })
      writes(id, 'resumo do programa', 'aiDoc')
      await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai', expiresInDays: 7 })
      proxy.refuse = null
      await flush()
      // the page stays with the notes it had, and the window says so
      expect(await page(url)).toContain('texto da pessoa')
      expect(await api().get({ noteId: id })).toMatchObject({ source: 'mine', confirmed: true, wanted: { expiresAt: expect.any(Number) } })
      await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai', text: true })
      expect(await page(url)).toContain('resumo do programa')
    })

    it.each([['the same notes', 'mine'], ['other notes', 'ai']] as const)('waits as well when the link turns out to be another computer’s, of %s', async (_name, theirs) => {
      const { id, url } = await shared(theirs)
      // as if this computer had never heard of it
      t.host.db.run('DELETE FROM share_links')
      proxy.refuse = /^GET .*shares/
      const open = proxy.gate(MAKE)
      const saving = save({ noteId: id, workspaceId, visibility: 'public', source: 'mine' }).catch(() => undefined)
      await expect.poll(() => proxy.seen.some((l) => MAKE.test(l)), { timeout: 8000 }).toBe(true)
      writes(id, 'texto do programa')
      proxy.refuse = null
      open()
      await saving
      await flush()
      expect(await page(url)).not.toContain('programa')
      expect(await api().get({ noteId: id })).toMatchObject({ source: theirs, older: theirs === 'mine' })
    })

    it('keeps the people invited from outside, who read the text from before too', async () => {
      const { id, url } = await shared()
      const link = (await api().get({ noteId: id }))!
      const guest = (await server.api<{ link: string }>('POST', `/api/v1/shares/${link.id}/guests`, owner, { email: 'cliente@example.org' })).link
      writes(id, 'texto do programa')
      await flush()
      const invited = (paused: boolean) => [{ email: 'cliente@example.org', paused }]
      expect(await api().guests({ noteId: id, workspaceId })).toEqual(invited(false))
      expect(await page(guest)).toContain('texto da pessoa')
      // the date passes, and the person renews it without sending the text
      await server.api('PUT', `/api/v1/shares/${link.id}`, owner, { expiresAt: Date.now() + 500 })
      await new Promise((resolve) => setTimeout(resolve, 700))
      await flush()
      expect(await save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 7 })).toMatchObject({ confirmed: true, older: true })
      expect(await api().guests({ noteId: id, workspaceId })).toEqual(invited(true))
      expect(await page(guest)).toBe(404)
      await api().resumeGuests({ noteId: id, workspaceId })
      expect([await page(guest), await page(url)]).toEqual([expect.stringContaining('texto da pessoa'), expect.not.stringContaining('programa')])
      // made private: they are who the window warns about, and they lose it
      expect(await api().guests({ noteId: id, workspaceId })).toEqual(invited(false))
      await save({ noteId: id, workspaceId, visibility: 'private' })
      expect([await page(guest), await api().guests({ noteId: id, workspaceId })]).toEqual([404, []])
    })

    it('is not held by a program that changed nothing', async () => {
      const { id, url } = await shared()
      await notes().setUserDoc({ id, doc: markdownToDoc('editado pela pessoa') })
      writes(id, 'editado pela pessoa')
      await flush()
      expect([await state(id), await page(url)]).toEqual([FOLLOWS, expect.stringContaining('editado pela pessoa')])
    })

    it('stays closer to the person\'s wish: who may open it still changes, without the text', async () => {
      const { id, url } = await shared()
      proxy.refuse = CHANGE
      await save({ noteId: id, workspaceId, visibility: 'private' })
      writes(id, 'texto do programa')
      proxy.refuse = null
      await flush()
      expect(await page(url)).toBe(303)
      expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${(await api().get({ noteId: id }))!.id}`, owner))).toContain('texto da pessoa')
      expect(await state(id)).toEqual(HELD)
    })

    it('holds AI notes that a program asked for, also while they are being written, and lets go when that fails', async () => {
      const { id, url } = await shared('ai')
      const ai = await fakeAiServer([{ text: `- ${'do programa '.repeat(150)}`, slowMs: 20 }, { text: 'Nome do programa' }, { text: '### Novo\n- começo do programa que nunca termina', cutAfter: 5 }])
      try {
        t.host.settings.set('ai.urls', { custom: ai.url })
        t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small'); t.host.settings.set('ai.localWindow', 100_000)
        t.host.ctx('test').use('notes').update(id, { title: '', titleSource: 'none' })
        await flush()
        const work = t.host.ctx('test').use('enhance').run(id, { by: 'Claude' })
        await expect.poll(async () => JSON.stringify((await notes().get({ id })).aiDoc), { timeout: 10_000 }).toContain('do programa')
        await flush()
        expect(await page(url)).toContain('resumo da pessoa')
        await work
        await flush()
        expect((await notes().get({ id })).title).toBe('Nome do programa')
        expect([await state(id), await page(url)]).toEqual([HELD, expect.stringContaining('resumo da pessoa')])
        expect(await page(url)).not.toContain('Nome do programa')
        await save({ noteId: id, workspaceId, visibility: 'public', text: true })
        await expect(t.host.ctx('test').use('enhance').run(id, { by: 'Claude' })).rejects.toThrow()
        await flush()
        expect(await state(id)).toEqual(FOLLOWS)
      } finally { await ai.close() }
    })

    it('holds what a script changes through the local API too', async () => {
      const { id, url } = await shared()
      const ctx = t.host.ctx('test')
      ctx.settings.set('api.port', await freePort()); ctx.settings.set('api.allowWrites', true); ctx.settings.set('api.enabled', true)
      const { running, url: at } = await t.client(apiContract).status()
      expect(running).toBe(true)
      const headers = { authorization: `Bearer ${await t.client(apiContract).token()}`, 'content-type': 'application/json' }
      const { updatedAt } = await (await fetch(`${at}/v1/notes/${id}`, { headers })).json() as { updatedAt: string }
      expect((await fetch(`${at}/v1/notes/${id}`, { method: 'PATCH', headers, body: JSON.stringify({ updatedAt, title: 'Nome do programa' }) })).status).toBe(200)
      await flush()
      expect(await state(id)).toEqual(HELD)
      expect(await page(url)).not.toContain('Nome do programa')
    })
  })

  describe('deleting everything on this computer', () => {
    const erase = (anyway = false) => t.client(privacyContract).eraseAll({ confirmation: 'APAGAR', anyway })
    let relaunched = 0
    beforeEach(async () => {
      relaunched = 0
      await t.host.stop()
      const ports = {
        pickFolder: async () => null, openFolder: async () => undefined, clearWebData: async () => undefined, relaunch: () => { relaunched++ },
        idleSeconds: () => 0, onScreenLock: () => () => undefined, now: () => Date.now(),
      }
      const recording = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup: () => undefined })
      t = testHost([notesModule, shareModule, recording, privacyModule(() => ports)], { dir: t.dir })
    })

    it('stops the links first', async () => {
      const urls = []
      for (const text of ['um', 'dois']) urls.push((await save({ noteId: await noteWith(text), workspaceId, visibility: 'public' })).url)
      expect(await erase()).toBeNull()
      expect([await links(), relaunched, await page(urls[0]!), await page(urls[1]!)]).toEqual([[], 1, 303, 303])
    })

    it('deletes nothing while a link may still open, names it, and goes on when told to', async () => {
      const id = await noteWith('um'), stopped = await noteWith('dois')
      const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
      const { url: before } = await save({ noteId: stopped, workspaceId, visibility: 'public' })
      proxy.refuse = /^DELETE /
      await api().remove({ noteId: stopped })
      const left = (await erase())!
      expect(left.count).toBe(2)
      expect(left.links.map((l) => l.url).sort()).toEqual([url, before].sort())
      expect(left.links[0]).toMatchObject({ title: 'Plano', account: 'ana@example.com', server: proxy.url })
      expect([(await notes().list({})).length, relaunched]).toEqual([2, 0])
      // waiting: the app goes on trying, and deleting works once it got through
      expect(await label(id)).toBe('removing')
      proxy.refuse = null
      await flush()
      expect(await links()).toEqual([])
      const { url: last } = await save({ noteId: id, workspaceId, visibility: 'public' })
      proxy.refuse = /./
      expect((await erase())!.links.map((l) => l.url)).toEqual([last])
      expect(await erase(true)).toBeNull()
      expect([(await notes().list({})).length, relaunched, await page(last)]).toEqual([0, 1, expect.stringContaining('um')])
    })

    it('counts the link of an account that is not signed in, and says how many without which on a locked screen', async () => {
      await save({ noteId: await noteWith('um'), workspaceId, visibility: 'public' })
      await api().signOut()
      expect((await erase())!.links).toHaveLength(1)
      await t.client(privacyContract).setPassword({ password: 'segredo1' })
      await t.client(privacyContract).lock()
      expect(await erase()).toEqual({ count: 1, links: [] })
    })

    it('leaves alone the link another computer made of a note that is not here', async () => {
      await server.api('POST', `/api/v1/workspaces/${workspaceId}/shares`, owner, { noteId: 'de-outro', title: 'T', doc: { type: 'doc', content: [] }, visibility: 'workspace' })
      await flush()
      expect(await api().loose()).toHaveLength(1)
      expect(await erase()).toBeNull()
      expect(await links()).toHaveLength(1)
    })
  })

  it('finds its links again in data kept by the first version of this table', async () => {
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    t.host.db.run('ALTER TABLE share_account DROP COLUMN version')
    t.host.db.run('DROP TABLE share_links')
    t.host.db.run('DROP TABLE share_stopped')
    t.host.db.run(`CREATE TABLE share_links (note_id TEXT, server TEXT, user_id TEXT, share_id TEXT)`)
    t.host.db.run("INSERT INTO share_links VALUES (:id, 'x', 'y', 'z')", { id })
    t.host.db.run("DELETE FROM _migrations WHERE id IN ('share/002-links', 'share/003-older', 'share/004-given', 'share/005-program', 'share/006-stopped')")
    await t.host.stop()
    t = testHost([notesModule, shareModule], { dir: t.dir })
    await flush()
    expect(await api().get({ noteId: id })).toMatchObject({ url, visibility: 'public', confirmed: true })
    expect(await api().remove({ noteId: id })).toBeNull()
    expect(await links()).toEqual([])
  })

  it('finds the links made on another computer, follows only what is edited here, and can stop them', async () => {
    const id = await noteWith('daqui')
    const other = testHost([notesModule, shareModule])
    try {
      const there = { share: other.client(shareContract), notes: other.client(notesContract) }
      await there.share.connect({ url: proxy.url })
      await there.share.signIn({ email: 'ana@example.com', password: PASSWORD })
      // the same note, as in a copied data folder, and one that is only there
      other.host.db.run('INSERT INTO notes (id, title, created_at, updated_at) VALUES (:id, :title, 1, 1)', { id, title: 'Plano' })
      await there.notes.setUserDoc({ id, doc: markdownToDoc('de lá') })
      const { url } = (await there.share.save({ noteId: id, workspaceId, visibility: 'public' }))!
      const alone = await there.notes.create({ title: 'Só lá' })
      await there.share.save({ noteId: alone.id, workspaceId, visibility: 'workspace' })

      await flush()
      expect(await api().get({ noteId: id })).toMatchObject({ url, visibility: 'public', elsewhere: true, confirmed: true, source: 'mine' })
      expect(await page(url)).toContain('de lá')
      expect(await api().loose()).toMatchObject([{ title: 'Só lá', visibility: 'workspace', pendingRemoval: false }])
      await notes().setUserDoc({ id, doc: markdownToDoc('daqui, de novo') })
      await flush()
      expect(await page(url)).toContain('daqui, de novo')
      // made private here: the other computer hears it, and does not open it again with its own edits
      await save({ noteId: id, workspaceId, visibility: 'private' })
      await there.notes.setUserDoc({ id, doc: markdownToDoc('de lá, de novo') })
      await other.host.ctx('test').use('shareLinks').flush()
      expect(await there.share.get({ noteId: id })).toMatchObject({ visibility: 'private' })
      expect(await page(url)).toBe(303)

      await api().stopLink({ id: (await api().loose())[0]!.id })
      expect(await api().loose()).toEqual([])
      expect((await links()).map((l) => l.visibility)).toEqual(['private'])
      await other.host.ctx('test').use('shareLinks').flush()
      expect(await there.share.get({ noteId: alone.id })).toBeNull()
    } finally { await other.dispose() }
  })

  describe('changed on two computers', () => {
    let other: ReturnType<typeof testHost>
    let id: string, url: string
    const there = () => ({ share: other.client(shareContract), notes: other.client(notesContract), flush: () => other.host.ctx('test').use('shareLinks').flush() })
    const writeThere = async (text: string) => { await there().notes.setUserDoc({ id, doc: markdownToDoc(text) }); await there().flush() }
    const write = (text: string) => notes().setUserDoc({ id, doc: markdownToDoc(text) })
    const reads = (text: string) => expect.poll(() => page(url), { timeout: 10_000 }).toContain(text)
    const says = () => api().get({ noteId: id })
    /** What the app does on its own some seconds after an edit. */
    const quiet = async () => { await new Promise((resolve) => setTimeout(resolve, 4000)); await flush() }

    beforeEach(async () => {
      id = await noteWith('texto de antes')
      url = (await save({ noteId: id, workspaceId, visibility: 'public' })).url
      other = testHost([notesModule, shareModule])
      await there().share.connect({ url: proxy.url })
      await there().share.signIn({ email: 'ana@example.com', password: PASSWORD })
      const { created_at } = t.host.db.get<{ created_at: number }>('SELECT created_at FROM notes WHERE id = :id', { id })!
      other.host.db.run('INSERT INTO notes (id, title, created_at, updated_at) VALUES (:id, :title, :created_at, 1)', { id, title: 'Plano', created_at })
      await there().flush()
    })
    afterEach(() => other.dispose())

    it('sends an edit made before this one knew of the other’s, and both say what happened', async () => {
      await writeThere('escrito lá')
      await write('escrito aqui')
      await reads('escrito aqui')
      await expect.poll(says, { timeout: 5000 }).toMatchObject({ replaced: true, elsewhere: false, older: false, stale: false, confirmed: true })
      // nothing is lost over there: the text is in the note, and one press puts it back
      await there().flush()
      expect(await there().share.get({ noteId: id })).toMatchObject({ elsewhere: true, older: true })
      expect(JSON.stringify((await there().notes.get({ id })).userDoc)).toContain('escrito lá')
      expect(await there().share.save({ noteId: id, workspaceId, visibility: 'public', text: true })).toMatchObject({ elsewhere: false, older: false, confirmed: true })
      expect(await page(url)).toContain('escrito lá')
      await flush()
      expect(await says()).toMatchObject({ replaced: false, elsewhere: true, older: true })
    })

    it.each([['before', true], ['after', false]])('sends an edit made offline %s the other computer’s', async (_name, first) => {
      if (!first) await writeThere('escrito lá')
      proxy.refuse = /./
      await write('escrito aqui')
      await quiet()
      proxy.refuse = null
      if (first) await writeThere('escrito lá')
      await flush()
      expect(await page(url)).toContain('escrito aqui')
      expect(await says()).toMatchObject({ replaced: true, confirmed: true, stale: false })
    })

    it('sends an edit made while the list of links is being fetched', async () => {
      await writeThere('escrito lá')
      const open = proxy.gate(/^GET .*shares/), looking = flush()
      await sent(/^GET .*shares/)
      await write('escrito aqui')
      open()
      await looking
      await reads('escrito aqui')
    })

    it.each([['at once', true], ['later', false]])('does not take an edit that was undone for one still to go, when the other computer writes %s', async (_name, atOnce) => {
      await write('escrito aqui')
      await reads('escrito aqui')
      await quiet()
      await write('desfeito')
      await write('escrito aqui')
      if (!atOnce) await quiet()
      await writeThere('escrito lá')
      if (atOnce) await flush()
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app') })
      await quiet()
      expect(await page(url)).toContain('escrito lá')
      expect(await says()).toMatchObject({ elsewhere: true, older: true })
    })

    it('sends only who may open it and until when, whether or not it knew of the other’s text', async () => {
      await writeThere('escrito lá')
      expect(await save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 30 })).toMatchObject({ confirmed: true, elsewhere: true, older: true })
      expect(await page(url)).toContain('escrito lá')
      const saved = await save({ noteId: id, workspaceId, visibility: 'workspace', expiresInDays: 7 })
      expect(saved).toMatchObject({ visibility: 'workspace', confirmed: true, elsewhere: true, older: true })
      expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${saved.id}`, owner))).toContain('escrito lá')
      // and what the app writes afterwards stays here too
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app') })
      await quiet()
      expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${saved.id}`, owner))).toContain('escrito lá')
      expect(await save({ noteId: id, workspaceId, visibility: 'public', text: true })).toMatchObject({ elsewhere: false, older: false })
      expect(await page(url)).toContain('escrito pelo app')
    })

    it('goes on following the note here when the other computer changed only who may open it', async () => {
      await there().share.save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 30 })
      await flush()
      expect(await says()).toMatchObject({ elsewhere: false, older: false, wanted: { expiresAt: expect.any(Number) } })
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app') })
      await reads('escrito pelo app')
    })

    describe('when the other computer ended the link', () => {
      /** What is done here with no server in reach, while the link is stopped over there. */
      const meanwhile = async (work: () => Promise<unknown>, first = async (): Promise<void> => undefined) => {
        await first()
        proxy.refuse = /./
        await work()
        await quiet()
        proxy.refuse = null
        t.sent.length = 0
        await there().share.remove({ noteId: id })
        expect(await page(url)).toBe(303)
        await flush()
      }
      const told = () => t.sent.filter((m) => m.channel === 'share:refused').map((m) => m.payload)

      it('leaves it ended when only a date waited here, and says so', async () => {
        await meanwhile(() => save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 30 }))
        expect(told()).toEqual([{ code: 'server_share_ended' }])
        expect([await links(), await says()]).toEqual([[], null])
        await quiet()
        expect(await links()).toEqual([])
        expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ confirmed: true })
      })

      it('leaves it ended when a title and a text were written here and undone again', async () => {
        await meanwhile(async () => {
          await notes().setTitle({ id, title: 'Outro título' })
          await write('outro texto')
          await notes().setTitle({ id, title: 'Plano' })
          await write('texto de antes')
          await save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 30 })
        })
        expect(told()).toEqual([{ code: 'server_share_ended' }])
        expect([await links(), await says()]).toEqual([[], null])
      })

      it('says so to a person saving at that moment', async () => {
        await there().share.remove({ noteId: id })
        await expect(save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 30 })).rejects.toMatchObject({ code: 'server_share_ended' })
        expect([await links(), await says()]).toEqual([[], null])
      })

      it.each([['known', true], ['not known', false]])('makes another for what was written here and asked to be shared, without lines taken out there, %s here', async (_name, knew) => {
        await withLines()
        await meanwhile(async () => {
          await write('escrito aqui')
          await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
        }, async () => {
          other.host.db.run("DELETE FROM segments WHERE id = 's1'")
          other.host.bus.emit('note.edited', { id, fields: ['transcript'] })
          await there().flush()
          if (knew) await flush()
        })
        expect(told()).toEqual([])
        const now = (await says())!
        expect(now).toMatchObject({ visibility: 'public', transcript: false, transcriptOff: 'there', confirmed: true, older: false })
        expect(now.url).not.toBe(url)
        expect(await page(now.url)).toContain('escrito aqui')
        expect(await page(now.url)).not.toContain('fala retirada')
      })
    })

    it('sends a title alone, and not the text under it', async () => {
      await writeThere('escrito lá')
      await notes().setTitle({ id, title: 'Título daqui' })
      await reads('Título daqui')
      expect(await page(url)).toContain('escrito lá')
      await expect.poll(says, { timeout: 5000 }).toMatchObject({ elsewhere: true, older: true, confirmed: true })
      // the text the app writes by itself stays
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app') })
      await quiet()
      expect(await page(url)).toContain('escrito lá')
    })

    /** Both have the transcript, and the page shows it. */
    const withLines = async () => {
      const line = "INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES (:s, :id, 'mic', :at, :at, :text, 1)"
      for (const on of [t, other]) for (const [at, text] of ['fala que fica', 'fala retirada'].entries()) on.host.db.run(line, { s: `s${at}`, id, at, text })
      await save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
      await there().flush()
    }

    it.each([['before this one knew', false], ['and this one knew', true]])('never brings back a line taken out there, %s, when something else is edited here', async (_name, knew) => {
      await withLines()
      await writeThere('escrito lá')
      await there().notes.setTitle({ id, title: 'Título de lá' })
      other.host.db.run("DELETE FROM segments WHERE id = 's1'")
      other.host.bus.emit('note.edited', { id, fields: ['transcript'] })
      await there().flush()
      expect(await page(url)).not.toContain('fala retirada')
      if (knew) await flush()
      await write('escrito aqui')
      await reads('escrito aqui')
      await quiet()
      const shown = await page(url)
      expect(shown).toContain('Título de lá')
      expect(shown).toContain('fala que fica')
      expect(shown).not.toContain('fala retirada')
      expect(await says()).toMatchObject({ older: true, elsewhere: true, confirmed: true, differs: ['title', 'transcript'] })
      // nor do later ones, nor a new date
      await write('mais daqui')
      await reads('mais daqui')
      expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, expiresInDays: 7 })).toMatchObject({ confirmed: true, transcript: true })
      expect(await page(url)).not.toContain('fala retirada')
      // it takes the person to ask for it
      expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, text: true })).toMatchObject({ older: false, elsewhere: false, differs: [] })
      expect(await page(url)).toContain('fala retirada')
    })

    describe('with the transcript edited on both', () => {
      const cut = (on: typeof t, line: string) => { on.host.db.run('DELETE FROM segments WHERE id = :line', { line }); on.host.bus.emit('note.edited', { id, fields: ['transcript'] }) }
      const gone = async () => { const shown = await page(url); return ['fala que fica', 'fala retirada', 'terceira fala'].filter((line) => !String(shown).includes(line)) }
      const shareThere = () => there().share.get({ noteId: id })
      beforeEach(async () => {
        for (const on of [t, other]) on.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES ('s2', :id, 'mic', 2, 2, 'terceira fala', 1)", { id })
        await withLines()
      }, 30_000)

      it.each([['there first', true, false], ['there first, and this one knew', true, true], ['here first', false, false], ['here first, and the other one knew', false, true]])(
        'takes the transcript off when each took out another line, %s', async (_name, thereFirst, knew) => {
          const [first, last] = thereFirst ? [other, t] : [t, other]
          const flushAt = (on: typeof t) => on.host.ctx('test').use('shareLinks').flush()
          cut(first, 's1')
          await flushAt(first)
          expect(await gone()).toEqual(['fala retirada'])
          if (knew) await flushAt(last)
          cut(last, 's2')
          await flushAt(last)
          expect(await gone()).toHaveLength(3)
          await flushAt(first)
          const [hereNow, thereNow] = [await says(), await shareThere()]
          expect(hereNow).toMatchObject({ transcript: false, confirmed: true, stale: false, transcriptOff: thereFirst ? 'here' : 'there', wanted: { transcript: false } })
          expect(thereNow).toMatchObject({ transcript: false, confirmed: true, stale: false, transcriptOff: thereFirst ? 'there' : 'here', wanted: { transcript: false } })
          expect([hereNow!.replaced, thereNow!.replaced]).toEqual([false, false])
          // a new date alone does not take the reason away
          expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: false, expiresInDays: 7 })).toMatchObject({ transcript: false, transcriptOff: thereFirst ? 'here' : 'there' })
          // editing anything, on either one, brings none of it back
          await write('mais daqui')
          await reads('mais daqui')
          cut(first, 's0')
          await quiet()
          await there().flush()
          await writeThere('mais de lá')
          expect(await page(url)).toContain('mais de lá')
          expect(await gone()).toHaveLength(3)
          // the person does, with the switch in the window
          const on = await last.client(shareContract).save({ noteId: id, workspaceId, visibility: 'public', transcript: true })
          expect(on).toMatchObject({ transcript: true, transcriptOff: null, confirmed: true })
          expect(await gone()).toEqual(['terceira fala'])
        }, 60_000)

      it('sends lines taken out here when that brings nothing back', async () => {
        cut(other, 's1')
        await there().flush()
        cut(t, 's1')
        cut(t, 's2')
        await flush()
        expect(await gone()).toEqual(['fala retirada', 'terceira fala'])
        expect(await says()).toMatchObject({ transcript: true, transcriptOff: null, differs: [] })
      })

      it('leaves the page alone when more was taken out there', async () => {
        cut(other, 's1')
        cut(other, 's2')
        await there().flush()
        cut(t, 's1')
        await flush()
        await quiet()
        expect(await gone()).toEqual(['fala retirada', 'terceira fala'])
        expect(await says()).toMatchObject({ transcript: true, transcriptOff: null, confirmed: true, stale: false, replaced: false, elsewhere: true, differs: ['transcript'] })
      })

      it('does not let a wait for a new date, or a text sent by hand, bring back what was taken out meanwhile', async () => {
        proxy.refuse = /./
        await write('escrito aqui')
        await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, expiresInDays: 7, text: true })
        await quiet()
        proxy.refuse = null
        cut(other, 's1')
        await there().flush()
        await flush()
        expect(await page(url)).toContain('escrito aqui')
        expect(await gone()).toEqual(['fala retirada'])
        expect(await says()).toMatchObject({ confirmed: true, differs: ['transcript'] })
      })

      it('leaves the transcript off when the other computer took it off, though a line and a new date wait here', async () => {
        proxy.refuse = /./
        cut(t, 's2')
        await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, expiresInDays: 7 })
        await quiet()
        proxy.refuse = null
        await there().share.save({ noteId: id, workspaceId, visibility: 'public', transcript: false })
        await flush()
        expect(await gone()).toHaveLength(3)
        expect(await says()).toMatchObject({ transcript: false, transcriptOff: 'there', confirmed: true, wanted: { transcript: false, expiresAt: expect.any(Number) } })
      })

      it('sends corrections from a computer that only just found the link', async () => {
        other.host.db.run('DELETE FROM share_links')
        await there().flush()
        other.host.db.run("UPDATE segments SET text = 'fala corrigida' WHERE id = 's1'")
        other.host.bus.emit('note.edited', { id, fields: ['transcript'] })
        await there().flush()
        expect(await page(url)).toContain('fala corrigida')
        expect(await gone()).toEqual(['fala retirada'])
      })
    })

    it('knows its own text on the page when the answer was lost and the other computer then changed the date', async () => {
      proxy.seen.length = 0
      proxy.lose = CHANGE
      await write('escrito aqui')
      await sent(CHANGE)
      proxy.lose = null
      await there().share.save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 30 })
      await flush()
      expect(await says()).toMatchObject({ replaced: false, elsewhere: false, older: false, stale: false, confirmed: true, wanted: { expiresAt: expect.any(Number) } })
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app') })
      await reads('escrito pelo app')
    })

    it('leaves the title from there when one typed here was undone', async () => {
      await notes().setTitle({ id, title: 'Outro' })
      await notes().setTitle({ id, title: 'Plano' })
      await there().notes.setTitle({ id, title: 'Título de lá' })
      await there().flush()
      // it hears of that before it has looked at its own edits
      await flush()
      await quiet()
      expect(await page(url)).toContain('Título de lá')
      expect(await says()).toMatchObject({ elsewhere: true, replaced: false, differs: ['title'] })
    })

    describe('when the server itself was put back', () => {
      /** Everything the server has of the link as it is now, to be put back later. */
      const copy = () => {
        const db = new DatabaseSync(server.file)
        const old = db.prepare('SELECT title, doc, transcript, revision, hash FROM shares').get() as Record<string, string | number | null>
        db.close()
        return () => {
          const db = new DatabaseSync(server.file)
          db.prepare('UPDATE shares SET title = ?, doc = ?, transcript = ?, revision = ?, hash = ?').run(old.title!, old.doc!, old.transcript!, old.revision!, old.hash!)
          db.close()
        }
      }
      const newer = async () => { for (const text of ['um', 'dois', 'três', 'escrito aqui']) { await write(text); await flush() } }
      const cut = (on: typeof t, line: string) => { on.host.db.run('DELETE FROM segments WHERE id = :line', { line }); on.host.bus.emit('note.edited', { id, fields: ['transcript'] }) }

      it('waits for the person, and names no other computer', async () => {
        const putBack = copy()
        await newer()
        putBack()
        await quiet()
        expect(await page(url)).toContain('texto de antes')
        expect(await says()).toMatchObject({ serverBack: true, elsewhere: false, replaced: false, older: true, stale: false, differs: ['text'] })
        expect(await save({ noteId: id, workspaceId, visibility: 'public', text: true })).toMatchObject({ serverBack: false, older: false, stale: false })
        expect(await page(url)).toContain('escrito aqui')
      })

      it.each(['', ' and another computer took out the other line'])('takes the transcript off when a correction was still without an answer%s', async (two) => {
        await withLines()
        const putBack = copy()
        const correct = (line: string, text: string) => { t.host.db.run('UPDATE segments SET text = :text WHERE id = :line', { line, text }); t.host.bus.emit('note.edited', { id, fields: ['transcript'] }) }
        correct('s0', 'fala corrigida')
        await flush()
        expect(await page(url)).toContain('fala corrigida')
        proxy.refuse = CHANGE
        correct('s1', 'outra correção')
        await flush()
        proxy.refuse = null
        putBack()
        if (two) { await there().flush(); cut(other, 's0'); await there().flush() }
        expect(await page(url)).toContain('fala retirada')
        // the answer to taking it off does not come at first either; meanwhile nothing says that it is off
        proxy.refuse = CHANGE
        await flush()
        expect(await says()).toMatchObject({ transcript: true, transcriptOff: null, wanted: { transcript: false } })
        proxy.refuse = null
        proxy.seen.length = 0
        await flush()
        expect(proxy.seen.length).toBeLessThan(12)
        const shown = await page(url)
        for (const line of ['fala', 'correção']) expect(shown).not.toContain(line)
        expect(shown).toContain('texto de antes')
        expect(await says()).toMatchObject({ transcript: false, transcriptOff: 'server', wanted: { transcript: false }, visibility: 'public', confirmed: true, stale: false })
        // and what is done here goes again
        cut(t, 's1')
        await write('escrito depois')
        await flush()
        expect(await page(url)).toContain('escrito depois')
        expect(await page(url)).not.toContain('correção')
      })

      it('puts nothing over what the other computer did after that', async () => {
        await withLines()
        const putBack = copy()
        await newer()
        putBack()
        await there().flush()
        cut(other, 's1')
        await writeThere('escrito lá')
        expect(await page(url)).not.toContain('fala retirada')
        await quiet()
        const shown = await page(url)
        expect(shown).toContain('escrito lá')
        expect(shown).toContain('fala que fica')
        expect(shown).not.toContain('fala retirada')
        expect(await says()).toMatchObject({ serverBack: true, elsewhere: false, replaced: false, older: true, transcriptOff: null, differs: ['text', 'transcript'] })
      })

      it.each(['deleted', 'redacted', 'hidden'])('takes a line that was %s here off again by itself, and sends nothing else', async (how) => {
        await withLines()
        const putBack = copy()
        if (how !== 'deleted') t.host.db.run(`UPDATE segments SET ${how} = 1 WHERE id = 's1'`)
        cut(t, how === 'deleted' ? 's1' : 'nenhuma')
        await notes().setTitle({ id, title: 'Título daqui' })
        await newer()
        expect(await page(url)).not.toContain('fala retirada')
        putBack()
        expect(await page(url)).toContain('fala retirada')
        await flush()
        const shown = await page(url)
        expect(shown).not.toContain('fala retirada')
        for (const text of ['fala que fica', 'texto de antes', 'Plano']) expect(shown).toContain(text)
        expect(await says()).toMatchObject({ serverBack: true, linesRemoved: true, transcriptOff: null, transcript: true, confirmed: true, stale: false, differs: ['text', 'title'] })
        // what was said since does not go by itself either
        expect(await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, text: true })).toMatchObject({ serverBack: false, linesRemoved: false, older: false })
      })

      it('sees it also when another computer wrote exactly as often as the server had lost', async () => {
        await withLines()
        const putBack = copy()
        cut(t, 's1')
        await flush()
        await write('escrito aqui')
        await flush()
        putBack()
        await there().flush()
        for (const text of ['um de lá', 'escrito lá']) { await writeThere(text); await there().flush() }
        const lost = t.host.db.get<{ base: number }>('SELECT base FROM share_links')!.base
        const db = new DatabaseSync(server.file)
        expect(db.prepare('SELECT revision FROM shares').get()).toEqual({ revision: lost })
        db.close()
        expect(await page(url)).toContain('fala retirada')
        await quiet()
        const shown = await page(url)
        expect(shown).not.toContain('fala retirada')
        for (const text of ['fala que fica', 'escrito lá']) expect(shown).toContain(text)
        expect(await says()).toMatchObject({ serverBack: true, elsewhere: false, linesRemoved: true, differs: ['text'] })
      })

      it('ends again a link that was stopped here, and says so until another is made', async () => {
        const db = new DatabaseSync(server.file)
        const old = db.prepare('SELECT * FROM shares').get() as Record<string, string | number | null>
        db.close()
        await api().remove({ noteId: id })
        await flush()
        expect([await links(), await api().endedAgain({ noteId: id })]).toEqual([[], false])
        const back = new DatabaseSync(server.file)
        back.exec('DELETE FROM ended_shares')
        back.prepare(`INSERT INTO shares (${Object.keys(old).join(', ')}) VALUES (${Object.keys(old).map(() => '?').join(', ')})`).run(...Object.values(old))
        back.close()
        expect(await page(url)).toContain('texto de antes')
        t.sent.length = 0
        await flush()
        expect([await page(url), await links(), await says()]).toEqual([303, [], null])
        expect(t.sent.filter((m) => m.channel === 'share:refused').map((m) => m.payload)).toEqual([{ code: 'server_share_back' }])
        expect(await api().endedAgain({ noteId: id })).toBe(true)
        expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ confirmed: true })
        expect(await api().endedAgain({ noteId: id })).toBe(false)
      })

      it.each([['sends it again', false], ['waits, and says that the page is older', true]])('with personal data removed here since, %s when the note was edited after that: %s', async (_name, edited) => {
        await write('ligar para ana@example.com')
        await notes().setTitle({ id, title: 'Plano de ana@example.com' })
        await flush()
        const putBack = copy()
        t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('ligar para [e-mail]'), title: 'Plano de [e-mail]' })
        t.host.bus.emit('note.redacted', { id, fields: ['title', 'userDoc', 'transcript'], undone: false })
        t.host.bus.emit('note.edited', { id, fields: ['title', 'userDoc', 'transcript'] })
        await flush()
        expect(await page(url)).not.toContain('ana@example.com')
        // what the app writes by itself is not what the page had
        if (edited) { proxy.refuse = /./; t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito depois'), title: 'Depois' }); await flush(); proxy.refuse = null }
        putBack()
        expect(await page(url)).toContain('ligar para ana@example.com')
        await quiet()
        const shown = await page(url)
        if (edited) {
          expect(shown).toContain('ligar para ana@example.com')
          expect(await says()).toMatchObject({ serverBack: true, older: true, cleanedAgain: false, differs: ['text', 'title'] })
        } else {
          expect(shown).not.toContain('ana@example.com')
          for (const text of ['ligar para [e-mail]', 'Plano de [e-mail]']) expect(shown).toContain(text)
          expect(await says()).toMatchObject({ cleanedAgain: true, confirmed: true, stale: false, older: false, elsewhere: false })
        }
      })

      it('sends no other notes than the ones personal data was removed from', async () => {
        const own = (text: string) => t.host.ctx('test').use('notes').update(id, { aiDoc: markdownToDoc(text) })
        own('resumo A')
        await save({ noteId: id, workspaceId, visibility: 'public', source: 'ai' })
        expect(await page(url)).toContain('resumo A')
        const db = new DatabaseSync(server.file)
        const old = db.prepare('SELECT * FROM shares').get() as Record<string, string | number | null>
        db.close()
        await save({ noteId: id, workspaceId, visibility: 'public', source: 'mine' })
        await write('ligar para ana@example.com')
        await flush()
        t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('ligar para [e-mail]') })
        t.host.bus.emit('note.redacted', { id, fields: ['userDoc', 'transcript'], undone: false })
        t.host.bus.emit('note.edited', { id, fields: ['userDoc', 'transcript'] })
        await flush()
        own('resumo B secreto')
        await flush()
        expect(await page(url)).toContain('ligar para [e-mail]')
        const back = new DatabaseSync(server.file)
        back.prepare(`UPDATE shares SET ${Object.keys(old).map((k) => `${k} = ?`).join(', ')}`).run(...Object.values(old))
        back.close()
        await quiet()
        expect(await page(url)).toContain('resumo A')
        expect(await page(url)).not.toContain('secreto')
        expect(await says()).toMatchObject({ source: 'ai', serverBack: true, older: true, cleanedAgain: false, differs: ['text'] })
      })

      it.each([['nothing waiting', false], ['a new date waiting', true]])('does not take a workspace that forbids transcripts for one, with %s', async (_name, waiting) => {
        await withLines()
        await flush()
        if (waiting) {
          proxy.refuse = CHANGE
          await save({ noteId: id, workspaceId, visibility: 'public', transcript: true, expiresInDays: 9 })
        }
        await server.api('PUT', `/api/v1/workspaces/${workspaceId}/policy`, owner, { publicLinks: true, transcripts: false, maxExpiryDays: null, retentionDays: null })
        await flush()
        proxy.refuse = null
        await flush()
        expect(await says()).toMatchObject({ serverBack: false, elsewhere: false, older: false })
        // what the app writes by itself goes on reaching the page
        t.host.ctx('test').use('notes').update(id, { title: 'Pelo app' })
        await reads('Pelo app')
        expect(await page(url)).not.toContain('fala que fica')
      })

      it('adds no line by itself', async () => {
        await withLines()
        const putBack = copy()
        t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES ('s9', :id, 'mic', 9, 9, 'fala nova', 1)", { id })
        t.host.bus.emit('note.edited', { id, fields: ['transcript'] })
        await newer()
        expect(await page(url)).toContain('fala nova')
        putBack()
        await quiet()
        expect(await page(url)).not.toContain('fala nova')
        expect(await page(url)).toContain('fala retirada')
        expect(await says()).toMatchObject({ serverBack: true, linesRemoved: false, transcriptOff: null, differs: ['text', 'transcript'] })
      })

      it('takes the whole transcript off when it cannot tell, or when it had been taken off here', async () => {
        await withLines()
        const putBack = copy()
        cut(t, 's1')
        await newer()
        putBack()
        await there().flush()
        cut(other, 's0')
        await there().flush()
        expect(await page(url)).toContain('fala retirada')
        await flush()
        for (const line of ['fala que fica', 'fala retirada']) expect(await page(url)).not.toContain(line)
        expect(await says()).toMatchObject({ transcriptOff: 'server', transcript: false, wanted: { transcript: false }, confirmed: true, stale: false })
        expect(await page(url)).toContain('texto de antes')
        // and once more, now that it is wanted off
        await newer()
        putBack()
        expect(await page(url)).toContain('fala retirada')
        await flush()
        expect(await page(url)).not.toContain('fala')
        expect(await says()).toMatchObject({ transcriptOff: 'server', transcript: false, wanted: { transcript: false }, confirmed: true })
      })
    })

    it('takes a line out of the transcript on the page, and leaves the text there', async () => {
      await withLines()
      await writeThere('escrito lá')
      expect(await page(url)).toContain('fala retirada')
      t.host.db.run("DELETE FROM segments WHERE id = 's1'")
      t.host.bus.emit('note.edited', { id, fields: ['transcript'] })
      await expect.poll(() => page(url), { timeout: 10_000 }).not.toContain('fala retirada')
      expect(await page(url)).toContain('fala que fica')
      expect(await page(url)).toContain('escrito lá')
    })

    it('puts the text it asked for back to waiting when the server refuses the rest', async () => {
      await notes().setAiDoc({ id, doc: markdownToDoc('resumo daqui') })
      await save({ noteId: id, workspaceId, visibility: 'private' })
      await writeThere('escrito lá')
      await flush()
      await server.api('PUT', `/api/v1/workspaces/${workspaceId}/policy`, owner, { publicLinks: false, transcripts: true, maxExpiryDays: null, retentionDays: null })
      await expect(save({ noteId: id, workspaceId, visibility: 'public', source: 'ai' })).rejects.toMatchObject({ code: 'server_public_links_off' })
      await quiet()
      const now = (await says())!
      expect(now).toMatchObject({ visibility: 'private', source: 'mine', elsewhere: true, older: true })
      expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${now.id}`, owner))).toContain('escrito lá')
    })

    it('still knows who was invited from outside, and gives them their access back', async () => {
      const guest = (await server.api<{ link: string }>('POST', `/api/v1/shares/${(await says())!.id}/guests`, owner, { email: 'cliente@example.org' })).link
      const linkId = (await says())!.id
      await writeThere('escrito lá')
      await server.api('PUT', `/api/v1/shares/${linkId}`, owner, { expiresAt: Date.now() + 500 })
      await new Promise((resolve) => setTimeout(resolve, 700))
      await flush()
      expect(await save({ noteId: id, workspaceId, visibility: 'public', expiresInDays: 7 })).toMatchObject({ confirmed: true, elsewhere: true })
      expect(await api().guests({ noteId: id, workspaceId })).toEqual([{ email: 'cliente@example.org', paused: true }])
      await api().resumeGuests({ noteId: id, workspaceId })
      expect(await page(guest)).toContain('escrito lá')
    })

    it('does not offer to send a text the page already has', async () => {
      await writeThere('o mesmo texto')
      await flush()
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('o mesmo texto') })
      await quiet()
      expect(await says()).toMatchObject({ elsewhere: true, older: false })
    })
  })

  it('does not put what the app writes by itself over a page another computer changed last', async () => {
    const id = await noteWith('daqui')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    const other = testHost([notesModule, shareModule])
    try {
      const there = { share: other.client(shareContract), notes: other.client(notesContract) }
      await there.share.connect({ url: proxy.url })
      await there.share.signIn({ email: 'ana@example.com', password: PASSWORD })
      other.host.db.run('INSERT INTO notes (id, title, created_at, updated_at) VALUES (:id, :title, 1, 1)', { id, title: 'Plano' })
      const flushThere = () => other.host.ctx('test').use('shareLinks').flush()
      await flushThere()
      await there.notes.setUserDoc({ id, doc: markdownToDoc('de lá') })
      await flushThere()
      await flush()
      // the texts differ, so the one here can be sent
      expect(await api().get({ noteId: id })).toMatchObject({ elsewhere: true, older: true, confirmed: true })

      proxy.seen.length = 0
      t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app') })
      await new Promise((resolve) => setTimeout(resolve, 4000))
      await flush()
      expect(proxy.seen.filter((line) => line.startsWith('PUT'))).toEqual([])
      expect(await page(url)).toContain('de lá')
      expect(await api().get({ noteId: id })).toMatchObject({ elsewhere: true, older: true, stale: false })

      // the person editing here takes the page over, and then the other computer is the one that waits
      await notes().setUserDoc({ id, doc: markdownToDoc('escrito por mim') })
      await expect.poll(() => page(url), { timeout: 10_000 }).toContain('escrito por mim')
      // the page has it before the answer is back here
      await expect.poll(() => api().get({ noteId: id }), { timeout: 5000 }).toMatchObject({ elsewhere: false, older: false })
      await flushThere()
      other.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc('escrito pelo app de lá') })
      await flushThere()
      expect(await page(url)).toContain('escrito por mim')
    } finally { await other.dispose() }
  })

  it('shows someone let in on the server, and goes on following the note', async () => {
    const id = await noteWith('texto')
    const { link } = await server.api<{ link: string }>('POST', `/api/v1/workspaces/${workspaceId}/invites`, owner, { email: 'bia@example.com', role: 'member' })
    await accept(server, link, 'Bia')
    expect(await save({ noteId: id, workspaceId, visibility: 'private' })).toMatchObject({ people: [], confirmed: true })
    // what the server does when the owner allows a request for access there
    const db = new DatabaseSync(server.file)
    db.prepare("INSERT INTO share_people (share_id, user_id) SELECT s.id, u.id FROM shares s, users u WHERE u.email = 'bia@example.com'").run()
    db.close()
    await flush()
    expect(await api().get({ noteId: id })).toMatchObject({ people: ['bia@example.com'], wanted: { people: ['bia@example.com'] }, confirmed: true, elsewhere: false })
    await notes().setUserDoc({ id, doc: markdownToDoc('texto mudado') })
    await flush()
    const { id: share } = (await api().get({ noteId: id }))!
    expect(await server.api('GET', `/api/v1/shares`, owner)).toMatchObject([{ id: share, people: ['bia@example.com'] }])
    expect(JSON.stringify(await server.api('GET', `/api/v1/shares/${share}`, owner))).toContain('texto mudado')
  })

  it('makes a link in one step where the other computer already has one', async () => {
    const id = await noteWith('texto')
    await server.api('POST', `/api/v1/workspaces/${workspaceId}/shares`, owner, { noteId: id, title: 'Plano', doc: markdownToDoc('de fora'), visibility: 'workspace' })
    expect(await save({ noteId: id, workspaceId, visibility: 'public' })).toMatchObject({ confirmed: true, visibility: 'public', others: [] })
    expect((await links()).map((l) => l.visibility)).toEqual(['public'])
  })

  it('lets someone demoted to viewer close a link that has no end date', async () => {
    await asBia()
    const id = await noteWith('texto')
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    await server.api('PATCH', `/api/v1/workspaces/${workspaceId}/members/${(await api().status()).user!.id}`, owner, { role: 'viewer' })
    // what the dialog sends for "never"
    expect(await save({ noteId: id, workspaceId, visibility: 'private', expiresInDays: null })).toMatchObject({ visibility: 'private', confirmed: true })
    expect(await page(url)).toBe(303)
  })

  it('stops following a withdrawn summary, says so, and replaces it when asked', async () => {
    const id = await noteWith('minhas notas')
    await notes().setAiDoc({ id, doc: markdownToDoc('resumo retirado') })
    const { url } = await save({ noteId: id, workspaceId, visibility: 'public' })
    t.host.db.run('UPDATE notes SET ai_doc = NULL WHERE id = :id', { id })
    await flush()
    // nothing changes for the readers unasked, and the screen does not call it an ordinary public link
    expect(await page(url)).toContain('resumo retirado')
    expect([await label(id), (await api().get({ noteId: id }))!.held]).toEqual(['held', true])
    expect(await save({ noteId: id, workspaceId, visibility: 'public', source: 'mine' })).toMatchObject({ held: false, url })
    expect(await label(id)).toBe('public')
    expect(await page(url)).toContain('minhas notas')
    expect(await page(url)).not.toContain('resumo retirado')
  })
})

describe('a server that answers badly', () => {
  let bad: Server
  afterEach(async () => { bad.closeAllConnections(); await new Promise((resolve) => bad.close(resolve)) })
  async function serve(answer: Parameters<typeof createServer>[1]): Promise<string> {
    bad = createServer(answer!)
    await new Promise<void>((resolve) => bad.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(bad.address() as AddressInfo).port}`
  }
  const info = JSON.stringify({ app: 'acai', version: '1.0.0', email: false })

  it('is refused when the shapes are wrong, and can still be left', async () => {
    const url = await serve((req, res) => { res.end(req.url === '/api/v1/server' ? info : JSON.stringify({ token: 'x', user: { id: 'u', email: 'a@example.com', name: 'A' }, workspaces: 5 })) })
    await api().connect({ url })
    await expect(signIn()).rejects.toMatchObject({ code: 'server_not_acai' })
    expect(await api().status()).toMatchObject({ user: null, workspaces: [] })
    expect((await api().disconnect()).url).toBeNull()
  })

  it('is cut off when an answer never ends', async () => {
    const mega = Buffer.alloc(1024 * 1024, ' ')
    let written = 0
    const url = await serve((_req, res) => {
      const more = (): void => { while (res.writable && written < 200) { written++; if (!res.write(mega)) { res.once('drain', more); return } } }
      more()
    })
    await expect(api().connect({ url })).rejects.toMatchObject({ code: 'server_not_acai' })
    expect(written).toBeLessThan(80)
  }, 30_000)

  it('is not given new links when it is too old to keep them in order', async () => {
    const asked: string[] = []
    const url = await serve((req, res) => {
      asked.push(`${req.method} ${req.url}`)
      if (req.url === '/api/v1/server') return res.end(JSON.stringify({ app: 'acai', version: '0.1.0', email: false }))
      if (req.url === '/api/v1/shares') return res.end('[]')
      res.end(JSON.stringify({ token: 'x', user: { id: 'u', email: 'a@example.com', name: 'A' }, workspaces: [{ id: 'w', name: 'W', role: 'member' }] }))
    })
    await api().connect({ url })
    await signIn()
    const id = await noteWith('texto')
    await expect(api().save({ noteId: id, workspaceId: 'w', visibility: 'public' })).rejects.toMatchObject({ code: 'server_old' })
    expect(await api().get({ noteId: id })).toBeNull()
    expect(asked.filter((line) => /^(PUT|POST) .*shares/.test(line))).toEqual([])
  })

  it('still gets the removals that wait when it names a role this app does not know', async () => {
    const id = await noteWith('texto')
    await save({ noteId: id, workspaceId, visibility: 'public' })
    const real = server.url
    let refuse = true
    const url = await serve((req, res) => {
      if (refuse && req.method === 'DELETE') return void req.socket.destroy()
      void fetch(real + req.url, { method: req.method!, headers: { authorization: req.headers.authorization ?? '' } })
        .then(async (r) => { res.writeHead(r.status).end((await r.text()).replaceAll('"role":"owner"', '"role":"auditor"')) })
        .catch(() => { res.destroy() })
    })
    t.host.db.run('UPDATE share_account SET url = :url', { url })
    t.host.db.run('UPDATE share_links SET server = :url', { url })
    t.host.secrets.set('share.token', JSON.stringify({ url, token: JSON.parse(t.host.secrets.get('share.token')!).token }))
    await api().remove({ noteId: id })
    refuse = false
    await t.host.start()
    await expect.poll(links, { timeout: 10_000 }).toEqual([])
    expect((await api().status()).workspaces).toMatchObject([{ role: 'viewer' }])
  })
})
