import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { dictionaries, translate } from '@app/core/i18n'
import { sentence } from '@app/modules/automations/sentence'
import { automationsContract, type Trigger } from '@shared/contracts/automations'
import { includeSchema, type Include } from '@shared/contracts/connectors'
import { notesContract } from '@shared/contracts/notes'
import { privacyContract } from '@shared/contracts/privacy'
import { markdownToDoc } from '@shared/doc'
import { defineModule } from '@main/core/module'
import { automationsModule } from '@main/modules/automations'
import { privacyModule } from '@main/modules/privacy/privacy'
import { transferContract } from '@shared/contracts/transfer'
import { transferModule } from '@main/modules/transfer'
import { restoreBackup } from '@main/modules/transfer/backup'
import { FEW, type Automations } from '@main/modules/automations/service'
import { modules, providers } from '@main/modules/connectors/registry'
import { exportNote } from '@main/modules/connectors/note'
import { setup, type World } from './connectors/harness'

let w: World
let service: Automations
let api: ReturnType<typeof make>
const make = () => w.t.client(automationsContract)
beforeEach(async () => { w = await setup([automationsModule({ gatherMs: 0, onService: (s) => { service = s } })]); api = make() })
afterEach(() => w.dispose())

const hook = () => w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
/** Does something while the meeting's summary is not there yet, so that it is written after. */
async function unwritten<T>(work: () => Promise<T>): Promise<T> {
  const { aiDoc } = w.notes.get(w.noteId)
  w.notes.update(w.noteId, { aiDoc: null })
  try { return await work() } finally { w.notes.update(w.noteId, { aiDoc }) }
}
async function rule(trigger: Trigger = { kind: 'ready' }, { enabled = true, include = {} } = {}) {
  const { connectionId } = await hook()
  const destination = { connectionId, action: 'send', options: {}, include: includeSchema.parse(include) }
  const { id } = await api.save({ name: 'Para o CRM', trigger, destination })
  if (enabled) await unwritten(() => api.setEnabled({ id, enabled: true }))
  return { id, connectionId, destination }
}
/** as if the summary had never been written */
const forget = async () => { w.t.host.db.run('DELETE FROM automation_written') }
const bus = () => w.t.host.ctx('test').bus
/** lets the listeners run and the queue drain */
const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 4)); await w.service.idle() } }
const enhanced = async (id = w.noteId) => { bus().emit('note.enhanced', { id }); await settle() }
const sent = () => w.server.seen
/** the person's answer to the question as it is now */
const reply = async (id: string, send: boolean) => api.answer({ id, send, runs: (await api.asking()).find((a) => a.id === id)!.runs })

describe('automations', () => {
  it('are off until turned on, then send each note once with the parts they name', async () => {
    const { id } = await rule({ kind: 'ready' }, { enabled: false, include: { notes: false, people: false } })
    expect(await api.list()).toMatchObject([{ name: 'Para o CRM', enabled: false, problem: null }])
    await enhanced()
    expect(sent()).toHaveLength(0)
    await forget()
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    await enhanced()
    await enhanced()
    expect(sent()).toHaveLength(1)
    expect(sent()[0]!.json.data).toMatchObject({ notes: '', transcript: '', people: [] })
    expect(sent()[0]!.json.data.summary).toContain('março')
    expect(await api.runs({})).toMatchObject([{ automationName: 'Para o CRM', noteId: w.noteId, status: 'done' }])
    expect(await w.api.history({})).toHaveLength(1)
  })

  it('wait for a new note in a folder to have something, and send one that already has at once', async () => {
    const notes = w.t.client(notesContract)
    const folder = await notes.saveFolder({ name: 'Vendas' })
    await rule({ kind: 'folder', targetId: folder.id })
    await notes.addToFolder({ ids: [w.noteId], folderId: folder.id })
    await settle()
    expect(sent()).toHaveLength(1)
    const empty = await notes.create({ folderId: folder.id, title: 'Nova' })
    await settle()
    expect(sent()).toHaveLength(1)
    expect((await api.runs({}))[0]).toMatchObject({ noteId: empty.id, status: 'queued', waiting: 'summary' })
    w.notes.update(empty.id, { aiDoc: markdownToDoc('Resumo pronto.') })
    await enhanced(empty.id)
    expect(sent()).toHaveLength(2)
  })

  it('do not send a note half way through being written', async () => {
    const notes = w.t.client(notesContract)
    const folder = await notes.saveFolder({ name: 'Vendas' })
    await rule({ kind: 'folder', targetId: folder.id })
    w.notes.update(w.noteId, { status: 'processing' })
    await notes.addToFolder({ ids: [w.noteId], folderId: folder.id })
    await settle()
    expect(sent()).toHaveLength(0)
    w.notes.update(w.noteId, { status: 'ready' })
    await enhanced()
    expect(sent()).toHaveLength(1)
  })

  it('follow a tag', async () => {
    const notes = w.t.client(notesContract)
    const tag = await notes.saveTag({ name: 'cliente' })
    await rule({ kind: 'tag', targetId: tag.id })
    await enhanced()
    expect(sent()).toHaveLength(0)
    await notes.setTags({ id: w.noteId, tagIds: [tag.id] })
    await settle()
    expect(sent()).toHaveLength(1)
    await notes.deleteTag({ id: tag.id })
    expect(await api.list()).toMatchObject([{ problem: 'tag_missing' }])
  })

  it('leave imported and trashed notes alone', async () => {
    await rule()
    const imported = w.notes.create({ title: 'De fora', source: 'import' })
    w.notes.update(imported.id, { aiDoc: markdownToDoc('Texto.') })
    await enhanced(imported.id)
    w.notes.trash([w.noteId])
    await enhanced()
    expect(sent()).toHaveLength(0)
    expect(await api.runs({})).toEqual([])
  })

  it('stop what is waiting when turned off, changed or removed', async () => {
    for (const stop of [(id: string) => api.setEnabled({ id, enabled: false }), (id: string) => api.remove({ id })]) {
      const { id } = await rule()
      const note = w.notes.create({ title: 'Outra' })
      w.notes.update(note.id, { aiDoc: markdownToDoc('Texto.') })
      w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '60' } })
      await enhanced(note.id)
      await stop(id)
      w.server.state.override = null
      w.server.seen.length = 0
      w.clock.at += 120_000
      w.service.pump()
      await settle()
      expect(sent()).toHaveLength(0)
      expect((await api.runs({})).find((r) => r.noteId === note.id)).toMatchObject({ status: 'cancelled' })
      await api.remove({ id })
    }
  })

  it('say why when the connection is gone, in the list and in the history', async () => {
    const { connectionId, destination } = await rule()
    await w.api.disconnect({ connectionId })
    await enhanced()
    expect(await api.list()).toMatchObject([{ problem: 'not_connected' }])
    expect(await api.runs({})).toMatchObject([{ status: 'failed', errorCode: 'not_connected', deliveryId: null }])
    await expect(api.save({ name: 'x', trigger: { kind: 'ready' }, destination })).rejects.toMatchObject({ code: 'not_connected' })
  })
})

const read = () => ({ notes: w.t.client(notesContract) })
const parts = (include: Partial<Include>): Include => ({ summary: false, notes: false, transcript: false, people: false, ...include })
/** a note with its own words and, unless told otherwise, a summary */
const written = (title: string, { summary = 'Resumo pronto.', ...input }: { summary?: string | null; source?: 'demo' | 'live' } = {}) => {
  const note = w.notes.create({ title, ...input })
  w.notes.update(note.id, { userDoc: markdownToDoc('Pauta digitada.'), ...(summary ? { aiDoc: markdownToDoc(summary) } : {}) })
  return note.id
}
const slowDown = () => { w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '60' } }) }
const later = async () => { w.server.state.override = null; w.server.seen.length = 0; w.clock.at += 200_000; w.service.pump(); await settle() }
const runOf = async (noteId: string) => (await api.runs({})).find((r) => r.noteId === noteId)

describe('a rule switched off, changed or deleted', () => {
  it('stops also what is on its way and fails', async () => {
    const { id } = await rule()
    let stopped: unknown
    let first = true
    w.server.state.override = () => {
      if (!first) return null
      first = false
      stopped = api.setEnabled({ id, enabled: false })
      return { status: 429, headers: { 'retry-after': '60' } }
    }
    await enhanced()
    expect(await stopped).toEqual({ cancelled: 0, sending: 1 })
    expect(await runOf(w.noteId)).toMatchObject({ status: 'cancelled', errorCode: 'rule_changed' })
    await later()
    expect(sent()).toHaveLength(0)
    // on again: what was cancelled stays so
    await api.setEnabled({ id, enabled: true })
    await later()
    expect(sent()).toHaveLength(0)
  })

  it('says how many it cancelled, waiting for a retry or for a summary', async () => {
    const { id, destination } = await rule()
    slowDown()
    const change = [() => api.setEnabled({ id, enabled: false }), () => api.save({ id, name: 'Outro nome', trigger: { kind: 'ready' }, destination }), () => api.remove({ id })]
    for (const [i, stop] of change.entries()) {
      await api.setEnabled({ id, enabled: true })
      await enhanced(written(`Tentando ${i}`))
      const recorded = written(`Sem resumo ${i}`, { summary: null })
      w.notes.update(recorded, { status: 'ready', endedAt: Date.now() + 1 })
      await settle()
      expect(await runOf(recorded)).toMatchObject({ waiting: 'summary' })
      expect(await stop()).toMatchObject({ cancelled: 2, sending: 0 })
    }
    await later()
    expect(sent()).toHaveLength(0)
  })

  it('does not send to the old address when tried again', async () => {
    const { id, destination } = await rule()
    slowDown()
    await enhanced()
    const other = await w.api.connect({ provider: 'webhook', fields: { url: 'https://outro.com.br/hook', name: 'Novo' } })
    await api.save({ id, name: 'Para o CRM', trigger: { kind: 'ready' }, destination: { ...destination, connectionId: other.connectionId } })
    const { deliveryId } = (await runOf(w.noteId))!
    await expect(w.api.retry({ id: deliveryId! })).rejects.toMatchObject({ code: 'rule_changed' })
    await later()
    expect(sent()).toHaveLength(0)
  })
})

describe('what a rule leaves alone', () => {
  it('a note being recorded or written, also when its turn to be tried again comes', async () => {
    await rule()
    slowDown()
    await enhanced()
    for (const status of ['recording', 'paused', 'processing'] as const) {
      w.notes.update(w.noteId, { status, aiDoc: markdownToDoc('Metade de uma fra') })
      await later()
      expect(sent()).toHaveLength(0)
      expect(await runOf(w.noteId)).toMatchObject({ status: 'queued', waiting: 'note' })
    }
    w.notes.update(w.noteId, { status: 'ready', aiDoc: markdownToDoc('Uma frase inteira.') })
    await settle()
    expect(sent().map((r) => r.json.data.summary)).toEqual(['Uma frase inteira.'])
  })

  it('a note whose summary was there before the rule was switched on', async () => {
    const old = written('Do ano passado')
    const { id } = await rule()
    await enhanced(old)
    expect(sent()).toHaveLength(0)
    // written while it was off counts as before, too
    await api.setEnabled({ id, enabled: false })
    const meanwhile = written('Enquanto desligada')
    await enhanced(meanwhile)
    await new Promise((r) => setTimeout(r, 3))
    await api.setEnabled({ id, enabled: true })
    await enhanced(meanwhile)
    expect(sent()).toHaveLength(0)
    await enhanced(written('Nova'))
    expect(sent()).toHaveLength(1)
  })

  it.each(['folder', 'tag'] as const)('a note already in the %s when the rule was switched on, and one taken out while it waits', async (kind) => {
    const { notes } = read()
    const target = kind === 'folder' ? await notes.saveFolder({ name: 'Vendas' }) : await notes.saveTag({ name: 'vendas' })
    const put = (id: string) => (kind === 'folder' ? notes.addToFolder({ ids: [id], folderId: target.id }) : notes.setTags({ id, tagIds: [target.id] }))
    const take = (id: string) => (kind === 'folder' ? notes.removeFromFolder({ ids: [id], folderId: target.id }) : notes.setTags({ id, tagIds: [] }))
    const before = written('Já estava', { summary: null })
    await put(before)
    await rule({ kind, targetId: target.id })
    w.notes.update(before, { aiDoc: markdownToDoc('Resumo.') })
    await enhanced(before)
    expect(sent()).toHaveLength(0)
    const mistake = written('Engano', { summary: null })
    await put(mistake)
    await settle()
    await take(mistake)
    w.notes.update(mistake, { aiDoc: markdownToDoc('Resumo.') })
    await enhanced(mistake)
    expect(sent()).toHaveLength(0)
    expect(await runOf(mistake)).toMatchObject({ status: 'cancelled' })
  })

  it('the sample note', async () => {
    await rule()
    await enhanced(written('Exemplo', { source: 'demo' }))
    expect(sent()).toHaveLength(0)
    expect(await api.runs({})).toEqual([])
  })
})

describe('a summary that was chosen', () => {
  const filed = async (include: Partial<Include> = { summary: true, notes: true }, summary: string | null = null) => {
    const { notes } = read()
    const folder = await notes.saveFolder({ name: 'Vendas' })
    const made = await rule({ kind: 'folder', targetId: folder.id }, { include: parts(include) })
    const id = written('Planejamento', { summary })
    await notes.addToFolder({ ids: [id], folderId: folder.id })
    await settle()
    return { ...made, id }
  }
  it('is waited for, whatever else the note has', async () => {
    const { id } = await filed()
    expect(sent()).toHaveLength(0)
    expect(await runOf(id)).toMatchObject({ status: 'queued', waiting: 'summary' })
    w.notes.update(id, { aiDoc: markdownToDoc('Resumo pronto.') })
    await enhanced(id)
    expect(sent().map((r) => [r.json.data.summary, r.json.data.notes])).toEqual([['Resumo pronto.', 'Pauta digitada.']])
  })
  it('can be done without, by the person', async () => {
    const { id } = await filed()
    w.notes.update(id, { status: 'failed' })
    await settle()
    expect(sent()).toHaveLength(0)
    await api.sendNow({ id: (await runOf(id))!.id })
    await settle()
    expect(sent().map((r) => [r.json.data.summary, r.json.data.notes])).toEqual([['', 'Pauta digitada.']])
    expect(await runOf(id)).toMatchObject({ status: 'done', waiting: null })
    await expect(api.sendNow({ id: (await runOf(id))!.id })).rejects.toMatchObject({ code: 'nothing_waiting' })
  })
  it('is not sent for as nothing, nor in the middle of being written', async () => {
    const { id } = await filed({ summary: true })
    const run = (await runOf(id))!.id
    await expect(api.sendNow({ id: run })).rejects.toMatchObject({ code: 'nothing_to_send' })
    w.notes.update(id, { status: 'processing', aiDoc: markdownToDoc('Meta') })
    await expect(api.sendNow({ id: run })).rejects.toMatchObject({ code: 'note_busy' })
    await settle()
    expect(sent()).toHaveLength(0)
  })
  it('shows as waiting after a recording when no AI writes it', async () => {
    await rule()
    const id = written('Gravada', { summary: null })
    w.notes.update(id, { status: 'processing' })
    w.notes.update(id, { status: 'ready', endedAt: Date.now() + 1 })
    await settle()
    expect(sent()).toHaveLength(0)
    expect(await runOf(id)).toMatchObject({ waiting: 'summary' })
    await api.sendNow({ id: (await runOf(id))!.id })
    await settle()
    expect(sent()).toHaveLength(1)
  })
  it('does not go missing between two attempts', async () => {
    await rule()
    slowDown()
    await enhanced()
    w.notes.update(w.noteId, { aiDoc: null })
    await later()
    expect(sent()).toHaveLength(0)
    expect(await runOf(w.noteId)).toMatchObject({ status: 'queued', waiting: 'summary' })
  })
})

describe('where a rule may send', () => {
  const save = (connectionId: string, action: string, options: Record<string, string>, include: Partial<Include>) =>
    api.save({ name: 'Regra', trigger: { kind: 'ready' }, destination: { connectionId, action, options, include: parts(include) } })
  const sentTo = (path: string) => sent().filter((r) => r.path === path)

  it('never to a deal or a recipient of one note', async () => {
    const rd = await w.api.connect({ provider: 'rdstation', fields: { token: 'rd-teste' } })
    const [deal] = await w.api.choices({ connectionId: rd.connectionId, action: 'note', option: 'deal' })
    await expect(save(rd.connectionId, 'note', { deal: deal!.value }, { summary: true })).rejects.toMatchObject({ code: 'per_note' })
    await expect(save(rd.connectionId, 'note', {}, { summary: true })).rejects.toMatchObject({ code: 'per_note' })
    const gmail = await w.api.connect({ provider: 'gmail', fields: {} })
    await expect(save(gmail.connectionId, 'draft', { to: 'rui@cliente.com.br' }, { summary: true })).rejects.toMatchObject({ code: 'per_note' })
    // one stored some other way is refused by the queue as well
    const { id } = await save(gmail.connectionId, 'draft', {}, { summary: true })
    w.t.host.db.run(`UPDATE automation_rules SET enabled = 1, destination = json_set(destination, '$.options.to', 'rui@cliente.com.br') WHERE id = :id`, { id })
    await enhanced()
    expect(await runOf(w.noteId)).toMatchObject({ status: 'failed', errorCode: 'per_note', deliveryId: null })
    await expect(w.service.deliver({ provider: 'gmail', action: 'draft', noteId: w.noteId, key: 'x', options: { rule: id } })).rejects.toMatchObject({ code: 'per_note' })
  })

  it('uses no address of the participants when people are left out', async () => {
    const gmail = await w.api.connect({ provider: 'gmail', fields: {} })
    const raw = () => Buffer.from(sentTo('/gmail/v1/users/me/drafts').at(-1)!.json.message.raw, 'base64url').toString('utf8')
    const { id } = await save(gmail.connectionId, 'draft', {}, { summary: true })
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    await enhanced()
    expect(raw()).toContain('Subject: Kickoff Aurora')
    expect(raw()).not.toMatch(/marina|^To:.*@/im)
    await api.save({ id, name: 'Regra', trigger: { kind: 'ready' }, destination: { connectionId: gmail.connectionId, action: 'draft', options: {}, include: parts({ summary: true, people: true }) } })
    const next = written('Com pessoas')
    w.notes.setPeople(next, [{ name: 'Marina Alves', email: 'marina@cliente.com.br' }])
    await enhanced(next)
    expect(raw()).toContain('To: marina@cliente.com.br')
    for (const [provider, token] of [['hubspot', 'pat-teste'], ['attio', 'attio_teste'], ['pipedrive', 'pd-teste']]) {
      const crm = await w.api.connect({ provider: provider!, fields: { token: token! } })
      await expect(save(crm.connectionId, 'note', {}, { summary: true })).rejects.toMatchObject({ code: 'people_needed' })
      await save(crm.connectionId, 'note', {}, { summary: true, people: true })
    }
  })

  it('names the channel, not its code', async () => {
    const slack = await w.api.connect({ provider: 'slack', fields: { token: 'xoxb-teste' } })
    await w.api.choices({ connectionId: slack.connectionId, action: 'message', option: 'channel' })
    await save(slack.connectionId, 'message', { channel: 'C001' }, { summary: true })
    expect(await api.list()).toMatchObject([{ place: '#reunioes' }])
  })
})

it('all rules can be switched off by the app, which says why until they are switched on again', async () => {
  const { id, destination } = await rule()
  const off = await api.save({ name: 'Já desligada', trigger: { kind: 'ready' }, destination })
  slowDown()
  await enhanced()
  expect(service.pauseAll('restored')).toEqual({ cancelled: 1, sending: 0 })
  expect((await api.list()).map((r) => [r.id, r.enabled, r.paused])).toEqual([[id, false, 'restored'], [off.id, false, null]])
  await later()
  await enhanced(written('Nova'))
  expect(sent()).toHaveLength(0)
  await api.setEnabled({ id, enabled: true })
  expect(await api.list()).toMatchObject([{ enabled: true, paused: null }, {}])
  // what the restored library already had is not new to the rule
  await enhanced()
  expect(sent()).toHaveLength(0)
})

describe('a restored backup', () => {
  it('leaves every rule off, so nothing that went out after it goes again', async () => {
    const files: string[] = []
    const mine = w
    w = await setup([automationsModule({ gatherMs: 0 }), transferModule({ open: async () => files, save: async () => files[0]! })])
    api = make()
    try {
      files.push(join(w.folder, 'copia.zip'))
      const { id } = await rule()
      const transfer = w.t.client(transferContract)
      await transfer.backup({ audio: false })
      await enhanced()
      expect(sent()).toHaveLength(1)
      const back = async () => {
        expect(await api.list()).toMatchObject([{ id, enabled: false, paused: 'restored' }])
        expect(await api.runs({})).toEqual([])
        await enhanced()
        expect(sent()).toHaveLength(1)
      }
      // as when the app ends right after the rows are in, before anyone is told
      await restoreBackup(w.t.host.ctx('test'), files[0]!)
      await back()
      await api.setEnabled({ id, enabled: true })
      await transfer.restore({ token: (await transfer.pickBackup())!.token })
      await back()
    } finally { await w.dispose(); w = mine }
  })
  it('leaves a rule that posts the notice of a recording off, and with it nothing is posted', async () => {
    const files: string[] = []
    const mine = w
    let live: { state: string; noteId: string | null; startedAt: number | null } = { state: 'idle', noteId: null, startedAt: null }
    w = await setup([
      defineModule({ id: 'recording', settings: { 'recording.keepSound': z.boolean().default(false), 'privacy.consentPt': z.string().default('Vou transcrever.'), 'privacy.consentEn': z.string().default('') }, setup(ctx) { ctx.provide('recording', { state: () => live } as never) } }),
      automationsModule({ gatherMs: 0, slipMs: 0 }), transferModule({ open: async () => files, save: async () => files[0]! }),
    ])
    api = make()
    try {
      files.push(join(w.folder, 'copia.zip'))
      const { connectionId } = await w.api.connect({ provider: 'slack', fields: { token: 'xoxb-teste' } })
      const folder = w.notes.saveFolder({ name: 'Clientes' }).id
      const { id } = await api.save({ name: 'Aviso', trigger: { kind: 'recording', targetId: folder }, destination: { connectionId, action: 'message', options: { channel: 'C001' }, include: includeSchema.parse({}) }, notice: { lang: 'pt-BR', text: 'Vou transcrever.' } })
      await api.setEnabled({ id, enabled: true })
      // and one that tells a webhook, which the same restore leaves off
      const hook = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
      const nothing = { summary: false, notes: false, transcript: false, people: false }
      const told = (await api.save({ name: 'Editada', trigger: { kind: 'edited' }, destination: { connectionId: hook.connectionId, action: 'event', options: {}, include: nothing } })).id
      await api.setEnabled({ id: told, enabled: true })
      const noteId = w.notes.create({ folderId: folder }).id
      const posted = () => w.server.seen.filter((r) => r.path === '/api/chat.postMessage').length
      const record = async (startedAt: number) => {
        live = { state: 'recording', noteId, startedAt }
        w.t.host.ctx('test').bus.emit('recording.started', { noteId })
        for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 4)); await w.service.idle() }
      }
      const transfer = w.t.client(transferContract)
      await transfer.backup({ audio: false })
      await transfer.restore({ token: (await transfer.pickBackup())!.token })
      expect(await api.list()).toMatchObject([{ id, enabled: false, paused: 'restored', notice: { text: 'Vou transcrever.' } }, { id: told, enabled: false, paused: 'restored' }])
      const before = w.server.seen.length
      await record(1)
      w.t.host.ctx('test').bus.emit('note.edited', { id: noteId, fields: ['userDoc'] } as never)
      w.clock.at += 61_000; w.service.pump(); await w.service.idle()
      expect(posted()).toBe(0)
      expect(w.server.seen).toHaveLength(before)
      await api.setEnabled({ id, enabled: true })
      await record(2)
      expect(posted()).toBe(1)
    } finally { await w.dispose(); w = mine }
  })
  it('waits for a send that is under way, but not for one that only waits its turn', async () => {
    const files: string[] = []
    const mine = w
    w = await setup([automationsModule({ gatherMs: 0 }), transferModule({ open: async () => files, save: async () => files[0]! })])
    api = make()
    try {
      files.push(join(w.folder, 'copia.zip'))
      const { id } = await rule()
      const transfer = w.t.client(transferContract)
      await transfer.backup({ audio: false })
      const { token } = (await transfer.pickBackup())!
      let during: Promise<unknown> | undefined
      w.server.state.override = () => {
        during ??= transfer.restore({ token }).then(() => 'restored', (e: { code: string }) => e.code)
        return { status: 429, headers: { 'retry-after': '60' } }
      }
      await enhanced()
      expect(await during).toBe('delivery_sending')
      // it failed and waits for a retry, another waits for its summary: neither holds the restore back
      const recorded = written('Sem resumo', { summary: null })
      w.notes.update(recorded, { status: 'ready', endedAt: Date.now() + 1 })
      await settle()
      expect((await api.runs({})).map((r) => r.status)).toEqual(['queued', 'queued'])
      await transfer.restore({ token })
      expect(await api.list()).toMatchObject([{ id, enabled: false, paused: 'restored' }])
      await later()
      expect(sent()).toHaveLength(0)
    } finally { await w.dispose(); w = mine }
  })
  it('switches off also the rules a backup from before automations does not know', async () => {
    const { id } = await rule()
    bus().emit('library.restored', {})
    expect(await api.list()).toMatchObject([{ id, enabled: false, paused: 'restored' }])
  })
})

it('transcript lines hidden as an echo are neither sent nor waited for as content', async () => {
  const { notes } = read()
  const folder = await notes.saveFolder({ name: 'Vendas' })
  await rule({ kind: 'folder', targetId: folder.id }, { include: parts({ transcript: true }) })
  const id = written('Com eco')
  const line = (key: string, text: string, hidden: number) => w.t.host.db.run(`INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, hidden) VALUES (:key, :id, 'mic', 0, 1000, :text, :hidden)`, { key, id, text, hidden })
  line('eco', 'Palavras repetidas do outro lado.', 1)
  await notes.addToFolder({ ids: [id], folderId: folder.id })
  await settle()
  expect(await runOf(id)).toMatchObject({ status: 'queued', waiting: 'content' })
  await expect(api.sendNow({ id: (await runOf(id))!.id })).rejects.toMatchObject({ code: 'nothing_to_send' })
  line('dita', 'Combinado para quinta.', 0)
  await api.sendNow({ id: (await runOf(id))!.id })
  await settle()
  expect(sent()).toHaveLength(1)
  expect(sent()[0]!.body).toContain('Combinado para quinta.')
  expect(sent()[0]!.body).not.toContain('Palavras repetidas')
})

describe('many notes at once', () => {
  const file = async (n: number) => {
    const { notes } = read()
    const folder = await notes.saveFolder({ name: 'Vendas' })
    const made = await rule({ kind: 'folder', targetId: folder.id })
    const ids = Array.from({ length: n }, (_, i) => written(`Nota ${i}`))
    await notes.addToFolder({ ids, folderId: folder.id })
    await settle()
    return { ...made, ids }
  }
  it('a few go by themselves', async () => {
    await file(FEW)
    expect(sent()).toHaveLength(FEW)
    expect(await api.asking()).toEqual([])
  })
  it('more than a few wait for a yes', async () => {
    const { id } = await file(FEW + 1)
    expect(sent()).toHaveLength(0)
    expect(await api.asking()).toMatchObject([{ id, name: 'Para o CRM', count: FEW + 1 }])
    expect(await reply(id, true)).toEqual({ count: FEW + 1 })
    await settle()
    expect(sent()).toHaveLength(FEW + 1)
    expect(await api.asking()).toEqual([])
  })
  it('or are cancelled by a no, or by switching the rule off', async () => {
    const { id } = await file(FEW + 2)
    await reply(id, false)
    await settle()
    expect((await api.runs({})).every((r) => r.status === 'cancelled')).toBe(true)
    const again = await file(FEW + 2)
    expect(await api.setEnabled({ id: again.id, enabled: false })).toEqual({ cancelled: FEW + 2, sending: 0 })
    expect(await api.asking()).toEqual([])
    expect(sent()).toHaveLength(0)
  })
})

describe('a failure', () => {
  it('is told once, until the rule works again', async () => {
    const told: unknown[] = []
    bus().on('automation.failed', (e) => { told.push(e) })
    const { id } = await rule()
    w.server.state.override = () => ({ status: 400 })
    await enhanced(written('Um'))
    await enhanced(written('Dois'))
    expect(told).toEqual([{ id, name: 'Para o CRM', recording: false }])
    w.server.state.override = null
    await enhanced(written('Três'))
    w.server.state.override = () => ({ status: 400 })
    await enhanced(written('Quatro'))
    expect(told).toHaveLength(2)
  })
  it('that will be tried again is not told yet', async () => {
    const told: unknown[] = []
    bus().on('automation.failed', (e) => { told.push(e) })
    await rule()
    slowDown()
    await enhanced()
    expect(told).toEqual([])
  })
})

it('sending goes on while the app is locked, as the settings say', async () => {
  const locked = await setup([automationsModule({ gatherMs: 0 }), privacyModule(() => ({
    pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: Date.now,
  }))])
  const mine = w
  w = locked
  api = make()
  try {
    await rule()
    const privacy = w.t.client(privacyContract)
    await privacy.setPassword({ password: 'senha-de-teste' })
    await privacy.lock()
    await enhanced()
    expect((await privacy.lockState()).locked).toBe(true)
    expect(sent()).toHaveLength(1)
  } finally { await locked.dispose(); w = mine }
})

describe('what the screen says', () => {
  const none = parts({})
  /** The words must name everything that leaves, so the marks the providers carry are checked against what they compose. */
  it('matches what each destination gets, with every part off', async () => {
    const { notes } = read()
    const folder = await notes.saveFolder({ name: 'PASTA-X' })
    const tag = await notes.saveTag({ name: 'ETIQUETA-X' })
    await notes.addToFolder({ ids: [w.noteId], folderId: folder.id })
    await notes.setTags({ id: w.noteId, tagIds: [tag.id] })
    const ctx = w.t.host.ctx('test')
    for (const provider of providers) for (const a of provider.actions) {
      const name = `${provider.id}:${a.id}`
      const made = (include: Include, addresses: boolean) => JSON.stringify(a.compose(exportNote(ctx, w.noteId, include, { addresses }), {}))
      const off = made(none, false)
      expect([name, off.includes('PASTA-X')]).toEqual([name, !!a.also?.includes('folders')])
      expect([name, off.includes('ETIQUETA-X')]).toEqual([name, !!a.also?.includes('tags')])
      expect([name, /marina/i.test(off), off.includes('março')]).toEqual([name, false, false])
      const on = made(parts({ people: true }), true)
      expect([name, on.includes('marina@cliente.com.br')]).toEqual([name, !!a.people])
    }
  })
  it('in one sentence, in both languages', async () => {
    const strings = (await import('@app/modules/automations/index')).default.strings!
    for (const lang of ['pt-BR', 'en'] as const) Object.assign(dictionaries[lang], strings[lang])
    const say = (lang: 'pt-BR' | 'en', id: string, include: Include) => {
      const a = providers.find((p) => p.id === id)!.actions[0]!
      return sentence((key, vars) => translate(lang, key, vars), lang, 'X', { people: a.people ?? null, also: a.also ?? [] }, include)
    }
    expect(say('pt-BR', 'webhook', none)).toBe('Envia para X: título, data, título e horário do evento da agenda, nomes das pastas e nomes das etiquetas. O e-mail dos participantes não é usado.')
    expect(say('pt-BR', 'gmail', parts({ summary: true }))).toBe('Envia para X: título, data e resumo. O rascunho fica sem destinatário: o e-mail dos participantes não é usado.')
    expect(say('en', 'gmail', parts({ summary: true, people: true }))).toContain('The draft is addressed to the other people in the meeting.')
    expect(say('en', 'hubspot', parts({ notes: true, people: true }))).toContain('looked up there by email')
    expect(say('en', 'slack', parts({ transcript: true }))).toBe('Sends to X: title, date, and transcript. The addresses of the people in the meeting are not used.')
  })
})

describe('a question once asked', () => {
  const file = async (n: number) => {
    const folder = await w.t.client(notesContract).saveFolder({ name: 'Vendas' })
    const made = await rule({ kind: 'folder', targetId: folder.id })
    const add = async (count: number) => {
      const ids = Array.from({ length: count }, (_, i) => {
        const note = w.notes.create({ title: `Nota ${i}` })
        w.notes.update(note.id, { aiDoc: markdownToDoc('Resumo.') })
        return note.id
      })
      await w.t.client(notesContract).addToFolder({ ids, folderId: folder.id })
      await settle()
      return ids
    }
    return { ...made, folder, add, ids: await add(n) }
  }
  const asked = async () => (await api.asking()).map((a) => a.count)

  it('is not freed by trashing some and filing one more', async () => {
    const { id, ids, add } = await file(FEW + 1)
    await w.t.client(notesContract).trash({ ids: ids.slice(0, 2) })
    expect(await asked()).toEqual([FEW - 1])
    await add(1)
    expect(sent()).toHaveLength(0)
    expect(await asked()).toEqual([FEW])
    await reply(id, true)
    await settle()
    expect(sent()).toHaveLength(FEW)
  })
  it('is answered for the notes it showed, not for one filed since', async () => {
    const { id, add } = await file(FEW + 1)
    const [shown] = await api.asking()
    await add(1)
    expect(await api.answer({ id, send: true, runs: shown!.runs })).toEqual({ count: FEW + 1 })
    await settle()
    expect(sent()).toHaveLength(FEW + 1)
    expect(await asked()).toEqual([1])
    await reply(id, true)
    await settle()
    expect(sent()).toHaveLength(FEW + 2)
  })
  it('is not freed by cancelling one and restarting', async () => {
    await file(FEW + 1)
    await w.api.cancel({ id: (await api.runs({}))[0]!.deliveryId! })
    service.start()
    await settle()
    expect(sent()).toHaveLength(0)
    expect(await asked()).toEqual([FEW])
  })
  it('counts only what a yes would still send', async () => {
    const { ids, folder } = await file(FEW + 2)
    await w.t.client(notesContract).removeFromFolder({ ids: ids.slice(0, 3), folderId: folder.id })
    expect(await asked()).toEqual([FEW - 1])
  })
  it('sends nothing of the batch after a restore', async () => {
    const { id, add } = await file(FEW + 1)
    bus().emit('library.restored', {})
    await settle()
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    await add(1)
    expect(sent()).toHaveLength(1)
  })
})

describe('a rule switched off while it sends', () => {
  const crm = async () => {
    const { connectionId } = await w.api.connect({ provider: 'pipedrive', fields: { token: 'pd-teste' } })
    w.notes.setPeople(w.noteId, [{ name: 'Marina', email: 'marina@cliente.com.br' }, { name: 'Rafael', email: 'rafael@cliente.com.br' }])
    const { id } = await api.save({ name: 'CRM', trigger: { kind: 'ready' }, destination: { connectionId, action: 'note', options: {}, include: includeSchema.parse({ people: true }) } })
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    return id
  }
  const written = () => sent().filter((r) => r.path === '/api/v1/notes')

  it('stops before the next contact and says who was written to', async () => {
    const id = await crm()
    w.server.state.override = (r) => { if (r.path === '/api/v1/notes') service.setEnabled(id, false); return null }
    await enhanced()
    expect(written()).toHaveLength(1)
    expect((await api.runs({}))[0]).toMatchObject({ status: 'cancelled', errorCode: 'stopped_partway', errorMessage: 'marina@cliente.com.br' })
  })
  it('says so too when it was waiting to go on', async () => {
    const id = await crm()
    w.server.state.override = (r) => (r.path === '/api/v1/notes' && r.json.person_id === 8 ? { status: 429, json: {} } : null)
    await enhanced()
    await api.setEnabled({ id, enabled: false })
    expect((await api.runs({}))[0]).toMatchObject({ status: 'cancelled', errorCode: 'stopped_partway', errorMessage: 'marina@cliente.com.br' })
  })
  it.each(['while it was on its way', 'while it waited to be tried again'])('a lost answer still may have arrived, switched off %s', async (when) => {
    const { id } = await rule()
    w.server.state.override = () => { if (when === 'while it was on its way') service.setEnabled(id, false); return 'hang' }
    await enhanced()
    if (when !== 'while it was on its way') await api.setEnabled({ id, enabled: false })
    expect((await w.api.history({}))[0]).toMatchObject({ status: 'cancelled', errorCode: 'uncertain' })
  })
})

describe('what is there, or may be, is said however a send ends', () => {
  const MARINA = 'marina@cliente.com.br', RAFAEL = 'rafael@cliente.com.br'
  /** The first contact is written to; the second gets `answer`. */
  const crm = async (answer: 'hang' | { status: number; json: unknown }) => {
    const { connectionId } = await w.api.connect({ provider: 'pipedrive', fields: { token: 'pd-teste' } })
    w.notes.setPeople(w.noteId, [{ name: 'Marina', email: MARINA }, { name: 'Rafael', email: RAFAEL }])
    const { id } = await api.save({ name: 'CRM', trigger: { kind: 'ready' }, destination: { connectionId, action: 'note', options: {}, include: includeSchema.parse({ people: true }) } })
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    second(answer)
    await enhanced()
    return { id, connectionId }
  }
  const second = (answer: 'hang' | { status: number; json: unknown }) => { w.server.state.override = (r) => (r.path === '/api/v1/notes' && r.json.person_id === 8 ? answer : null) }
  const later = { status: 429, json: {} }
  const last = async () => (await w.api.history({}))[0]!
  const ENDS: [string, (of: { id: string; connectionId: string }) => Promise<unknown>][] = [
    ['cancelled', async () => w.api.cancel({ id: (await last()).id })],
    ['switched off', ({ id }) => api.setEnabled({ id, enabled: false })],
    ['trashed', () => w.t.client(notesContract).trash({ ids: [w.noteId] })],
    ['disconnected', ({ connectionId }) => w.api.disconnect({ connectionId })],
    ['restored', async () => { bus().emit('library.restored', {}); await settle() }],
  ]

  it.each(ENDS)('%s partway: names who was written to', async (_, end) => {
    await end(await crm(later))
    expect(await last()).toMatchObject({ status: 'cancelled', errorCode: 'stopped_partway', errorMessage: MARINA })
  })
  it.each(ENDS)('%s partway, after an answer that was lost: names that one too', async (_, end) => {
    const of = await crm('hang')
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'stopped_partway_unsure', errorMessage: `${MARINA}, ${RAFAEL} (?)` })
    second(later)
    await w.api.retry({ id: (await last()).id })
    await settle()
    expect((await last()).status).toBe('queued')
    await end(of)
    expect(await last()).toMatchObject({ status: 'cancelled', errorCode: 'stopped_partway_unsure', errorMessage: `${MARINA}, ${RAFAEL} (?)` })
  })
  it('the app closed in the middle: names the one being written to', async () => {
    await crm(later)
    let there = 0
    w.server.state.override = (r) => {
      if (r.path !== '/api/v1/notes') return null
      // what the disk has while the service writes
      there = w.t.host.db.all(`SELECT 1 FROM deliveries, json_each(progress, '$._pending') WHERE value = '${RAFAEL}'`).length
      return null
    }
    w.clock.at += 31_000
    w.service.pump(); await w.service.idle()
    expect([there, (await last()).status]).toEqual([1, 'done'])
  })
  it('refused partway: says who was written to, then why', async () => {
    await crm({ status: 400, json: {} })
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'stopped_partway', errorMessage: MARINA, cause: { code: 'rejected' } })
  })
  it('a lost answer and then a refusal: may still have arrived', async () => {
    await rule()
    w.server.state.override = () => 'hang'
    await enhanced()
    w.server.state.override = () => ({ status: 400, json: {} })
    w.clock.at += 31_000
    w.service.pump(); await settle()
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'uncertain', cause: { code: 'rejected' } })
  })
  it('a lost answer and then a changed note: the new text does not go after it unseen', async () => {
    await rule()
    w.server.state.override = () => 'hang'
    await enhanced()
    w.server.state.override = null
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('Outro resumo.') })
    w.clock.at += 31_000
    w.service.pump(); await settle()
    expect(sent()).toHaveLength(1)
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'uncertain', cause: { code: 'note_changed' } })
  })
  it('an answer lost on every try: may still have arrived', async () => {
    await rule()
    w.server.state.override = () => 'hang'
    await enhanced()
    for (let i = 0; i < 6; i++) { w.clock.at += 7 * 3_600_000; w.service.pump(); await settle() }
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'uncertain', cause: null })
  })
})

describe('an Outlook draft made by a rule', () => {
  const fake = modules.find((m) => m.provider.id === 'outlook')!.fake!
  const made = () => sent().filter((r) => r.method === 'POST' && r.path === '/v1.0/me/messages').length
  const last = async () => (await w.api.history({}))[0]!
  const again = async () => { w.clock.at += 31_000; w.service.pump(); await settle() }
  const outlook = async () => {
    const { connectionId } = await w.api.connect({ provider: 'outlook', fields: {} })
    const { id } = await api.save({ name: 'Rascunho', trigger: { kind: 'ready' }, destination: { connectionId, action: 'draft', options: {}, include: includeSchema.parse({ people: true }) } })
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    return { id, connectionId }
  }
  /** Microsoft makes it, or not, and the answer never gets back. */
  const lose = (arrives: boolean) => {
    w.server.state.override = (r) => {
      if (r.method !== 'POST' || r.path !== '/v1.0/me/messages') return null
      if (arrives) fake({ method: r.method, url: new URL(`https://${r.host}${r.path}`), headers: r.headers, body: r.body })
      w.server.state.override = null
      return 'hang'
    }
  }

  it('is one when the answer is lost, also if the note changed since', async () => {
    await outlook()
    lose(true)
    await enhanced()
    expect(await last()).toMatchObject({ status: 'queued' })
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('Outro resumo.') })
    await again()
    expect(await last()).toMatchObject({ status: 'done', url: expect.stringContaining('draft-') })
    expect(made()).toBe(1)
  })
  it('is one when the rule is switched off after the answer was lost and the person sends the note', async () => {
    const { id, connectionId } = await outlook()
    lose(true)
    await enhanced()
    await api.setEnabled({ id, enabled: false })
    expect(await last()).toMatchObject({ status: 'cancelled', errorCode: 'uncertain' })
    await again()
    expect(await w.send(connectionId, 'draft', {}, { summary: true, notes: true, transcript: false, people: true })).toMatchObject({ status: 'failed', errorCode: 'already_there' })
    expect(made()).toBe(1)
  })
  it('is not made when the rule is switched off while the earlier one is looked for', async () => {
    const { id } = await outlook()
    lose(false)
    await enhanced()
    expect(made()).toBe(1)
    w.server.state.override = (r) => { if (r.method === 'GET' && r.path === '/v1.0/me/messages') service.setEnabled(id, false); return null }
    await again()
    expect(made()).toBe(1)
    expect(await last()).toMatchObject({ status: 'cancelled', errorCode: 'uncertain' })
  })
  it('waits when the note is recorded again while the earlier one is looked for', async () => {
    await outlook()
    lose(false)
    await enhanced()
    w.server.state.override = (r) => { if (r.method === 'GET' && r.path === '/v1.0/me/messages') w.t.host.db.run("UPDATE notes SET status = 'recording'"); return null }
    await again()
    expect(made()).toBe(1)
    expect(await last()).toMatchObject({ status: 'queued', waiting: 'note' })
  })
})

describe('a Notion item made by a rule', () => {
  it('asks when the answer was lost and it is not found, and the retry makes another', async () => {
    const { connectionId } = await w.api.connect({ provider: 'notion', fields: { token: 'ntn_teste' } })
    const [database] = await w.api.choices({ connectionId, action: 'entry', option: 'database' })
    const { id } = await api.save({ name: 'Atas', trigger: { kind: 'ready' }, destination: { connectionId, action: 'entry', options: { database: database!.value }, include: includeSchema.parse({}) } })
    await unwritten(() => api.setEnabled({ id, enabled: true }))
    const made = () => sent().filter((r) => r.method === 'POST' && r.path === '/v1/pages')
    w.server.state.override = (r) => (r.method === 'POST' && r.path === '/v1/pages' ? 'hang' : null)
    await enhanced()
    const last = async () => (await w.api.history({}))[0]!
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'uncertain' })
    w.server.state.override = null
    await w.api.retry({ id: (await last()).id }); await settle()
    expect(await last()).toMatchObject({ status: 'failed', errorCode: 'maybe_there', cause: null })
    expect(made()).toHaveLength(1)
    await w.api.retry({ id: (await last()).id }); await settle()
    expect(await last()).toMatchObject({ status: 'done' })
    expect(made()).toHaveLength(2)
  })
})
