import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { enhanceContract, USUAL_TEMPLATE } from '@shared/contracts/enhance'
import { notesContract } from '@shared/contracts/notes'
import { markdownToDoc } from '@shared/doc'
import { folderSaver } from '@app/modules/library/folder-save'
import { Db } from '@main/core/db'
import { defineModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import enhanceModule from '@main/modules/enhance'
import notesModule from '@main/modules/notes'
import { fakeAiServer, type Reply } from './fakes/ai-server'
import { testHost } from './helpers'

const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
let t: ReturnType<typeof testHost>
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(async () => { t = testHost([notesModule, aiModule, enhanceModule, language]); await t.host.start(); t.host.settings.set('enhance.title', false) })
afterEach(async () => { await t.dispose(); await server?.close(); server = null })

const api = () => t.client(enhanceContract)
const notes = () => t.client(notesContract)
const write = (id: string, options: object = {}) => t.host.ctx('test').use('enhance').run(id, options)
const chosen = async (id: string) => (await api().state({ noteId: id })).template
const folder = async (name: string, templateId: string | null = null, parentId: string | null = null) => {
  const { id } = await notes().saveFolder({ name, parentId })
  if (templateId) await api().setFolderTemplate({ folderId: id, templateId })
  return id
}
async function meeting(...folderIds: string[]) {
  const { id } = await notes().create({})
  t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:s, :id, 'mic', 0, 9000, 'O piloto da escola começa em março.')", { s: `${id}-s`, id })
  for (const folderId of folderIds) await notes().addToFolder({ ids: [id], folderId })
  return id
}
async function connect(script: Reply[]) {
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { custom: server.url })
  t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
  t.host.settings.set('ai.localWindow', 100_000)
}

describe('the template of a note, and why', () => {
  it('is told before writing and afterwards', async () => {
    const id = await meeting()
    expect(await chosen(id)).toEqual({ templateId: null, from: { by: 'usual' } })
    t.host.settings.set('enhance.template', 'acai-team')
    expect(await chosen(id)).toEqual({ templateId: 'acai-team', from: { by: 'usual' } })
    const sales = await folder('Vendas', 'acai-project')
    await notes().addToFolder({ ids: [id], folderId: sales })
    const fromSales = { templateId: 'acai-project', from: { by: 'folder', folderId: sales, folder: 'Vendas' } }
    expect(await chosen(id)).toEqual(fromSales)
    await write(id)
    expect([await chosen(id), (await notes().get({ id })).templateId]).toEqual([fromSales, 'acai-project'])
    await notes().saveFolder({ id: sales, name: 'Comercial' })
    expect(await chosen(id)).toEqual({ templateId: 'acai-project', from: { by: 'folder', folderId: sales, folder: 'Comercial' } })
    // the folder says something else now, and the notes are still the ones written before
    await api().setFolderTemplate({ folderId: sales, templateId: 'acai-ideas' })
    expect(await chosen(id)).toEqual({ templateId: 'acai-project', from: { by: 'note' } })
    await notes().deleteFolder({ id: sales })
    expect(await chosen(id)).toEqual({ templateId: 'acai-project', from: { by: 'note' } })
    await write(id, { templateId: 'acai-ideas' })
    expect(await chosen(id)).toEqual({ templateId: 'acai-ideas', from: { by: 'person' } })
  })

  it('stays at none when the person picked none', async () => {
    const id = await meeting(await folder('Vendas', 'acai-project'))
    t.host.settings.set('enhance.template', 'acai-team')
    const none = { templateId: null, from: { by: 'person' } }
    await write(id, { templateId: null })
    expect(await chosen(id)).toEqual(none)
    await write(id)
    await write(id, { instructions: 'mais curto' })
    expect([await chosen(id), (await notes().get({ id })).templateId]).toEqual([none, null])
  })

  it('is tried again as picked after a failure, and forgotten after a stop', async () => {
    const sales = await folder('Vendas', 'acai-project'), id = await meeting(sales)
    await connect([{ status: 401, message: 'bad key' }, { text: '- pronto' }, { text: `- ${'devagar '.repeat(200)}`, slowMs: 20 }])
    await expect(write(id, { templateId: null })).rejects.toThrow()
    expect(await chosen(id)).toEqual({ templateId: null, from: { by: 'person' } })
    await write(id)
    expect((await notes().get({ id })).templateId).toBeNull()
    const run = write(id, { templateId: 'acai-ideas' }).catch(() => {})
    await vi.waitFor(() => expect(server!.seen).toHaveLength(3), { timeout: 8000 })
    await api().stop({ noteId: id }); await run
    expect(await chosen(id)).toEqual({ templateId: null, from: { by: 'person' } })
  })

  it('picked for a try that failed is told apart from the one of the notes there', async () => {
    const sales = await folder('Vendas', 'acai-project'), id = await meeting(sales)
    const fromSales = { templateId: 'acai-project', from: { by: 'folder', folderId: sales, folder: 'Vendas' } }, picked = { templateId: 'acai-ideas', from: { by: 'person' }, next: true }
    await connect([{ text: '- primeira' }, { status: 401, message: 'bad key' }, { status: 401, message: 'bad key' }, { text: '- segunda' }])
    await write(id)
    await expect(write(id, { templateId: 'acai-ideas' })).rejects.toThrow()
    expect([await chosen(id), (await notes().get({ id })).templateId]).toEqual([picked, 'acai-project'])
    // tried again and failed again, and then written: the version before still knows why it was written so
    await expect(write(id)).rejects.toThrow()
    expect(await chosen(id)).toEqual(picked)
    await write(id)
    expect(await chosen(id)).toEqual({ templateId: 'acai-ideas', from: { by: 'person' } })
    await api().restore({ noteId: id })
    expect(await chosen(id)).toEqual(fromSales)
  })

  it('picked for a try the app ended in is told apart too, and forgotten with the template', async () => {
    const mine = await api().saveTemplate({ name: 'Meu', sections: [{ title: 'A' }] })
    const sales = await folder('Vendas', 'acai-project'), id = await meeting(sales)
    await write(id)
    const before = t.host.db.get<{ choice: string }>('SELECT choice FROM enhance_state WHERE note_id = :id', { id })!.choice, doc = (await notes().get({ id })).aiDoc
    const crash = () => t.host.db.run('UPDATE enhance_state SET pending = :pending, choice = :choice WHERE note_id = :id', {
      id, choice: JSON.stringify({ templateId: mine.id, by: 'person', before: JSON.parse(before) }),
      pending: JSON.stringify({ options: { templateId: mine.id }, attempt: 2, before: { doc, templateId: 'acai-project', model: null, written: '', until: 0, choice: before } }),
    })
    crash()
    t.host.bus.emit('library.restored', {})
    expect(await chosen(id)).toEqual({ templateId: mine.id, from: { by: 'person' }, next: true })
    await api().deleteTemplate({ id: mine.id })
    expect(await chosen(id)).toEqual({ templateId: 'acai-project', from: { by: 'folder', folderId: sales, folder: 'Vendas' } })
  })

  it('stops being the usual one when another is', async () => {
    const id = await meeting()
    t.host.settings.set('enhance.template', 'acai-team')
    await write(id)
    expect(await chosen(id)).toEqual({ templateId: 'acai-team', from: { by: 'usual' } })
    t.host.settings.set('enhance.template', 'acai-ideas')
    expect(await chosen(id)).toEqual({ templateId: 'acai-team', from: { by: 'note' } })
  })

  it('that was deleted is said to be gone, whatever is known about the notes', async () => {
    const mine = await api().saveTemplate({ name: 'Meu', sections: [{ title: 'A' }] })
    const known = await meeting(), old = await meeting(), never = await meeting(), gone = { templateId: null, from: { by: 'gone' } }
    await write(known, { templateId: mine.id })
    t.host.ctx('test').use('notes').update(old, { aiDoc: markdownToDoc('- de antes'), templateId: mine.id })
    const version = await meeting()
    await write(version, { templateId: mine.id }); await write(version, { templateId: 'acai-team' })
    t.host.db.run('UPDATE enhance_versions SET choice = NULL')
    await api().deleteTemplate({ id: mine.id })
    expect([await chosen(known), await chosen(old), await chosen(never)]).toEqual([gone, gone, { templateId: null, from: { by: 'usual' } }])
    // versions from before it was deleted, the second from before versions said why
    await write(known, { templateId: 'acai-team' })
    for (const id of [known, version]) {
      await api().restore({ noteId: id })
      expect(await chosen(id)).toEqual(gone)
    }
  })

  it('of imported notes comes from the folder at their first writing', async () => {
    const sales = await folder('Vendas', 'acai-project'), fromSales = { templateId: 'acai-project', from: { by: 'folder', folderId: sales, folder: 'Vendas' } }
    const imported = async (transfer: object) => {
      const id = await meeting(sales)
      t.host.db.run("UPDATE notes SET source = 'import' WHERE id = :id", { id })
      t.host.ctx('test').use('notes').update(id, { aiDoc: markdownToDoc('- de outro aplicativo'), meta: { transfer } })
      return id
    }
    // straight from another app, or by way of another copy of this one that had imported them
    for (const transfer of [{ hash: 'x' }, { originalId: 'x', source: 'import' }]) {
      const id = await imported(transfer)
      expect(await chosen(id)).toEqual({ ...fromSales, next: true })
      await write(id, { instructions: 'mais curto' })
      expect([await chosen(id), (await notes().get({ id })).templateId]).toEqual([fromSales, 'acai-project'])
      await api().restore({ noteId: id })
      expect(await chosen(id)).toMatchObject({ next: true })
    }
    // written by another copy of this app
    expect(await chosen(await imported({ originalId: 'x', source: 'live' }))).toEqual({ templateId: null, from: { by: 'note' } })
    expect(await chosen(await imported({ originalId: 'x', source: 'live', template: 'not-here' }))).toEqual({ templateId: null, from: { by: 'gone' } })
  })

  it('of notes from before the reason was kept does not change by itself', async () => {
    const sales = await folder('Vendas', 'acai-project')
    t.host.settings.set('enhance.template', 'acai-team')
    for (const templateId of [null, 'acai-ideas']) {
      const id = await meeting(sales)
      t.host.ctx('test').use('notes').update(id, { aiDoc: markdownToDoc('- de antes'), templateId })
      expect(await chosen(id)).toEqual({ templateId, from: { by: 'note' } })
      await write(id, { instructions: 'mais curto' })
      expect((await notes().get({ id })).templateId).toBe(templateId)
    }
  })

  it('comes back with an earlier version', async () => {
    const id = await meeting(await folder('Vendas', 'acai-project'))
    await write(id)
    const first = await chosen(id)
    await write(id, { templateId: null })
    await api().restore({ noteId: id })
    expect(await chosen(id)).toEqual(first)
    await api().restore({ noteId: id })
    expect(await chosen(id)).toEqual({ templateId: null, from: { by: 'person' } })
  })

  it('in several folders is the one of the first, also when they came in the same millisecond', async () => {
    const at = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    try {
      for (let i = 0; i < 12; i++) {
        const a = await folder(`A${i}`, 'acai-team'), b = await folder(`B${i}`, 'acai-project')
        const id = await meeting(a, b)
        expect((await chosen(id)).from).toMatchObject({ folder: `A${i}` })
        expect((await notes().get({ id })).folderIds).toEqual([a, b])
      }
    } finally { at.mockRestore() }
  })
})

describe('the template of a folder', () => {
  it('can be the usual one against the folder around it', async () => {
    t.host.settings.set('enhance.template', 'acai-team')
    const outer = await folder('Vendas', 'acai-project'), inner = await folder('Acme', null, outer), id = await meeting(inner)
    const around = { templateId: 'acai-project', from: { by: 'folder', folderId: outer, folder: 'Vendas' } }, usual = { templateId: 'acai-team', from: { by: 'usual' } }
    // what the folder dialog says, and what the note gets
    expect([await api().templateIn({ folderId: inner }), await chosen(id)]).toEqual([around, around])
    await api().setFolderTemplate({ folderId: inner, templateId: USUAL_TEMPLATE })
    expect([await api().templateIn({ folderId: inner }), await chosen(id)]).toEqual([usual, usual])
    expect(await api().folderTemplates()).toEqual({ [outer]: 'acai-project', [inner]: USUAL_TEMPLATE })
    await api().setFolderTemplate({ folderId: inner, templateId: null })
    expect(await api().templateIn({ folderId: inner })).toEqual(around)
    expect(await api().templateIn({ folderId: null })).toEqual(usual)
  })

  it('tells open windows, as the usual one does', async () => {
    const id = await folder('Vendas')
    const told = () => t.sent.filter((s) => s.channel === 'enhance:templatesChanged').length
    let before = told()
    await api().setFolderTemplate({ folderId: id, templateId: 'acai-team' })
    expect(told()).toBe(before + 1)
    before = told()
    t.host.settings.set('enhance.template', 'acai-team')
    expect(told()).toBe(before + 1)
  })

  it('goes when the template is deleted, also where an earlier version left it behind', async () => {
    const mine = await api().saveTemplate({ name: 'Meu', sections: [{ title: 'A' }] })
    await folder('Vendas', mine.id)
    await api().deleteTemplate({ id: mine.id })
    expect(t.host.db.all('SELECT * FROM folder_templates')).toEqual([])

    // a database that already ran the first migration of this feature
    const dir = mkdtempSync(join(tmpdir(), 'acai-old-')), db = new Db(join(dir, 'old.sqlite'))
    try {
      const all = enhanceModule.migrations!
      db.migrate(all.slice(0, all.findIndex((m) => m.id === 'enhance/002-folder-templates') + 1))
      db.run("INSERT INTO templates (id, name, context, sections) VALUES ('a', 'A', '', '[]')")
      for (const [f, template] of [['f1', 'a'], ['f2', 'gone']]) {
        db.run('INSERT INTO folders (id, name, created_at) VALUES (:f, :f, 1)', { f })
        db.run('INSERT INTO folder_templates (folder_id, template_id) VALUES (:f, :template)', { f, template })
      }
      db.run("INSERT INTO notes (id, title, created_at, updated_at) VALUES ('n', '', 1, 1)")
      db.run("INSERT INTO enhance_state (note_id, model) VALUES ('n', 'x/y')")
      db.migrate(all)
      expect(db.all('SELECT * FROM folder_templates')).toEqual([{ folder_id: 'f1', template_id: 'a' }])
      expect(db.all('SELECT note_id, model, choice FROM enhance_state')).toEqual([{ note_id: 'n', model: 'x/y', choice: null }])
    } finally { db.raw.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('that could not be saved does not make a second folder when the person tries again', async () => {
    let fail = true
    const enhance = { setFolderTemplate: async (i: { folderId: string; templateId: string | null }) => { if (fail) throw new Error('no'); await api().setFolderTemplate(i) } }
    const save = folderSaver(undefined, notes(), enhance)
    await expect(save({ name: 'Vendas' }, 'acai-team')).rejects.toThrow('no')
    fail = false
    const id = await save({ name: 'Vendas e parcerias' }, 'acai-team')
    expect((await notes().folders()).map((f) => [f.id, f.name])).toEqual([[id, 'Vendas e parcerias']])
    expect(await api().folderTemplates()).toEqual({ [id]: 'acai-team' })
  })
})

describe('choosing a template without writing', () => {
  it('is kept for the next writing, and changes nothing by itself', async () => {
    const id = await meeting()
    await api().choose({ noteId: id, templateId: 'acai-team' })
    expect(await chosen(id)).toEqual({ templateId: 'acai-team', from: { by: 'person' } })
    expect((await notes().get({ id })).aiDoc).toBeNull()
    await write(id)
    expect((await notes().get({ id })).templateId).toBe('acai-team')
    const before = (await notes().get({ id })).aiDoc
    await api().choose({ noteId: id, templateId: 'acai-project' })
    expect(await chosen(id)).toEqual({ templateId: 'acai-project', from: { by: 'person' }, next: true })
    expect([(await notes().get({ id })).templateId, (await notes().get({ id })).aiDoc]).toEqual(['acai-team', before])
    await api().choose({ noteId: id, templateId: null })
    expect(await chosen(id)).toEqual({ templateId: null, from: { by: 'person' }, next: true })
    await expect(api().choose({ noteId: id, templateId: 'no-such' })).rejects.toMatchObject({ code: 'template_not_found' })
  })
})

describe('the suggestion of a template', () => {
  const suggested = async (id: string) => (await api().state({ noteId: id })).suggestion
  const named = async (title: string) => { const id = await meeting(); await notes().setTitle({ id, title }); return id }

  it('is only there while nobody chose one, and changes nothing', async () => {
    const id = await named('Entrevista com a candidata')
    expect(await suggested(id)).toEqual({ templateId: 'acai-job-interview', why: 'title' })
    expect(await chosen(id)).toEqual({ templateId: null, from: { by: 'usual' } })
    await api().choose({ noteId: id, templateId: null })
    expect(await suggested(id)).toBeNull()

    const other = await named('Daily')
    t.host.settings.set('enhance.template', 'acai-project')
    expect(await suggested(other)).toBeNull()
    t.host.settings.set('enhance.template', '')
    t.host.settings.set('enhance.rules', [{ id: 'r', templateId: 'acai-ideas', when: { is: 'words', words: 'daily' } }])
    expect(await suggested(other)).toBeNull()
    t.host.settings.set('enhance.rules', [])
    await notes().addToFolder({ ids: [other], folderId: await folder('Vendas', 'acai-project') })
    expect(await suggested(other)).toBeNull()
  })

  it('can be dismissed for one note', async () => {
    const a = await named('Daily'), b = await named('Daily')
    await api().dismissSuggestion({ noteId: a })
    expect([await suggested(a), await suggested(b)]).toEqual([null, { templateId: 'acai-team', why: 'title' }])
    expect((await notes().get({ id: a })).aiDoc).toBeNull()
  })
})
