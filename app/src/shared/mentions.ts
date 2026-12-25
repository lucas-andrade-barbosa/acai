import type { Doc, DocNode, Id } from './types'

/** A person mentioned in a note: a link to their page whose words are their name. */
export const personHref = (id: Id): string => `acai:/person/${id}`
/** The person an address stands for, or nothing. */
export const personAt = (href: unknown): Id | null => /^acai:\/person\/([\w-]+)$/.exec(String(href ?? ''))?.[1] ?? null
// starts only where a word starts: tried from every letter of a very long name, it would hold the app for seconds
const ADDRESS = /(?<![^\s@<>(),;:])([^\s@<>(),;:]+)@[^\s@<>(),;:]+\.[^\s@<>(),;:]+/g
/** What a person is called in a note. An email address as a name, or in one, is left as its first part, so it does not leave with the note. */
export const mentionName = (p: { name: string }): string => p.name.replace(ADDRESS, '$1').replace(/\s+/g, ' ').trim()

const linkOf = (n: DocNode): string | undefined => n.marks?.find((m) => m.type === 'link')?.attrs?.href as string | undefined
const same = (a: DocNode, b: DocNode): boolean => a.type === 'text' && b.type === 'text' && JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? [])

/**
 * The document with every mention as `who` has the person now: under their current name, as the one they were merged into, or, for
 * someone who is gone, as plain words. The same document when nothing changes.
 */
export function currentMentions(doc: Doc, who: (id: Id) => { id: Id; name: string } | null): Doc {
  const node = (n: DocNode): DocNode => {
    if (!n.content) return n
    const from = n.content, out: DocNode[] = []
    let changed = false
    for (let i = 0; i < from.length;) {
      const id = from[i]!.type === 'text' ? personAt(linkOf(from[i]!)) : null
      if (!id) { const next = node(from[i]!); changed ||= next !== from[i]; out.push(next); i++; continue }
      // a name with one word in bold is several pieces
      const start = i
      while (i < from.length && personAt(linkOf(from[i]!)) === id) i++
      const run = from.slice(start, i), text = run.map((r) => r.text ?? '').join(''), p = who(id), name = (p && mentionName(p)) || text
      if (p?.id === id && name === text) { out.push(...run); continue }
      changed = true
      const pieces = name === text ? run : [{ ...run[0]!, text: name }]
      for (const piece of pieces) {
        const marks = piece.marks!.flatMap((m) => (m.type !== 'link' ? [m] : p ? [{ ...m, attrs: { ...m.attrs, href: personHref(p.id) } }] : []))
        const { marks: _old, ...rest } = piece
        out.push(marks.length ? { ...rest, marks } : rest)
      }
    }
    if (!changed) return n
    const content: DocNode[] = []
    for (const c of out) { const last = content.at(-1); if (last && same(last, c)) content[content.length - 1] = { ...last, text: last.text! + c.text! }; else content.push(c) }
    return { ...n, content }
  }
  return node(doc) as Doc
}
