/** Who may ask an AI service about a shared note: chosen in the share window, held by the server, and by nothing else. */
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notesContract } from '@shared/contracts/notes'
import { shareContract } from '@shared/contracts/share'
import { markdownToDoc } from '@shared/doc'
import notesModule from '@main/modules/notes'
import shareModule from '@main/modules/share'
import { transferModule } from '@main/modules/transfer'
import { createBackup, restoreBackup } from '@main/modules/transfer/backup'
import { testHost } from './helpers'
import { allowQuestions, ASKING, localServer, type LocalServer } from './server'

const AGREED = `own ${ASKING.ACAI_AI_ADDRESSES}`
let t: ReturnType<typeof testHost>
let server: LocalServer
let workspaceId: string
let noteId: string
const api = () => t.client(shareContract)

async function start(env: Record<string, string>) {
  server = await localServer(env)
  const invite = server.workspace('Equipe', 'ana@example.com')
  t = testHost([notesModule, shareModule, transferModule({ open: async () => [], save: async () => null })])
  await api().connect({ url: server.url })
  workspaceId = (await api().useLink({ link: invite, name: 'Ana', password: 'test-password-only' })).workspaces[0]!.id
  const notes = t.client(notesContract)
  noteId = (await notes.create({ title: 'Plano' })).id
  await notes.setUserDoc({ id: noteId, doc: markdownToDoc('texto') })
}
/** The link the share window shows now, which is what it asks and saves with. */
const linkId = async () => (await api().get({ noteId }))?.id ?? 'no-link'
const questions = async () => api().questions({ noteId, linkId: await linkId() })
const setQuestions = async (choice: { who: 'none' | 'readers' | 'anyone'; agreed: string }) => api().setQuestions({ noteId, linkId: await linkId(), ...choice })
const share = (visibility: 'workspace' | 'public' = 'workspace') => api().save({ noteId, workspaceId, visibility })
afterEach(async () => { vi.restoreAllMocks(); await t.dispose(); await server.close() })

describe('with a service in the workspace', { timeout: 30_000 }, () => {
  beforeEach(async () => { await start(ASKING); await allowQuestions(server, 'ana@example.com') }, 60_000)

  it('is offered once the link exists, starts closed, and keeps what was chosen', async () => {
    expect(await questions()).toBeNull()
    await expect(setQuestions({ who: 'readers', agreed: AGREED })).rejects.toMatchObject({ code: 'share_questions_moved' })
    await share()
    expect(await questions()).toMatchObject({ who: 'none', choices: ['none', 'readers'], service: 'ai.example.org', agreed: AGREED, workspace: 'Equipe', transcript: false })
    await expect(setQuestions({ who: 'readers', agreed: 'openai' })).rejects.toMatchObject({ code: 'server_questions_service_changed' })
    await expect(setQuestions({ who: 'anyone', agreed: AGREED })).rejects.toMatchObject({ code: 'server_questions_not_public' })
    expect(await setQuestions({ who: 'readers', agreed: AGREED })).toMatchObject({ who: 'readers' })
    await share('public')
    expect(await questions()).toMatchObject({ who: 'readers', choices: ['none', 'readers', 'anyone'] })
  })

  it('says that it cannot know while the link has an address but is not ready, instead of nothing', async () => {
    const link = await share('public')
    await setQuestions({ who: 'anyone', agreed: AGREED })
    await server.stop()
    // narrowed with no server: its page is still public there, and takes questions
    expect(await share('workspace')).toMatchObject({ confirmed: false, url: link!.url })
    await expect(questions()).rejects.toMatchObject({ code: 'share_questions_link' })
    await expect(setQuestions({ who: 'none', agreed: AGREED })).rejects.toMatchObject({ code: 'share_questions_link' })
    await server.start()
    await t.host.ctx('test').use('shareLinks').flush()
    expect(await questions()).toMatchObject({ who: 'readers' })
    await api().signOut()
    await expect(questions()).rejects.toMatchObject({ code: 'share_questions_link' })
  })

  it('a choice read for one link is not saved on the one the note has now, in another workspace', async () => {
    const other = (await api().useLink({ link: server.workspace('Outra', 'ana@example.com'), name: 'Ana', password: 'test-password-only' })).workspaces.find((w) => w.name === 'Outra')!.id
    await allowQuestions(server, 'ana@example.com')
    await share()
    const before = await linkId()
    await api().save({ noteId, workspaceId: other, visibility: 'workspace' })
    expect(await linkId()).not.toBe(before)
    // the same service is agreed to in both, so only the link tells them apart
    await expect(api().setQuestions({ noteId, linkId: before, who: 'readers', agreed: AGREED })).rejects.toMatchObject({ code: 'share_questions_moved' })
    await expect(api().questions({ noteId, linkId: before })).rejects.toMatchObject({ code: 'share_questions_moved' })
    expect(await questions()).toMatchObject({ who: 'none', workspace: 'Outra', agreed: AGREED })
  })

  it('while the server has questions off, shows the choice that waits and lets it be closed', async () => {
    await share()
    await allowQuestions(server, 'ana@example.com', false)
    // nothing would come back, so there is nothing to show
    expect(await questions()).toBeNull()
    await allowQuestions(server, 'ana@example.com')
    await setQuestions({ who: 'readers', agreed: AGREED })
    await allowQuestions(server, 'ana@example.com', false)
    expect(await questions()).toMatchObject({ who: 'readers', off: true, choices: ['none', 'readers'], service: 'ai.example.org' })
    await expect(setQuestions({ who: 'readers', agreed: AGREED })).rejects.toMatchObject({ code: 'server_questions_off' })
    expect(await setQuestions({ who: 'none', agreed: AGREED })).toBeNull()
    await allowQuestions(server, 'ana@example.com')
    expect(await questions()).toMatchObject({ who: 'none', off: false })
  })

  it('a restore does not bring back what was closed since, nor send anything about it', async () => {
    await share('public')
    await setQuestions({ who: 'anyone', agreed: AGREED })
    const path = join(t.dir, 'copia.zip')
    await createBackup(t.host.ctx('test'), path, { audio: false })
    await setQuestions({ who: 'none', agreed: AGREED })
    const sent = vi.spyOn(globalThis, 'fetch')
    await restoreBackup(t.host.ctx('test'), path)
    t.host.bus.emit('library.restored', {})
    await t.host.ctx('test').use('shareLinks').flush()
    await share('public')
    expect(sent.mock.calls.length).toBeGreaterThan(0)
    expect(sent.mock.calls.filter(([url]) => String(url).includes('/questions'))).toEqual([])
    expect(await questions()).toMatchObject({ who: 'none', changed: false })
  })

  it('sharing from another part of the app opens no questions, whatever it asks for', async () => {
    await t.host.ctx('test').use('shareLinks').save({ noteId, workspaceId, visibility: 'public', transcript: false, expiresInDays: null, people: [], who: 'anyone', questions: 'anyone', agreed: AGREED } as never)
    expect(await questions()).toMatchObject({ who: 'none' })
  })
})

it('a server that offers nothing to choose shows nothing, and one that fails says so', { timeout: 60_000 }, async () => {
  await start({})
  await share()
  expect(await questions()).toBeNull()
  const real = globalThis.fetch
  const answer = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => (String(url).endsWith('/questions') ? new Response(JSON.stringify(body), { status }) : real(url, init)))
  // what a server without this address says
  answer(404, { error: { code: 'not_found' } })
  expect(await questions()).toBeNull()
  answer(500, { error: { code: 'internal' } })
  await expect(questions()).rejects.toMatchObject({ code: 'server_internal' })
  // a newer server's answer is read as the most open one, never as closed
  const state = { who: 'guests', choices: ['none', 'readers', 'guests'], service: 'X', agreed: 'x', changed: false, off: false, workspace: 'E', transcript: false, limits: { person: 1, link: 1 } }
  answer(200, state)
  expect(await questions()).toMatchObject({ who: 'anyone', choices: ['none', 'readers'] })
})
