import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatContract, type MessageMeta } from '@shared/contracts/chat'
import { enhanceContract } from '@shared/contracts/enhance'
import { notesContract } from '@shared/contracts/notes'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { lineHref } from '@shared/sources'
import type { ChatScope, Doc, DocNode } from '@shared/types'
import { aiLines, ownLines, typedAddresses, type Line } from '@main/material'
import { fingerprint } from '@main/fingerprint'
import { written } from '@main/modules/chat/changes'
import { rebuild } from '@main/modules/chat/rebuild'
import { compare } from '@app/modules/chat/compare'
import aiModule from '@main/modules/ai'
import chatModule from '@main/modules/chat'
import enhanceModule from '@main/modules/enhance'
import libraryModule from '@main/modules/library'
import notesModule from '@main/modules/notes'
import { defineModule } from '@main/core/module'
import { fakeAiServer, type Reply, type Seen } from './fakes/ai-server'
import { testHost } from './helpers'

const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
let t: ReturnType<typeof testHost>
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(async () => { t = testHost([notesModule, libraryModule, aiModule, chatModule, enhanceModule, language]); await t.host.start() })
afterEach(async () => { await t.dispose(); await server?.close(); server = null })
const chat = () => t.client(chatContract)
const notes = () => t.client(notesContract)
const enhance = () => t.client(enhanceContract)

const AI = '# Resumo\n\n- Começa em março\n- O preço é 9.500\n- Marina manda a lista'
async function note(title: string, o: { ai?: string; own?: string } = {}) {
  const { id } = await notes().create({ title })
  if (o.ai !== undefined) await notes().setAiDoc({ id, doc: markdownToDoc(o.ai) })
  if (o.own !== undefined) await notes().setUserDoc({ id, doc: markdownToDoc(o.own) })
  return id
}
const say = (noteId: string, id: string, text: string) => t.host.db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES (:id, :noteId, 'system', 'Marina', 12000, 15000, :text)", { id, noteId, text })
async function connect(script: Reply[] | ((s: Seen) => Reply), window = 100_000) {
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { custom: server.url })
  t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
  t.host.settings.set('ai.localWindow', window)
}
const change = (markdown: string, text: 'ai' | 'own' = 'ai', n = 1): Reply => ({ calls: [{ name: 'propose_change', input: { note: n, text, markdown } }] })
const said = (i: number) => (server!.seen[i]!.body.messages as { content: string }[]).at(-1)!.content
async function ask(text: string, scope: ChatScope, threadId?: string) {
  const r = await chat().send(threadId ? { text, threadId } : { text, scope })
  await vi.waitFor(async () => expect((await chat().get({ id: r.threadId })).busy).toBe(false), { timeout: 8000 })
  const answer = (await chat().get({ id: r.threadId })).messages.at(-1)!
  return { threadId: r.threadId, answer, meta: answer.meta as MessageMeta, changes: await chat().changes({ messageId: answer.id }) }
}
/** One answer that proposes `markdown` for the note. */
async function propose(id: string, markdown: string, text: 'ai' | 'own' = 'ai') {
  await connect([change(markdown, text), { text: 'Pronto.' }])
  const r = await ask('Tira a parte do preço', { kind: 'note', noteId: id })
  return { ...r, change: r.changes[0]! }
}
const ai = async (id: string) => docToMarkdown((await notes().get({ id })).aiDoc)
const own = async (id: string) => docToMarkdown((await notes().get({ id })).userDoc)

describe('a change the chat proposes', () => {
  it('shows the old and the new text and leaves the note as it is', async () => {
    const id = await note('Escola', { ai: AI, own: 'só meu' })
    const { change: c, meta, answer } = await propose(id, '# Resumo\n- Começa em março\n- Marina manda a lista')
    expect(c).toMatchObject({ noteId: id, title: 'Escola', field: 'aiDoc', state: 'open', late: false, before: AI, after: '# Resumo\n\n- Começa em março\n- Marina manda a lista' })
    expect(meta.changes).toBe(true)
    expect(meta.refused).toBeUndefined()
    expect(answer.content).toBe('Pronto.')
    expect(said(1)).toContain('The note has not changed')
    expect(await ai(id)).toBe(AI)
    expect(await own(id)).toBe('só meu')
    expect((await enhance().state({ noteId: id })).versions).toBe(0)
  })
  it('of the AI notes, once accepted, keeps the earlier text among their versions, and can be taken back', async () => {
    const id = await note('Escola', { ai: AI })
    const { change: c } = await propose(id, '- Começa em março')
    await chat().acceptChange({ id: c.id })
    expect(await ai(id)).toBe('- Começa em março')
    expect((await enhance().versions({ noteId: id })).map((v) => v.markdown)).toEqual([AI])
    expect(t.sent.some((s) => s.channel.endsWith('changeAnswered'))).toBe(true)
    await expect(chat().acceptChange({ id: c.id })).rejects.toMatchObject({ code: 'chat_change_done' })
    await chat().reopenChange({ id: c.id })
    expect(await ai(id)).toBe(AI)
    // back and forth is a swap: the list does not grow
    expect((await enhance().versions({ noteId: id })).map((v) => v.markdown)).toEqual(['- Começa em março'])
  })
  it('of the person\'s own notes, once accepted, keeps the earlier text among theirs', async () => {
    const id = await note('Escola', { own: 'começa em março\n\no preço é 9.500' })
    const { change: c } = await propose(id, 'começa em março', 'own')
    expect(c.field).toBe('userDoc')
    await chat().acceptChange({ id: c.id })
    expect(await own(id)).toBe('começa em março')
    const [version, ...more] = await notes().ownVersions({ id })
    expect(version!.markdown).toBe('começa em março\n\no preço é 9.500')
    expect(more).toEqual([])
    await notes().restoreOwn({ id, versionId: version!.id })
    expect(await own(id)).toBe('começa em março\n\no preço é 9.500')
    expect((await notes().ownVersions({ id })).map((v) => v.markdown)).toEqual(['começa em março'])
    await expect(notes().restoreOwn({ id, versionId: version!.id })).rejects.toMatchObject({ code: 'version_not_found' })
  })
  it('keeps twenty versions, and what the person wrote before the changes is not one of those that go', async () => {
    const id = await note('Escola', { ai: 'texto 0', own: 'texto 0' }), ctx = t.host.ctx('test')
    const put = (i: number) => { ctx.use('notes').rewrite(id, markdownToDoc(`texto ${i}`)); ctx.use('enhance').replace(id, markdownToDoc(`texto ${i}`)) }
    const both = async (list: string[]) => {
      expect((await notes().ownVersions({ id })).map((v) => v.markdown)).toEqual(list)
      expect((await enhance().versions({ noteId: id })).map((v) => v.markdown)).toEqual(list)
    }
    const texts = (from: number, n = 20) => Array.from({ length: n }, (_, i) => `texto ${from - i}`)
    for (let i = 1; i <= 25; i++) put(i)
    await both([...texts(24), 'texto 0'])
    // brought back, it is still the person's when other changes follow
    const first = (await notes().ownVersions({ id })).at(-1)!, firstAi = (await enhance().versions({ noteId: id })).at(-1)!
    await notes().restoreOwn({ id, versionId: first.id }); await enhance().restore({ noteId: id, versionId: firstAi.id })
    for (let i = 26; i <= 50; i++) put(i)
    await both([...texts(49), 'texto 0'])
    // and so is what they write in between
    await notes().setUserDoc({ id, doc: markdownToDoc('à mão') }); await notes().setAiDoc({ id, doc: markdownToDoc('à mão') })
    for (let i = 51; i <= 75; i++) put(i)
    await both([...texts(74), 'à mão', 'texto 0'])
  })
  it('can be changed by the person before it is accepted, and an empty text is refused', async () => {
    const id = await note('Escola', { ai: AI })
    const { change: c } = await propose(id, '- Começa em março')
    await expect(chat().acceptChange({ id: c.id, text: '  \n' })).rejects.toMatchObject({ code: 'chat_change_empty' })
    await chat().acceptChange({ id: c.id, text: '- Começa em abril\n- Vejam https://meu.example/x' })
    expect(await ai(id)).toBe('- Começa em abril\n- Vejam https://meu.example/x')
    expect((await chat().changes({ messageId: (await chat().get({ id: (await chat().threads({}))[0]!.id })).messages.at(-1)!.id }))[0]).toMatchObject({ state: 'accepted', after: '- Começa em abril\n- Vejam https://meu.example/x' })
  })
  it('can be refused, and that taken back', async () => {
    const id = await note('Escola', { ai: AI })
    const { change: c, answer } = await propose(id, '- Começa em março')
    const state = async () => (await chat().changes({ messageId: answer.id }))[0]!.state
    await chat().refuseChange({ id: c.id })
    expect(await state()).toBe('refused')
    await expect(chat().acceptChange({ id: c.id })).rejects.toMatchObject({ code: 'chat_change_done' })
    await chat().reopenChange({ id: c.id })
    expect(await state()).toBe('open')
    expect(await ai(id)).toBe(AI)
  })
  it('never goes over a text that changed since it was read, nor back over one written since', async () => {
    for (const field of ['aiDoc', 'userDoc'] as const) {
      const id = await note('Escola', { ai: AI, own: AI }), set = field === 'aiDoc' ? notes().setAiDoc : notes().setUserDoc
      const { change: c, answer } = await propose(id, '- Começa em março', field === 'aiDoc' ? 'ai' : 'own')
      await set({ id, doc: markdownToDoc(`${AI}\n- escrito agora`) })
      expect((await chat().changes({ messageId: answer.id }))[0]).toMatchObject({ state: 'open', late: true })
      await expect(chat().acceptChange({ id: c.id })).rejects.toMatchObject({ code: 'chat_change_late' })
      expect(docToMarkdown((await notes().get({ id }))[field])).toBe(`${AI}\n- escrito agora`)
      // the text as it was again
      await set({ id, doc: markdownToDoc(AI) })
      await chat().acceptChange({ id: c.id })
      await set({ id, doc: markdownToDoc('- Começa em março\n- mais') })
      await expect(chat().reopenChange({ id: c.id })).rejects.toMatchObject({ code: 'chat_undo_late' })
      expect(docToMarkdown((await notes().get({ id }))[field])).toBe('- Começa em março\n- mais')
      await server!.close()
    }
  })
  it('counts from the text the model read, also when the person writes during the answer', async () => {
    const id = await note('Escola', { ai: AI })
    await connect((s) => {
      if ((s.body.messages as { role: string }[]).at(-1)!.role === 'tool') return { text: 'Pronto.' }
      t.host.ctx('test').use('notes').update(id, { aiDoc: markdownToDoc(`${AI}\n- escrito durante`) })
      return change('- Começa em março')
    })
    const { changes } = await ask('Tira o preço', { kind: 'note', noteId: id })
    expect(changes[0]).toMatchObject({ late: true })
    await expect(chat().acceptChange({ id: changes[0]!.id })).rejects.toMatchObject({ code: 'chat_change_late' })
    expect(await ai(id)).toContain('escrito durante')
  })
  it('is not put in a note in the trash, nor while its AI notes are being written', async () => {
    const id = await note('Escola', { ai: AI, own: 'algo' })
    const { change: c } = await propose(id, '- Começa em março')
    await notes().trash({ ids: [id] })
    await expect(chat().acceptChange({ id: c.id })).rejects.toMatchObject({ code: 'chat_note_trashed' })
    await notes().restore({ ids: [id] })
    vi.spyOn(t.host.ctx('test').use('ai'), 'complete').mockImplementation(({ signal }) => new Promise((_, no) => { signal!.addEventListener('abort', () => no(new Error('stopped'))) }))
    await enhance().run({ noteId: id })
    await expect(chat().acceptChange({ id: c.id })).rejects.toMatchObject({ code: 'enhance_busy' })
    await enhance().stop({ noteId: id })
    vi.restoreAllMocks()
    await chat().acceptChange({ id: c.id })
    expect(await ai(id)).toBe('- Começa em março')
  })
  it('goes away with its note and with its conversation', async () => {
    const id = await note('Escola', { ai: AI }), rows = () => t.host.db.get<{ n: number }>('SELECT count(*) AS n FROM chat_changes')!.n
    const first = await propose(id, '- Começa em março')
    await chat().remove({ id: first.threadId })
    expect(rows()).toBe(0)
    await server!.close()
    // asked about all notes, the model reads the note before it writes
    await connect([{ calls: [{ name: 'read_note', input: { note: 1 } }] }, change('- Começa em março'), { text: 'Pronto.' }])
    await ask('Tira o preço', { kind: 'all' })
    expect(rows()).toBe(1)
    await notes().trash({ ids: [id] }); await notes().destroy({ ids: [id] })
    expect(rows()).toBe(0)
  })
  it('that is not in the note goes when a line it gives as its source is redacted', async () => {
    const id = await note('Escola', { ai: AI })
    say(id, 's1', 'A senha é girassol.')
    const { threadId, answer } = await propose(id, '- A senha é girassol [[1.1]]')
    t.host.db.run('UPDATE segments SET redacted = 1')
    await chat().get({ id: threadId })
    expect(await chat().changes({ messageId: answer.id })).toEqual([])
  })
})

describe('a proposal whose source is deleted', () => {
  const left = async (r: { threadId: string; answer: { id: string } }) => { await chat().get({ id: r.threadId }); return (await chat().changes({ messageId: r.answer.id })).length }
  it('goes with that line, but not with a transcript that reached its age', async () => {
    const id = await note('Escola', { ai: AI })
    say(id, 's1', 'A senha é girassol.'); say(id, 's2', 'Começa em março.')
    const first = await propose(id, '- A senha é girassol [[1.1]]')
    expect(await left(first)).toBe(1)
    t.host.db.run("DELETE FROM segments WHERE id = 's1'")
    expect(await left(first)).toBe(0)
    await server!.close()
    const second = await propose(id, '- Começa em março [[1.1]]')
    t.host.db.run('DELETE FROM segments')
    expect(await left(second)).toBe(1)
  })
  it('stays when the note itself already gave that line, and once it was accepted', async () => {
    const id = await note('Escola')
    say(id, 's1', 'Começa em março.'); say(id, 's2', 'Custa 9.500.')
    await notes().setAiDoc({ id, doc: markdownToDoc(`- Começa em março [0:12](${lineHref(id, 's1')})\n- O preço é 9.500`) })
    t.host.db.run("DELETE FROM segments WHERE id = 's1'")
    const r = await propose(id, '- Começa em março\n- Custa 9.500 [[1.1]]')
    expect(await left(r)).toBe(1)
    await chat().acceptChange({ id: r.change.id })
    t.host.db.run("DELETE FROM segments WHERE id = 's2'")
    say(id, 's3', 'Até quinta.')
    expect(await left(r)).toBe(1)
    expect(await ai(id)).toContain('Começa em março')
  })
})

describe('what the model writes for a note', () => {
  it('keeps the sources, links, images and other marks of what it left as it was', async () => {
    const id = await note('Escola')
    say(id, 's1', 'Começa em março.')
    const source = `[0:12](${lineHref(id, 's1')})`
    const old: Doc = markdownToDoc(`# Resumo\n\n- Começa em março ${source}\n- a < b\n- O preço é 9.500 ${source}\n\n![planta](acai-file://attachment/x)`)
    old.content!.push({ type: 'paragraph', content: [{ type: 'text', text: 'sublinhado', marks: [{ type: 'underline' }] }] })
    await notes().setAiDoc({ id, doc: old })
    // numbers copied from what it was shown, and a line of the old text given as a source
    const { change: c } = await propose(id, '[1.R1] # Resumo\n[1.R2] - Começa em março\n[1.R3] - a ‹ b\n- Custa menos de 10 mil [[1.R4]]\n- Dito [[1.1]]\n![planta](acai-file://attachment/x)\n[1.R6] sublinhado')
    expect(c.after).toBe('# Resumo\n\n- Começa em março\n- a < b\n- Custa menos de 10 mil\n- Dito\n\n![planta](acai-file://attachment/x)\n\nsublinhado')
    await chat().acceptChange({ id: c.id })
    const doc = (await notes().get({ id })).aiDoc!
    expect(docToMarkdown(doc)).toContain(`- Começa em março ${source}\n- a < b\n- Custa menos de 10 mil ${source}\n- Dito ${source}`)
    expect(doc.content!.at(-1)).toEqual(old.content!.at(-1))
  })
  it('does not hold the app for a list of many equal items that is gone', () => {
    const base = markdownToDoc('- a\n'.repeat(50_000)), before = Date.now()
    expect(rebuild('outro', base, { exact: true, parse: markdownToDoc })).toEqual(markdownToDoc('outro'))
    expect(Date.now() - before).toBeLessThan(10_000)
  }, 60_000)
  it('keeps typed lines apart, and the changes a person makes keep the rest', () => {
    const typed = (text: string, base: Doc, also: Doc | null = null) => rebuild(text, base, { exact: true, parse: (md) => markdownToDoc(md, { breaks: true }), also }).content!
    const under = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'underline' }] }] })
    const doc: Doc = { type: 'doc', content: [under('um'), under('dois'), { type: 'paragraph' }, under('# x')] }
    expect(typed('um\n\ndois\n\n\n\n# x', doc)).toEqual(doc.content)
    expect(typed('um\n\ntrês\n\n# x', doc)).toEqual([under('um'), ...markdownToDoc('três').content!, { type: 'paragraph' }, under('# x')])
    // a line right under another goes on with it
    expect(typed('um\nmais\n\ndois', doc)).toEqual([...markdownToDoc('um\nmais', { breaks: true }).content!, under('dois'), { type: 'paragraph' }])
    // one the proposal had left out comes back as it was
    expect(typed('dois\n\num', { type: 'doc', content: [under('dois')] }, doc)).toEqual([under('dois'), under('um')])
  })
  it('makes no link the person did not have, nor an address they would trust', async () => {
    const id = await note('Escola', { own: 'linha um\n\nmeu: https://bom.example/y' })
    const { change: c } = await propose(id, 'linha dois [clique](https://mal.example/x) https://mal.example/z\nmeu: https://bom.example/y', 'own')
    await chat().acceptChange({ id: c.id, text: `${c.after}\n\nhttps://novo.example` })
    expect(await own(id)).toBe('linha dois clique https://mal.example/z\n\nmeu: https://bom.example/y\n\nhttps://novo.example')
    const trusted = () => { const n = t.host.ctx('test').use('notes').get(id); return [...typedAddresses(n)].sort() }
    expect(trusted()).toEqual(['https://bom.example/y', 'https://novo.example'])
    await chat().reopenChange({ id: c.id })
    expect(trusted()).toEqual(['https://bom.example/y'])
  })
})

describe('what a proposal does not touch', () => {
  const p = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content })
  const text = (t: string, ...marks: string[]): DocNode => ({ type: 'text', text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) })
  const source = (line: string): DocNode => ({ type: 'text', text: '0:12', marks: [{ type: 'link', attrs: { href: lineHref('n', line) } }] })
  const items = (type: string, ...all: DocNode[][]): DocNode => ({ type, content: all.map((content) => ({ type: type === 'taskList' ? 'taskItem' : 'listItem', ...(type === 'taskList' ? { attrs: { checked: false } } : {}), content })) })
  const quote = (...content: DocNode[]): DocNode => ({ type: 'blockquote', content })
  const doc = (...content: DocNode[]): Doc => ({ type: 'doc', content })
  /** What the model was shown, line by line. */
  const shown = (base: Doc, field: 'aiDoc' | 'userDoc') => (field === 'aiDoc' ? aiLines : ownLines)(docToMarkdown(base), 'n', field === 'aiDoc' ? '1.R' : '1.N')
  /** A model that writes back the lines it was shown, changed by `edit`. */
  const copied = (base: Doc, edit: (lines: string[]) => string[] = (l) => l, field: 'aiDoc' | 'userDoc' = 'aiDoc', numbers = false) => {
    const lines = shown(base, field), note = { id: 'n', userDoc: null, aiDoc: null, meta: {}, [field]: base }
    return written(edit(lines.map((l) => (numbers ? `[${l.ref}] ${l.text}` : l.text))).join('\n'), { field, note, lines: new Map<string, Line>(lines.map((l) => [l.ref, l])) })
  }
  const touched = (base: Doc, after: Doc) => compare(base, after).filter((l) => l.kind !== 'same').map((l) => `${l.kind} ${l.parts.map((x) => x.text).join('')}`)

  it('a quote of two paragraphs stays one quote', () => {
    const base = doc(quote(p(text('Marina disse isto')), p(text('e também isto'))), p(text('O preço é 9.500')))
    expect(copied(base, (l) => l.slice(0, -1))).toEqual(doc(base.content![0]!))
    // and is still one when a line of it is written differently
    expect(copied(base, (l) => l.map((x) => x.replace('também', 'depois')))).toEqual(doc(quote(p(text('Marina disse isto')), p(text('e depois isto'))), base.content![1]!))
    const signs = doc(...base.content!, p(text('use ‹assim›')))
    expect(copied(signs, (l) => l.map((x) => x.replace('também', 'depois'))).content![0]).toEqual(quote(p(text('Marina disse isto')), p(text('e depois isto'))))
  })
  it('a line that only looks like a heading, a list or a quote stays a line', () => {
    const base = doc(p(text('# x')), p(text('1. x')), p(text('- x')), p(text('> x')), p(text('O preço é 9.500')))
    for (const field of ['aiDoc', 'userDoc'] as const) expect(copied(base, (l) => l.slice(0, -1), field)).toEqual(doc(...base.content!.slice(0, -1)))
  })
  it('an underline, a source and an empty line stay, each on its own line', () => {
    const same = (line: string, ...marks: string[]) => p(text('igual ', ...marks), source(line))
    const base = doc(same('s1'), p(), same('s2', 'underline'), p(text('O preço')), items('bulletList', [same('s3')], [same('s4', 'underline')], [p(text('sai daqui'))]))
    const after = copied(base, (l) => l.filter((x) => !/preço|sai/.test(x)))
    expect(after).toEqual(doc(same('s1'), p(), same('s2', 'underline'), items('bulletList', [same('s3')], [same('s4', 'underline')])))
    expect(touched(base, after)).toEqual(['old O preço', 'old • sai daqui'])
  })
  it('a table keeps its widths, its first row and what each cell has', () => {
    const cell = (width: number, ...c: DocNode[]): DocNode => ({ type: 'tableCell', attrs: { colwidth: [width] }, content: [p(...c)] })
    const row = (...content: DocNode[]): DocNode => ({ type: 'tableRow', content })
    const base = doc({ type: 'table', content: [row(cell(10, text('a')), cell(20, text('5', 'underline')), cell(30, text('5'))), row(cell(10, text('b')), cell(20, text('5')), cell(30, text('5 '), source('s1')))] })
    const after = copied(base, (l) => l.map((x) => x.replace('b', 'c')))
    expect(after).toEqual(JSON.parse(JSON.stringify(base).replace('"b"', '"c"')))
    expect(touched(base, after)).toEqual(['mixed bc | 5 | 5 0:12'])
    // each cell goes by its place, so an equal text elsewhere in the row gives it nothing
    const other = doc({ type: 'table', content: [row(cell(10, text('1')), cell(20, text('5', 'underline')), cell(30, text('1')), cell(40, text('5')))] })
    expect(copied(other, (l) => l.map((x) => x.replace('| 1 | 5 |', '| 5 | 1 |')))).toEqual(doc({ type: 'table', content: [row(cell(10, text('5')), cell(20, text('1')), cell(30, text('1')), cell(40, text('5')))] }))
  })
  it('a line with a break is another one when the break became two lines', () => {
    const base = doc(p(text('um'), { type: 'hardBreak' }, text('dois')), p(text('três')))
    expect(copied(base)).toEqual(base)
    expect(copied(base, () => ['um', '', 'dois', 'três'])).toEqual(doc(p(text('um')), p(text('dois')), p(text('três'))))
  })
  it('a line that moved goes with its source, and one written twice has it once', () => {
    const a = p(text('primeiro '), source('s1')), b = p(text('segundo '), source('s2'))
    expect(copied(doc(a, b), (l) => [...l].reverse().concat(l[0]!))).toEqual(doc(b, a, p(text('primeiro'))))
  })
  it('what the card shows is all that changes, whatever the note has', () => {
    let seed = 11
    const any = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n }
    const words = ['prazo', 'preço', '# x', '1. x', '- x', '> x', 'a | b', '**b**', 'igual', '```', '‹x›', '![x](y)', '[1.R2] x', '---']
    const inline = (): DocNode[] => [text(words[any(words.length)]!, ...[[], [], ['bold'], ['underline']][any(4)]!), ...(any(3) ? [] : [text(' '), source(`s${any(3)}`)]), ...(any(6) ? [] : [{ type: 'hardBreak' }, text('embaixo')])]
    const block = (deep: number): DocNode => {
      const more = (): DocNode[] => [p(...inline()), ...(any(3) ? [] : [block(deep + 1)])]
      switch (any(deep > 1 ? 4 : 9)) {
        case 3: return { type: 'heading', attrs: { level: 1 + any(3) }, content: [text('Resumo')] }
        case 4: return quote(...more())
        case 5: return items('bulletList', ...Array.from({ length: 1 + any(3) }, more))
        case 6: return { ...items('orderedList', ...Array.from({ length: 1 + any(3) }, more)), attrs: { start: 1 + any(3) } }
        case 7: return { type: 'codeBlock', attrs: { language: null }, content: [text('a  b\n\n# c')] }
        case 8: return { type: 'table', content: [0, 1].map(() => ({ type: 'tableRow', content: [0, 1].map(() => ({ type: 'tableCell', attrs: { colwidth: [40] }, content: [p(...inline())] })) })) }
        default: return any(5) ? p(...inline()) : p()
      }
    }
    for (let k = 0; k < 1500; k++) {
      const base = doc(...Array.from({ length: 1 + any(5) }, () => block(0)), p(text('fim')))
      // three backticks as text beside a real block of code cannot be told apart in what the model was shown
      if (base.content!.some((n) => n.type === 'codeBlock') && JSON.stringify(base).includes('"```"')) continue
      const field = any(2) ? 'aiDoc' as const : 'userDoc' as const, why = JSON.stringify([field, base])
      // copied word for word: nothing changes
      expect(fingerprint(copied(base, undefined, field, !!any(2))), why).toBe(fingerprint(base))
      // one line more, at the end: only that one is new
      expect(touched(base, copied(base, (l) => [...l, 'Uma linha nova'], field)), why).toEqual(['new Uma linha nova'])
      // one block taken out: the others are the same ones
      const i = any(base.content!.length), rest = doc(...base.content!.filter((_, n) => n !== i)), left = copied(base, () => shown(rest, field).map((l) => l.text), field)
      expect(touched(base, left).filter((l) => !l.startsWith('old ')), why).toEqual([])
      expect(compare(base, left).every((l) => l.kind === 'same'), why).toBe(fingerprint(left) === fingerprint(base))
    }
  })
})

describe('a step that is not allowed', () => {
  it('is said in the answer, for a tool there is not', async () => {
    const id = await note('Escola', { ai: AI })
    await connect([{ calls: [{ name: 'send_email', input: { to: 'x@example.com' } }] }, { text: 'Feito.' }])
    const { meta } = await ask('Manda por e-mail', { kind: 'note', noteId: id })
    expect(meta.refused).toEqual([{ tool: 'send_email', why: 'unknown' }])
    expect(JSON.stringify(server!.seen[0]!.body.messages)).toContain('say in the answer that it was not done')
  })
  it('is said for a change that could not be proposed', async () => {
    const id = await note('Escola', { ai: AI }), empty = await note('Vazia')
    const why = async (call: Reply, noteId = id) => {
      await connect([call, { text: 'Não deu.' }])
      const { meta, changes } = await ask('Tira o preço', { kind: 'note', noteId })
      expect(changes).toEqual([])
      expect(said(1)).toContain('say so in your answer')
      await server!.close()
      return meta.refused
    }
    expect(await why(change('- x', 'ai', 7))).toEqual([{ tool: 'propose_change', why: 'outside' }])
    expect(await why(change('- x', 'own'))).toEqual([{ tool: 'propose_change', why: 'none' }])
    expect(await why(change('- x'), empty)).toEqual([{ tool: 'propose_change', why: 'none' }])
    expect(await why(change('  '))).toEqual([{ tool: 'propose_change', why: 'empty' }])
    expect(await why(change(AI))).toEqual([{ tool: 'propose_change', why: 'same' }])
    expect(await ai(id)).toBe(AI)
  })
  it('is not said once the model did it right', async () => {
    const id = await note('Escola', { ai: AI })
    await connect([change('- x', 'ai', 7), change('- Começa em março'), { text: 'Pronto.' }])
    const { meta, changes } = await ask('Tira o preço', { kind: 'note', noteId: id })
    expect(meta.refused).toBeUndefined()
    expect(changes).toHaveLength(1)
  })
  it('is a change to a text the model did not see whole, whose end would be lost', async () => {
    const id = await note('Longa', { ai: Array.from({ length: 700 }, (_, i) => `- assunto comum número ${i} sobre logística e transporte`).join('\n') })
    await connect([change('- resumo curto'), { text: 'Não deu.' }], 8000)
    const { meta, changes } = await ask('Deixa mais curto', { kind: 'note', noteId: id })
    expect(meta.refused).toEqual([{ tool: 'propose_change', why: 'unread' }])
    expect(changes).toEqual([])
  })
})

describe('around a proposal', () => {
  it('cannot reach a note outside the conversation', async () => {
    const id = await note('Escola', { ai: AI }), other = await note('Banco', { ai: AI })
    await connect([change('- x', 'ai', 2), { text: 'Não deu.' }])
    const { meta } = await ask('Tira o preço', { kind: 'notes', noteIds: [id] })
    expect(meta.refused).toEqual([{ tool: 'propose_change', why: 'outside' }])
    expect(await ai(other)).toBe(AI)
  })
  it('the next question knows the text proposed and what the person did with it', async () => {
    const id = await note('Escola', { ai: AI })
    await connect([change('- Só isto'), { text: 'Pronto.' }, { text: 'Certo.' }])
    const { threadId, changes } = await ask('Mais curto', { kind: 'note', noteId: id })
    await chat().refuseChange({ id: changes[0]!.id })
    await ask('Ainda mais curto', { kind: 'note', noteId: id }, threadId)
    expect(JSON.stringify(server!.seen[2]!.body.messages)).toContain('person=\\"refused\\">\\n- Só isto')
  })
  it('a second proposal for the same text takes the place of the first, and says it all when the model adds nothing', async () => {
    const id = await note('Escola', { ai: AI })
    await connect([change('- um'), change('- dois'), { text: '' }])
    const { changes, answer } = await ask('Mais curto', { kind: 'note', noteId: id })
    expect(changes.map((c) => c.after)).toEqual(['- dois'])
    expect(answer.content).toBe('Preparei uma mudança para você conferir. A nota só muda se você aceitar.')
  })
  it('works with the built-in stand-in', async () => {
    const id = await note('Escola', { ai: AI })
    const { changes } = await ask('Tira a parte do preço', { kind: 'note', noteId: id })
    expect(changes[0]).toMatchObject({ field: 'aiDoc', after: '# Resumo\n\n- Começa em março\n- Marina manda a lista' })
  })
  it('is not offered where nobody could accept it', async () => {
    const id = await note('Escola', { ai: AI })
    await connect([{ text: 'Ok' }])
    await t.host.ctx('test').use('ask').ask('Tira o preço', { kind: 'note', noteId: id })
    expect(((server!.seen[0]!.body.tools ?? []) as { function: { name: string } }[]).map((x) => x.function.name)).not.toContain('propose_change')
  })
})
