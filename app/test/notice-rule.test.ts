/** The rule that posts the notice for the participants when a recording begins: what goes, when, and what it never does. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { automationsContract, type Trigger } from '@shared/contracts/automations'
import { includeSchema } from '@shared/contracts/connectors'
import { noticeText } from '@shared/told'
import { defineModule } from '@main/core/module'
import { automationsModule } from '@main/modules/automations'
import { NOTICE_MS } from '@main/modules/connectors/service'
import type { RecordingState } from '@main/services'
import { untold } from '../src/renderer/src/modules/automations/notice'
import { setup, type World } from './connectors/harness'

let w: World, folder: string, connectionId: string, failures: string[], about: boolean[]
/** the sound is kept until there is a speech model */
let kept = false
let live: { state: RecordingState; noteId: string | null; startedAt: number | null }
/** what another feature does as the recording begins, like the calendar filing the note */
let meanwhile: (noteId: string) => void
const api = () => w.t.client(automationsContract)
const bus = () => w.t.host.ctx('test').bus
const settings = () => w.t.host.settings
const OWN = 'Pessoal, vou transcrever. Tudo bem?', SOUND = 'O som da reunião também fica guardado no meu computador.'
const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 12)); await w.service.idle() } }

beforeEach(async () => {
  live = { state: 'idle', noteId: null, startedAt: null }; kept = false; failures = []; about = []; meanwhile = () => undefined
  w = await setup([
    defineModule({ id: 'privacy', settings: { 'privacy.consentPt': z.string().default(''), 'privacy.consentEn': z.string().default('') }, setup() {} }),
    defineModule({ id: 'recording', settings: { 'recording.keepSound': z.boolean().default(false) }, setup(ctx) { ctx.provide('recording', { state: () => live, keepsSound: () => kept } as never) } }),
    automationsModule({ gatherMs: 0, slipMs: 20 }),
    // set up later, so it hears of the recording after the rules do
    defineModule({ id: 'later', setup(ctx) { ctx.bus.on('recording.started', ({ noteId }) => meanwhile(noteId)) } }),
  ])
  settings().set('privacy.consentPt', OWN)
  folder = w.notes.saveFolder({ name: 'Clientes' }).id
  bus().on('automation.failed', ({ name, recording }) => { failures.push(name); about.push(recording) })
  connectionId = (await w.api.connect({ provider: 'slack', fields: { token: 'xoxb-teste' } })).connectionId
  await w.api.choices({ connectionId, action: 'message', option: 'channel' })
  w.server.seen.length = 0
})
afterEach(() => w.dispose())

const destination = (channel = 'C001') => ({ connectionId, action: 'message', options: { channel }, include: includeSchema.parse({ transcript: true }) })
async function rule({ name = 'Aviso', trigger = { kind: 'recording', targetId: folder } as Trigger, to = destination(), text = OWN, on = true } = {}) {
  const { id } = await api().save({ name, trigger, destination: to, notice: { lang: 'pt-BR', text } })
  if (on) await api().setEnabled({ id, enabled: true })
  return id
}
const note = (inFolder = true) => w.notes.create({ title: 'Demissão do Caio', ...(inFolder ? { folderId: folder } : {}) }).id
const begin = async (noteId: string) => { live = { state: 'recording', noteId, startedAt: (w.clock.at += 1000) }; w.notes.update(noteId, { status: 'recording' }); bus().emit('recording.started', { noteId }); await settle() }
const end = async () => { const noteId = live.noteId!; live = { state: 'idle', noteId: null, startedAt: null }; w.notes.update(noteId, { status: 'ready' }); bus().emit('recording.stopped', { noteId, reason: 'user' }); await settle() }
const posted = () => w.server.seen.filter((r) => r.path === '/api/chat.postMessage').map((r) => r.json)
const pass = async (ms: number) => { w.clock.at += ms; w.service.pump(); await settle() }
const of = (noteId: string) => api().notices({ noteId })

describe('a rule about recordings', () => {
  it('posts only the notice, once, as the recording begins', async () => {
    await rule()
    const id = note()
    await begin(id)
    expect(posted()).toEqual([expect.objectContaining({ channel: 'C001', text: OWN })])
    expect(w.server.seen.map((r) => r.body).join()).not.toMatch(/Caio|Clientes/)
    expect(await of(id)).toMatchObject([{ place: '#reunioes', status: 'posted', sound: false }])
    // a pause, and another recording of the same note
    bus().emit('recording.started', { noteId: id }); await settle()
    await end(); await begin(id)
    expect(posted()).toHaveLength(1)
    // that people were told is for the person to note
    expect(w.notes.get(id).meta).not.toHaveProperty('told')
    expect(failures).toEqual([])
  })
  it('posts nothing for a recording that ends at once, and waits for one that is paused at once', async () => {
    await rule()
    const slip = note(), paused = note()
    const start = (id: string) => { live = { state: 'recording', noteId: id, startedAt: (w.clock.at += 1000) }; bus().emit('recording.started', { noteId: id }) }
    const wait = () => new Promise((r) => setImmediate(() => setImmediate(r)))
    start(slip); await wait(); await end()
    expect([posted(), await of(slip), failures]).toEqual([[], [], []])
    // begun again before its time: only the second one counts
    start(slip); await wait(); live = { state: 'idle', noteId: null, startedAt: null }; bus().emit('recording.stopped', { noteId: slip, reason: 'user' }); start(slip); await settle()
    expect(posted()).toHaveLength(1)
    await end()
    start(paused); live.state = 'paused'; await settle()
    expect(posted()).toHaveLength(1)
    live.state = 'recording'; bus().emit('recording.started', { noteId: paused }); await settle()
    expect(posted()).toHaveLength(2)
    await end()
    // the devices still opening, after a pause, as its time comes
    const resumed = note()
    start(resumed); live.state = 'paused'; await wait(); live.state = 'starting'; await settle()
    expect(posted()).toHaveLength(2)
    live.state = 'recording'; bus().emit('recording.started', { noteId: resumed }); await settle()
    expect(posted()).toHaveLength(3)
  })
  it('counts what the person changed in the first moments', async () => {
    const id = await rule()
    const go = async (change: (noteId: string) => unknown) => {
      const noteId = note()
      live = { state: 'recording', noteId, startedAt: (w.clock.at += 1000) }; bus().emit('recording.started', { noteId })
      await new Promise((r) => setImmediate(r)); await change(noteId); await settle(); await end()
    }
    await go((noteId) => w.notes.removeFromFolder([noteId], folder))
    await go(() => api().setEnabled({ id, enabled: false }))
    // nor does what began without the folder, or without the rule, count from later on
    await go(async (noteId) => { await api().setEnabled({ id, enabled: true }); w.notes.addToFolder([noteId], folder) })
    const other = w.notes.saveFolder({ name: 'Vendas' }).id
    await api().save({ id, name: 'Aviso', trigger: { kind: 'recording', targetId: other }, destination: destination(), notice: { lang: 'pt-BR', text: OWN } })
    await go((noteId) => w.notes.addToFolder([noteId], other))
    expect(posted()).toEqual([])
    expect(await api().runs({})).toEqual([])
  })
  it('does not post again where it was, by a new rule in the place of a removed one, and says where it went when the rule changes', async () => {
    const id = await rule()
    const noteId = note()
    await begin(noteId); await end()
    await api().save({ id, name: 'Aviso', trigger: { kind: 'recording', targetId: folder }, destination: destination('C002'), notice: { lang: 'pt-BR', text: OWN } })
    expect(await of(noteId)).toMatchObject([{ place: '#reunioes', status: 'posted' }])
    await begin(noteId); await end()
    await api().remove({ id }); await rule()
    await begin(noteId)
    expect(posted()).toHaveLength(1)
  })
  it('does nothing until it is switched on, nor for a recording that had begun, another folder, or the end of one', async () => {
    const off = await rule({ on: false })
    const id = note()
    await begin(id)
    await api().setEnabled({ id: off, enabled: true })
    bus().emit('recording.started', { noteId: id }); await settle()
    await end(); await begin(note(false)); await end()
    w.notes.addToFolder([w.noteId], folder)
    bus().emit('note.enhanced', { id: w.noteId }); await settle()
    expect(posted()).toEqual([])
    expect(await api().runs({})).toEqual([])
  })
  it('counts the folder that the calendar files the note in as the recording begins, and none after that', async () => {
    await rule()
    const filed = note(false), late = note(false)
    meanwhile = (id) => { if (id === filed) w.notes.addToFolder([id], folder) }
    await begin(filed); await end()
    expect(posted()).toHaveLength(1)
    await begin(late); w.notes.addToFolder([late], folder)
    bus().emit('recording.started', { noteId: late }); await settle()
    expect(posted()).toHaveLength(1)
  })
  it('posts once where two folders lead to the same channel', async () => {
    const other = w.notes.saveFolder({ name: 'Vendas' }).id
    await rule(); await rule({ name: 'Outro', trigger: { kind: 'recording', targetId: other } }); await rule({ name: 'Vendas', to: destination('C002') })
    const id = note(); w.notes.addToFolder([id], other)
    await begin(id)
    expect(posted().map((p) => p.channel)).toEqual(['C001', 'C002'])
  })

  it('is refused with a text that is not the one that would go, or where no message can be posted', async () => {
    await expect(rule({ text: 'Outro texto' })).rejects.toMatchObject({ code: 'notice_changed' })
    await expect(api().save({ name: 'x', trigger: { kind: 'recording', targetId: folder }, destination: destination() })).rejects.toMatchObject({ code: 'notice_changed' })
    await expect(rule({ trigger: { kind: 'recording', targetId: 'nenhuma' } })).rejects.toMatchObject({ code: 'folder_missing' })
    const hook = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
    await expect(rule({ to: { connectionId: hook.connectionId, action: 'send', options: {} as never, include: includeSchema.parse({}) } })).rejects.toMatchObject({ code: 'notice_place' })
  })
  it('posts nothing once the text would be another, also for the sound, says so each time, and goes on after a new look', async () => {
    const id = await rule()
    settings().set('recording.keepSound', true)
    expect(await api().list()).toMatchObject([{ problem: 'notice_changed', notice: { text: OWN } }])
    const first = note(), second = note()
    await begin(first); await end(); await begin(second); await end()
    expect(posted()).toEqual([])
    expect(await of(first)).toMatchObject([{ place: '#reunioes', status: 'failed', errorCode: 'notice_changed' }])
    expect(failures).toEqual(['Aviso', 'Aviso'])
    const text = `${OWN} ${SOUND}`
    await api().save({ id, name: 'Aviso', trigger: { kind: 'recording', targetId: folder }, destination: destination(), notice: { lang: 'pt-BR', text } })
    // the first note was never told about: its next recording is
    await begin(first)
    expect(posted().map((p) => p.text)).toEqual([text])
    expect(await of(first)).toMatchObject([{ status: 'posted', sound: true }])
  })
  it('says that the sound is kept while a speech model is awaited, and what was approved then goes on after it came', async () => {
    kept = true
    await expect(rule()).rejects.toMatchObject({ code: 'notice_changed' })
    const text = `${OWN} ${SOUND}`
    await rule({ text })
    await begin(note()); await end()
    kept = false
    expect(await api().list()).toMatchObject([{ problem: null, notice: { text } }])
    await begin(note()); await end()
    expect(posted().map((p) => p.text)).toEqual([text, text])
    // other words are other words
    settings().set('privacy.consentPt', 'Outro')
    expect(await api().list()).toMatchObject([{ problem: 'notice_changed' }])
  })
  it('does not post a notice that says less than is true while a speech model is awaited', async () => {
    await rule()
    kept = true
    const id = note()
    await begin(id)
    expect([posted(), await of(id)]).toEqual([[], [expect.objectContaining({ status: 'failed', errorCode: 'notice_changed' })]])
  })
  it('keeps the language it was saved with', async () => {
    const text = noticeText({ own: '', lang: 'en', sound: false, channel: true }).text
    const { id } = await api().save({ name: 'Notice', trigger: { kind: 'recording', targetId: folder }, destination: destination(), notice: { lang: 'en', text } })
    await api().setEnabled({ id, enabled: true })
    settings().set('privacy.consentPt', 'Outro')
    await begin(note())
    expect(posted().map((p) => p.text)).toEqual([text])
  })

  describe('when the service does not answer', () => {
    const down = () => { w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { json: { ok: false, error: 'ratelimited' } } : null) }
    it('tries again while the recording goes on, for five minutes', async () => {
      await rule(); down()
      const id = note()
      await begin(id)
      expect(await of(id)).toMatchObject([{ status: 'sending' }])
      // it does not wait for the note, which is being recorded
      expect((await api().runs({}))[0]).toMatchObject({ status: 'queued', waiting: null })
      w.server.state.override = null
      await pass(31_000)
      expect(await of(id)).toMatchObject([{ status: 'posted' }])
    })
    it('tries again also while the devices open after a pause, and not for a recording that has not begun', async () => {
      await rule(); down()
      const id = note()
      await begin(id); w.server.state.override = null
      live.state = 'starting'
      await pass(31_000)
      expect(await of(id)).toMatchObject([{ status: 'posted' }])
      await end(); down()
      const other = note()
      await begin(other); w.server.state.override = null
      const tries = posted().length
      live = { state: 'starting', noteId: other, startedAt: w.clock.at + 1 }
      await pass(31_000)
      expect(posted()).toHaveLength(tries)
      expect(await of(other)).toMatchObject([{ status: 'failed', errorCode: 'notice_off' }])
    })
    it('gives up then, and says so', async () => {
      await rule(); down()
      const id = note()
      await begin(id)
      for (let i = 0; i < 12; i++) await pass(60_000)
      const tries = posted().length
      expect(tries).toBeGreaterThan(1)
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'rate_limited' }])
      expect(failures).toEqual(['Aviso'])
      w.server.state.override = null
      await pass(3_600_000)
      expect(posted()).toHaveLength(tries)
      // the person may want it all the same, while it is being recorded
      const [run] = await api().runs({})
      await w.api.retry({ id: run!.deliveryId! }); await settle()
      expect(await of(id)).toMatchObject([{ status: 'posted' }])
    })
    it('does not post it late after the computer slept', async () => {
      await rule(); down()
      const id = note()
      await begin(id); w.server.state.override = null
      const tries = posted().length
      await pass(NOTICE_MS + 1000)
      expect(posted()).toHaveLength(tries)
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'notice_late' }])
    })
    it('does not post it once the recording ended, and says so', async () => {
      await rule(); down()
      const id = note()
      await begin(id); w.server.state.override = null
      const tries = posted().length
      await end()
      // at once, not when its next try is due
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'notice_off' }])
      await pass(31_000)
      expect(posted()).toHaveLength(tries)
      expect(failures).toEqual(['Aviso'])
      // nobody was told: the next recording of the note is a new try
      await begin(id)
      expect(await of(id)).toMatchObject([{ status: 'posted' }])
    })
    it('says so too when the recording ended while it was on its way and it was refused', async () => {
      await rule()
      const id = note()
      w.server.state.override = (r) => {
        if (r.path !== '/api/chat.postMessage') return null
        live = { state: 'idle', noteId: null, startedAt: null }; bus().emit('recording.stopped', { noteId: id, reason: 'user' })
        return { json: { ok: false, error: 'ratelimited' } }
      }
      await begin(id); await pass(31_000)
      expect(posted()).toHaveLength(1)
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'notice_off' }])
      expect(failures).toEqual(['Aviso'])
    })
    it('does not post it after a recording that ended without a word', async () => {
      await rule(); down()
      const id = note()
      await begin(id); w.server.state.override = null
      const tries = posted().length
      live = { state: 'idle', noteId: null, startedAt: null }
      await pass(31_000)
      expect(posted()).toHaveLength(tries)
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'notice_off' }])
    })
    it('says so for each meeting, not only the first', async () => {
      await rule()
      w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { json: { ok: false, error: 'channel_not_found' } } : null)
      await begin(note()); await end(); await begin(note())
      expect(failures).toEqual(['Aviso', 'Aviso'])
      expect(about).toEqual([true, true])
    })
    it('does not post words that changed meanwhile, and says so', async () => {
      await rule(); down()
      const id = note()
      await begin(id); w.server.state.override = null
      const tries = posted().length
      settings().set('recording.keepSound', true)
      await pass(31_000)
      expect(posted()).toHaveLength(tries)
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'notice_off' }])
      expect(failures).toEqual(['Aviso'])
    })
    it('does not post the old words when the rule already has others', async () => {
      await rule(); down()
      const id = note()
      await begin(id); w.server.state.override = null
      const tries = posted().length
      settings().set('recording.keepSound', true)
      w.t.host.db.run('UPDATE automation_rules SET notice = :notice', { notice: JSON.stringify({ lang: 'pt-BR', text: `${OWN} ${SOUND}` }) })
      await pass(31_000)
      expect(posted()).toHaveLength(tries)
      expect(await of(id)).toMatchObject([{ status: 'failed', errorCode: 'notice_off' }])
    })
    it('does not post it twice when the answer was lost, in a later recording either', async () => {
      await rule()
      w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? 'cut' : null)
      const id = note()
      await begin(id)
      expect(await of(id)).toMatchObject([{ status: 'unsure' }])
      expect(failures).toEqual(['Aviso'])
      w.server.state.override = null
      await pass(60_000); await end(); await begin(id)
      expect(posted()).toHaveLength(1)
      // sent again by the person and refused: the first one may still be there
      w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { json: { ok: false, error: 'channel_not_found' } } : null)
      await w.api.retry({ id: (await api().runs({}))[0]!.deliveryId! }); await settle()
      expect(posted()).toHaveLength(2)
      expect(await of(id)).toMatchObject([{ status: 'unsure' }])
      w.server.state.override = null
      await end(); await begin(id)
      expect(posted()).toHaveLength(2)
    })
  })

  it('says of Teams only that it took it, and names the connection when nothing was queued', async () => {
    const { connectionId: teams } = await w.api.connect({ provider: 'teams', fields: { url: 'https://prod-1.westus.logic.azure.com/workflows/abc/triggers/manual', name: 'Vendas' } })
    await rule({ to: { connectionId: teams, action: 'message', options: {} as never, include: includeSchema.parse({}) } })
    const id = note(), other = note()
    await begin(id); await end()
    expect(await of(id)).toMatchObject([{ status: 'sent', service: 'Microsoft Teams', place: 'Vendas' }])
    settings().set('recording.keepSound', true)
    await begin(other)
    expect(await of(other)).toMatchObject([{ status: 'failed', errorCode: 'notice_changed', place: 'Vendas' }])
  })
  it('has standard words of its own for a channel, which has no chat of the call', async () => {
    for (const lang of ['pt-BR', 'en'] as const) {
      const [channel, call] = [true, false].map((c) => noticeText({ own: '', lang, sound: true, channel: c }).text)
      expect(call).toMatch(/chat/)
      expect(channel).not.toMatch(/chat/)
      expect(channel).toMatch(/canal|channel/)
      expect(channel).toContain(noticeText({ own: 'x', lang, sound: true }).added)
      expect(noticeText({ own: '', lang, sound: false, channel: true }).text).not.toMatch(/guardado|gravada|kept|recorded/)
    }
    settings().set('privacy.consentPt', '')
    await rule({ text: noticeText({ own: '', lang: 'pt-BR', sound: false, channel: true }).text })
    await begin(note())
    expect(posted()[0]!.text).toContain('reunião deste canal')
  })
  it('is switched off by restoring a backup, and by the person at once', async () => {
    const id = await rule()
    bus().emit('library.restored', {}); await settle()
    expect(await api().list()).toMatchObject([{ enabled: false, paused: 'restored' }])
    await begin(note()); await end()
    await api().setEnabled({ id, enabled: true }); await api().setEnabled({ id, enabled: false })
    await begin(note())
    expect(posted()).toEqual([])
  })
  it('sends the note itself when it becomes a rule about notes, although the notice went', async () => {
    const id = await rule()
    await begin(note()); await end()
    const noteId = (await api().runs({}))[0]!.noteId
    w.notes.removeFromFolder([noteId], folder)
    w.notes.update(noteId, { userDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Metas.' }] }] } })
    await api().save({ id, name: 'Aviso', trigger: { kind: 'folder', targetId: folder }, destination: { ...destination(), include: includeSchema.parse({ summary: false }) } })
    expect(await api().list()).toMatchObject([{ notice: null, problem: null }])
    w.notes.addToFolder([noteId], folder); await settle(); await settle()
    expect(posted()).toHaveLength(2)
    expect(posted()[1]!.text).toContain('Metas.')
  })
})

describe('next to a rule that tells a webhook of events', () => {
  const NOTHING = { summary: false, notes: false, transcript: false, people: false }
  const hook = async (trigger: Trigger, on = true) => {
    const { connectionId: at } = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
    const { id } = await api().save({ name: 'Eventos', trigger, destination: { connectionId: at, action: 'event', options: {}, include: NOTHING }, ...(trigger.kind === 'recording' ? { notice: { lang: 'pt-BR' as const, text: OWN } } : {}) })
    await api().setEnabled({ id, enabled: on })
  }
  const told = () => w.server.seen.filter((r) => r.host === 'exemplo.com.br').map((r) => r.json)
  it('each does its own, once, for a note that is created and recorded', async () => {
    await hook({ kind: 'created' }); await hook({ kind: 'folder', targetId: folder }); await rule()
    const id = note()
    await begin(id)
    // the webhook hears nothing of the recording: of the new note while it goes on, of the folder after it
    await pass(61_000)
    expect(posted()).toHaveLength(1)
    expect(told().map((e) => e.type)).toEqual(['note.created'])
    await end(); await pass(1000)
    expect(told().map((e) => e.type)).toEqual(['note.created', 'note.added_to_folder'])
    expect(JSON.stringify(told())).not.toContain(OWN)
    expect(posted()).toHaveLength(1)
    const keys = w.t.host.db.all<{ key: string }>('SELECT key FROM deliveries').map((d) => d.key.replace(/:.*/, ''))
    expect(keys.sort()).toEqual(['auto', 'auto', 'notice'])
    expect(await of(id)).toHaveLength(1)
  })
  it('a webhook takes no notice, and Slack no events', async () => {
    await expect(hook({ kind: 'recording', targetId: folder })).rejects.toMatchObject({ code: 'notice_place' })
    await expect(rule({ trigger: { kind: 'edited' } })).rejects.toMatchObject({ code: 'events_only' })
  })
  it('no event posts a notice, whatever happens to a note while it is being recorded', async () => {
    const id = note()
    await begin(id)
    const ruleId = await rule()
    for (const [name, more] of [['note.created', {}], ['note.edited', { fields: ['userDoc'] }], ['note.shared', {}], ['note.folderAdded', { folderId: folder }], ['note.enhanced', {}]] as const) bus().emit(name, { id, ...more } as never)
    bus().emit('delivery.outdated', { id: 'd', rule: ruleId, noteId: id })
    await settle(); await pass(61_000)
    expect(posted()).toEqual([])
    expect(await api().runs({})).toEqual([])
  })
  it('a notice is no newer event: an edit that failed before it can still be told', async () => {
    const id = await rule(), noteId = note()
    const { connectionId: at } = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
    const events = () => api().save({ id, name: 'Aviso', trigger: { kind: 'edited' }, destination: { connectionId: at, action: 'event', options: {}, include: NOTHING } })
    await events()
    w.server.state.override = () => 'hang'
    bus().emit('note.edited', { id: noteId, fields: ['userDoc'] } as never)
    await settle()
    for (const ms of [61_000, 30_000, 120_000, 600_000, 3_600_000, 21_600_000]) await pass(ms)
    const [run] = await api().runs({})
    expect(run).toMatchObject({ status: 'failed', errorCode: 'uncertain' })
    w.server.state.override = null
    await api().save({ id, name: 'Aviso', trigger: { kind: 'recording', targetId: folder }, destination: destination(), notice: { lang: 'pt-BR', text: OWN } })
    await begin(noteId); await end()
    expect(posted()).toHaveLength(1)
    await events()
    w.notes.update(noteId, { title: 'Outro' })
    w.server.seen.length = 0
    await w.api.retry({ id: run!.deliveryId! })
    await settle(); await pass(1000)
    expect(told().map((e) => e.data.note.title)).toEqual(['Outro'])
  })
  it('a rule that posted a notice and becomes one about events starts anew, and back again does not repeat the notice', async () => {
    const id = await rule(), noteId = note()
    await begin(noteId); await end()
    const { connectionId: at } = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
    await api().save({ id, name: 'Aviso', trigger: { kind: 'edited' }, destination: { connectionId: at, action: 'event', options: {}, include: NOTHING } })
    bus().emit('note.edited', { id: noteId, fields: ['userDoc'] } as never)
    await settle(); await pass(61_000)
    expect(told().map((e) => e.type)).toEqual(['note.edited'])
    expect(await of(noteId)).toMatchObject([{ status: 'posted', place: '#reunioes' }])
    await api().save({ id, name: 'Aviso', trigger: { kind: 'recording', targetId: folder }, destination: destination(), notice: { lang: 'pt-BR', text: OWN } })
    await begin(noteId)
    expect(posted()).toHaveLength(1)
  })
})

describe('what the bar of the recording says is amiss', () => {
  const p = { id: 'r', service: 'S', place: '#c', at: 100, sound: false, errorCode: null, errorMessage: null }
  it('is a notice that did not go, may not have, went for an earlier recording, or left out the sound', () => {
    expect(untold({ ...p, status: 'posted' }, 50, false)).toBe(false)
    expect(untold({ ...p, status: 'sending' }, 50, false)).toBe(false)
    expect(untold({ ...p, status: 'sent' }, 50, false)).toBe(false)
    expect(untold({ ...p, status: 'sent' }, 50, true)).toBe(true)
    expect(untold({ ...p, status: 'failed' }, 50, false)).toBe(true)
    expect(untold({ ...p, status: 'unsure' }, 50, false)).toBe(true)
    expect(untold({ ...p, status: 'posted' }, 150, false)).toBe(true)
    expect(untold({ ...p, status: 'posted' }, 50, true)).toBe(true)
    expect(untold({ ...p, status: 'posted', sound: true }, 50, true)).toBe(false)
  })
})
