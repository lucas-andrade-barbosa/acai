/** What a webhook is told of a note: when, how often, and how little. */
import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { automationsContract, type Trigger } from '@shared/contracts/automations'
import { includeSchema, type Include } from '@shared/contracts/connectors'
import { notesContract } from '@shared/contracts/notes'
import { transferContract } from '@shared/contracts/transfer'
import { markdownToDoc } from '@shared/doc'
import { automationsModule } from '@main/modules/automations'
import { defineModule } from '@main/core/module'
import { MIGRATIONS, QUIET } from '@main/modules/automations/service'
import { transferModule } from '@main/modules/transfer'
import { ZipReader } from '@main/modules/transfer/zip'
import { setup, type World } from './connectors/harness'

let w: World
/** whether someone else can open a link to the note */
let open: boolean
const links = defineModule({ id: 'links', setup: (ctx) => ctx.provide('shareLinks', { openToOthers: () => open } as never) })
beforeEach(async () => { open = true; w = await setup([links, automationsModule({ gatherMs: 0 })]) })
afterEach(() => w.dispose())

const api = () => w.t.client(automationsContract)
const notes = () => w.t.client(notesContract)
const bus = () => w.t.host.ctx('test').bus
const sent = () => w.server.seen
const types = () => sent().map((r) => r.json.type)
const settle = async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 4)); await w.service.idle() } }
/** time goes by, and what was due by then goes */
const later = async (ms = QUIET) => { w.clock.at += ms; w.service.pump(); await settle() }
const edit = async (text: string, id = w.noteId) => { await notes().setUserDoc({ id, doc: markdownToDoc(text) }); await settle() }

async function hook(trigger: Trigger, include: Partial<Include> = {}, action = 'event') {
  const { connectionId } = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
  const none = { summary: false, notes: false, transcript: false, people: false }
  const { id } = await api().save({ name: 'Avisar', trigger, destination: { connectionId, action, options: {}, include: includeSchema.parse({ ...none, ...include }) } })
  await api().setEnabled({ id, enabled: true })
  sent().length = 0
  return { id, connectionId }
}

describe('a webhook is told', () => {
  it('that a note was created, once, with the title it has a minute later, also while it is recorded', async () => {
    await hook({ kind: 'created' })
    const { id } = await notes().create({ title: '' })
    await settle()
    expect(sent()).toHaveLength(0)
    w.notes.update(id, { title: 'Reunião com a Aurora', status: 'recording' })
    await later()
    expect(sent().map((r) => r.json)).toEqual([{ type: 'note.created', id: expect.any(String), timestamp: expect.any(String), data: { note: { id, title: 'Reunião com a Aurora' } } }])
    await later()
    expect(sent()).toHaveLength(1)
  })

  it('of a created note with its text only once the recording is over', async () => {
    await hook({ kind: 'created' }, { notes: true })
    const { id } = await notes().create({ title: 'Nova' })
    w.notes.update(id, { status: 'recording', userDoc: markdownToDoc('Primeira linha.') })
    await later()
    expect(sent()).toHaveLength(0)
    w.notes.update(id, { status: 'ready' })
    await later()
    expect(sent()[0]!.json.data).toEqual({ note: { id, title: 'Nova' }, notes: 'Primeira linha.' })
  })

  it('of a note that is only typed, a minute after the last word', async () => {
    await hook({ kind: 'created' }, { notes: true })
    const { id } = await notes().create({ title: 'Nova' })
    await later()
    expect(await api().runs({})).toMatchObject([{ noteId: id, waiting: 'content' }])
    await edit('Primeira', id)
    await later(QUIET - 1000)
    await edit('Primeira linha', id)
    await later(QUIET - 1000)
    expect(sent()).toHaveLength(0)
    await later(1000)
    expect(sent().map((r) => r.json.data)).toEqual([{ note: { id, title: 'Nova' }, notes: 'Primeira linha' }])
    await edit('Mais', id)
    await later()
    expect(sent()).toHaveLength(1)
  })

  it('of an empty note filed or tagged once something is typed, and not of text that is gone again', async () => {
    const folder = await notes().saveFolder({ name: 'Vendas' }), tag = await notes().saveTag({ name: 'cliente' })
    for (const kind of ['folder', 'tag'] as const) {
      const { id: rule } = await hook({ kind, targetId: kind === 'folder' ? folder.id : tag.id }, { notes: true })
      const { id } = await notes().create({ title: 'Vazia' })
      if (kind === 'folder') await notes().addToFolder({ ids: [id], folderId: folder.id })
      else await notes().setTags({ id, tagIds: [tag.id] })
      await settle()
      await edit('Oi', id)
      await edit('', id)
      await later()
      expect([kind, sent().length]).toEqual([kind, 0])
      await edit('Fechado.', id)
      await settle()
      expect(sent()).toHaveLength(0)
      await later()
      expect(sent().map((r) => r.json.data.notes)).toEqual(['Fechado.'])
      await api().remove({ id: rule })
    }
  })

  it('whole only after the meeting, when something was typed before it: such a note goes once', async () => {
    const folder = await notes().saveFolder({ name: 'Vendas' })
    await hook({ kind: 'folder', targetId: folder.id }, { notes: true, transcript: true }, 'send')
    const { id } = await notes().create({ title: 'Reunião' })
    await notes().addToFolder({ ids: [id], folderId: folder.id })
    await settle()
    await edit('Pauta', id)
    await later()
    await later(3_600_000)
    expect(sent()).toHaveLength(0)
    expect(await api().runs({})).toMatchObject([{ status: 'queued', waiting: 'content' }])
    w.notes.update(id, { status: 'recording' })
    await edit('Pauta e decisões', id)
    w.notes.update(id, { status: 'ready' })
    await settle()
    expect(sent().map((r) => r.json.data.notes)).toEqual(['Pauta e decisões'])
  })

  it('at the latest ten minutes after the first word, by who never stops typing', async () => {
    for (const kind of ['edited', 'created'] as const) {
      const { id: rule } = await hook({ kind }, { notes: true })
      const { id } = await notes().create({ title: 'Longa' })
      await settle()
      for (let i = 0; i < 20; i++) { await edit(`Linha ${i}`, id); await later(QUIET / 2) }
      expect([kind, sent().map((r) => r.json.data.notes)]).toEqual([kind, ['Linha 19']])
      await api().remove({ id: rule })
    }
  })

  it('without the notes, when they are ticked and there are none, of an edit and of a link', async () => {
    const { id } = await notes().create({ title: 'Só título' })
    for (const kind of ['edited', 'shared'] as const) {
      const { id: rule } = await hook({ kind }, { notes: true })
      bus().emit('note.edited', { id, fields: ['title'] })
      bus().emit('note.shared', { id })
      await later()
      expect(sent().map((r) => r.json.data)).toEqual([{ note: { id, title: 'Só título' } }])
      await api().remove({ id: rule })
    }
  })

  it('of a created note while it is recorded only when nothing of it was ticked', async () => {
    await hook({ kind: 'created' }, { notes: true })
    const { id } = await notes().create({ title: 'Nova' })
    await settle()
    await edit('Escrito antes', id)
    w.notes.update(id, { status: 'recording' })
    await later()
    expect(sent()).toHaveLength(0)
    w.notes.update(id, { status: 'ready' })
    await later()
    expect(sent()).toHaveLength(1)
  })

  it('of no link that was stopped or closed before its turn', async () => {
    await hook({ kind: 'shared' })
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '60' } })
    bus().emit('note.shared', { id: w.noteId })
    await settle()
    expect(sent()).toHaveLength(1)
    w.server.state.override = null
    open = false
    await later(120_000)
    expect(sent()).toHaveLength(1)
    expect(await api().runs({})).toMatchObject([{ status: 'cancelled', errorCode: 'rule_changed' }])
  })

  it('of edits in a row as one, and of a later edit again', async () => {
    await hook({ kind: 'edited' }, { notes: true })
    await edit('Um')
    await later(QUIET - 1000)
    await edit('Um e dois')
    await later(QUIET - 1000)
    expect(sent()).toHaveLength(0)
    await later(1000)
    expect(sent().map((r) => r.json.data.notes)).toEqual(['Um e dois'])
    await edit('Três')
    await later()
    expect(types()).toEqual(['note.edited', 'note.edited'])
    expect(sent()[1]!.json.id).not.toBe(sent()[0]!.json.id)
    expect(await api().runs({})).toHaveLength(2)
  })

  it('nothing of what the app writes by itself', async () => {
    await hook({ kind: 'edited' })
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('Escrito pela IA.'), title: 'Outro' })
    await later()
    expect(sent()).toHaveLength(0)
  })

  it('of a summary, a folder, a tag and a link, by their names', async () => {
    const folder = await notes().saveFolder({ name: 'PASTA-X' }), tag = await notes().saveTag({ name: 'ETIQUETA-X' })
    await hook({ kind: 'folder', targetId: folder.id })
    await notes().addToFolder({ ids: [w.noteId], folderId: folder.id })
    await settle()
    const note = { id: w.noteId, title: 'Kickoff Aurora' }
    expect(sent()[0]!.json).toMatchObject({ type: 'note.added_to_folder' })
    expect(sent()[0]!.json.data).toEqual({ note, folderId: folder.id })
    await hook({ kind: 'tag', targetId: tag.id })
    await notes().setTags({ id: w.noteId, tagIds: [tag.id] })
    await settle()
    expect(sent()[0]!.json).toMatchObject({ type: 'note.tagged' })
    expect(sent()[0]!.json.data).toEqual({ note, tagId: tag.id })
    await hook({ kind: 'shared' })
    for (let i = 0; i < 2; i++) { bus().emit('note.shared', { id: w.noteId }); await settle() }
    expect(types()).toEqual(['note.link_created', 'note.link_created'])
    expect(sent()[0]!.json.data).toEqual({ note })
    await hook({ kind: 'ready' }, { summary: true })
    const fresh = await notes().create({ title: 'Nova' })
    w.notes.update(fresh.id, { aiDoc: markdownToDoc('Pronto.') })
    bus().emit('note.enhanced', { id: fresh.id })
    await settle()
    expect(sent().at(-1)!.json).toMatchObject({ type: 'note.summary_ready', data: { note: { id: fresh.id, title: 'Nova' }, summary: 'Pronto.' } })
  })

  it('only the parts that were ticked, and no redacted line', async () => {
    w.t.host.db.run(`INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text, redacted) VALUES ('s2', :id, 'system', 'Marina', 70000, 71000, 'SEGREDO', 1)`, { id: w.noteId })
    const { id } = await hook({ kind: 'shared' })
    bus().emit('note.shared', { id: w.noteId })
    await settle()
    expect(sent()[0]!.body).not.toMatch(/março|quinta|marina/i)
    await api().remove({ id })
    await hook({ kind: 'shared' }, { transcript: true })
    bus().emit('note.shared', { id: w.noteId })
    await settle()
    expect(Object.keys(sent()[0]!.json.data)).toEqual(['note', 'transcript'])
    expect(sent()[0]!.body).toContain('Fechado para março.')
    expect(sent()[0]!.body).not.toMatch(/SEGREDO|quinta|marina@/)
  })

  it('nothing of an imported note, nor of one trashed before its turn', async () => {
    await hook({ kind: 'created' })
    w.notes.create({ title: 'De fora', source: 'import' })
    const { id } = await notes().create({ title: 'Engano' })
    await settle()
    w.notes.trash([id])
    await later()
    expect(sent()).toHaveLength(0)
  })
})

describe('a delivery to a webhook', () => {
  it('is signed with its id and time, and keeps the id when the answer was lost', async () => {
    await hook({ kind: 'shared' })
    w.server.state.override = () => 'hang'
    bus().emit('note.shared', { id: w.noteId })
    await settle()
    w.server.state.override = null
    await later(30_000)
    expect(sent()).toHaveLength(2)
    const [first, again] = sent()
    expect(again!.headers['webhook-id']).toBe(first!.headers['webhook-id'])
    expect(again!.json.id).toBe(first!.json.id)
    for (const r of sent()) {
      const signed = `${r.headers['webhook-id']}.${r.headers['webhook-timestamp']}.${r.body}`
      expect(r.headers['webhook-signature']).toBe(`v1,${createHmac('sha256', Buffer.from('segredo')).update(signed).digest('base64')}`)
    }
  })

  it('that may have arrived is not sent again with other words: the newer one has an id of its own', async () => {
    await hook({ kind: 'edited' }, { notes: true })
    w.server.state.override = () => 'hang'
    await edit('Antes')
    await later()
    w.server.state.override = null
    await edit('Depois')
    await later()
    expect(sent().map((r) => r.json.data.notes)).toEqual(['Antes', 'Depois'])
    expect(sent()[1]!.json.id).not.toBe(sent()[0]!.json.id)
    expect(await api().runs({})).toMatchObject([{ status: 'done' }, { status: 'cancelled', errorCode: 'uncertain' }])
    await later(3_600_000)
    expect(sent()).toHaveLength(2)
  })

  it('whose answer was lost is told anew when the note changed, whatever it tells of, and raises no notice', async () => {
    const failed: string[] = []
    bus().on('automation.failed', ({ id }) => { failed.push(id) })
    const folder = await notes().saveFolder({ name: 'Vendas' })
    for (const trigger of [{ kind: 'created' }, { kind: 'shared' }, { kind: 'folder', targetId: folder.id }, { kind: 'edited' }] as const) {
      const { id: rule } = await hook(trigger)
      const { id } = await notes().create({ title: 'Antes' })
      await settle()
      w.server.state.override = () => 'hang'
      if (trigger.kind === 'shared') bus().emit('note.shared', { id })
      if (trigger.kind === 'folder') await notes().addToFolder({ ids: [id], folderId: folder.id })
      if (trigger.kind === 'edited') await edit('Um', id)
      await settle()
      if (!sent().length) await later()
      w.server.state.override = null
      w.notes.update(id, { title: 'Depois' })
      await later(30_000)
      await later(3_600_000)
      expect([trigger.kind, sent().map((r) => r.json.data.note.title)]).toEqual([trigger.kind, ['Antes', 'Depois']])
      expect(sent()[1]!.json.id).not.toBe(sent()[0]!.json.id)
      expect((await api().runs({})).slice(0, 2)).toMatchObject([{ status: 'done' }, { status: 'cancelled', errorCode: 'uncertain' }])
      await api().remove({ id: rule })
    }
    expect(failed).toEqual([])
  })

  it('that failed for good is told anew by a retry after a change, unless a newer one went', async () => {
    await hook({ kind: 'edited' }, { notes: true })
    w.server.state.override = () => 'hang'
    await edit('Antes')
    await later()
    for (const ms of [30_000, 120_000, 600_000, 3_600_000, 21_600_000]) await later(ms)
    const [run] = await api().runs({})
    expect(run).toMatchObject({ status: 'failed', errorCode: 'uncertain' })
    w.server.state.override = null
    sent().length = 0
    w.notes.update(w.noteId, { title: 'Outro' })
    await w.api.retry({ id: run!.deliveryId! })
    await settle()
    expect(sent().map((r) => r.json.data.note.title)).toEqual(['Outro'])
    await expect(w.api.retry({ id: run!.deliveryId! })).rejects.toMatchObject({ code: 'newer_sent' })
    // one that never went is not in the way
    w.t.host.db.run(`UPDATE deliveries SET status = 'cancelled' WHERE status = 'done'`)
    await w.api.retry({ id: run!.deliveryId! })
    await settle()
    expect(sent()).toHaveLength(2)
  })

  it('that was told to wait keeps to it, whatever is typed in the meantime', async () => {
    await hook({ kind: 'edited' }, { notes: true })
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '90' } })
    await edit('Antes')
    await later()
    w.server.state.override = null
    sent().length = 0
    await later(60_000)
    await edit('Depois')
    await later(29_000)
    expect(sent()).toHaveLength(0)
    await later(1000)
    expect(sent()).toHaveLength(1)
  })

  it('that was refused for now goes once, with the note as it is then', async () => {
    await hook({ kind: 'edited' }, { notes: true })
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '90' } })
    await edit('Antes')
    await later()
    w.server.state.override = null
    sent().length = 0
    await edit('Depois')
    await later(90_000)
    await later(3_600_000)
    expect(sent().map((r) => r.json.data.notes)).toEqual(['Depois'])
  })

  it('does not go after a restore, nor when the rule was switched off', async () => {
    const { id } = await hook({ kind: 'edited' })
    await edit('Um')
    await api().setEnabled({ id, enabled: false })
    await later()
    await api().setEnabled({ id, enabled: true })
    await edit('Dois')
    bus().emit('library.restored', null as never)
    await later()
    expect(sent()).toHaveLength(0)
    expect(await api().list()).toMatchObject([{ enabled: false, paused: 'restored' }])
  })
})

describe('a backup', () => {
  it('has neither the address nor the secret, and brings the rule back off with nothing left to send', async () => {
    const mine = w, files: string[] = []
    w = await setup([links, automationsModule({ gatherMs: 0 }), transferModule({ open: async () => files, save: async () => files[0]! })])
    try {
      files.push(join(w.folder, 'copia.zip'))
      await hook({ kind: 'edited' }, { notes: true })
      await edit('Antes da cópia')
      const transfer = w.t.client(transferContract)
      await transfer.backup({ audio: false })
      const zip = ZipReader.open(files[0]!), copy = zip.read(zip.find('acai.sqlite')!)
      for (const kept of ['exemplo.com.br/hook', 'c2VncmVkbw']) expect(copy.includes(kept), kept).toBe(false)
      await transfer.restore({ token: (await transfer.pickBackup())!.token })
      expect(await api().list()).toMatchObject([{ trigger: { kind: 'edited' }, enabled: false, paused: 'restored' }])
      await edit('Depois da cópia')
      await later()
      expect(sent()).toHaveLength(0)
      expect(await api().runs({})).toMatchObject([{ status: 'cancelled' }])
    } finally { await w.dispose(); w = mine }
  })
})

it('says which connection has no key to sign with', async () => {
  await hook({ kind: 'edited' })
  const connect = (name: string, fields: Record<string, string>) => w.api.connect({ provider: 'webhook', fields: { url: `https://exemplo.com.br/${name}`, name, ...fields } })
  await connect('Aberto', {})
  const at = (await w.api.catalog()).find((p) => p.id === 'webhook')!.connections
  expect(at.map((c) => [c.account, c.unsigned])).toEqual([['CRM', false], ['Aberto', true]])
})

it('switching a rule off looks only at what still waits', async () => {
  const { id } = await hook({ kind: 'edited' })
  await edit('Um')
  await later()
  const cancel = vi.spyOn(w.service, 'cancel')
  await api().setEnabled({ id, enabled: false })
  expect(cancel).not.toHaveBeenCalled()
})

describe('events', () => {
  it('go only where they are asked for, and cannot be sent by hand', async () => {
    for (const kind of ['created', 'edited', 'shared'] as const) await expect(hook({ kind }, {}, 'send')).rejects.toMatchObject({ code: 'events_only' })
    const { connectionId } = await hook({ kind: 'edited' })
    await expect(w.api.preview({ noteId: w.noteId, connectionId, action: 'event', options: {}, include: includeSchema.parse({}) })).rejects.toMatchObject({ code: 'unknown_action' })
    expect(w.service.actions().map((a) => a.action)).toEqual(['send'])
  })

  it('leave what was sent before them as it was', () => {
    const db = new DatabaseSync(':memory:')
    db.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, ai_text TEXT, status TEXT); INSERT INTO notes VALUES ('n', '', 'ready')")
    const last = MIGRATIONS.findIndex((m) => m.id === 'automations/005-occasions')
    for (const m of MIGRATIONS.slice(0, last)) db.exec(m.sql)
    db.exec("INSERT INTO automation_runs (id, rule_id, rule_name, note_id, delivery_id, created_at, asked) VALUES ('r', 'regra', 'Antiga', 'n', 'd', 5, 1)")
    db.exec("INSERT INTO automation_runs (id, rule_id, rule_name, note_id, delivery_id, created_at, notice, sound, place) VALUES ('a', 'aviso', 'Aviso', 'n', 'e', 6, 1, 1, '#canal')")
    db.exec(MIGRATIONS[last]!.sql)
    expect(db.prepare('SELECT rule_name, delivery_id, created_at, asked, occasion, notice, sound, place FROM automation_runs').all()).toEqual([
      { rule_name: 'Antiga', delivery_id: 'd', created_at: 5, asked: 1, occasion: '', notice: 0, sound: 0, place: '' },
      { rule_name: 'Aviso', delivery_id: 'e', created_at: 6, asked: 0, occasion: 'notice', notice: 1, sound: 1, place: '#canal' },
    ])
    db.close()
  })
})
