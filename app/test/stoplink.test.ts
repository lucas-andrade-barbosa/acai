import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shareContract } from '@shared/contracts/share'
import { stopLinkContract } from '@shared/contracts/stoplink'
import { noticeWith } from '@shared/told'
import { defineModule } from '@main/core/module'
import notesModule from '@main/modules/notes'
import { createBackup, restoreBackup } from '@main/modules/transfer/backup'
import shareModule from '@main/modules/share'
import transferModule from '@main/modules/transfer'
import stopLinkModule from '@main/modules/stoplink'
import type { RecordingState } from '@main/services'
import { testHost } from './helpers'
import { localServer, type LocalServer } from './server'

let t: ReturnType<typeof testHost>
let server: LocalServer
let state: RecordingState
let noteId: string | null
let did: string[]
const asked: string[] = []

const recording = defineModule({
  id: 'recording',
  setup(ctx) {
    ctx.provide('recording', {
      busy: () => false,
      state: () => ({ state, noteId, startedAt: null }),
      start: async (id) => { state = 'recording'; noteId = id; ctx.bus.emit('recording.started', { noteId: id }) },
      pause: async () => { state = 'paused'; did.push('pause'); ctx.bus.emit('recording.paused', { noteId: noteId! }) },
      resume: async () => { state = 'recording'; did.push('resume'); ctx.bus.emit('recording.started', { noteId: noteId! }) },
      stop: async (reason) => { const id = noteId!; state = 'idle'; noteId = null; did.push('stop'); ctx.bus.emit('recording.stopped', { noteId: id, reason }) },
      segments: () => [], quietMs: () => null, holdWhile: () => undefined, goOn: () => undefined, undoable: () => new Set(),
    })
  },
})
const watcher = defineModule({ id: 'watch', setup(ctx) { ctx.bus.on('stopLink.asked', ({ noteId: id }) => { asked.push(id) }) } })

beforeEach(async () => {
  state = 'idle'; noteId = null; did = []; asked.length = 0
  server = await localServer()
  const invite = server.workspace('Equipe', 'ana@example.com')
  t = testHost([notesModule, shareModule, recording, stopLinkModule, watcher, defineModule({ id: 'transfer', migrations: transferModule.migrations!, settings: transferModule.settings!, setup() {} })])
  await t.host.start()
  await t.client(shareContract).connect({ url: server.url })
  await t.client(shareContract).useLink({ link: invite, name: 'Ana', password: 'test-password-only' })
}, 30_000)
afterEach(async () => { await t.dispose(); await server.close() })

const api = () => t.client(stopLinkContract)
const record = () => t.host.ctx('test').use('recording').start('note-1')
const linkFor = () => t.host.ctx('test').use('stopLink').linkFor('note-1')
const page = async (url: string) => { const r = await fetch(url); return { status: r.status, text: await r.text() } }
const ask = (url: string) => fetch(url, { method: 'POST', headers: { origin: server.url }, redirect: 'manual' })
const soon = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 12_000, interval: 200 })

describe('the link to ask to stop', () => {
  it('is made only while recording, and stays out of the notice unless turned on', async () => {
    await expect(api().make()).rejects.toMatchObject({ code: 'stoplink_not_recording' })
    await record()
    expect(await linkFor()).toBeNull()
    expect((await api().state()).url).toBeNull()
    t.host.settings.set('stoplink.inNotice', true)
    const url = await linkFor()
    expect(url).toContain(`${server.url}/r/`)
    expect((await api().make()).url).toBe(url)
    expect(noticeWith('Aviso.', url, 'pt-BR')).toBe(`Aviso.\n\nPara me pedir que pare de transcrever: ${url}`)
    expect(noticeWith('Notice.', null, 'en')).toBe('Notice.')
  })

  it('pauses on a request, then says the app has it, and leaves the decision to the person', async () => {
    await record()
    const { url } = await api().make()
    await ask(url)
    await soon(() => expect(did).toEqual(['pause']))
    await soon(async () => expect((await page(url)).text).toContain('recebeu o pedido'))
    expect(asked).toEqual(['note-1'])
    expect(await api().state()).toMatchObject({ asked: true, unheard: null, noteId: 'note-1' })
    await api().answer({ what: 'continue' })
    expect(did).toEqual(['pause', 'resume'])
    expect((await api().state()).asked).toBe(false)
  })

  it('ends with the recording', async () => {
    await record()
    const { url } = await api().make()
    await t.host.ctx('test').use('recording').stop('user')
    expect((await api().state()).url).toBeNull()
    await soon(async () => expect((await page(url)).status).toBe(404))
    await soon(() => expect(t.host.db.all('SELECT 1 FROM stoplink_open')).toEqual([]))
  })

  it('leaves the link alone under another account, and takes it down when its own is back', async () => {
    await record()
    const { url } = await api().make()
    await t.client(shareContract).signOut()
    const other = server.workspace('Outra', 'bia@example.com')
    await t.client(shareContract).useLink({ link: other, name: 'Bia', password: 'test-password-only' })
    expect((await api().state()).unheard).toBe('account')
    await t.host.ctx('test').use('recording').stop('user')
    expect(t.host.db.all('SELECT 1 FROM stoplink_open')).toHaveLength(1)
    expect((await page(url)).status).toBe(200)
    await t.client(shareContract).signOut()
    await t.client(shareContract).signIn({ email: 'ana@example.com', password: 'test-password-only' })
    await record()
    const again = (await api().make()).url
    expect(again).not.toBe(url)
  })

  it('can be taken away while recording, and does not come back by itself', async () => {
    t.host.settings.set('stoplink.inNotice', true)
    await record()
    const url = (await linkFor())!
    await api().remove()
    await soon(async () => expect((await page(url)).status).toBe(404))
    await t.host.ctx('test').use('recording').resume()
    expect(await api().forNotice({ noteId: 'note-1' })).toEqual({ url: null, missing: false })
    expect((await api().state()).url).toBeNull()
    expect((await api().make()).url).not.toBe(url)
  })

  it('says when the notice had to go without the link', async () => {
    t.host.settings.set('stoplink.inNotice', true)
    await server.stop()
    await record()
    expect(await api().forNotice({ noteId: 'note-1' })).toEqual({ url: null, missing: true })
  })

  it('does not bring the choice back with a restored library', async () => {
    t.host.settings.set('stoplink.inNotice', true)
    const path = join(t.dir, 'backup.zip')
    await createBackup(t.host.ctx('test'), path, { audio: false })
    await restoreBackup(t.host.ctx('test'), path)
    expect(t.host.settings.get('stoplink.inNotice')).toBe(false)
  })

  it('says it is not heard when the server is gone, and the recording goes on and stops as ever', async () => {
    await record()
    await api().make()
    await server.stop()
    await soon(async () => expect((await api().state()).unheard).toBe('offline'))
    expect(state).toBe('recording')
    const before = Date.now()
    await t.host.ctx('test').use('recording').stop('user')
    expect(Date.now() - before).toBeLessThan(2000)
    // taken down when the server is back
    expect(t.host.db.all('SELECT 1 FROM stoplink_open')).toHaveLength(1)
  }, 30_000)
})
