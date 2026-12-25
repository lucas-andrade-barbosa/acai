import { getSchema } from '@tiptap/core'
import { history, undo } from '@tiptap/pm/history'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { documentsContract } from '@shared/contracts/documents'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { currentMentions, mentionName, personAt, personHref } from '@shared/mentions'
import type { Doc, DocNode, Id } from '@shared/types'
import { fingerprint } from '@main/fingerprint'
import { ownLines } from '@main/material'
import { compose } from '@main/modules/documents/compose'
import documentsModule from '@main/modules/documents'
import enhanceModule from '@main/modules/enhance'
import aiModule from '@main/modules/ai'
import notesModule from '@main/modules/notes'
import peopleModule from '@main/modules/people'
import { fromElsewhere } from '../src/renderer/src/modules/notes/editor/elsewhere'
import { noteExtensions } from '../src/renderer/src/modules/notes/editor/extensions'
import { stepsTo } from '../src/renderer/src/modules/notes/editor/merge'
import { keepNames, mentionsIn } from '../src/renderer/src/modules/notes/editor/mention'
import { testHost } from './helpers'

const say = (text: string, ...marks: string[]): DocNode => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) })
const at = (text: string, id: Id, ...marks: string[]): DocNode => ({ type: 'text', text, marks: [...marks.map((type) => ({ type })), { type: 'link', attrs: { href: personHref(id) } }] })
const doc = (...content: DocNode[]): Doc => ({ type: 'doc', content: [{ type: 'paragraph', content }] })

describe('a document that mentions people', () => {
  const people: Record<string, { id: string; name: string }> = { a: { id: 'a', name: 'Ana Lima' }, old: { id: 'a', name: 'Ana Lima' }, mail: { id: 'mail', name: 'bia.rocha@exemplo.test' } }
  const now = (d: Doc) => currentMentions(d, (id) => people[id] ?? null)
  it('is the same object when every name is current', () => {
    const d = doc(say('Falar com '), at('Ana ', 'a'), at('Lima', 'a', 'bold'), say('.'))
    expect(now(d)).toBe(d)
  })
  it('takes the current name, follows a merge, and keeps only the words of someone who is gone', () => {
    expect(now(doc(say('Com '), at('Aninha', 'a', 'bold'), at(' L.', 'a'), say('.')))).toEqual(doc(say('Com '), at('Ana Lima', 'a', 'bold'), say('.')))
    expect(now(doc(at('Ana Lima', 'old')))).toEqual(doc(at('Ana Lima', 'a')))
    expect(now(doc(say('Com '), at('Caio', 'gone'), say(' hoje')))).toEqual(doc(say('Com Caio hoje')))
  })
  it('takes only an email address apart, not every name with an @', () => {
    const name = (n: string) => mentionName({ name: n })
    expect(['bia.rocha@exemplo.test', 'Bia <bia.rocha@exemplo.test>', '@joao', 'Loja @centro', ' Ana  Lima '].map(name)).toEqual(['bia.rocha', 'Bia <bia.rocha>', '@joao', 'Loja @centro', 'Ana Lima'])
    expect(currentMentions(doc(at('@joao', 'j')), () => ({ id: 'j', name: '@joao2' }))).toEqual(doc(at('@joao2', 'j')))
  })
  it('reaches lists and tables, and leaves other links alone', () => {
    const inside = (d: DocNode): Doc => ({ type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [d] }] }] })
    expect(now(inside(doc(at('A.', 'a')).content![0]!))).toEqual(inside(doc(at('Ana Lima', 'a')).content![0]!))
    const other = markdownToDoc('[Ana](https://exemplo.test/person/a) e [Ana](acai:/note/a)')
    expect(now(other)).toBe(other)
  })
  it('never writes an email address', () => {
    expect(mentionName({ name: 'bia.rocha@exemplo.test' })).toBe('bia.rocha')
    // a very long name does not hold the app
    const from = performance.now()
    expect(mentionName({ name: 'a'.repeat(80_000) })).toHaveLength(80_000)
    expect(performance.now() - from).toBeLessThan(2000)
    expect(now(doc(at('Bia', 'mail')))).toEqual(doc(at('bia.rocha', 'mail')))
  })
  it('knows only the exact address of a person', () => {
    expect(personAt(personHref('a-1'))).toBe('a-1')
    for (const href of ['acai:/person/a?x=1', 'acai:/person/', 'acai:/note/a', 'https://exemplo.test/acai:/person/a', null]) expect(personAt(href)).toBeNull()
  })
  it('says the same after a rename, but not when somebody else is mentioned', () => {
    expect(fingerprint(doc(at('Ana', 'a')))).toBe(fingerprint(doc(at('Ana Lima', 'a'))))
    expect(fingerprint(doc(at('Ana', 'a')))).not.toBe(fingerprint(doc(at('Ana', 'b'))))
    expect(fingerprint(doc(at('Ana', 'a')))).not.toBe(fingerprint(doc(say('Ana'))))
  })
  it('leaves the app as the plain name', () => {
    const d = doc(say('Falar com '), at('Ana Lima', 'a'), say(' amanhã'))
    const written = compose({ title: 'Obra', startedAt: 0, createdAt: 0, userDoc: d, aiDoc: null, people: [] }, [], { userNotes: true, aiNotes: false, people: false, transcript: false }, 'pt-BR', () => '')
    expect(JSON.stringify(written)).toContain('Falar com ')
    expect(JSON.stringify(written)).not.toMatch(/acai:/)
    expect(docToMarkdown(written)).toContain('Falar com Ana Lima amanhã')
    const material = ownLines(docToMarkdown(doc(at('<b>[[1]]', 'a'))), 'n')
    expect(material[0]!.text).not.toMatch(/acai:|<|\[\[/)
    expect(ownLines(docToMarkdown(d), 'n')[0]!.text).toBe('Falar com Ana Lima amanhã')
  })
  it('comes back whole from Markdown', () => {
    for (const name of ['Ana Lima', '[Externo] Ana Lima', 'Ana [obra] Lima']) {
      const d = doc(say('Com '), at(name, 'a'), say('.'))
      expect(markdownToDoc(docToMarkdown(d)), name).toEqual(d)
      expect(markdownToDoc(docToMarkdown(d, { escape: true })), name).toEqual(d)
    }
    // a link inside the words of another is read on its own, and brackets that never close cost no time
    expect(docToMarkdown(markdownToDoc('[a [b](https://b.test)](https://c.test)')).trim()).toBe('[a [b](https://b.test)](https://c.test)')
    expect(markdownToDoc('[a [b](https://b.test)](https://c.test)').content![0]!.content!.map((n) => [n.text, !!n.marks])).toEqual([['[a ', false], ['b', true], ['](https://c.test)', false]])
    const start = performance.now()
    markdownToDoc('[a '.repeat(20_000)); markdownToDoc('[a [b] '.repeat(10_000))
    expect(performance.now() - start).toBeLessThan(1500)
  })
})

describe('people who change', () => {
  let t: ReturnType<typeof testHost>
  beforeEach(() => { t = testHost([notesModule, peopleModule, documentsModule, aiModule, enhanceModule]) })
  afterEach(() => t.dispose())
  const notes = () => t.client(notesContract), people = () => t.client(peopleContract), documents = () => t.client(documentsContract)
  const mention = async (p: { id: Id; name: string }) => {
    const { id } = await notes().create({ title: 'Obra' })
    await notes().setUserDoc({ id, doc: doc(say('Falar com '), at(p.name, p.id), say(' amanhã')), origin: 'janela' })
    return id
  }
  const text = async (id: Id) => docToMarkdown((await notes().get({ id })).userDoc).trim()
  const found = (q: string) => t.host.db.all('SELECT rowid FROM notes_fts WHERE notes_fts MATCH :q', { q }).length

  it('a new name reaches the note, the search and the earlier versions, and the note is not taken for edited', async () => {
    const ana = await people().create({ name: 'Ana' }), id = await mention(ana)
    await notes().setAiDoc({ id, doc: doc(at('Ana', ana.id)) })
    const before = await notes().get({ id }), said: string[] = []
    t.host.ctx('test').bus.on('note.updated', (e) => { said.push(e.id) })
    t.sent.length = 0
    await people().save({ id: ana.id, name: 'Joana Prado' })
    expect(await text(id)).toBe(`Falar com [Joana Prado](${personHref(ana.id)}) amanhã`)
    expect(docToMarkdown((await notes().get({ id })).aiDoc)).toContain('Joana Prado')
    expect([found('joana'), found('ana')]).toEqual([1, 0])
    const after = await notes().get({ id })
    expect(after.updatedAt).toBe(before.updatedAt)
    expect(said).toEqual([])
    // open windows read it again
    expect(after.revs!.userDoc).toBe(before.revs!.userDoc + 1)
    expect(t.sent.filter((s) => s.channel.endsWith('docChanged')).map((s) => s.payload)).toContainEqual(expect.objectContaining({ id, field: 'userDoc', origin: null }))
    const [version] = await documents().versions({ id })
    expect(version).toMatchObject({ current: true, start: 'Falar com Joana Prado amanhã' })
  })
  it('other changes to a person leave notes alone', async () => {
    const ana = await people().create({ name: 'Ana' }), id = await mention(ana), before = await notes().get({ id })
    await people().save({ id: ana.id, name: 'Ana', jobTitle: 'Diretora' })
    expect((await notes().get({ id })).revs).toEqual(before.revs)
  })
  it('a merge leads to the one who stays, also in what is written later and after another merge', async () => {
    const [a, b, c] = [await people().create({ name: 'Ana L.' }), await people().create({ name: 'Ana Lima' }), await people().create({ name: 'Ana Lima Prado' })], id = await mention(a)
    await people().merge({ keep: b.id, remove: [a.id] })
    expect(await text(id)).toBe(`Falar com [Ana Lima](${personHref(b.id)}) amanhã`)
    await people().merge({ keep: c.id, remove: [b.id] })
    expect(await text(id)).toBe(`Falar com [Ana Lima Prado](${personHref(c.id)}) amanhã`)
    // a window that still had the first one, as after an undo
    await notes().setUserDoc({ id, doc: doc(at('Ana L.', a.id)), origin: 'janela' })
    expect(await text(id)).toBe(`[Ana Lima Prado](${personHref(c.id)})`)
  })
  it('the text the AI wrote follows too, and an old name written to it is corrected', async () => {
    const ana = await people().create({ name: 'Ana' }), { id } = await notes().create({ title: 'Obra' })
    const written = async () => docToMarkdown((await notes().get({ id })).aiDoc!)
    await notes().setAiDoc({ id, doc: doc(say('Ligar para '), at('Ana', ana.id)) })
    await people().save({ id: ana.id, name: 'Joana' })
    expect(await written()).toBe(`Ligar para [Joana](${personHref(ana.id)})`)
    await notes().setAiDoc({ id, doc: doc(say('Escrever para '), at('Ana', ana.id)), origin: 'janela' })
    expect(await written()).toBe(`Escrever para [Joana](${personHref(ana.id)})`)
  })
  it('someone deleted stays in the note by name', async () => {
    const ana = await people().create({ name: 'Ana Lima' }), id = await mention(ana)
    await people().delete({ id: ana.id })
    expect((await notes().get({ id })).userDoc).toEqual(doc(say('Falar com Ana Lima amanhã')))
    expect((await documents().versions({ id }))[0]).toMatchObject({ current: true })
  })
  it('an earlier version comes back with the people as they are now', async () => {
    const ana = await people().create({ name: 'Ana' }), id = await mention(ana)
    t.host.db.run('UPDATE own_note_versions SET started_at = 0')
    await notes().setUserDoc({ id, doc: doc(say('Outra coisa')) })
    await people().save({ id: ana.id, name: 'Joana' })
    const old = (await documents().versions({ id })).find((v) => !v.current)!
    expect(old.start).toBe('Falar com Joana amanhã')
    await documents().restoreVersion({ id, versionId: old.id })
    expect(await text(id)).toContain('Joana')
  })
  it('a window that saves an old name is told to read the text again', async () => {
    const ana = await people().create({ name: 'Ana' }), id = await mention(ana)
    await people().save({ id: ana.id, name: 'Joana' })
    const { revs } = await notes().get({ id })
    t.sent.length = 0
    const seen = await notes().setUserDoc({ id, doc: doc(at('Ana', ana.id), say(' sim')), origin: 'janela', seen: revs!.userDoc })
    expect(seen).toBe(revs!.userDoc + 1)
    expect((await notes().get({ id })).revs!.userDoc).toBe(seen + 1)
    expect(t.sent.filter((s) => s.channel.endsWith('docChanged')).map((s) => s.payload)).toContainEqual(expect.objectContaining({ id, origin: null }))
    // and the usual save is not
    expect(await notes().setUserDoc({ id, doc: doc(at('Joana', ana.id)), origin: 'janela', seen: seen + 1 })).toBe(seen + 2)
    expect((await notes().get({ id })).revs!.userDoc).toBe(seen + 2)
  })
  it('someone known by an email gets a name from a meeting, and the note too', async () => {
    const { id } = await notes().create({ title: 'Obra' })
    const [bia] = await notes().setPeople({ id, people: [{ name: '', email: 'bia.rocha@exemplo.test' }] })
    await notes().setUserDoc({ id, doc: doc(at('x', bia!.id)) })
    expect(await text(id)).toBe(`[bia.rocha](${personHref(bia!.id)})`)
    await notes().setPeople({ id, people: [{ name: 'Bia Rocha', email: 'bia.rocha@exemplo.test' }] })
    expect(await text(id)).toBe(`[Bia Rocha](${personHref(bia!.id)})`)
  })
})

describe('writing around a mention', () => {
  const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))
  const open = (...content: DocNode[]) => {
    let s = EditorState.create({ schema, doc: schema.nodeFromJSON(doc(...content)), plugins: [history(), keepNames()] })
    return {
      get s() { return s },
      do(f: (tr: EditorState['tr']) => EditorState['tr']) { s = s.apply(f(s.tr)); return docToMarkdown(s.doc.toJSON() as Doc).trim() },
      undo() { undo(s, (tr) => { s = s.apply(tr) }); return docToMarkdown(s.doc.toJSON() as Doc).trim() },
    }
  }
  const ana = '[Ana Lima](acai:/person/a)'
  it('a changed name is only text, and undo brings the mention back', () => {
    const e = open(say('Com '), at('Ana Lima', 'a'), say('.'))
    expect(e.do((tr) => tr.delete(8, 13))).toBe('Com Ana.')
    expect(e.undo()).toBe(`Com ${ana}.`)
    // one letter in the middle, and a line break
    expect(e.do((tr) => tr.insertText('x', 7))).toBe('Com Anxa Lima.')
    e.undo()
    expect(e.do((tr) => tr.split(8))).not.toContain('acai:')
  })
  it('what is written against it is not part of it', () => {
    const e = open(at('Ana Lima', 'a'))
    expect(e.do((tr) => tr.setSelection(TextSelection.create(tr.doc, 9)).insertText('s'))).toBe(`${ana}s`)
    expect(e.do((tr) => tr.insert(1, schema.text('D. ', e.s.doc.firstChild!.firstChild!.marks)))).toBe(`D. ${ana}s`)
  })
  it('stays through changes elsewhere, bold, and a move', () => {
    const e = open(say('Com '), at('Ana Lima', 'a'), say(' hoje'))
    expect(e.do((tr) => tr.insertText('Falar ', 1))).toBe(`Falar Com ${ana} hoje`)
    expect(e.do((tr) => tr.addMark(11, 14, schema.marks.bold!.create()))).toContain('**')
    expect(mentionsIn(e.s.doc)).toMatchObject([{ id: 'a', text: 'Ana Lima' }])
    const [m] = mentionsIn(e.s.doc)
    e.do((tr) => { const cut = tr.doc.slice(m!.from, m!.to); tr.delete(m!.from, m!.to); return tr.replace(1, 1, cut) })
    expect(mentionsIn(e.s.doc)).toMatchObject([{ id: 'a', text: 'Ana Lima', from: 1 }])
  })
  it('takes a new name that arrives', () => {
    const e = open(say('Com '), at('Ana Lima', 'a'), say('.'))
    const next = schema.nodeFromJSON(doc(say('Com '), at('Ana Souza', 'a'), say('.')))
    expect(e.do((tr) => fromElsewhere(tr, stepsTo(e.s.doc, next)))).toBe('Com [Ana Souza](acai:/person/a).')
  })
})
