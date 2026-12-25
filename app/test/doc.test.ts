import { describe, expect, it } from 'vitest'
import { docText, docToMarkdown, markdownToDoc } from '@shared/doc'

const round = (md: string) => docToMarkdown(markdownToDoc(md))

describe('markdown and documents', () => {
  it.each([
    ['headings and text', '# Um\n\nTexto **forte** e *leve* com `código`'],
    ['nested lists', '- a\n  - b\n    - c\n- d'],
    ['numbered', '1. a\n2. b'],
    ['tasks', '- [ ] fazer\n- [x] feito'],
    ['quote and rule', '> dito\n\n---'],
    ['code', '```ts\nconst a = 1\n```'],
    ['links', '[site](https://exemplo.com)'],
    ['highlighted text', 'Prazo ==até sexta==, com **==multa==** e [==site==](https://exemplo.com?a=1) e ==`x`=='],
    ['a list that starts at five', '5. e\n6. f'],
    ['images, code and paragraphs inside a list', '- a\n  ![foto](acai-file://attachment/1)\n  ```js\n  if (x) {\n    y()\n\n  - z\n  ```\n- b\n\n  mais\n  - c'],
    ['deep numbered lists', '1. a\n   - b\n     ```\n     c\n     ```\n2. d'],
    ['a break inside a line', 'um  \ndois'],
    ['a break inside bold text and in a list', '- a **b  \n  c**'.replace('**b  \n  c**', '**b**  \n  **c**')],
  ])('keeps %s', (_n, md) => { expect(round(md)).toBe(md) })

  it('drops links that are not web or mail', () => { expect(round('[x](javascript:alert(1))')).not.toContain('javascript:alert(1))') })
  it('takes for highlighted only what starts and ends where words do', () => {
    for (const text of ['se a==1 && b==2', 'a == b e c == d', '== título ==', '=====', '==a== b==c', '==']) expect(JSON.stringify(markdownToDoc(text)).includes('highlight'), text).toBe(text === '==a== b==c')
  })
  it('writes highlighted text so that it is read back, or only its words', () => {
    const doc = { type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ver ' }, { type: 'text', text: 'isto agora ', marks: [{ type: 'highlight' }] }, { type: 'text', text: 'já' }] }] }
    expect(docToMarkdown(doc)).toBe('ver ==isto agora== já')
    expect(docToMarkdown(doc, { highlight: false })).toBe('ver isto agora já')
    expect(doc.content[0]!.content[1]!.marks).toHaveLength(1)
  })
  it('reads long lines of equal signs fast', () => {
    const start = performance.now()
    for (const s of ['==a ', '==', '=a', ' ==a=']) markdownToDoc(s.repeat(20_000))
    expect(performance.now() - start).toBeLessThan(1500)
  })
  it('gives one line per block', () => { expect(docText(markdownToDoc('# T\n\n- a\n- **b**'))).toBe('T\na\nb') })
  it('never returns an empty document', () => { expect(markdownToDoc('').content).toHaveLength(1) })
})

describe('lists as people and models write them', () => {
  const list = (md: string, o = {}) => markdownToDoc(md, o).content!
  it('keeps items with empty lines between them in one list', () => { expect(list('- a\n\n- b\n\n- c').map((n) => [n.type, n.content!.length])).toEqual([['bulletList', 3]]) })
  it('ends the list at text that is not indented', () => { expect(list('- a\n\nfim').map((n) => n.type)).toEqual(['bulletList', 'paragraph']) })
  it('reads nested items indented by two, three, four spaces or a tab', () => {
    for (const pad of ['  ', '   ', '    ', '\t']) expect(docToMarkdown(markdownToDoc(`- a\n${pad}- b\n- c`))).toBe('- a\n  - b\n- c')
  })
  it('goes on with the text of an item on the next line', () => { expect(docToMarkdown(markdownToDoc('- a\n  b\n- c'))).toBe('- a b\n- c') })
  it('keeps the lines of pasted text apart, and joins them otherwise', () => {
    expect(docText(markdownToDoc('Ana\nRui\n\n- x', { breaks: true }))).toBe('Ana\nRui\nx')
    expect(docText(markdownToDoc('Ana\nRui\n\n- x'))).toBe('Ana Rui\nx')
  })
  it('keeps text that starts with code between three backticks', () => {
    expect(docText(markdownToDoc('- ```npm i``` e depois\n- b'))).toBe('npm i e depois\nb')
    expect(docText(markdownToDoc('```npm i``` e depois\nfim'))).toBe('npm i e depois fim')
    expect(docText(markdownToDoc('a\n```npm i``` b'))).toBe('a npm i b')
    expect(list('- ```npm i```')[0]!.content![0]!.content![0]!.content).toEqual([{ type: 'text', text: 'npm i', marks: [{ type: 'code' }] }])
    expect(list('- ```ts\n  a\n  ```')[0]!.content![0]!.content![1]).toMatchObject({ type: 'codeBlock', attrs: { language: 'ts' } })
  })
  it('keeps an image on its own line under other text', () => {
    expect(list('a\n![f](acai-file://attachment/1)\nb').map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
  })
  it.each([
    ['empty lines in a list', `- a\n${'\n'.repeat(200_000)}- b`],
    ['spaces inside a line', `- z\n\nx${' '.repeat(200_000)}x\ny`],
    ['spaces inside an item', `- z${' '.repeat(200_000)}x\u2028\n  y`],
    ['spaces before a table line', `a | b\n${' '.repeat(200_000)}x | -\n---${' '.repeat(200_000)}x |`],
    ['lines in one item', `- a\n${'  b\n'.repeat(200_000)}`],
  ])('reads and writes many %s in a moment', (_n, md) => {
    const start = performance.now()
    docToMarkdown(markdownToDoc(md, { breaks: true }))
    expect(performance.now() - start).toBeLessThan(3000)
  })
  it('reads a long list quickly', () => {
    const start = performance.now()
    list(Array.from({ length: 5000 }, (_, i) => `${'  '.repeat(i % 3)}- item ${i}`).join('\n\n'))
    expect(performance.now() - start).toBeLessThan(1500)
  })
})
describe('tables and images', () => {
  it('a table survives the round trip, with pipes and line breaks inside cells', () => {
    const md = '| Quem | O quê |\n| --- | --- |\n| Ana | a \\| b<br>c |\n| Rui | **já** |'
    const doc = markdownToDoc(`Antes\n${md}\n\nDepois`)
    expect(doc.content!.map((n) => n.type)).toEqual(['paragraph', 'table', 'paragraph'])
    expect(doc.content![1]!.content![0]!.content![0]!.type).toBe('tableHeader')
    expect(docToMarkdown(doc)).toBe(`Antes\n\n${md}\n\nDepois`)
    expect(docText(doc)).toContain('a | b')
  })
  it('a line with a pipe is not a table', () => {
    expect(markdownToDoc('a | b\nc').content![0]!.type).toBe('paragraph')
  })
  it('keeps images stored with the app and leaves out remote ones', () => {
    const doc = markdownToDoc('![foto](acai-file://attachment/1)\n\n![x](https://exemplo.com/a.png)')
    expect(doc.content![0]).toEqual({ type: 'image', attrs: { src: 'acai-file://attachment/1', alt: 'foto' } })
    expect(doc.content![1]!.type).toBe('paragraph')
  })
})
