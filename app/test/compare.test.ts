import { describe, expect, it } from 'vitest'
import { compare, shorten, type Line } from '@app/modules/chat/compare'
import { markdownToDoc } from '@shared/doc'
import { shape } from '@shared/shape'
import type { Doc, DocNode } from '@shared/types'

/** old lines with -, new ones with +, changed words as [-old-]{+new+}, and what changes in the form of the line after // */
const drawn = (lines: Line[]) => lines.map((l) => {
  const form = [...l.loses.map((f) => `-${f}`), ...l.gains.map((f) => `+${f}`)].join(' ')
  const text = l.kind === 'mixed' ? l.parts.map((p) => (p.kind === 'old' ? `[-${p.text}-]` : p.kind === 'new' ? `{+${p.text}+}` : p.text)).join('') : l.parts.map((p) => p.text).join('')
  return `${{ same: ' ', old: '-', new: '+', mixed: '~' }[l.kind]}${text}${form && ` // ${form}`}`
})
const md = (a: string, b: string) => drawn(compare(markdownToDoc(a), markdownToDoc(b)))
const p = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content })
const text = (t: string, ...marks: string[]): DocNode => ({ type: 'text', text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) })
const list = (...items: DocNode[][]): DocNode => ({ type: 'bulletList', content: items.map((content) => ({ type: 'listItem', content })) })
const quote = (...content: DocNode[]): DocNode => ({ type: 'blockquote', content })
const doc = (...content: DocNode[]): Doc => ({ type: 'doc', content })
const docs = (a: DocNode[], b: DocNode[]) => drawn(compare(doc(...a), doc(...b)))

describe('the old and the new text of a change', () => {
  it('shows lines taken out, put in and written differently', () => {
    expect(md('# Resumo\n\n- Começa em março\n- O preço é 9.500\n- Marina manda a lista', '# Resumo\n\n- Começa em abril\n- Marina manda a lista\n- Rui confirma tudo'))
      .toEqual([' Resumo', '~• Começa em [-março-]{+abril+}', '-• O preço é 9.500', ' • Marina manda a lista', '+• Rui confirma tudo'])
  })
  it('shows a change of form alone, a ticked task and the address of a link', () => {
    expect(md('## Preço\n- [ ] ligar\n\n[site](https://a.example)', '### Preço\n- [x] ligar\n\n[site](https://b.example)'))
      .toEqual(['~Preço // -heading2 +heading3', '~[-☐ -]{+☑ +}ligar', '~[-site (https://a.example)-]{+site (https://b.example)+}'])
    expect(md('1. x', '# x')).toEqual(['~[-1. -]x // -numbers +heading1'])
  })
  it('shows what Markdown has no sign for: an underline, a source, an empty line, a break', () => {
    expect(docs([p(text('prazo ', 'underline'), text('em março'))], [p(text('prazo em abril'))])).toEqual(['~[-prazo -]{+prazo +}em [-março-]{+abril+} // -underline'])
    const at = (line: string): DocNode => ({ type: 'text', text: '0:12', marks: [{ type: 'link', attrs: { href: `acai:/note/n?panel=transcript&line=${line}` } }] })
    expect(docs([p(text('prazo '), at('s1'))], [p(text('prazo '), at('s2'))])).toEqual(['~prazo [-0:12-]{+0:12+}'])
    expect(docs([p(text('a')), p()], [p(text('a'))])).toEqual([' a', '-'])
    expect(docs([p(text('um dois')), p(text('três quatro'))], [p(text('um dois')), p(text('três'), { type: 'hardBreak' }, text('quatro'))])).toEqual([' um dois', '~três[- -]{+↵\n+}quatro'])
  })
  it('tells pictures of the same name apart', () => {
    const picture = (id: string): DocNode => ({ type: 'image', attrs: { src: `acai-file://attachment/${id}`, alt: 'image.png' } })
    const replaced = compare(doc(picture('a1'), picture('a2'), picture('a3')), doc(picture('a1'), picture('a1'), picture('a3')))
    expect(drawn(replaced)).toEqual([' [image.png]', '~[-[image.png]-]{+[image.png]+}', ' [image.png]'])
    expect(replaced[1]!.parts.map((x) => x.marks)).toEqual([['image acai-file://attachment/a2'], ['image acai-file://attachment/a1']])
    const swapped = compare(doc(picture('a1'), picture('a2')), doc(picture('a2'), picture('a1')))
    expect(swapped.filter((l) => l.kind !== 'same').flatMap((l) => l.parts.map((x) => `${x.kind} ${x.marks.join()}`)).sort()).toEqual(['new', 'old'].map((k) => expect.stringMatching(`^${k} image acai-file://attachment/a[12]$`)))
  })
  it('names a link to another note as one, and a source as a source', () => {
    const to = (t: string, href: string): DocNode => ({ type: 'text', text: t, marks: [{ type: 'link', attrs: { href } }] })
    expect(docs([p(text('ver '), to('Reforma', 'acai:/note/n2'))], [p(text('ver Reforma'))])).toEqual(['~ver [-Reforma-]{+Reforma+} // -noteLink'])
    expect(docs([p(text('ver '), to('0:12', 'acai:/note/n2?panel=transcript&line=s1'))], [p(text('ver 0:12'))])).toEqual(['~ver [-0:12-]{+0:12+} // -source'])
  })
  it('shows a quote, a list or an item that was parted or joined', () => {
    const a = p(text('um dois')), b = p(text('três quatro'))
    expect(docs([quote(a, b)], [quote(a), quote(b)])).toEqual([' › um dois', '~› três quatro // +apart'])
    expect(docs([quote(a, b)], [quote(a), quote(p(text('três cinco')))])).toEqual([' › um dois', '~› três [-quatro-]{+cinco+} // +apart'])
    expect(docs([list([a]), list([b])], [list([a], [b])])).toEqual([' • um dois', '~• três quatro // +joined'])
    expect(docs([list([a, b])], [list([a], [b])])).toEqual([' • um dois', '~• três quatro // +apart'])
    // the line put in between shows why
    expect(docs([list([a], [b])], [list([a]), p(text('novo')), list([b])])).toEqual([' • um dois', '+novo', ' • três quatro'])
  })
  it('does not count the numbers of the items after one that was taken out', () => {
    expect(md('1. um dois\n2. três\n3. quatro', '1. três\n2. quatro')).toEqual(['-1. um dois', ' 1. três', ' 2. quatro'])
    expect(md('1. um dois\n2. três quatro', '1. três cinco')).toEqual(['-1. um dois', '~1. três [-quatro-]{+cinco+}'])
  })
  it('says that nothing changes only when nothing does', () => {
    let seed = 7
    const any = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n }
    const inline = (): DocNode[] => Array.from({ length: any(3) }, () => (any(6) ? text(['sim', 'não ', 'a b'][any(3)]!, ...[[], [], ['bold'], ['underline']][any(4)]!) : { type: 'hardBreak' }))
    const block = (deep: number): DocNode => {
      const inside = (): DocNode[] => Array.from({ length: 1 + any(2) }, () => block(deep + 1))
      switch (deep > 2 ? any(4) : any(9)) {
        case 4: return quote(...inside())
        case 5: return list(...Array.from({ length: 1 + any(3) }, inside))
        case 6: return { type: 'orderedList', attrs: { start: 1 + any(2) }, content: [{ type: 'listItem', content: inside() }] }
        case 7: return { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: !any(2) }, content: inside() }] }
        case 8: return { type: 'table', content: [0, 1].map(() => ({ type: 'tableRow', content: [0, 1].map(() => ({ type: 'tableCell', content: [p(...inline())] })) })) }
        case 3: return { type: 'heading', attrs: { level: 1 + any(3) }, content: inline() }
        default: return p(...inline())
      }
    }
    const joined = (n: DocNode): DocNode => ({ ...n, ...(n.content ? { content: n.content.map(joined).reduce<DocNode[]>((out, c) => { const l = out.at(-1); if (c.type === 'text' && l?.type === 'text' && JSON.stringify(l.marks) === JSON.stringify(c.marks)) out[out.length - 1] = { ...l, text: l.text! + c.text! }; else out.push(c); return out }, []) } : {}) })
    const print = (d: Doc) => JSON.stringify(shape(joined(d)))
    /** one place of a document written again, taken out or doubled */
    const altered = (d: Doc): Doc => {
      const change = (list: DocNode[], deep: number): DocNode[] => {
        const i = any(list.length), n = list[i]!
        if (n.content?.length && ['blockquote', 'bulletList', 'listItem', 'doc'].includes(n.type) && any(3)) return list.map((x, k) => (k === i ? { ...n, content: change(n.content!, deep + 1) } : x))
        if (n.type === 'listItem') return any(2) && list.length > 1 ? list.filter((_, k) => k !== i) : [...list, n]
        // two that are beside each other become one, or one becomes two
        if (n.content && n.content.length > 1 && n.type === 'blockquote') return [...list.slice(0, i), { ...n, content: n.content.slice(0, 1) }, { ...n, content: n.content.slice(1) }, ...list.slice(i + 1)]
        return any(2) && list.length > 1 ? list.filter((_, k) => k !== i) : list.map((x, k) => (k === i ? block(deep) : x))
      }
      return doc(...change(d.content!, 0))
    }
    let different = 0
    for (let k = 0; k < 4000; k++) {
      const a = doc(...Array.from({ length: 1 + any(4) }, () => block(0))), b = altered(a), same = print(a) === print(b)
      if (!same) different++
      expect(compare(a, b).every((l) => l.kind === 'same'), JSON.stringify([a, b])).toBe(same)
    }
    expect(different).toBeGreaterThan(2000)
  })
  it('leaves out long stretches that stay, but for the lines beside a change', () => {
    const many = Array.from({ length: 10 }, (_, i) => `linha ${i}`)
    const lines = shorten(compare(markdownToDoc(many.join('\n\n')), markdownToDoc([...many.slice(0, 8), 'outra coisa', ...many.slice(9)].join('\n\n'))))
    expect(lines[0]).toEqual({ kind: 'skipped', n: 6 })
    expect(lines.slice(1).map((l) => l.kind)).toEqual(['same', 'same', 'old', 'new', 'same'])
  })
  it('does not hold the window with two long texts that have nothing in common', () => {
    const long = (w: string) => markdownToDoc(Array.from({ length: 4000 }, (_, i) => `${w}${i} ${w}${i * 7}`).join('\n\n'))
    const a = long('a'), b = long('b'), start = Date.now()
    expect(compare(a, b)).toHaveLength(8000)
    // nor with many short lines against one very long one
    expect(compare(a, markdownToDoc(Array.from({ length: 4000 }, (_, i) => `a${i} b${i}`).join(' ')))).toHaveLength(4001)
    expect(Date.now() - start).toBeLessThan(3000)
  })
})
