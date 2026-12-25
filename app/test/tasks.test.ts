import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSchema } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { boxesOf, changeBoxes } from '@shared/boxes'
import { chatContract } from '@shared/contracts/chat'
import { documentsContract } from '@shared/contracts/documents'
import { enhanceContract } from '@shared/contracts/enhance'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { tasksContract, type TaskItem } from '@shared/contracts/tasks'
import { transferContract } from '@shared/contracts/transfer'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { lineHref, noteHref } from '@shared/sources'
import type { Doc } from '@shared/types'
import { defineModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import attachmentsModule from '@main/modules/attachments'
import chatModule from '@main/modules/chat'
import { Changes } from '@main/modules/chat/changes'
import { exportNote } from '@main/modules/connectors/note'
import documentsModule from '@main/modules/documents'
import enhanceModule from '@main/modules/enhance'
import { takeDates } from '@main/modules/enhance/dates'
import libraryModule from '@main/modules/library'
import notesModule from '@main/modules/notes'
import { SAMPLE } from '@main/modules/notes/sample'
import peopleModule from '@main/modules/people'
import { wipeDatabase } from '@main/modules/privacy/tables'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import tasksModule from '@main/modules/tasks'
import { best, pair, retells, sameTask } from '@main/modules/tasks/match'
import { transferModule } from '@main/modules/transfer'
import { dateField, dayStart, fromDateField, groupsOf } from '../src/renderer/src/modules/tasks/groups'
import { fakeAiServer, type Reply } from './fakes/ai-server'
import { testHost } from './helpers'

// only its windows and dialogs, which nothing here opens
vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, clipboard: {}, dialog: {}, shell: {}, protocol: { registerSchemesAsPrivileged() {}, handle() {} } }))

const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
function app() {
  const open: string[][] = [], save: string[] = []
  const t = testHost([notesModule, peopleModule, aiModule, enhanceModule, tasksModule, attachmentsModule, libraryModule, chatModule, documentsModule, { id: 'recording', migrations: RECORDING_MIGRATIONS, setup() {} }, language, transferModule({ open: async () => open.shift() ?? [], save: async () => save.shift() ?? null })])
  return { ...t, open, save, db: t.host.db, notes: t.host.ctx('test').use('notes'), tasks: t.client(tasksContract), transfer: t.client(transferContract) }
}
let t: ReturnType<typeof app>
let dir: string
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(async () => { t = app(); dir = mkdtempSync(join(tmpdir(), 'acai-tasks-')); await t.host.start() })
afterEach(async () => { await t.dispose(); await server?.close(); server = null; rmSync(dir, { recursive: true, force: true }) })

const list = async (o: Partial<Parameters<typeof t.tasks.list>[0]> = {}, on = t) => (await on.tasks.list(o)).items
const everything = async (on = t) => [...await list({}, on), ...await list({ state: 'done' }, on)]
const titles = (items: TaskItem[]) => items.map((i) => i.title)
const one = async (title: string) => { const found = (await everything()).filter((i) => i.title === title); expect(found).toHaveLength(1); return found[0]! }
const own = (id: string, markdown: string) => t.notes.setUserDoc(id, markdownToDoc(markdown))
const text = (id: string, field: 'userDoc' | 'aiDoc' = 'userDoc') => docToMarkdown(t.notes.get(id)[field]).replace(/ \[[^\]]*\]\(acai:[^)]*\)/g, '')
const person = (id: string, name: string, me = false) => { t.db.run('INSERT INTO people (id, name, is_me, created_at) VALUES (:id, :name, :me, 0)', { id, name, me }); return id }
const say = (noteId: string, lines: string[], prefix = 's') => lines.forEach((line, i) => t.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:id, :noteId, 'mic', :at, :at, :line)", { id: `${prefix}${i + 1}`, noteId, at: i * 20_000, line }))
/** the 5th of March of 2031, a Wednesday */
const MEETING = new Date(2031, 2, 5, 10).getTime()
const noon = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime()

describe('a checkbox and its task are one thing', () => {
  it('a task takes the new name of someone it mentions, which nobody decided', async () => {
    const { id } = t.notes.create({ title: 'Obra' }), ana = person('ana', 'Ana')
    own(id, '- [ ] ligar para [Ana](acai:/person/ana)\n- [ ] pagar')
    t.notes.update(id, { aiDoc: markdownToDoc('- [ ] pedir a planta a [Ana](acai:/person/ana)') })
    const before = await everything()
    await t.client(peopleContract).save({ id: ana, name: 'Joana' })
    const after = await everything()
    expect(titles(after)).toEqual(['ligar para Joana', 'pagar', 'pedir a planta a Joana'])
    expect(after.map((i) => i.id)).toEqual(before.map((i) => i.id))
    // the next edit finds each task where it was, and takes none for reworded by the person
    own(id, '- [ ] novo\n- [ ] ligar para [Joana](acai:/person/ana)\n- [ ] pagar')
    expect((await one('ligar para Joana')).id).toBe(before[0]!.id)
    expect(t.db.all("SELECT kept FROM tasks WHERE title LIKE '%Joana'")).toEqual([{ kept: '' }, { kept: '' }])
  })
  it('a checkbox the person writes becomes a task, and ticking goes both ways', async () => {
    const { id } = t.notes.create({ title: 'Obra' })
    own(id, '- [ ] ligar para a loja\n- [x] medir a sala\n- só um ponto')
    expect(titles(await list())).toEqual(['ligar para a loja'])
    expect(titles(await list({ state: 'done' }))).toEqual(['medir a sala'])
    const task = await one('ligar para a loja')
    expect(task).toMatchObject({ noteId: id, noteTitle: 'Obra', own: true, done: false, dueAt: null, owner: null, line: null })

    await t.tasks.update({ id: task.id, done: true })
    expect(text(id)).toContain('- [x] ligar para a loja')
    own(id, text(id).replace('[x] ligar', '[ ] ligar'))
    expect(await one('ligar para a loja')).toMatchObject({ id: task.id, done: false })
  })

  it('rewording goes both ways and keeps the owner and the date', async () => {
    const ana = person('p1', 'Ana Prado'), { id } = t.notes.create({})
    own(id, '- [ ] ligar\n- [ ] medir')
    const task = await one('ligar')
    await t.tasks.update({ id: task.id, ownerId: ana, dueAt: noon(2031, 3, 7) })
    own(id, '- [ ] ligar para a loja\n- [ ] medir')
    expect(await one('ligar para a loja')).toMatchObject({ id: task.id, owner: { id: ana }, dueAt: noon(2031, 3, 7) })
    await t.tasks.update({ id: task.id, title: '  ligar para\n o depósito ' })
    expect(text(id)).toContain('- [ ] ligar para o depósito')
    expect(await everything()).toHaveLength(2)
  })

  it('rewording on the page leaves the rest of the line as it was', async () => {
    const { id } = t.notes.create({})
    say(id, ['preciso do contrato'])
    t.notes.update(id, { aiDoc: markdownToDoc(`- [ ] enviar o **contrato** hoje [0:00](${lineHref(id, 's1')})`), status: 'ready' })
    await t.tasks.update({ id: (await one('enviar o contrato hoje')).id, title: 'enviar o contrato amanhã' })
    expect(docToMarkdown(t.notes.get(id).aiDoc)).toBe(`- [ ] enviar o **contrato** amanhã [0:00](${lineHref(id, 's1')})`)
  })

  it('a link the person made to another note is part of the words, and stays when they change', async () => {
    const { id } = t.notes.create({})
    own(id, `- [ ] reler [a ata de março](${noteHref('outra')}) hoje`)
    await t.tasks.update({ id: (await one('reler a ata de março hoje')).id, title: 'reler a ata de março amanhã' })
    expect(docToMarkdown(t.notes.get(id).userDoc)).toBe(`- [ ] reler [a ata de março](${noteHref('outra')}) amanhã`)
    expect(await one('reler a ata de março amanhã')).toMatchObject({ line: null })
  })

  it('deleting goes both ways, and takes only that one', async () => {
    const { id } = t.notes.create({})
    own(id, '- [ ] um\n- [ ] dois\n  - [ ] dois e meio\n- [ ] três')
    const last = await one('três')
    await t.tasks.remove({ id: (await one('dois')).id })
    expect(boxesOf(t.notes.get(id).userDoc).map((b) => b.text)).toEqual(['um', 'dois e meio', 'três'])
    own(id, '- [ ] dois e meio\n- [ ] três')
    expect(titles(await list()).sort()).toEqual(['dois e meio', 'três'])
    // the places after a removed one moved: a change still reaches the right line
    await t.tasks.update({ id: last.id, done: true })
    expect(text(id)).toContain('[x] três')
    expect(text(id)).toContain('[ ] dois e meio')
    await t.tasks.remove({ id: (await one('dois e meio')).id })
    await t.tasks.remove({ id: last.id })
    expect(await everything()).toEqual([])
    expect(t.notes.get(id).userDoc!.content).toEqual([{ type: 'paragraph' }])
  })

  it('deleted on the page and put back in the note, it is the same task with its date', async () => {
    const { id } = t.notes.create({})
    own(id, '- [ ] pagar a conta\n- [ ] fim')
    const task = await one('pagar a conta')
    await t.tasks.update({ id: task.id, dueAt: 5 })
    await t.tasks.remove({ id: task.id })
    own(id, '- [ ] pagar a conta\n- [ ] fim')
    expect(await one('pagar a conta')).toMatchObject({ id: task.id, dueAt: 5 })
  })

  it('moving a line, or cutting and pasting it later, keeps its task', async () => {
    const { id } = t.notes.create({})
    own(id, '- [ ] um\n- [ ] dois\n- [ ] três')
    const task = await one('um')
    await t.tasks.update({ id: task.id, dueAt: 5 })
    own(id, '- [ ] três\n- [ ] dois\n- [ ] um')
    expect(await one('um')).toMatchObject({ id: task.id, dueAt: 5 })
    own(id, '- [ ] três\n- [ ] dois')
    expect(await everything()).toHaveLength(2)
    own(id, '- [ ] três\n- [ ] dois\n\noutro texto\n\n- [ ] um')
    expect(await one('um')).toMatchObject({ id: task.id, dueAt: 5 })
  })

  it('the same words in both texts of a note are one task, and in one text two', async () => {
    const { id } = t.notes.create({})
    own(id, '- [ ] mandar a lista')
    t.notes.update(id, { aiDoc: markdownToDoc('- [ ] Mandar a lista\n- [ ] outra'), status: 'ready' })
    expect(await everything()).toHaveLength(2)
    await t.tasks.update({ id: (await one('mandar a lista')).id, done: true })
    expect([text(id), text(id, 'aiDoc')]).toEqual(['- [x] mandar a lista', '- [x] Mandar a lista\n- [ ] outra'])
    // reworded in one, it changes in the other
    t.notes.update(id, { aiDoc: changeBoxes(t.notes.get(id).aiDoc!, (b) => (b.checked ? { text: 'mandar a lista nova' } : null)) })
    expect(text(id)).toBe('- [x] mandar a lista nova')

    own(id, '- [ ] ligar\n- [ ] ligar')
    own(id, '- [ ] ligar\n- [x] ligar')
    expect((await everything()).filter((i) => i.title === 'ligar').map((i) => i.done)).toEqual([false, true])
  })

  it('a tick on one of two boxes that say the same stays when the person types on', async () => {
    vi.stubGlobal('window', { addEventListener: () => {}, acai: { on: () => () => {}, invoke: (channel: string, input: unknown) => t.host.invoke(channel, input) } })
    try {
      const { Sync } = await import('../src/renderer/src/modules/notes/editor/sync'), { noteExtensions } = await import('../src/renderer/src/modules/notes/editor/extensions')
      const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))
      const { id } = t.notes.create({})
      t.notes.update(id, { aiDoc: t.host.ctx('test').use('tasks').rewritten(id, markdownToDoc('### Loja\n- [ ] ligar para a loja\n\n### Obra\n- [ ] ligar para a loja'), null), status: 'ready' })
      const sync = Sync.open(schema, await t.client(notesContract).get({ id }), 'aiDoc')
      const shown = (d: Doc) => schema.nodeFromJSON(d)
      let first = true
      sync.change(shown(changeBoxes(t.notes.get(id).aiDoc!, () => { const c = first ? { checked: true } : null; first = false; return c })))
      await sync.save.flush()
      expect(boxesOf(t.notes.get(id).aiDoc).map((b) => b.checked)).toEqual([true, true])
      // typed before this window has heard that the other box was ticked too
      const typed = structuredClone(sync.text!.toJSON() as Doc)
      typed.content![0]!.content![0]!.text = 'Lojas'
      sync.change(shown(typed))
      await sync.save.flush()
      expect(text(id, 'aiDoc')).toBe('### Lojas\n\n- [x] ligar para a loja\n\n### Obra\n\n- [x] ligar para a loja')
      expect(await one('ligar para a loja')).toMatchObject({ done: true })
    } finally { vi.unstubAllGlobals() }
  })

  it('an empty checkbox is not a task yet, and the text written by the model waits until it is whole', async () => {
    const { id } = t.notes.create({})
    own(id, '- [ ] ')
    t.notes.update(id, { status: 'processing', aiDoc: markdownToDoc('- [ ] mand') })
    expect(await everything()).toEqual([])
    t.notes.update(id, { status: 'ready', aiDoc: markdownToDoc('- [ ] mandar tudo') })
    expect(titles(await everything())).toEqual(['mandar tudo'])
  })

  it('what a line was, by its words first and then by its place', () => {
    expect(pair(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([0, 1, 2])
    expect(pair(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([2, 0, 1])
    expect(pair(['a', 'b'], ['new', 'a', 'b'])).toEqual([-1, 0, 1])
    expect(pair(['a', 'b'], ['b'])).toEqual([1])
  })
})

describe('who', () => {
  it('is the person named first, when it is someone who was there or the only one with that name', async () => {
    const ana = person('p1', 'Ana Prado'), me = person('p2', 'Davi Lins', true), far = person('p3', 'Caio Reis')
    person('p4', 'Bia Melo'); person('p5', 'Bia Nunes')
    const { id } = t.notes.create({})
    t.db.run("INSERT INTO note_people (note_id, person_id) VALUES (:id, 'p1'), (:id, 'p4'), (:id, 'p5')", { id })
    own(id, '- [ ] Ana: planilha\n- [ ] Eu: contrato\n- [ ] Caio Reis: visita\n- [ ] Bia: orçamento\n- [ ] Caio: fotos\n- [ ] Importante: revisar')
    const owners = Object.fromEntries((await list()).map((i) => [i.title, i.owner?.id ?? null]))
    expect(owners).toEqual({ 'Ana: planilha': ana, 'Eu: contrato': me, 'Caio Reis: visita': far, 'Bia: orçamento': null, 'Caio: fotos': null, 'Importante: revisar': null })
    expect(t.db.get('SELECT COUNT(*) AS n FROM people')).toEqual({ n: 5 })
  })

  it('is found when the person is added to the meeting later', async () => {
    const { id } = t.notes.create({})
    own(id, '- [ ] Ana: planilha')
    expect((await one('Ana: planilha')).owner).toBeNull()
    t.notes.setPeople(id, [{ name: 'Ana Prado', email: 'ana@loja.example' }])
    expect((await one('Ana: planilha')).owner).toMatchObject({ name: 'Ana Prado' })
  })

  it('chosen on the page replaces the name in the note, and a name written in the note replaces the owner', async () => {
    const ana = person('p1', 'Ana Prado'), rui = person('p2', 'Rui Costa'), { id } = t.notes.create({})
    t.db.run("INSERT INTO note_people (note_id, person_id) VALUES (:id, 'p1'), (:id, 'p2')", { id })
    own(id, '- [ ] Ana: planilha\n- [ ] visita')
    await t.tasks.update({ id: (await one('Ana: planilha')).id, ownerId: rui })
    await t.tasks.update({ id: (await one('visita')).id, ownerId: ana })
    expect(text(id)).toBe('- [ ] Rui Costa: planilha\n- [ ] visita')
    own(id, '- [ ] Ana: planilha\n- [ ] visita à obra')
    expect(await one('Ana: planilha')).toMatchObject({ owner: { id: ana } })
    expect(await one('visita à obra')).toMatchObject({ owner: { id: ana } })
    // someone the app does not know is not the owner it had before
    own(id, '- [ ] Zeca: planilha\n- [ ] visita à obra')
    expect((await one('Zeca: planilha')).owner).toBeNull()
    await expect(t.tasks.update({ id: (await one('visita à obra')).id, ownerId: 'nobody' })).rejects.toMatchObject({ code: 'person_not_found' })
  })
})

describe('by when', () => {
  const day = (markdown: string, said: string) => {
    const href = lineHref('n', 's1')
    const { doc, due } = takeDates(markdownToDoc(`- [ ] ${markdown} [0:00](${href})`), [{ href, text: said }], MEETING)
    return [boxesOf(doc)[0]!.text, due.get(0) ?? null]
  }
  it('is the day the model counted, when the line speaks of it', () => {
    expect(day('Ana: planilha (sexta-feira, 2031-03-07)', 'eu mando na sexta')).toEqual(['Ana: planilha (sexta-feira)', noon(2031, 3, 7)])
    expect(day('contrato (até dia 12, 2031-03-12)', 'fica para o dia 12')).toEqual(['contrato (até dia 12)', noon(2031, 3, 12)])
    expect(day('list (by tomorrow, 2031-03-06)', 'amanhã eu faço')).toEqual(['list (by tomorrow)', noon(2031, 3, 6)])
    expect(day('list (2031-03-13)', 'I will do it next week')).toEqual(['list', noon(2031, 3, 13)])
  })
  it('is nothing when nobody said one, or it cannot be', () => {
    expect(day('planilha (sexta-feira, 2031-03-07)', 'eu mando a planilha')).toEqual(['planilha (sexta-feira)', null])
    expect(day('planilha (segunda, 2031-03-03)', 'ficou de segunda')).toEqual(['planilha (segunda)', null])
    expect(day('planilha (sexta, 2031-02-31)', 'na sexta')).toEqual(['planilha (sexta)', null])
    expect(day('planilha (sexta)', 'na sexta')).toEqual(['planilha (sexta)', null])
  })
})

describe('the AI notes', () => {
  const LINES = ['Bom dia, vamos falar da reforma da loja e do que falta.', 'Ana, você manda a planilha de custos até sexta?', 'Mando sim, e o Rui agenda a visita do eletricista.', 'Eu confirmo o orçamento da pintura com o fornecedor.']
  const REPLY = '### Combinados\n- [ ] Ana: mandar a planilha de custos (sexta-feira, 2031-03-07) [[2]]\n- [ ] Rui: agendar a visita do eletricista [[3]]\n- [ ] confirmar o orçamento da pintura (quinta, 2031-03-06) [[4]]'
  async function meeting(script: Reply[]) {
    const { id } = t.notes.create({ title: 'Reforma', createdAt: MEETING })
    t.notes.setPeople(id, [{ name: 'Ana Prado', email: null }, { name: 'Rui Costa', email: null }])
    say(id, LINES)
    server = await fakeAiServer(script)
    t.host.settings.set('ai.urls', { custom: server.url })
    t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
    t.host.settings.set('ai.localWindow', 100_000)
    return id
  }
  const write = (id: string) => t.host.ctx('test').use('enhance').run(id)

  it('become tasks with who, by when and the line it came from', async () => {
    const id = await meeting([{ text: REPLY }])
    await write(id)
    const all = await list()
    expect(all).toHaveLength(3)
    expect(all[0]).toMatchObject({ title: 'Ana: mandar a planilha de custos (sexta-feira)', owner: { name: 'Ana Prado' }, dueAt: noon(2031, 3, 7), own: false, line: { id: 's2', startMs: 20_000 } })
    expect(await one('Rui: agendar a visita do eletricista')).toMatchObject({ owner: { name: 'Rui Costa' }, dueAt: null, line: { id: 's3' } })
    // nobody spoke of a Thursday
    expect(await one('confirmar o orçamento da pintura (quinta)')).toMatchObject({ owner: null, dueAt: null })
    expect(docToMarkdown(t.notes.get(id).aiDoc)).not.toContain('2031-')
  })

  it('written again keep what the person did, with other words and in another order, and repeat nothing', async () => {
    const again = '### Próximos passos\n- [ ] Rui: marcar a visita do eletricista [[3]]\n- [ ] confirmar o orçamento da pintura com o fornecedor [[4]]\n- [ ] Ana: enviar a planilha com os custos (sexta-feira, 2031-03-07) [[2]]\n- [ ] comprar tinta [[4]]'
    const id = await meeting([{ text: REPLY }, { text: again }])
    await write(id)
    const [ana, rui] = [await one('Ana: mandar a planilha de custos (sexta-feira)'), await one('Rui: agendar a visita do eletricista')]
    const pintura = await one('confirmar o orçamento da pintura (quinta)')
    await t.tasks.update({ id: ana.id, done: true, dueAt: noon(2031, 3, 20) })
    await t.tasks.update({ id: rui.id, ownerId: ana.owner!.id })
    await t.tasks.update({ id: pintura.id, title: 'fechar a pintura com o fornecedor' })
    own(id, '- [ ] minha tarefa')
    await write(id)
    // the model is told the words the person uses
    expect(JSON.stringify(server!.seen[1]!.body)).toContain('fechar a pintura com o fornecedor')
    const all = await everything()
    expect(all).toHaveLength(5)
    const by = (task: string) => all.find((i) => i.id === task)
    expect(by(ana.id)).toMatchObject({ done: true, dueAt: noon(2031, 3, 20) })
    expect(by(rui.id)).toMatchObject({ title: 'Ana Prado: marcar a visita do eletricista', owner: { name: 'Ana Prado' } })
    expect(by(pintura.id)).toMatchObject({ title: 'fechar a pintura com o fornecedor' })
    expect(titles(all)).toEqual(expect.arrayContaining(['minha tarefa', 'comprar tinta']))
    expect(text(id, 'aiDoc')).toBe('### Próximos passos\n\n- [ ] Ana Prado: marcar a visita do eletricista\n- [ ] fechar a pintura com o fornecedor\n- [x] Ana: enviar a planilha com os custos (sexta-feira)\n- [ ] comprar tinta')
    // and from there on they are still tied
    await t.tasks.update({ id: by(ana.id)!.id, done: false })
    expect(text(id, 'aiDoc')).toContain('- [ ] Ana: enviar a planilha')
  })

  it('written again leave out only what the person never touched', async () => {
    const id = await meeting([{ text: REPLY }, { text: '### Resumo\n- Falaram da reforma [[1]]' }])
    await write(id)
    await t.tasks.update({ id: (await one('Rui: agendar a visita do eletricista')).id, done: true })
    await write(id)
    expect((await everything()).map((i) => [i.title, i.done, i.line?.id])).toEqual([['Rui: agendar a visita do eletricista', true, 's3']])
    expect(text(id, 'aiDoc')).toContain('- [x] Rui: agendar a visita do eletricista')
  })

  it('a change made while they are written is in them at the end, and one of words is refused', async () => {
    const id = await meeting([{ text: REPLY }, { text: `### Um\n${'- ponto da reunião [[1]]\n'.repeat(40)}${REPLY}`, slowMs: 3 }])
    await write(id)
    const task = await one('Rui: agendar a visita do eletricista')
    const running = write(id)
    await vi.waitFor(() => expect(text(id, 'aiDoc')).toContain('### Um'), { timeout: 8000 })
    await t.tasks.update({ id: task.id, done: true })
    await expect(t.tasks.update({ id: task.id, title: 'outra' })).rejects.toMatchObject({ code: 'task_writing' })
    await expect(t.tasks.remove({ id: task.id })).rejects.toMatchObject({ code: 'task_writing' })
    await running
    expect(await one('Rui: agendar a visita do eletricista')).toMatchObject({ id: task.id, done: true })
    expect(text(id, 'aiDoc')).toContain('- [x] Rui: agendar')
  })

  it('another task does not get the tick or the date of one that is like it', async () => {
    const id = await meeting([{ text: '### A\n- [ ] Ana: enviar a proposta para a Acme [[2]]' }, { text: '### A\n- [ ] Rui: enviar a proposta para a Beta [[3]]' }])
    await write(id)
    const acme = await one('Ana: enviar a proposta para a Acme')
    await t.tasks.update({ id: acme.id, done: true, dueAt: noon(2031, 3, 7) })
    // it is not said in the words of the transcript, but its line is still there
    await write(id)
    expect(await one('Rui: enviar a proposta para a Beta')).toMatchObject({ done: false, dueAt: null, owner: { name: 'Rui Costa' } })
    expect(await one('Ana: enviar a proposta para a Acme')).toMatchObject({ id: acme.id, done: true, dueAt: noon(2031, 3, 7) })
  })

  it.each([
    ['redacted', "UPDATE segments SET redacted = 1, text = '' WHERE id = 's3'"], ['hidden', "UPDATE segments SET hidden = 1 WHERE id = 's3'"], ['deleted', "DELETE FROM segments WHERE id = 's3'"],
    // the second of two short lines that the model saw as one
    ['redacted inside a joined line', "UPDATE segments SET redacted = 1, text = '' WHERE id = 's3b'"],
  ])('a task from a line that was %s neither comes back nor goes to the model', async (_how, sql) => {
    const id = await meeting([{ text: REPLY }, { text: '### Resumo\n- Falaram da reforma [[1]]' }])
    t.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES ('s3b', :id, 'mic', 41000, 41500, 'antes de sexta')", { id })
    await write(id)
    const rui = await one('Rui: agendar a visita do eletricista'), ana = await one('Ana: mandar a planilha de custos (sexta-feira)')
    for (const task of [rui, ana]) await t.tasks.update({ id: task.id, done: true, title: `${task.title} logo` })
    t.db.run(sql)
    await write(id)
    const sent = JSON.stringify(server!.seen[1]!.body)
    expect([sent.includes('eletricista logo'), sent.includes('(sexta-feira) logo')]).toEqual([false, true])
    expect(titles(await everything())).toEqual([`${ana.title} logo`])
    expect(text(id, 'aiDoc')).not.toContain('eletricista')
  })

  it('a task without a line comes back only while its words are still in the note', async () => {
    const id = await meeting([{ text: '### A\n- [ ] confirmar orçamento pintura\n- [ ] demitir o fornecedor antigo' }, { text: '### Resumo\n- Falaram da reforma [[1]]' }])
    t.db.run("UPDATE segments SET text = 'eu vou confirmar o orçamento da pintura' WHERE id = 's4'")
    await write(id)
    for (const task of await list()) await t.tasks.update({ id: task.id, done: true })
    await write(id)
    expect(titles(await everything())).toEqual(['confirmar orçamento pintura'])
  })

  it('says which owner and date are only proposed, until the person chooses', async () => {
    const id = await meeting([{ text: REPLY }])
    own(id, '- [ ] Rui: trocar a lâmpada')
    await write(id)
    expect((await one('Rui: trocar a lâmpada')).proposed).toEqual({ owner: false, due: false })
    const task = await one('Ana: mandar a planilha de custos (sexta-feira)')
    expect(task.proposed).toEqual({ owner: true, due: true })
    await t.tasks.update({ id: task.id, dueAt: task.dueAt })
    expect((await one(task.title)).proposed).toEqual({ owner: true, due: false })
    await t.tasks.update({ id: task.id, ownerId: task.owner!.id })
    expect((await one(task.title)).proposed).toEqual({ owner: false, due: false })
  })

  it('going back to an earlier version keeps what was done since', async () => {
    const id = await meeting([{ text: REPLY }, { text: '### Outro\n- [ ] Ana: mandar a planilha de custos (sexta-feira, 2031-03-07) [[2]]' }])
    await write(id)
    await write(id)
    const task = await one('Ana: mandar a planilha de custos (sexta-feira)')
    await t.tasks.update({ id: task.id, done: true })
    const api = t.client(enhanceContract), [version] = await api.versions({ noteId: id })
    await api.restore({ noteId: id, versionId: version!.id })
    expect(await one(task.title)).toMatchObject({ id: task.id, done: true, dueAt: noon(2031, 3, 7) })
    expect(text(id, 'aiDoc')).toContain('- [x] Ana: mandar')
    expect(await everything()).toHaveLength(3)
  })

  it('a task the person had already written is not made again', async () => {
    const id = await meeting([{ text: '### Combinados\n- [ ] Rui: agendar a visita do eletricista na loja [[N1]]' }])
    own(id, '- [ ] agendar visita eletricista')
    const mine = await one('agendar visita eletricista')
    await write(id)
    expect((await everything()).map((i) => i.id)).toEqual([mine.id])
    await t.tasks.update({ id: mine.id, done: true })
    expect(text(id, 'aiDoc')).toContain('- [x] Rui: agendar')
  })
})

describe('what the person did moves only to the same task', () => {
  const same = (a: string, b: string, line = false, given = false) => sameTask(a, b, { line, given }) > 0
  it('needs the same person, names, numbers and things', () => {
    expect(same('Ana: enviar a proposta para a Acme', 'Ana Prado: enviar proposta à Acme')).toBe(true)
    expect(same('Ana: enviar a proposta para a Acme', 'Rui: enviar a proposta para a Acme', true)).toBe(false)
    expect(same('Ana: enviar a proposta para a Acme', 'Ana: enviar a proposta para a Beta', true)).toBe(false)
    expect(same('pagar a parcela 2 do piso', 'pagar a parcela 3 do piso', true)).toBe(false)
    expect(same('enviar a proposta para o cliente', 'enviar a proposta para o fornecedor', true)).toBe(false)
    expect(same('enviar a proposta ao cliente', 'não enviar a proposta ao cliente', true)).toBe(false)
    expect(same('enviar o relatório ao TI', 'enviar o relatório ao RH')).toBe(false)
    expect(same('confirmar o orçamento', 'Ana: confirmar o orçamento', true)).toBe(false)
  })
  it('takes another verb or more detail only from the same line, and another person only when the person chose one', () => {
    for (const [a, b] of [['pagar a conta', 'conferir a conta'], ['mandar a lista de turmas', 'mandar a lista de turmas da tarde']] as const) expect([same(a, b), same(a, b, true)]).toEqual([false, true])
    expect([same('Ana: marcar a visita', 'Rui: agendar a visita', true, true), same('Ana: marcar a visita', 'Rui: agendar a visita', false, true)]).toEqual([true, false])
  })
  it('takes neither of two that are as good', () => {
    expect(best([{ a: 1, b: 'x', like: 0.6 }, { a: 2, b: 'x', like: 0.6 }, { a: 3, b: 'y', like: 0.6 }, { a: 3, b: 'z', like: 0.5 }])).toEqual([[3, 'y']])
    expect(best([{ a: 1, b: 'x', like: 0.5 }, { a: 1, b: 'y', like: 0.5 }, { a: 1, b: 'z', like: 0.7 }, { a: 2, b: 'x', like: 0.4 }])).toEqual([[1, 'z']])
  })
  it('the notes repeat a task of the person only with the same names', () => {
    expect(retells('Rui: agendar a visita do eletricista na loja', 'agendar visita eletricista')).toBeGreaterThan(0)
    expect(retells('Rui: agendar a visita do eletricista na Beta', 'agendar visita eletricista')).toBe(0)
    expect(retells('Rui: agendar a visita', 'Ana: agendar a visita')).toBe(0)
  })
})

describe('the list', () => {
  const seed = async () => {
    const ana = person('p1', 'Ana Prado'), me = person('p2', 'Davi Lins', true)
    const a = t.notes.create({ title: 'Obra', createdAt: 1000 }), b = t.notes.create({ title: 'Escola', createdAt: 2000 })
    own(a.id, '- [ ] tinta\n- [ ] piso\n- [ ] luz')
    t.notes.update(b.id, { aiDoc: markdownToDoc('- [ ] turmas'), status: 'ready' })
    await t.tasks.update({ id: (await one('piso')).id, dueAt: 2000, ownerId: ana })
    await t.tasks.update({ id: (await one('luz')).id, dueAt: 1000, ownerId: me })
    return { a, b }
  }
  it('comes by date, person or meeting, with only mine, and is searched without accents', async () => {
    await seed()
    expect(titles(await list({ by: 'due' }))).toEqual(['luz', 'piso', 'turmas', 'tinta'])
    expect(titles(await list({ by: 'person' }))).toEqual(['luz', 'piso', 'turmas', 'tinta'])
    expect(titles(await list({ by: 'meeting' }))).toEqual(['turmas', 'luz', 'piso', 'tinta'])
    expect(titles(await list({ mine: true }))).toEqual(['luz', 'tinta'])
    expect(titles(await list({ query: 'PRÁDO' }))).toEqual(['piso'])
    expect(titles(await list({ query: 'escola' }))).toEqual(['turmas'])
    expect(await t.tasks.list({ limit: 1 })).toMatchObject({ total: 4, any: true, items: [{ title: 'luz' }] })
    expect(await t.tasks.list({ query: 'zzz' })).toEqual({ total: 0, any: true, items: [] })
  })

  it('leaves out the trash and the sample, and a deleted note takes its tasks', async () => {
    const { a, b } = await seed()
    t.notes.trash([a.id])
    expect(titles(await everything())).toEqual(['turmas'])
    t.notes.restore([a.id])
    expect(await everything()).toHaveLength(4)
    t.notes.trash([b.id]); t.notes.destroy([b.id])
    expect(t.db.get('SELECT COUNT(*) AS n FROM tasks')).toEqual({ n: 3 })
    const sample = t.notes.create({ ...SAMPLE })
    own(sample.id, '- [ ] exemplo')
    expect(titles(await everything())).not.toContain('exemplo')
  })

  it('does not lead to a line that was removed or left out', async () => {
    const { id } = t.notes.create({})
    say(id, ['um', 'dois', 'três'])
    t.notes.update(id, { aiDoc: markdownToDoc(['s1', 's2', 's3'].map((s) => `- [ ] ${s} [0:00](${lineHref(id, s)})`).join('\n')), status: 'ready' })
    t.db.run("UPDATE segments SET redacted = 1, text = '' WHERE id = 's1'")
    t.db.run("UPDATE segments SET hidden = 1 WHERE id = 's2'")
    expect((await list()).map((i) => [i.title, i.line?.id ?? null])).toEqual([['s1', null], ['s2', null], ['s3', 's3']])
  })

  it('answers quickly with thousands', async () => {
    t.db.tx(() => {
      for (let n = 0; n < 200; n++) {
        const { id } = t.notes.create({ title: `Reunião ${n}` })
        t.db.run('UPDATE notes SET user_doc = :doc WHERE id = :id', { id, doc: JSON.stringify(markdownToDoc(Array.from({ length: 50 }, (_, i) => `- [ ] tarefa ${i} da reunião ${n}`).join('\n'))) })
      }
    })
    t.host.settings.set('tasks.read', false)
    await t.host.bus.emit('library.restored', {})
    await vi.waitFor(() => expect(t.host.settings.get('tasks.read')).toBe(true), { timeout: 60_000 })
    const from = performance.now()
    const { total, items } = await t.tasks.list({ query: 'reunião 19', limit: 60 })
    // eleven meetings whole, and one task of each of the others
    expect([total, items.length]).toEqual([739, 60])
    // a page takes some 50 ms; this only notices one that grew many times over on a busy computer
    expect(performance.now() - from).toBeLessThan(2000)
  }, 90_000)

  it('follows a text that says hundreds of tasks in other words, quickly', async () => {
    const { id } = t.notes.create({}), n = 600
    const put = (say: (i: number) => string) => { const doc = markdownToDoc(Array.from({ length: n }, (_, i) => `- [ ] ${say(i)}`).join('\n')); t.notes.update(id, { aiDoc: doc, status: 'ready' }, null, true) }
    put((i) => `enviar a proposta ${i} ao cliente da obra`)
    t.db.run("UPDATE tasks SET due_at = :at, kept = 'due' WHERE title LIKE '% 7 %'", { at: noon(2031, 3, 7) })
    const from = performance.now()
    put((i) => `enviar proposta ${n - 1 - i} para o cliente da obra`)
    // half a second here, where comparing each with each took half a minute
    expect(performance.now() - from).toBeLessThan(6000)
    expect(t.db.all('SELECT title FROM tasks WHERE due_at IS NOT NULL')).toEqual([{ title: 'enviar proposta 7 para o cliente da obra' }])
    expect(t.db.get('SELECT count(*) AS n FROM tasks')).toEqual({ n })
  }, 60_000)

  it('is cut into groups by the days of this computer', () => {
    const now = new Date(2031, 2, 5, 23, 30).getTime()
    const task = (dueAt: number | null): TaskItem => ({ id: String(dueAt), title: '', done: false, dueAt, owner: null, proposed: { owner: false, due: false }, noteId: 'n', noteTitle: '', noteAt: 0, own: true, line: null })
    const days = [noon(2031, 3, 4), noon(2031, 3, 5), noon(2031, 3, 6), noon(2031, 3, 12), noon(2031, 3, 13), null].map(task)
    expect(groupsOf(days, 'due', 'open', now).map((g) => g.key)).toEqual(['late', 'today', 'tomorrow', 'week', 'later', 'none'])
    expect(groupsOf(days, 'due', 'done', now).map((g) => [g.key, g.items.length])).toEqual([['dated', 5], ['none', 1]])
    expect(groupsOf(days, 'meeting', 'open', now)).toMatchObject([{ label: { key: 'common.untitled' }, items: { length: 6 } }])
    expect([dateField(noon(2031, 3, 5)), fromDateField('2031-03-05'), fromDateField(''), dayStart(now, 1)]).toEqual(['2031-03-05', noon(2031, 3, 5), null, new Date(2031, 2, 6).getTime()])
  })
})

describe('a library that travels', () => {
  const seed = async () => {
    const { id } = t.notes.create({ title: 'Obra' })
    t.notes.setPeople(id, [{ name: 'Ana Prado', email: 'ana@loja.example' }])
    own(id, '- [ ] Ana: tinta\n- [ ] piso')
    await t.tasks.update({ id: (await one('Ana: tinta')).id, dueAt: 7000, done: true })
    await t.tasks.update({ id: (await one('piso')).id, title: 'piso novo' })
    return id
  }
  const same = [{ title: 'Ana: tinta', done: true, dueAt: 7000, owner: { name: 'Ana Prado' } }, { title: 'piso novo', done: false, dueAt: null, owner: null }]
  const sorted = async (on: typeof t) => (await everything(on)).sort((a, b) => a.title.localeCompare(b.title))

  it('export and import carry the tasks, still tied to their checkboxes and not made twice', async () => {
    await seed()
    const file = join(dir, 'export.zip')
    t.save.push(file)
    await t.transfer.exportAll({ folderId: null, lang: 'pt-BR' })
    const other = app()
    try {
      other.open.push([file])
      await other.transfer.runImport({ token: (await other.transfer.pickImport({ kind: 'files' }))!.token })
      const [ana, piso] = await sorted(other)
      expect([ana, piso]).toMatchObject(same)
      expect(await everything(other)).toHaveLength(2)
      await other.tasks.update({ id: piso!.id, done: true })
      expect(docToMarkdown(other.notes.get(piso!.noteId).userDoc)).toContain('- [x] piso novo')
      expect(other.db.all('SELECT kept FROM tasks ORDER BY title')).toEqual([{ kept: 'due' }, { kept: 'title' }])
    } finally { await other.dispose() }
  })

  it('a backup brings them back, and one from before there were tasks has its checkboxes read', async () => {
    const id = await seed()
    const file = join(dir, 'backup.zip')
    t.save.push(file)
    await t.transfer.backup({ audio: false })
    await t.tasks.remove({ id: (await one('piso novo')).id })
    const restore = async () => { t.open.push([file]); await t.transfer.restore({ token: (await t.transfer.pickBackup())!.token }) }
    await restore()
    await vi.waitFor(async () => expect(await sorted(t)).toMatchObject(same))
    await t.tasks.update({ id: (await one('piso novo')).id, done: true })
    expect(text(id)).toContain('- [x] piso novo')

    t.db.run('DELETE FROM tasks')
    t.save.push(file)
    await t.transfer.backup({ audio: false })
    await restore()
    await vi.waitFor(async () => expect((await sorted(t)).map((i) => [i.title, i.done])).toEqual([['Ana: tinta', true], ['piso novo', true]]))
  })

  it('checkboxes written before there were tasks are read when the app opens, once', async () => {
    const id = await seed()
    t.db.run('DELETE FROM tasks')
    t.host.settings.set('tasks.read', false)
    await t.host.start()
    await vi.waitFor(async () => expect(await everything()).toHaveLength(2))
    expect(t.host.settings.get('tasks.read')).toBe(true)
    expect(text(id)).toContain('- [ ] piso novo')
  })

  it('the first reading changes no note, even where its two texts disagree', async () => {
    const { id } = t.notes.create({ title: 'V' })
    const user = JSON.stringify(markdownToDoc('- [ ] ligar para a loja\n- [x] medir')), ai = JSON.stringify(markdownToDoc('- [x] ligar para a loja\n- [ ] outra\n- [x] medir'))
    t.db.run('UPDATE notes SET user_doc = :user, ai_doc = :ai, updated_at = 5 WHERE id = :id', { id, user, ai })
    t.host.settings.set('tasks.read', false)
    await t.host.bus.emit('library.restored', {})
    await vi.waitFor(() => expect(t.host.settings.get('tasks.read')).toBe(true))
    const stored = () => t.db.get('SELECT user_doc AS user, ai_doc AS ai, updated_at AS at FROM notes WHERE id = :id', { id })
    expect(stored()).toEqual({ user, ai, at: 5 })
    expect((await everything()).map((i) => [i.title, i.done]).sort()).toEqual([['ligar para a loja', false], ['ligar para a loja', true], ['medir', true], ['outra', false]])
    // nor does the next change, elsewhere in the note
    own(id, '- [ ] ligar para a loja\n- [x] medir\n\nfim')
    expect(text(id, 'aiDoc')).toBe('- [x] ligar para a loja\n- [ ] outra\n- [x] medir')
  })

  it('deleting everything takes them', async () => {
    await seed()
    wipeDatabase(t.db)
    expect(t.db.get('SELECT (SELECT COUNT(*) FROM tasks) + (SELECT COUNT(*) FROM task_boxes) AS n')).toEqual({ n: 0 })
  })
})

describe('a note made from others', () => {
  const documents = () => t.client(documentsContract)
  /** a note whose AI notes have a task with everything the person chose, from the line `prefix`1 */
  const meeting = async (title: string, prefix: string, dueAt: number, owner: string) => {
    const { id } = t.notes.create({ title })
    say(id, ['Eu ligo para a loja.', 'Pode ser.'], prefix)
    own(id, '- [ ]\n- [ ] medir a sala')
    t.notes.update(id, { aiDoc: t.host.ctx('test').use('tasks').rewritten(id, markdownToDoc(`- [ ] ligar para a loja [0:00](${lineHref(id, `${prefix}1`)})`), { due: new Map(), lines: new Map([[lineHref(id, `${prefix}1`), [`${prefix}1`, `${prefix}2`]]]) }), status: 'ready' })
    const task = (await everything()).find((i) => i.noteId === id && i.title === 'ligar para a loja')!
    await t.tasks.update({ id: task.id, dueAt, ownerId: owner })
    return { id, task }
  }
  const rows = (id: string) => t.db.all<{ title: string; owner_id: string; due_at: number; status: string; kept: string; segment_id: string; lines: string }>("SELECT * FROM tasks WHERE note_id = :id AND title = 'ligar para a loja' ORDER BY (SELECT position FROM task_boxes b WHERE b.task_id = tasks.id)", { id })
  const linesOf = (id: string) => t.db.all<{ id: string }>('SELECT id FROM segments WHERE note_id = :id ORDER BY start_ms, rowid', { id }).map((r) => r.id)

  it('a copy has their owner, date and line, and is a task of its own', async () => {
    const ana = person('p1', 'Ana Prado'), from = await meeting('Obra', 'a', noon(2031, 3, 7), ana)
    t.db.run(`UPDATE tasks SET external = '{"trello":"1"}' WHERE id = :id`, { id: from.task.id })
    const to = await documents().duplicate({ id: from.id }), [first, second] = linesOf(to.id)
    const [task] = rows(to.id)
    expect(task).toMatchObject({ owner_id: ana, due_at: noon(2031, 3, 7), status: 'open', kept: 'due owner', segment_id: first, lines: JSON.stringify([first, second]), external: '{}' })
    expect(t.db.all('SELECT id FROM tasks WHERE note_id = :id', { id: to.id })).toHaveLength(2)
    // each is ticked alone
    await t.tasks.update({ id: from.task.id, done: true })
    expect([text(from.id, 'aiDoc'), text(to.id, 'aiDoc')]).toEqual(['- [x] ligar para a loja', '- [ ] ligar para a loja'])
    // a line taken out of the copy takes its task along when the notes are written again
    t.db.run('UPDATE segments SET redacted = 1 WHERE id = :second', { second })
    expect(t.host.ctx('test').use('tasks').decided(to.id)).toEqual([])
  })

  it('notes joined keep each task with its own date, also where the words are the same', async () => {
    const ana = person('p1', 'Ana Prado'), rui = person('p2', 'Rui Lima')
    // the task of the second meeting is the older one
    const b = await meeting('Tarde', 'b', noon(2031, 3, 9), rui), a = await meeting('Manhã', 'a', noon(2031, 3, 7), ana)
    t.db.run('UPDATE notes SET created_at = CASE id WHEN :a THEN 1000 ELSE 2000 END', { a: a.id })
    const to = await documents().merge({ ids: [b.id, a.id] }), lines = linesOf(to.id)
    expect(rows(to.id).map((r) => [r.owner_id, r.due_at, r.segment_id])).toEqual([[ana, noon(2031, 3, 7), lines[0]], [rui, noon(2031, 3, 9), lines[2]]])
    expect(await everything()).toHaveLength(4)
    await t.tasks.update({ id: (await everything()).find((i) => i.dueAt === noon(2031, 3, 9))!.id, done: true })
    expect(text(to.id, 'aiDoc')).toBe('# Manhã\n\n- [ ] ligar para a loja\n\n# Tarde\n\n- [x] ligar para a loja')
  })
})

describe.each(['aiDoc', 'userDoc'] as const)('a change to the %s that the chat proposed', (field) => {
  const chat = () => t.client(chatContract)
  /** a note with `markdown`, and a proposal to put `other` in its place */
  const propose = (markdown: string, other: (id: string) => string) => {
    const { id } = t.notes.create({})
    say(id, ['Eu mando a proposta da obra.'])
    t.notes.update(id, { [field]: markdownToDoc(markdown.replaceAll('NOTE', id)), status: 'ready' })
    t.db.run("INSERT INTO chat_threads (id, title, scope, created_at, updated_at) VALUES ('t', '', '{}', 0, 0)")
    t.db.run("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m', 't', 'assistant', '', 0)")
    const change = new Changes(t.host.ctx('test'), () => {}).propose('m', { noteId: id, field, base: t.notes.get(id)[field]!, doc: markdownToDoc(other(id)) })
    return { id, change, state: async () => { const [c] = await chat().changes({ messageId: 'm' }); return [c!.state, c!.late] } }
  }

  it('that added a task is undone whole, and can be accepted again', async () => {
    const { id, change, state } = propose('- [ ] medir a sala', () => '- [ ] medir a sala\n- [ ] comprar tinta')
    for (let round = 0; round < 2; round++) {
      await chat().acceptChange({ id: change })
      expect(titles(await list()).sort()).toEqual(['comprar tinta', 'medir a sala'])
      // what the person does to it goes with it
      await t.tasks.update({ id: (await one('comprar tinta')).id, dueAt: noon(2031, 3, 7) })
      expect(await state()).toEqual(['accepted', false])
      await chat().reopenChange({ id: change })
      expect(text(id, field)).toBe('- [ ] medir a sala')
      expect(titles(await everything())).toEqual(['medir a sala'])
      expect(await state()).toEqual(['open', false])
    }
  })

  it('that took out a ticked task leaves it out each time, and undoing brings it back as it was', async () => {
    const { id, change, state } = propose('- [x] ligar para a loja\n- [ ] medir a sala', () => '- [ ] medir a sala')
    const task = await one('ligar para a loja')
    await t.tasks.update({ id: task.id, dueAt: noon(2031, 3, 7) })
    for (let round = 0; round < 2; round++) {
      await chat().acceptChange({ id: change })
      expect(text(id, field)).toBe('- [ ] medir a sala')
      expect(titles(await everything())).toEqual(['medir a sala'])
      expect(await state()).toEqual(['accepted', false])
      await chat().reopenChange({ id: change })
      expect(text(id, field)).toBe('- [x] ligar para a loja\n- [ ] medir a sala')
      expect(await one('ligar para a loja')).toMatchObject({ id: task.id, done: true, dueAt: noon(2031, 3, 7) })
      expect(await state()).toEqual(['open', false])
    }
  })

  it('tells apart two that say almost the same when one of them stayed', async () => {
    const { change } = propose('- [ ] ligar loja\n- [ ] ligar à loja', () => '- [ ] ligar loja\n- [ ] ligar para a loja')
    const second = await one('ligar à loja')
    await t.tasks.update({ id: second.id, dueAt: noon(2031, 3, 7) })
    await chat().acceptChange({ id: change })
    expect(await one('ligar para a loja')).toMatchObject({ id: second.id, dueAt: noon(2031, 3, 7) })
    expect(await one('ligar loja')).toMatchObject({ dueAt: null })
  })

  it('gives no task the date and the owner of the one that was in its place, only of the one it says again', async () => {
    const ana = person('p1', 'Ana Prado'), link = (id: string) => `[0:00](${lineHref(id, 's1')})`
    const { id, change } = propose(`- [ ] ligar para a loja\n- [ ] mandar a proposta da obra ${link('NOTE')}`, (id) => `- [ ] comprar tinta\n- [ ] mandar a proposta da obra revisada ${link(id)}`)
    const call = await one('ligar para a loja'), send = await one('mandar a proposta da obra')
    await t.tasks.update({ id: call.id, dueAt: noon(2031, 3, 7), ownerId: ana })
    await t.tasks.update({ id: send.id, dueAt: noon(2031, 3, 9) })
    await chat().acceptChange({ id: change })
    expect(await one('comprar tinta')).toMatchObject({ dueAt: null, owner: null })
    expect(await one('mandar a proposta da obra revisada')).toMatchObject({ id: send.id, dueAt: noon(2031, 3, 9) })
    expect(await everything()).toHaveLength(2)
    await chat().reopenChange({ id: change })
    expect(await one('ligar para a loja')).toMatchObject({ id: call.id, dueAt: noon(2031, 3, 7), owner: { id: ana } })
    expect(await one('mandar a proposta da obra')).toMatchObject({ id: send.id, dueAt: noon(2031, 3, 9) })
    expect(text(id, field)).toBe('- [ ] ligar para a loja\n- [ ] mandar a proposta da obra')
  })
})

describe('sending a note', () => {
  it('takes the open tasks of the parts that go, with who, by when and an id that stays', async () => {
    const { id } = t.notes.create({ title: 'Obra' })
    t.notes.setPeople(id, [{ name: 'Ana Prado', email: 'ana@loja.example' }])
    own(id, '- [ ] segredo meu')
    t.notes.update(id, { aiDoc: markdownToDoc('- [ ] Ana: tinta\n- [x] piso'), status: 'ready' })
    const send = (notes: boolean) => exportNote(t.host.ctx('test'), id, { summary: true, notes, transcript: false, people: true } as Parameters<typeof exportNote>[2]).tasks
    const task = await one('Ana: tinta')
    await t.tasks.update({ id: task.id, dueAt: 7000 })
    expect(send(false)).toEqual([{ id: task.id, title: 'Ana: tinta', owner: 'Ana Prado', ownerEmail: 'ana@loja.example', dueAt: 7000 }])
    expect(send(true).map((i) => i.title).sort()).toEqual(['Ana: tinta', 'segredo meu'])
    await t.tasks.update({ id: task.id, title: 'Ana: tinta branca' })
    expect(send(false)).toMatchObject([{ id: task.id, title: 'Ana: tinta branca' }])
  })
})

it('a document without checkboxes is left exactly as it was', () => {
  const doc: Doc = markdownToDoc('# Título\n\n- um\n  - dois\n\n> citação')
  expect(changeBoxes(doc, () => 'remove')).toEqual(doc)
})
