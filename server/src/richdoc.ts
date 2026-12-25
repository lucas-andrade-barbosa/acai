/**
 * Note documents as they arrive from the app. The shape is checked and bounded here, and only the fields
 * and attributes the app's editor writes are stored: a teammate would receive anything else unseen.
 * A new editor node or mark with attributes needs its entry below.
 */
import { z } from 'zod'
import type { Doc, DocNode } from './protocol.ts'

const MAX_DEPTH = 24
const MAX_NODES = 20_000
const MAX_TEXT = 1_000_000

const attrs = z.record(z.string().max(40), z.union([z.string().max(2048), z.number(), z.boolean(), z.null(), z.array(z.number()).max(100)]))
const marks = z.array(z.object({ type: z.string().max(40), attrs: attrs.optional() })).max(10)

export function checkDoc(value: unknown): value is Doc {
  let nodes = 0, text = 0
  const node = (n: unknown, depth: number): boolean => {
    if (depth > MAX_DEPTH || ++nodes > MAX_NODES || typeof n !== 'object' || n === null) return false
    const { type, text: t, attrs: a, marks: m, content } = n as Record<string, unknown>
    if (typeof type !== 'string' || type.length > 40) return false
    if (t !== undefined && (typeof t !== 'string' || (text += t.length) > MAX_TEXT)) return false
    if (a !== undefined && !attrs.safeParse(a).success) return false
    if (m !== undefined && !marks.safeParse(m).success) return false
    return content === undefined || (Array.isArray(content) && content.every((c) => node(c, depth + 1)))
  }
  return node(value, 0) && (value as DocNode).type === 'doc'
}

const CELL = ['colspan', 'rowspan', 'colwidth', 'align']
const NODE_ATTRS = new Map([
  ['heading', ['level']], ['orderedList', ['start', 'type']], ['taskItem', ['checked']], ['codeBlock', ['language']],
  ['image', ['src', 'alt', 'title', 'width', 'height']], ['tableCell', CELL], ['tableHeader', CELL],
])
const MARK_ATTRS = new Map([['link', ['href', 'title', 'target', 'rel', 'class']]])

function known(from: Record<string, unknown> | undefined, names: string[] | undefined): { attrs?: Record<string, unknown> } {
  if (!from || !names) return {}
  return { attrs: Object.fromEntries(names.filter((n) => Object.hasOwn(from, n)).map((n) => [n, from[n]])) }
}

/** A link to a note or a person in the app means nothing to a reader, and says which record it is: only its words are kept. */
const insideApp = (m: { type: string; attrs?: Record<string, unknown> }): boolean => m.type === 'link' && /^acai:/i.test(String(m.attrs?.href ?? '').replace(/\s/g, ''))

function clean(n: DocNode): DocNode {
  const marks = n.marks?.filter((m) => !insideApp(m))
  return {
    type: n.type, ...known(n.attrs, NODE_ATTRS.get(n.type)),
    ...(n.text === undefined ? {} : { text: n.text }),
    ...(marks ? { marks: marks.map((m) => ({ type: m.type, ...known(m.attrs, MARK_ATTRS.get(m.type)) })) } : {}),
    ...(n.content ? { content: n.content.map(clean) } : {}),
  }
}

export const docSchema = z.custom<Doc>(checkDoc).transform((doc) => clean(doc as DocNode) as Doc)
