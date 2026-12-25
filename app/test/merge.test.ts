import { getSchema } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { closeHistory, history, redo, redoDepth, undo, undoDepth } from '@tiptap/pm/history'
import { EditorState, TextSelection, type Plugin, type Transaction } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import type { DocNode } from '@shared/types'
import { noteExtensions } from '../src/renderer/src/modules/notes/editor/extensions'
import { Elsewhere, fromElsewhere, putBack } from '../src/renderer/src/modules/notes/editor/elsewhere'
import { bring, merge, stepsTo } from '../src/renderer/src/modules/notes/editor/merge'

const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))
const p = (t = ''): DocNode => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] })
const h = (t: string): DocNode => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] })
const image = (n: number | string): DocNode => ({ type: 'image', attrs: { src: `acai-file://attachment/${n}` } })
const list = (...items: string[]): DocNode => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) })
const table = (...rows: string[][]): DocNode => ({ type: 'table', content: rows.map((r) => ({ type: 'tableRow', content: r.map((c) => ({ type: 'tableCell', content: [p(c)] })) })) })
const doc = (...content: DocNode[]) => schema.nodeFromJSON({ type: 'doc', content })
const lines = (d: Node) => d.content.content.map((n) => (n.type.name === 'image' ? `[${String(n.attrs.src).split('/').at(-1)}]` : n.textBetween(0, n.content.size, '|')))

describe('the same note changed in two places', () => {
  it('finds changes that turn one document into the other, whatever it is', () => {
    const all = [doc(p()), doc(p('um')), doc(p('um dois')), doc(p('um'), p('dois')), doc(list('um', 'dois')), doc(list('um'), p('dois')), doc(p('aaa')), doc(p('aa')), doc(h('um')), doc(p('um'), image(1), p('dois')),
      doc({ type: 'blockquote', content: [p('um'), list('dois')] }), doc(table(['a', 'b'], ['c', 'd'])), doc(table(['a', 'b', 'x'], ['c', 'd', 'y'])), doc(image(2), p('um'), p(), p(), p('dois'), image(1))]
    for (const a of all) for (const b of all) {
      const steps = stepsTo(a, b)
      if (a.eq(b)) expect(steps).toEqual([]); else expect(steps.reduce((d, step) => step.apply(d).doc!, a).eq(b)).toBe(true)
    }
  })
  it('keeps what was written on both sides', () => {
    const base = doc(p('um'), p('dois'))
    expect(lines(merge(base, doc(p('um!'), p('dois')), doc(p('um'), p('dois?'))))).toEqual(['um!', 'dois?'])
    expect(lines(merge(base, doc(p('um'), p('dois?')), doc(p('zero'), p('um'), p('dois'))))).toEqual(['zero', 'um', 'dois?'])
    expect(lines(merge(base, doc(p('um'), p('dois'), p('três')), doc(p('um'))))).toEqual(['um', 'três'])
    expect(lines(merge(doc(list('a', 'b')), doc(list('a', 'b', 'c')), doc(list('a1', 'b'))))).toEqual(['a1|b|c'])
    // both at the very same point
    expect(lines(merge(doc(p('x')), doc(p('xA')), doc(p('xB')))).join().split('').sort().join('')).toBe('ABx')
  })
  it('keeps changes made above and below what was written here', () => {
    const base = doc(p('a'), p('b'), p('c'))
    expect(lines(merge(base, doc(p('a'), p('b meu'), p('c')), doc(image(1), p('a deles'), p('b'), p('c deles'), p('d'))))).toEqual(['[1]', 'a deles', 'b meu', 'c deles', 'd'])
    expect(lines(merge(base, doc(p('a meu'), p('b'), p('c meu')), doc(p('a'), p('b deles'), p('c'))))).toEqual(['a meu', 'b deles', 'c meu'])
    // and inside one paragraph
    expect(lines(merge(doc(p('um dois três')), doc(p('um 2 três')), doc(p('UM dois três quatro'))))).toEqual(['UM 2 três quatro'])
  })
  it('loses nothing when the whole note is replaced while something is written here', () => {
    expect(lines(merge(doc(p('a'), p('b'), p('c')), doc(p('a'), p('b meu'), p('c')), doc(h('Novo'), image(1), p('texto'))))).toEqual(['Novo', '[1]', 'texto', 'b meu'])
  })
  it('does nothing twice', () => {
    const base = doc(p('um dois três')), ours = doc(p('um 2 três'))
    expect(bring(base, ours, base)).toEqual([])
    expect(bring(base, ours, ours)).toEqual([])
    expect(lines(merge(base, doc(p('um 2 três!')), ours))).toEqual(['um 2 três!'])
  })
  it('keeps both versions when both changed the same words', () => {
    expect(lines(merge(doc(p('um dois três')), doc(p('um 2 três')), doc(p('um DOIS três'))))).toEqual(['um 2 três', 'um DOIS três'])
    expect(lines(merge(doc(list('um dois', 'x')), doc(list('um 2', 'x')), doc(list('um DOIS', 'x'))))).toEqual(['um DOIS|um 2|x'])
  })
  it('compares long notes quickly', () => {
    const long = (change: (i: number) => string) => doc(...Array.from({ length: 3000 }, (_, i) => p(change(i))))
    const base = long((i) => `linha ${i} com algum texto`)
    const start = performance.now()
    expect(merge(base, long((i) => `linha ${i} com algum texto${i === 1500 ? ' meu' : ''}`), long((i) => `linha ${i} com algum texto${i % 1000 ? '' : ' deles'}`)).textContent).toContain('texto meu')
    merge(base, base, long((i) => `outra coisa ${i * 7}`))
    expect(performance.now() - start).toBeLessThan(5000)
  })
})

// what one side does to a block while the other side writes NOVO in it
const li = (t: string, ...more: DocNode[]): DocNode => ({ type: 'listItem', content: [p(t), ...more] })
const bullets = (...content: DocNode[]): DocNode => ({ type: 'bulletList', content })
const task = (t: string, checked = false): DocNode => ({ type: 'taskItem', attrs: { checked }, content: [p(t)] })
const tasks = (...content: DocNode[]): DocNode => ({ type: 'taskList', content })
const X = 'um dois três', N = 'um dois NOVO três', E = 'um dois três NOVO'
describe('writing in a block that the other side changes', () => {
  const cases: [string, DocNode[], DocNode[], DocNode[]][] = [
    ['ticks a task', [tasks(task(X), task('b'))], [tasks(task(X, true), task('b'))], [tasks(task(N), task('b'))]],
    ['makes a line a heading', [p(X)], [h(X)], [p(N)]],
    ['makes a heading a line', [h(X)], [p(X)], [h(N)]],
    ['makes bullets tasks', [bullets(li(X), li('b'))], [tasks(task(X), task('b'))], [bullets(li(N), li('b'))]],
    ['makes bullets tasks while an item is added', [bullets(li('a'), li('b'))], [tasks(task('a'), task('b'))], [bullets(li('a'), li('NOVO'), li('b'))]],
    ['makes bullets numbers', [bullets(li(X), li('b'))], [{ ...bullets(li(X), li('b')), type: 'orderedList' }], [bullets(li(N), li('b'))]],
    ['makes a list lines', [bullets(li(X), li('b'))], [p(X), p('b')], [bullets(li(N), li('b'))]],
    ['indents an item', [bullets(li('a'), li(X))], [bullets(li('a', bullets(li(X))))], [bullets(li('a'), li(N))]],
    ['outdents an item', [bullets(li('a', bullets(li(X))))], [bullets(li('a'), li(X))], [bullets(li('a', bullets(li(N))))]],
    ['moves a line', [p(X), p('b'), p('c')], [p('b'), p('c'), p(X)], [p(N), p('b'), p('c')]],
    ['splits a line', [p(X)], [p('um '), p('dois três')], [p(N)]],
    ['splits a line and writes on', [p(X)], [p('um'), p('MEU dois três')], [p(E)]],
    ['splits a line and writes before', [p(X)], [p('um dois MEU'), p('três')], [p(N)]],
    ['empties the note', [p(X), p('b')], [p()], [p(N), p('b')]],
    ['deletes a line', [p('a'), p(X), p('b')], [p('a'), p('b')], [p('a'), p(N), p('b')]],
    ['deletes an item', [bullets(li('a'), li(X), li('b'))], [bullets(li('a'), li('b'))], [bullets(li('a'), li(N), li('b'))]],
    ['deletes an item that gets a list under it', [bullets(li('a'), li(X), li('b'))], [bullets(li('a'), li('b'))], [bullets(li('a'), li(X, bullets(li('NOVO'))), li('b'))]],
    ['deletes a row', [table(['a', 'b'], [X, 'd'])], [table(['a', 'b'])], [table(['a', 'b'], [N, 'd'])]],
    ['deletes a table', [p('a'), table(['a', 'b'], [X, 'd'])], [p('a')], [p('a'), table(['a', 'b'], [N, 'd'])]],
    ['writes the line anew', [p(X)], [p('outra coisa')], [p(N)]],
    ['writes the cell anew', [table(['a', X])], [table(['a', 'um 2 três'])], [table(['a', 'um NOVO três'])]],
    ['deletes the image next to it', [image(1), p(X)], [p(X)], [image(1), p(N)]],
  ]
  it.each(cases)('keeps both when one side %s', (_what, base, one, other) => {
    const a = doc(...base), b = doc(...one), c = doc(...other)
    for (const both of [merge(a, b, c), merge(a, c, b)]) {
      both.check()
      expect(both.textContent).toContain('NOVO')
      if (b.textContent.includes('MEU')) expect(both.textContent).toContain('MEU')
    }
  })
  it('keeps the tick, the kind of block and the words, without writing anything twice', () => {
    const exact = (base: DocNode, one: DocNode, other: DocNode, both: DocNode) => { for (const [x, y] of [[one, other], [other, one]] as const) expect(merge(doc(base), doc(x), doc(y)).toJSON()).toEqual(doc(both).toJSON()) }
    exact(tasks(task(X), task('b')), tasks(task(X, true), task('b')), tasks(task(N), task('b')), tasks(task(N, true), task('b')))
    exact(p(X), h(X), p(N), h(N))
    exact(bullets(li(X)), { ...bullets(li(X)), type: 'orderedList' }, bullets(li(N)), { ...bullets(li(N)), type: 'orderedList' })
  })
  it('puts what was written in a deleted item in the list again', () => {
    expect(merge(doc(bullets(li('a'), li(X), li('b'))), doc(bullets(li('a'), li('b'))), doc(bullets(li('a'), li(N), li('b')))).toJSON()).toEqual(doc(bullets(li('a'), li(N), li('b'))).toJSON())
  })
})

describe('changes made at random on both sides', () => {
  // the same numbers in every run
  let seed = 1, words = 0
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
  const word = () => `w${words++}w`
  const line = () => Array.from({ length: 1 + random(4) }, word).join(' ')
  const block = (): DocNode => [
    () => p(line()), () => p(line()), () => h(line()), () => bullets(li(line()), li(line()), li(line(), bullets(li(line())))), () => tasks(task(line()), task(line(), true)),
    () => table([line(), line()], [line(), line()]), () => image(word()), () => p(), () => ({ type: 'blockquote', content: [p(line()), p(line())] }),
  ][random(9)]!()
  type Place = { node: DocNode; above: DocNode[] }
  const places = (d: DocNode): Place[] => { const out: Place[] = []; const walk = (n: DocNode, above: DocNode[]) => { if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'image') out.push({ node: n, above }); else for (const c of n.content ?? []) walk(c, [...above, n]) }; walk(d, []); return out }
  const textOf = (n: DocNode) => n.content?.[0]?.text ?? ''
  const say = (n: DocNode, t: string) => { n.content = t ? [{ type: 'text', text: t }] : [] }
  /** Things a person does to a note, on its JSON. `w` is a word nobody else writes. */
  const doings: Record<string, (d: DocNode, at: Place, w: string) => void> = {
    write: (_d, { node }, w) => { const t = textOf(node), i = random(t.length + 1); say(node, `${t.slice(0, i)}${w}${t.slice(i)}`) },
    writeWord: (_d, { node }, w) => { const t = textOf(node).split(' '); t.splice(random(t.length + 1), 0, w); say(node, t.join(' ').trim()) },
    changeWord: (_d, { node }, w) => { const t = textOf(node).split(' '); t[random(t.length)] = w; say(node, t.join(' ')) },
    eraseWords: (_d, { node }) => { const t = textOf(node); say(node, t.slice(0, random(t.length + 1)).trimEnd()) },
    enter: (_d, { node, above }, w) => { const t = textOf(node), i = random(t.length + 1), all = above.at(-1)!.content!; say(node, t.slice(0, i)); all.splice(all.indexOf(node) + 1, 0, p(`${random(2) ? w : ''}${t.slice(i)}`)) },
    insert: (d, { above, node }, w) => { const all = d.content!; all.splice(all.indexOf(above[1] ?? node), 0, random(2) ? image(w) : p(w)) },
    remove: (_d, { above, node }) => { const chain = [...above, node], k = 1 + random(chain.length - 1), all = chain[k - 1]!.content!; all.splice(all.indexOf(chain[k]!), 1) },
    tick: (_d, { above }) => { const item = above.findLast((n) => n.type === 'taskItem')!; item.attrs = { checked: !item.attrs?.checked } },
    heading: (_d, { node }) => { if (node.type === 'heading') { node.type = 'paragraph'; delete node.attrs } else { node.type = 'heading'; node.attrs = { level: 1 + random(3) } } },
    listKind: (_d, { above }) => {
      const all = above.findLast((n) => n.type.endsWith('List'))!, to = ['bulletList', 'orderedList', 'taskList'][random(3)]!
      all.type = to
      for (const i of all.content!) { i.type = to === 'taskList' ? 'taskItem' : 'listItem'; if (to === 'taskList') i.attrs = { checked: false }; else delete i.attrs }
    },
    lift: (d, { above }) => { const all = d.content!, top = above[1]!; all.splice(all.indexOf(top), 1, ...top.content!.flatMap((i) => i.content!)) },
    indent: (_d, { above }) => { const k = above.findLastIndex((n) => n.type.endsWith('Item')), item = above[k]!, all = above[k - 1]!, i = all.content!.indexOf(item); all.content![i - 1]!.content!.push({ type: all.type, content: [item] }); all.content!.splice(i, 1) },
    sublist: (_d, { above }, w) => { above.findLast((n) => n.type.endsWith('Item'))!.content!.push(bullets(li(w))) },
    move: (d, { above, node }) => { const all = d.content!, top = above[1] ?? node; all.splice(all.indexOf(top), 1); all.splice(random(all.length + 1), 0, top) },
    clear: (d) => { d.content = [p()] },
  }
  const names = Object.keys(doings)
  /** The note after each thing done. What makes no sense where it lands is not done. */
  function live(base: Node, sign: string, times: number): { docs: Node[]; did: string[] } {
    const docs = [base], did: string[] = []
    for (let k = 0; k < times; k++) {
      const json = JSON.parse(JSON.stringify(docs.at(-1)!.toJSON())) as DocNode, all = places(json), name = names[random(names.length)]!
      if (name === 'clear' && random(3)) continue
      try { doings[name]!(json, all[random(all.length)]!, `${sign}${k}${sign}`); const next = schema.nodeFromJSON(json); next.check(); docs.push(next); did.push(name) } catch { /* not possible there */ }
    }
    return { docs, did }
  }
  const said = (d: Node) => [...new Set(JSON.stringify(d.toJSON()).match(/w\d+w|Q\d+Q|Z\d+Z/g) ?? [])]
  const start = () => { words = 0; return doc(...Array.from({ length: 1 + random(5) }, block)) }
  const show = (d: Node) => JSON.stringify(d.toJSON()).replace(/"(type|content|attrs|text)":/g, '')
  it.each([[1, 1], [1, 2], [2, 1], [2, 2], [3, 3], [6, 6]])('keeps every word not deleted by the side that wrote it: %i changes here, %i there', (here, there) => {
    let changed = 0
    for (let i = 0; i < 1200; i++) {
      const base = start(), one = live(base, 'Q', here), two = live(base, 'Z', there), ours = one.docs.at(-1)!, theirs = two.docs.at(-1)!
      expect(stepsTo(base, theirs).reduce((d, step) => step.apply(d).doc!, base).eq(theirs)).toBe(true)
      const both = merge(base, ours, theirs)
      both.check()
      const all = said(both), was = said(base), mine = said(ours), others = said(theirs)
      const lost = [...mine.filter((w) => !was.includes(w)), ...others.filter((w) => !was.includes(w)), ...was.filter((w) => mine.includes(w) && others.includes(w))].filter((w) => !all.includes(w))
      expect(lost, `${one.did.join()} | ${two.did.join()}\n${show(base)}\n${show(ours)}\n${show(theirs)}\n${show(both)}`).toEqual([])
      if (one.did.length && two.did.length) changed++
    }
    expect(changed).toBeGreaterThan(400)
  })
  it('undoing everything written here leaves what came from elsewhere, and redo brings both back', () => {
    for (let i = 0; i < 2500; i++) {
      const base = start(), one = live(base, 'Q', 1 + random(4))
      // half of the times what is written here was stored already, and the other side writes in the middle of it
      const stored = i % 2 > 0, two = live(stored ? one.docs.at(-1)! : base, 'Z', 1 + random(3))
      let s = EditorState.create({ doc: base, plugins: [history(), ...elsewhere()] })
      const send = (tr: Transaction) => { s = s.apply(tr); const back = putBack(s); if (back) s = s.apply(back) }
      for (const d of one.docs.slice(1)) { const tr = closeHistory(s.tr); for (const step of stepsTo(s.doc, d)) tr.step(step); send(tr) }
      send(fromElsewhere(s.tr, stored ? stepsTo(s.doc, two.docs.at(-1)!) : bring(base, s.doc, two.docs.at(-1)!)))
      const written = said(two.docs.at(-1)!).filter((w) => w.startsWith('Z')), joined = s.doc
      const about = `${one.did.join()} | ${two.did.join()}\n${show(base)}\n${show(one.docs.at(-1)!)}\n${show(two.docs.at(-1)!)}\n${show(joined)}`
      while (undoDepth(s)) { undo(s, send); s.doc.check(); expect(written.filter((w) => !said(s.doc).includes(w)), about + `\n${show(s.doc)}`).toEqual([]) }
      while (redoDepth(s)) { redo(s, send); s.doc.check(); expect(written.filter((w) => !said(s.doc).includes(w)), about + `\n${show(s.doc)}`).toEqual([]) }
      expect(said(joined).filter((w) => w.startsWith('Q') && !said(s.doc).includes(w)), about + `\n${show(s.doc)}`).toEqual([])
    }
  })
  it('keeps every word through undo and redo in any order, with typing and changes from elsewhere in between', () => {
    for (let i = 0; i < 2500; i++) {
      const base = start()
      let s = EditorState.create({ doc: base, plugins: [history(), ...elsewhere()] })
      const send = (tr: Transaction) => { s = s.apply(tr); const back = putBack(s); if (back) s = s.apply(back) }
      const theirs = new Set<string>(), did: string[] = []
      // what each undo took away of what was typed here, for its redo to bring back
      let taken: string[][] = []
      const arrive = () => {
        const next = live(s.doc, `Z${i}y${did.length}y`, 1 + random(3)).docs.at(-1)!, now = said(next)
        for (const w of theirs) if (!now.includes(w)) theirs.delete(w)
        for (const w of now) if (w.startsWith('Z') && !said(s.doc).includes(w)) theirs.add(w)
        send(fromElsewhere(s.tr, stepsTo(s.doc, next)))
        taken = [] // history may have nowhere left to put back what they replaced
      }
      for (let k = 0; k < 24; k++) {
        const what = k < 3 ? 0 : random(8), before = said(s.doc), was = show(s.doc)
        if (what === 0) {
          const d = live(s.doc, `Q${k}q`, 1).docs.at(-1)!
          if (said(d).some((w) => !before.includes(w)) && before.every((w) => said(d).includes(w))) { const tr = closeHistory(s.tr); for (const step of stepsTo(s.doc, d)) tr.step(step); send(tr); taken = []; did.push('type') }
        } else if (what === 1) { arrive(); did.push('arrive') } else if (what < 5) {
          if (!undo(s, send)) continue
          taken.push(before.filter((w) => w.startsWith('Q') && !said(s.doc).includes(w)))
          did.push('undo')
        } else {
          if (!redo(s, send)) continue
          did.push('redo')
          const back = taken.pop() ?? []
          expect([...before, ...back].filter((w) => !said(s.doc).includes(w)), `redo ${did.join()}\n${was}\n${show(s.doc)}`).toEqual([])
        }
        s.doc.check()
        expect([...theirs].filter((w) => !said(s.doc).includes(w)), `${did.join()}\n${was}\n${show(s.doc)}`).toEqual([])
      }
    }
  })
})

const elsewhere = () => Elsewhere.config.addProseMirrorPlugins!.call({} as never) as Plugin[]
describe('the text on the screen while changes arrive', () => {
  function screen(...content: DocNode[]) {
    let s = EditorState.create({ doc: doc(...content), plugins: [history(), ...elsewhere()] })
    const send = (tr: Transaction) => { s = s.apply(tr); const back = putBack(s); if (back) s = s.apply(back) }
    return {
      get now() { return lines(s.doc) }, get caret() { return s.selection.$from.parent.textContent.slice(0, s.selection.$from.parentOffset) },
      paste(t: string) { send(closeHistory(s.tr).insert(s.doc.content.size, doc(p(t)).content)) }, at(pos: number) { send(s.tr.setSelection(TextSelection.create(s.doc, pos))) }, type(t: string) { send(s.tr.insertText(t)) }, erase(from: number, to: number) { send(s.tr.delete(from, to)) },
      arrive(...next: DocNode[]) { send(fromElsewhere(s.tr, stepsTo(s.doc, doc(...next)))) },
      undo() { undo(s, send) }, redo() { redo(s, send) },
    }
  }
  it('leaves the caret where it was when text changes above and below it', () => {
    const e = screen(p('um'), p('dois'), p('três'))
    e.at(7)
    expect(e.caret).toBe('do')
    e.arrive(image(1), p('um deles'), p('dois'), p('três deles'), p('quatro'))
    expect(e.caret).toBe('do')
    e.type('X')
    expect(e.now).toEqual(['[1]', 'um deles', 'doXis', 'três deles', 'quatro'])
  })
  it('undo and redo still work between two places changed elsewhere', () => {
    const e = screen(p('um'), p('dois'), p('três'))
    e.erase(5, 9)
    e.arrive(p('um deles'), p(), p('três deles'))
    e.undo()
    expect(e.now).toEqual(['um deles', 'dois', 'três deles'])
    e.redo()
    expect(e.now).toEqual(['um deles', '', 'três deles'])
    e.undo(); e.undo()
    expect(e.now).toEqual(['um deles', 'dois', 'três deles'])
  })
  it('redo never cuts letters out of a word that holds the one that came from elsewhere', () => {
    const e = screen(p('inicio'))
    e.paste('o solar novo')
    e.paste('frase XX')
    e.arrive(p('inicio'), p('o solar novo'), p('frase XX sol'))
    e.undo(); e.undo(); e.redo(); e.redo()
    expect(e.now).toEqual(['inicio', 'o solar novo', 'frase XX sol'])
  })
  it.each([
    ['a line break', [{ type: 'paragraph', content: [{ type: 'text', text: 'bom DELES' }, { type: 'hardBreak' }, { type: 'text', text: 'MAIS dia' }] }]],
    ['list items', [p('bom'), list('DELES', 'MAIS'), p('dia')]],
    ['several lines', [p('bom DELES'), p('MAIS dia')]],
  ])('redo does not leave %s from elsewhere twice', (_name, theirs) => {
    const e = screen(p('a'), p())
    e.at(4); e.type('bom dia')
    e.arrive(p('a'), ...theirs)
    const joined = e.now
    for (let i = 0; i < 3; i++) { e.undo(); expect(e.now.join()).toContain('DELES'); e.redo(); expect(e.now).toEqual(joined) }
  })
  it('undo takes a sentence away without the word someone else wrote in it', () => {
    const e = screen(p('a'), p())
    e.at(4); e.type('bom dia')
    e.arrive(p('a'), p('bom LINDO dia'))
    e.undo()
    expect(e.now.join()).toMatch(/^a,\s*LINDO\s*$/)
    e.redo()
    expect(e.now).toEqual(['a', 'bom LINDO dia'])
    e.undo()
    expect(e.now.join()).toMatch(/^a,\s*LINDO\s*$/)
  })
})
