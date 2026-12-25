import { getSchema } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import type { Doc, DocNode } from '@shared/types'
import { follow, insertBlocks, replaceWithDoc } from '../src/renderer/src/modules/notes/editor/changes'
import { noteExtensions } from '../src/renderer/src/modules/notes/editor/extensions'
import { END, findIn, findPlugin, findState, lookFor, replaceIn } from '../src/renderer/src/modules/notes/editor/find'
import { readable } from '../src/renderer/src/modules/notes/editor/readable'
import { hideAddresses } from '../src/renderer/src/modules/notes/editor/note-link'

const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))
const p = (text = ''): DocNode => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) })
const image = (n: number) => ({ type: 'image', attrs: { src: `acai-file://attachment/${n}`, alt: null } })
const state = (...content: DocNode[]) => EditorState.create({ schema, doc: schema.nodeFromJSON({ type: 'doc', content }) })
const shape = (s: EditorState) => s.doc.content.content.map((n) => (n.type.name === 'image' ? `img${String(n.attrs.src).slice(-1)}` : `${n.type.name}:${n.textContent}`))
const images = (...n: number[]) => n.map((i) => schema.nodeFromJSON(image(i)))

describe('inserting images', () => {
  it('keeps them all, and what is typed next goes after them', () => {
    let s = state(p())
    s = s.apply(insertBlocks(s.tr, { from: 1, to: 1 }, images(1, 2, 3)))
    expect(s.selection).toBeInstanceOf(TextSelection)
    s = s.apply(s.tr.insertText('depois'))
    expect(shape(s)).toEqual(['img1', 'img2', 'img3', 'paragraph:depois'])
  })
  it('goes in the middle of a line, and after an image already there', () => {
    let s = state(p('antesdepois'), image(1))
    s = s.apply(insertBlocks(s.tr, { from: 6, to: 6 }, images(2)))
    s = s.apply(s.tr.insertText('X'))
    expect(shape(s)).toEqual(['paragraph:antes', 'img2', 'paragraph:Xdepois', 'img1'])
    const end = s.doc.content.size
    s = s.apply(insertBlocks(s.tr, { from: end, to: end }, images(3)))
    s = s.apply(s.tr.insertText('fim'))
    expect(shape(s)).toEqual(['paragraph:antes', 'img2', 'paragraph:Xdepois', 'img1', 'img3', 'paragraph:fim'])
  })
  it('works inside a list', () => {
    let s = state({ type: 'bulletList', content: [{ type: 'listItem', content: [p('item')] }] })
    s = s.apply(insertBlocks(s.tr, { from: 7, to: 7 }, images(1)))
    s = s.apply(s.tr.insertText('texto'))
    s.doc.check()
    expect(s.doc.textContent).toBe('itemtexto')
  })
})
describe('replacing a selection', () => {
  it('keeps one line as one line', () => {
    let s = state(p('um dois três'))
    s = s.apply(replaceWithDoc(s.tr, { from: 4, to: 8 }, markdownToDoc('**2**')))
    expect(shape(s)).toEqual(['paragraph:um 2 três'])
  })
  it('replaces whole blocks without leaving empty ones', () => {
    let s = state(p('primeiro'), p('segundo'), p('terceiro'))
    s = s.apply(replaceWithDoc(s.tr, { from: 1, to: 19 }, markdownToDoc('- a\n- b')))
    expect(shape(s)).toEqual(['bulletList:ab', 'paragraph:terceiro'])
  })
  it('joins the ends when one paragraph replaces parts of two', () => {
    let s = state(p('um dois'), p('três quatro'))
    s = s.apply(replaceWithDoc(s.tr, { from: 4, to: 15 }, markdownToDoc('X ')))
    expect(shape(s)).toHaveLength(1)
    expect(s.doc.textContent.startsWith('um X')).toBe(true)
  })
})
describe('following a place while the person writes', () => {
  it('puts the answer where the selection went', () => {
    let s = state(p('um dois três'))
    const on = new Set<(e: { transaction: typeof s.tr }) => void>()
    const editor = { on: (_: string, f: never) => on.add(f), off: (_: string, f: never) => on.delete(f) } as unknown as Parameters<typeof follow>[0]
    const send = (tr: typeof s.tr) => { s = s.apply(tr); for (const f of on) f({ transaction: tr }) }
    const place = follow(editor, { from: 4, to: 8 })
    send(s.tr.insertText('zero ', 1))
    send(s.tr.insertText(' quatro', s.doc.content.size - 1))
    send(s.tr.insertText('X', 9)) // right before the selection: not part of it
    s = s.apply(replaceWithDoc(s.tr, place.now(), markdownToDoc('**2**')))
    expect(shape(s)).toEqual(['paragraph:zero um X2 três quatro'])
    place.stop()
    expect(on.size).toBe(0)
  })
})
describe('opening a stored document', () => {
  it('opens what it knows as it is', () => {
    const doc: Doc = { type: 'doc', content: [p('a'), { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'b' }] }] }
    expect(readable(schema, doc)).toEqual({ doc, locked: false })
    expect(readable(schema, null).locked).toBe(false)
  })
  it('repairs empty pieces of text and stays editable', () => {
    const r = readable(schema, { type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: '' }] }, p('a')] })
    expect(r.locked).toBe(false)
    schema.nodeFromJSON(r.doc).check()
  })
  it('shows the text of a document with unknown parts, without letting it be edited', () => {
    const r = readable(schema, { type: 'doc', content: [p('antes'), { type: 'painel', content: [{ type: 'text', text: 'dentro' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'brilho', marks: [{ type: 'brilho' }] }] }] })
    expect(r.locked).toBe(true)
    expect(schema.nodeFromJSON(r.doc).textContent).toBe('antesdentrobrilho')
  })
  it('keeps code that is also bold, struck or a link, whatever the order of the marks', () => {
    for (const md of ['**`npm i`**', '~~`a`~~ and *`b`*', '[`docs`](https://a.test)', '**[a](https://a.test)** [**b**](https://b.test)', '***`x`***']) {
      const r = readable(schema, markdownToDoc(md))
      expect([md, r.locked]).toEqual([md, false])
      const again = readable(schema, markdownToDoc(docToMarkdown(schema.nodeFromJSON(r.doc).toJSON() as Doc)))
      expect(schema.nodeFromJSON(again.doc).eq(schema.nodeFromJSON(r.doc))).toBe(true)
    }
    const r = readable(schema, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'code' }, { type: 'bold' }, { type: 'bold' }] }] }] })
    expect(r.locked).toBe(false)
    expect(r.doc.content![0]!.content![0]!.marks!.map((m) => m.type).sort()).toEqual(['bold', 'code'])
  })
  it('does not let a document be edited when an attribute it does not know would be lost', () => {
    const with_ = (attrs: Record<string, unknown>, link: Record<string, unknown> = {}): Doc => ({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2, ...attrs }, content: [{ type: 'text', text: 'a', marks: [{ type: 'link', attrs: { href: 'https://a.test', ...link } }] }] }] })
    expect(readable(schema, with_({})).locked).toBe(false)
    expect(readable(schema, with_({ color: null })).locked).toBe(false)
    for (const doc of [with_({ color: 'red' }), with_({}, { color: 'red' })]) {
      const r = readable(schema, doc)
      expect(r.locked).toBe(true)
      expect(schema.nodeFromJSON(r.doc).textContent).toBe('a')
    }
  })
  it('never gets empty text from Markdown', () => {
    for (const md of ['```\n\n```', '```js\n```', '**', '- ', '> ', '| a |\n|---|\n|  |']) schema.nodeFromJSON(markdownToDoc(md)).check()
  })
})

describe('finding and replacing', () => {
  const after = (md: string, find: string, by: string, exact = false) => {
    const s = EditorState.create({ schema, doc: schema.nodeFromJSON(markdownToDoc(md)) })
    const tr = replaceIn(s.tr, findIn(s.doc, find, exact), by)
    tr.doc.check()
    return docToMarkdown(tr.doc.toJSON() as Doc).trim()
  }
  it('ignores capitals and accents, or not', () => {
    expect(after('Reunião, reuniao e REUNIÃO', 'reuniao', 'conversa')).toBe('conversa, conversa e conversa')
    expect(after('Reunião, reuniao e REUNIÃO', 'reuniao', 'conversa', true)).toBe('Reunião, conversa e REUNIÃO')
  })
  it('keeps bold, links and code, also when the whole of it is replaced', () => {
    expect(after('**Ana** e [Ana](https://a.test) e `Ana`', 'ana', 'Bia')).toBe('**Bia** e [Bia](https://a.test) e `Bia`')
    // a match with two looks takes the first one
    expect(after('**An**a', 'ana', 'Bia')).toBe('**Bia**')
  })
  it('takes the new text as it is, longer, with the words in it, or empty', () => {
    expect(after('a b a', 'a', 'aaa $& \\1')).toBe(after('x b x', 'x', 'aaa $& \\1'))
    expect(after('um dois um', 'um ', '')).toBe('dois um')
    expect(after('- item\n- outro', 'item', '')).toContain('outro')
  })
  it('takes a letter with its accent, whichever way the accent is stored', () => {
    for (const cafe of ['café', 'cafe\u0301']) {
      expect(after(`um ${cafe} e ${cafe}s`, 'café', 'chá'), cafe).toBe('um chá e chás')
      expect(after(`um ${cafe}s`, 'cafes', 'chás'), cafe).toBe('um chás')
      expect(after(`um ${cafe}, cafe`, 'cafe\u0301', 'chá', true), cafe).toBe('um chá, cafe')
      expect(after(`um ${cafe}, cafe`, 'cafe', 'chá', true), cafe).toBe(`um ${cafe}, chá`)
    }
  })
  describe('the current match', () => {
    const open = (...words: string[]) => { let s = EditorState.create({ schema, doc: schema.nodeFromJSON({ type: 'doc', content: words.map((w) => p(w)) }), plugins: [findPlugin()] }); return { get s() { return s }, do(tr: (t: typeof s.tr) => typeof s.tr) { s = s.apply(tr(s.tr)); const f = findState(s), m = f.matches[f.current]; return m ? [s.doc.resolve(m.from).index(0), m.from - s.doc.resolve(m.from).start()] : f.current } } }
    const second = (tr: EditorState['tr']) => lookFor(tr, 'ana', 1)
    it('stays the same words when others arrive before it', () => {
      const e = open('Ana um', 'Ana dois')
      expect(e.do(second)).toEqual([1, 0])
      expect(e.do((tr) => tr.insert(0, schema.nodeFromJSON(p('ana chega'))))).toEqual([2, 0])
      expect(e.do((tr) => tr.insertText('eis ', tr.doc.content.size - 'Ana dois'.length - 1))).toEqual([2, 4])
    })
    it('goes to the next when its words are gone, and never back', () => {
      const e = open('Ana um', 'Ana dois', 'Ana três')
      e.do(second)
      expect(e.do((tr) => tr.delete(8, 18))).toEqual([1, 0])
      expect(e.do((tr) => tr.delete(8, tr.doc.content.size))).toBe(END)
    })
  })
  it('does not add what waits to be typed in bold', () => {
    const s = state(p('Ana'))
    const tr = replaceIn(s.tr.setStoredMarks([schema.marks.bold!.create()]), findIn(s.doc, 'ana'), 'Bia')
    expect(docToMarkdown(tr.doc.toJSON() as Doc).trim()).toBe('Bia')
  })
})

it('hands a selection over without the addresses of notes, and puts them back in the answer', () => {
  const picked = hideAddresses('Ver [Obra](acai:/note/a1) e [Obra](acai:/note/a1), [site](https://exemplo.test) e [Escola](acai:/note/b2).')
  expect(picked.markdown).toBe('Ver [Obra](#1) e [Obra](#1), [site](https://exemplo.test) e [Escola](#2).')
  expect(picked.restore('Leia [Escola](#2) antes de [Obra](#1) e [outra](#9).')).toBe('Leia [Escola](acai:/note/b2) antes de [Obra](acai:/note/a1) e [outra](#9).')
})
