import { personAt } from '@shared/mentions'
import { attrsOf, markOf, shape } from '@shared/shape'
import type { Doc, DocNode } from '@shared/types'

/** A word, or the space between two, with what it is written in: `bold`, `underline`, `link https://…`; a picture is a word with `image` and its address. */
export interface Word { text: string; marks: string[] }
/** One line of a document as it is read. Two rows with the same `id` are the same in everything but the number of an item. */
export interface Row { id: string; sign: string; number: string; words: Word[]; forms: Set<string>; /** the lists, items and quotes it is in, outermost first */ path: DocNode[] }

const HOLDS = new Set(['bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem', 'blockquote', 'table'])
const FORM: Record<string, string> = { bulletList: 'bullets', orderedList: 'numbers', taskList: 'tasks', blockquote: 'quote', table: 'table', codeBlock: 'codeBlock', image: 'image', horizontalRule: 'rule', paragraph: 'text' }

/** Text parts that say the same thing in the same way are one, as an editor makes them. */
const joinedText = (n: DocNode): DocNode => {
  if (!n.content) return n
  const content: DocNode[] = []
  for (const c of n.content.map(joinedText)) {
    const last = content.at(-1)
    if (c.type === 'text' && last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(c.marks ?? [])) content[content.length - 1] = { ...last, text: `${last.text ?? ''}${c.text ?? ''}` }
    else content.push(c)
  }
  return { ...n, content }
}

export function rowsOf(doc: Doc | null): Row[] {
  const out: Row[] = []
  /** `sign` stands before the first line of `n`, `under` before those after it. */
  const walk = (n: DocNode, path: DocNode[], sign: string, under: string, number: string): void => {
    if (HOLDS.has(n.type) && n.content?.length) {
      n.content.forEach((c, i) => {
        const inside = [...path, n], lead = i ? under : sign
        if (n.type === 'bulletList') walk(c, inside, `${lead}• `, `${under}  `, '')
        else if (n.type === 'taskList') walk(c, inside, `${lead}${c.attrs?.checked ? '☑' : '☐'} `, `${under}  `, '')
        else if (n.type === 'orderedList') walk(c, inside, lead, `${under}   `, `${Number(n.attrs?.start ?? 1) + i}. `)
        else if (n.type === 'blockquote') walk(c, inside, `${lead}› `, `${under}› `, '')
        else walk(c, inside, lead, under, i ? '' : number)
      })
      return
    }
    const forms = new Set([n.type === 'heading' ? `heading${String(n.attrs?.level ?? 1)}` : FORM[n.type] ?? '', ...path.map((p) => FORM[p.type] ?? '')].filter(Boolean)), words: Word[] = []
    if (path.length || n.type === 'tableRow') forms.delete('text')
    read(joinedText(n), words, forms)
    out.push({ id: JSON.stringify([shape(joinedText(n)), path.map((p) => [p.type, attrsOf(p)])]), sign, number, words, forms, path })
  }
  doc?.content?.forEach((n) => walk(n, [], '', '', ''))
  return out
}

/** The words of a line. The address of a link is shown, as it may be all that changed. */
function read(n: DocNode, words: Word[], forms: Set<string>): void {
  if (n.type === 'hardBreak') words.push({ text: '\n', marks: [] })
  if (n.type === 'horizontalRule') words.push({ text: '---', marks: [] })
  if (n.type === 'image') words.push({ text: `[${String(n.attrs?.alt ?? '') || '…'}]`, marks: [`image ${String(n.attrs?.src ?? '')}`] })
  n.content?.forEach((c, i, all) => {
    if (n.type === 'tableRow' && i) words.push({ text: ' | ', marks: [] })
    else if ((n.type === 'tableCell' || n.type === 'tableHeader') && i) words.push({ text: '\n', marks: [] })
    if (c.type !== 'text') { read(c, words, forms); return }
    const marks = (c.marks ?? []).map(markOf).sort(), link = marks.find((m) => m.startsWith('link '))
    for (const m of marks) forms.add(kindOf(m))
    for (const text of (c.text ?? '').match(/\n|[^\S\n]+|\S+/g) ?? []) words.push({ text, marks })
    const next = all[i + 1]?.marks?.map(markOf).includes(link ?? '')
    if (link && !next && kindOf(link) === 'link' && link.slice(5) !== c.text) words.push({ text: ` (${link.slice(5)})`, marks })
  })
}
/** The name of what a word is written in: a link into the app opens another note, or the place in one where a point came from. */
export function kindOf(mark: string): string {
  if (mark.startsWith('image ')) return 'image'
  if (!mark.startsWith('link ')) return mark
  if (personAt(mark.slice(5))) return 'mention'
  return /^link acai:\/note\/[^?]*$/i.test(mark) ? 'noteLink' : /^link acai:/i.test(mark) ? 'source' : 'link'
}
