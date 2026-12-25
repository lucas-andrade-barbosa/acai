import type { Doc, DocNode, Id } from './types'

/** Links inside text the model wrote that open where a point came from: a moment of the transcript, or the person's own notes. */
export const lineHref = (noteId: Id, segmentId: Id): string => `acai:/note/${noteId}?panel=transcript&line=${segmentId}`
export const ownNotesHref = (noteId: Id): string => `acai:/note/${noteId}?view=mine`
export const noteHref = (noteId: Id): string => `acai:/note/${noteId}`
/** A pencil, a dot, or a moment of a transcript: what the app itself writes in such a link. Anything else is the person's text, a note called "10:30" too. */
const isMarker = (label: string, address: string): boolean => /^[✎•↗]$/.test(label) || (/^\d{1,3}(:\d\d){1,2}$/.test(label) && address.includes('?'))
/** Addresses that mean something only inside the app. Browsers skip spaces and line breaks in them, and capitals do not matter. */
const isPrivate = (address: string): boolean => /^acai:/i.test(address.replace(/\s/g, ''))
const bare = (address: string): string => address.replace(/\s/g, '').toLowerCase()
/** What stays of a link into the app once it is gone: the words, unless they are a marker or the address itself, or its beginning. */
const wordsOf = (label: string, address: string): string => (isMarker(label.trim(), address) || (isPrivate(label) && bare(address).startsWith(bare(label))) ? '' : label)
/** Whether a link only shows where a point came from, rather than being words of the text. */
export const isSource = (label: string, address: string): boolean => isPrivate(address) && !wordsOf(label, address)

/** The document without links into the app, for text that leaves it: copies, emails, exports. */
export function withoutSources(doc: Doc): Doc {
  const node = (n: DocNode): DocNode => {
    if (!n.content) return n
    const content: DocNode[] = []
    let gone = false
    for (const c of n.content) {
      const address = String(c.marks?.find((m) => m.type === 'link')?.attrs?.href ?? '')
      if (!isPrivate(address)) { content.push(node(c)); continue }
      const text = wordsOf(c.text ?? '', address), last = content.at(-1)
      if (text) { content.push({ ...c, text, marks: c.marks!.filter((m) => m.type !== 'link') }); continue }
      gone = true
      // a marker comes after a space, which goes with it
      if (last?.type === 'text') content[content.length - 1] = { ...last, text: last.text!.replace(/ $/, '') }
    }
    const last = content.at(-1)
    if (gone && last?.type === 'text') content[content.length - 1] = { ...last, text: last.text!.trimEnd() }
    return { ...n, content: content.filter((c) => c.type !== 'text' || c.text) }
  }
  return node(doc) as Doc
}
/** The same for Markdown. Of a link whose words have a bracket that never closes, only the address goes. */
export const dropSources = (markdown: string): string => markdown.replace(/( ?)(?<!!)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((\s*acai:[^)\n]*)\)/gi, (_link, space: string, label: string, address: string) => {
  const words = wordsOf(label, address)
  return words && space + words
}).replace(/\]\(\s*acai:[^)\n]*\)/gi, ']')

const OPENS_ELSEWHERE = /^(https?:\/\/|mailto:)/i
const address = (n: DocNode): string | null => { const link = n.marks?.find((m) => m.type === 'link'); return link ? String(link.attrs?.href ?? '') : null }

/**
 * The document for people who read it elsewhere, on a page or in another app. Besides the links into the app,
 * it loses what only this computer has: a picture's file name and address, and links to files. `picture` says what stays of one.
 */
export function forOthers(doc: Doc, picture: (n: DocNode) => DocNode = () => ({ type: 'image' })): Doc {
  const node = (n: DocNode): DocNode => {
    if (n.type === 'image') return OPENS_ELSEWHERE.test(String(n.attrs?.src ?? '')) ? n : picture(n)
    const href = address(n)
    const marks = href === null || OPENS_ELSEWHERE.test(href) ? n.marks : n.marks!.filter((m) => m.type !== 'link')
    return {
      ...n, ...(marks ? { marks } : {}),
      // a local address written out as its own link says as much as the link did
      ...(n.content ? { content: n.content.filter((c) => { const at = address(c); return !at || OPENS_ELSEWHERE.test(at) || !c.text?.includes(at) }).map(node) } : {}),
    }
  }
  return node(withoutSources(doc)) as Doc
}
