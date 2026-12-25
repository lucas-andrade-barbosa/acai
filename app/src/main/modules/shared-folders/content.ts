import { createHash } from 'node:crypto'
import { forOthers } from '@shared/sources'
import type { Doc, DocNode } from '@shared/types'

const SAFE_HREF = /^(https?:|mailto:|acai:)/i
/**
 * Images only from this computer's own store or carried inside the note: nothing that calls out when shown. A stored
 * image from someone else does not show here, but its place is kept, so that editing the note does not lose it for them.
 */
const SAFE_SRC = /^(acai-file:|data:image\/(png|jpe?g|gif|webp);)/i
const unsafe = (attrs: Record<string, unknown> | undefined): boolean =>
  !!attrs && Object.entries(attrs).some(([key, value]) =>
    typeof value === 'string' && value !== '' && ((/^(href|url)$/i.test(key) && !SAFE_HREF.test(value)) || (/^src$/i.test(key) && !SAFE_SRC.test(value))))

/** Someone else wrote this document: links that could run or open anything but a web or mail address are taken out. */
export function cleanDoc(doc: Doc): Doc {
  const node = (n: DocNode): DocNode[] => {
    if (unsafe(n.attrs)) return []
    const out = { ...n }
    if (n.marks) out.marks = n.marks.filter((m) => !unsafe(m.attrs))
    if (n.content) out.content = n.content.flatMap(node)
    return [out]
  }
  return { ...doc, content: (doc.content ?? []).flatMap(node) } as Doc
}

/** What is kept in step: the words. Transcripts, attachments, tags and people stay on each computer. */
export interface Words { title: string; userDoc: Doc | null; aiDoc: Doc | null }
export const fingerprint = ({ title, userDoc, aiDoc }: Words): string => createHash('sha256').update(JSON.stringify([title, userDoc ?? null, aiDoc ?? null])).digest('hex')

/** A stored picture keeps its place, by the address it has in this app's own store, and not the name of its file. */
const nameless = (n: DocNode): DocNode => (SAFE_SRC.test(String(n.attrs?.src ?? '')) ? { ...n, attrs: { src: n.attrs!.src } } : { type: 'image' })
/** What leaves this computer: links that open only here do not. */
export const outgoing = ({ title, userDoc, aiDoc }: Words): Words => ({ title, userDoc: userDoc && forOthers(userDoc, nameless), aiDoc: aiDoc && forOthers(aiDoc, nameless) })

/** The names of the pictures that were already here, put back in a document that came from the server. */
export function withNames(doc: Doc, mine: Doc | null): Doc {
  const own = new Map<unknown, DocNode>()
  const note = (n: DocNode): void => { if (n.type === 'image' && n.attrs?.src) own.set(n.attrs.src, n); n.content?.forEach(note) }
  if (mine) note(mine)
  const node = (n: DocNode): DocNode => (n.type === 'image' && own.has(n.attrs?.src) ? own.get(n.attrs!.src)! : n.content ? { ...n, content: n.content.map(node) } : n)
  return node(doc) as Doc
}

const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, ordered(v)])) : value
/** Equal whatever order the keys arrive in: the server rebuilds what it is sent. */
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b))
