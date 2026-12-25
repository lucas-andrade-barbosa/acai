import { Mark, type Schema } from '@tiptap/pm/model'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import type { Doc, DocNode } from '@shared/types'

const EMPTY: Doc = { type: 'doc', content: [{ type: 'paragraph' }] }
type Attrs = Record<string, unknown> | undefined
const extra = (attrs: Attrs, known: object): boolean => Object.entries(attrs ?? {}).some(([k, v]) => v !== null && v !== undefined && !(k in known))

/**
 * What the editor can show of a stored document. A document with parts this version does not know is `locked`: it is shown as well
 * as it can be, and it cannot be edited, because saving would erase those parts.
 */
export function readable(schema: Schema, stored: Doc | null): { doc: Doc; locked: boolean } {
  let locked = false
  /** Puts right what says nothing but would make the editor refuse the whole document: empty text, and marks repeated or out of order. */
  const clean = <T extends DocNode | Doc>(n: T): T => {
    const { attrs, marks } = n as DocNode, type = schema.nodes[n.type]
    if (type && extra(attrs, type.spec.attrs ?? {})) locked = true
    for (const m of marks ?? []) if (schema.marks[m.type] && extra(m.attrs, schema.marks[m.type]!.spec.attrs ?? {})) locked = true
    return {
      ...n,
      ...(marks?.every((m) => schema.marks[m.type]) ? { marks: marks.reduce((set, m) => schema.mark(m.type, m.attrs).addToSet(set), Mark.none).map((m) => m.toJSON() as NonNullable<DocNode['marks']>[number]) } : {}),
      ...(n.content ? { content: n.content.filter((c) => c.type !== 'text' || c.text).map(clean) } : {}),
    }
  }
  if (!stored?.content?.length) return { doc: EMPTY, locked }
  try {
    const doc = clean(stored)
    if (!doc.content?.length) return { doc: EMPTY, locked }
    schema.nodeFromJSON(doc).check()
    return { doc, locked }
  } catch { /* shown below as well as it can be */ }
  try { return { doc: clean(markdownToDoc(docToMarkdown(stored))), locked: true } } catch { return { doc: EMPTY, locked: true } }
}
