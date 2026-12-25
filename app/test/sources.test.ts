import { describe, expect, it } from 'vitest'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { dropSources, lineHref, noteHref, ownNotesHref, withoutSources } from '@shared/sources'
import type { Doc, DocNode } from '@shared/types'
import { ownLines } from '../src/main/material'

const link = (text: string, href: string, ...more: string[]): DocNode => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }, ...more.map((type) => ({ type }))] })
const say = (text: string): DocNode => ({ type: 'text', text })
const doc = (...content: DocNode[]): Doc => ({ type: 'doc', content: [{ type: 'paragraph', content }] })

describe('links into the app, in text that leaves it', () => {
  it('drops the markers the app writes, with the space before them', () => {
    const d = doc(say('Começa em março '), link('0:20', lineHref('a', 'l1')), say(' '), link('1:02:03', lineHref('a', 'l2')), say(' e custa 9.500 '), link('✎', ownNotesHref('a')), say(', diz a ata '), link('•', noteHref('b')))
    expect(docToMarkdown(withoutSources(d))).toBe('Começa em março e custa 9.500, diz a ata')
    expect(dropSources(docToMarkdown(d))).toBe('Começa em março e custa 9.500, diz a ata')
  })
  it('keeps the words a person linked to another note, and how they look', () => {
    const d = doc(say('Ver '), link('a reunião [piloto] de 2025', noteHref('b')), say(' e '), link('o plano', 'acai:/note/c?panel=transcript', 'bold'), say('.'))
    expect(docToMarkdown(withoutSources(d))).toBe('Ver a reunião [piloto] de 2025 e **o plano**.')
    expect(dropSources(docToMarkdown(d))).toBe('Ver a reunião [piloto] de 2025 e **o plano**.')
    // words at the end keep the space someone typed before them
    expect(docToMarkdown(withoutSources(doc(say('Ver '), link('10:30', noteHref('b')))))).toBe('Ver 10:30')
  })
  it('lets no address of the app out, however it is written or wherever it goes', () => {
    for (const href of ['ACAI:/note/b', 'Acai:/note/b', ' acai:/note/b', 'ac\nai:/note/b', 'acai:/settings/ai', 'acai://note/b', 'acai:/cite/1']) {
      const out = withoutSources({ type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: doc(say('ver '), link('isto', href), say(' '), link(href, href)).content }] }] } as Doc)
      expect(JSON.stringify(out), href).not.toMatch(/ac\\?n?ai:/i)
      expect(docToMarkdown(out), href).toBe('- ver isto')
    }
    expect(dropSources('a [b](ACAI:/note/x) [c](acai:/settings) [acai:/note/x](acai:/note/x)')).toBe('a b c')
    expect(dropSources('ver [a ] b](acai:/note/x)')).not.toMatch(/acai:/)
  })
  it('keeps linked words that only look like an address of the app', () => {
    const d = doc(say('ver '), link('acai:/plano de março', noteHref('b')), say(' e '), link('acai:/note/b', `${noteHref('b')}?view=mine`), say(' depois'))
    expect(docToMarkdown(withoutSources(d))).toBe('ver acai:/plano de março e depois')
    expect(dropSources(docToMarkdown(d))).toBe('ver acai:/plano de março e depois')
  })
  it('leaves every other link alone', () => {
    const md = 'Ver [1:05](https://a.test/x) e [acai](https://a.test/acai:/note/b), [x](mailto:a@b.test)'
    expect(dropSources(md)).toBe(md)
    expect(docToMarkdown(withoutSources(markdownToDoc(md)))).toBe(md)
  })
})

it('asks the model about linked words without the address of the other note', () => {
  expect(ownLines('Ver [a ata](acai:/note/x) e [o site](https://a.test)', 'n').map((l) => l.text)).toEqual(['Ver a ata e [o site](https://a.test)'])
})

it('keeps the words of a note whose title starts like an address of the app', async () => {
  const { withoutSources } = await import('@shared/sources')
  const link = (text: string, href: string) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
  const out = withoutSources({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ver ' }, link('Acai: pedido de março', 'acai:/note/abc')] }] })
  expect(out.content![0]!.content!.map((n) => n.text).join('')).toBe('ver Acai: pedido de março')
})
