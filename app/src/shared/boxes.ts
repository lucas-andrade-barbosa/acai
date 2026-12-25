import { isSource, lineHref, withoutSources } from './sources'
import type { Doc, DocNode, Id } from './types'

/** A checkbox written in a note. */
export interface Box {
  /** its own line, without the links that show where it came from */
  text: string
  checked: boolean
  /** the line of the conversation it links to */
  segmentId: Id | null
  /** the addresses of all those links */
  sources: string[]
}
export type BoxChange = { checked?: boolean; text?: string } | 'remove' | null

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const plain = (n: DocNode): string => (n.type === 'text' ? n.text ?? '' : n.type === 'hardBreak' ? ' ' : (n.content ?? []).map(plain).join(''))
const linkOf = (n: DocNode): string | null => { const href = String(n.marks?.find((m) => m.type === 'link')?.attrs?.href ?? ''); return isSource(n.text ?? '', href) ? href : null }

function boxOf(item: DocNode): Box {
  const line = item.content?.[0] ?? { type: 'paragraph' }
  const sources = (line.content ?? []).flatMap((n) => linkOf(n) ?? [])
  const segment = sources.map((s) => /[?&]line=([^&]+)/.exec(s)?.[1]).find(Boolean)
  return { text: oneLine(plain(withoutSources({ type: 'doc', content: [line] }))), checked: !!item.attrs?.checked, segmentId: segment ?? null, sources }
}

/** Every checkbox of a document, from top to bottom, also those without words. */
export function boxesOf(doc: Doc | null): Box[] {
  const out: Box[] = []
  const walk = (n: DocNode): void => { if (n.type === 'taskItem') out.push(boxOf(n)); n.content?.forEach(walk) }
  if (doc) walk(doc)
  return out
}

/** Changes checkboxes and nothing else. `change` is asked about each one, in the order of `boxesOf`. */
export function changeBoxes(doc: Doc, change: (box: Box, at: number) => BoxChange): Doc {
  let at = 0
  const inside = (content: DocNode[]): DocNode[] => content.flatMap((n): DocNode[] => {
    if (n.type !== 'taskItem') {
      if (!n.content) return [n]
      const next = inside(n.content)
      return n.type === 'taskList' && !next.length ? [] : [{ ...n, content: next }]
    }
    const c = change(boxOf(n), at++)
    const [line = { type: 'paragraph' }, ...rest] = n.content ?? []
    const below = inside(rest)
    // the tasks under a removed one are tasks of their own, so they take its place
    if (c === 'remove') return below.flatMap((b) => (b.type === 'taskList' ? b.content ?? [] : []))
    return [{ ...n, ...(c?.checked === undefined ? {} : { attrs: { ...n.attrs, checked: c.checked } }), content: [c?.text === undefined ? line : reword(line, c.text), ...below] }]
  })
  const content = inside(doc.content ?? [])
  return { ...doc, content: content.length ? content : [{ type: 'paragraph' }] }
}

/** Gives a line other words. Only what differs is replaced, so links and bold text elsewhere in it stay. */
function reword(line: DocNode, text: string): DocNode {
  const nodes = line.content ?? [], own = nodes.filter((n) => !linkOf(n)), links = nodes.filter(linkOf)
  const before = own.map(plain).join(''), end = before.trimEnd().length
  let start = 0, tail = 0
  while (start < Math.min(end, text.length) && before[start] === text[start]) start++
  while (tail < Math.min(end, text.length) - start && before[end - 1 - tail] === text[text.length - 1 - tail]) tail++
  const stop = end - tail, words = text.slice(start, text.length - tail)
  const out: DocNode[] = []
  let from = 0, put = !words
  for (const n of own) {
    const t = plain(n), to = from + t.length
    const head = t.slice(0, Math.max(0, start - from)), last = t.slice(Math.max(0, stop - from), Math.max(0, end - from))
    const here = !put && to >= start
    if (n.type !== 'text' && head + last === t && !here) out.push(n)
    else if (head || last || here) out.push({ ...n, type: 'text', text: head + (here ? words : '') + last })
    if (here) put = true
    from = to
  }
  if (!put) out.push({ type: 'text', text: words })
  return { ...line, content: [...out.filter((n) => n.type !== 'text' || n.text), ...(links.length ? [{ type: 'text', text: ' ' }, ...links] : [])] }
}

/** Adds checkboxes after the last ones of the document, or at its end. */
export function addBoxes(doc: Doc, boxes: { text: string; checked: boolean; source: { noteId: Id; segmentId: Id; label: string } | null }[]): Doc {
  if (!boxes.length) return doc
  const items = boxes.map((b): DocNode => ({
    type: 'taskItem', attrs: { checked: b.checked }, content: [{ type: 'paragraph', content: [
      { type: 'text', text: b.source ? `${b.text} ` : b.text },
      ...(b.source ? [{ type: 'text', text: b.source.label, marks: [{ type: 'link', attrs: { href: lineHref(b.source.noteId, b.source.segmentId) } }] }] : []),
    ] }],
  }))
  const content = [...doc.content ?? []], last = content.findLastIndex((n) => n.type === 'taskList')
  if (last < 0) content.push({ type: 'taskList', content: items })
  else content[last] = { ...content[last]!, content: [...content[last]!.content ?? [], ...items] }
  return { ...doc, content }
}
