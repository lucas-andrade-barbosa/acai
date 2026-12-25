import type { Parts } from '@shared/contracts/documents'
import type { NoteDetail } from '@shared/contracts/notes'
import { docText, docToMarkdown } from '@shared/doc'
import { withoutSources } from '@shared/sources'
import { toldMarks } from '@shared/told'
import type { Doc, DocNode, Segment } from '@shared/types'
import { fileName } from '../../files'
import { isTimed } from '../transfer/subtitles'
import { words, type Lang } from './words'

export { fileName }

type Line = Pick<Segment, 'startMs' | 'endMs' | 'speaker' | 'source' | 'text'>
const text = (t: string, ...marks: string[]): DocNode => ({ type: 'text', text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) })
const heading = (level: number, t: string): DocNode => ({ type: 'heading', attrs: { level }, content: [text(t)] })
const deeper = (doc: Doc, by: number): DocNode[] => (withoutSources(doc).content ?? []).map((n) => (n.type === 'heading' ? { ...n, attrs: { ...n.attrs, level: Number(n.attrs?.level ?? 1) + by } } : n))
const written = (doc: Doc | null): doc is Doc => !!doc && (docText(doc).trim() !== '' || JSON.stringify(doc).includes('"image"'))

export const titleOf = (note: Pick<NoteDetail, 'title'>, lang: Lang): string => note.title.replace(/\s+/g, ' ').trim() || words[lang].untitled

/** What of a note goes into a document. */
export type Written = Pick<NoteDetail, 'title' | 'startedAt' | 'createdAt' | 'userDoc' | 'aiDoc'> & { people: { name: string }[]; meta?: NoteDetail['meta'] }

/** One document with the chosen parts of a note, for copying, saving or printing. Links back into the app are left out. */
export function compose(note: Written, lines: Line[], parts: Parts, lang: Lang, clock: (ms: number) => string,
  /** what was noted about telling the participants goes with them; a file that lists them elsewhere asks for it */
  withTold: boolean = parts.people): Doc {
  const w = words[lang]
  const sections: { title: string; body: (depth: number) => DocNode[] }[] = []
  if (parts.aiNotes && written(note.aiDoc)) sections.push({ title: w.aiNotes, body: (d) => deeper(note.aiDoc!, d) })
  if (parts.userNotes && written(note.userDoc)) sections.push({ title: w.myNotes, body: (d) => deeper(note.userDoc!, d) })
  if (parts.transcript && lines.length) sections.push({ title: w.transcript, body: () => spoken(lines, lang, clock) })

  const when = new Date(note.startedAt ?? note.createdAt).toLocaleString(lang, { dateStyle: 'long', timeStyle: 'short' })
  const content: DocNode[] = [heading(1, titleOf(note, lang)), { type: 'paragraph', content: [text(when)] }]
  // someone known only by an address is shown by the part before the @
  if (parts.people && note.people.length) content.push({ type: 'paragraph', content: [text(`${w.people}: `, 'bold'), text(note.people.map((p) => p.name.split('@')[0]).join(', '))] })
  const at = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'long', timeStyle: 'short' })
  for (const m of withTold ? toldMarks(note.meta ?? {}) : []) {
    content.push({ type: 'paragraph', content: [text(w.told(m.recording === null ? null : at(m.recording), at(m.at), m.agreedAt === null ? null : at(m.agreedAt), m.imported))] })
  }
  // a single part needs no title of its own
  if (sections.length === 1) content.push(...sections[0]!.body(1))
  else for (const s of sections) content.push(heading(2, s.title), ...s.body(2))
  return { type: 'doc', content }
}

/** Lines one person says in a row become one paragraph. */
function spoken(lines: Line[], lang: Lang, clock: (ms: number) => string): DocNode[] {
  const out: { who: string; at: number; said: string[] }[] = []
  for (const l of lines) {
    const who = l.speaker ?? (l.source === 'mic' ? words[lang].me : words[lang].them)
    const last = out.at(-1)
    if (last?.who === who) last.said.push(l.text.trim()); else out.push({ who, at: l.startMs, said: [l.text.trim()] })
  }
  // a transcript read from plain text has no times to show
  const timed = isTimed(lines)
  return out.map((p) => ({ type: 'paragraph', content: [text(p.who, 'bold'), text(`${timed ? ` (${clock(p.at)})` : ''}: ${p.said.join(' ')}`)] }))
}

/** A Markdown file of a note: what the app needs to know it again, then the document. */
export function markdownFile(front: Record<string, string | string[] | undefined>, doc: Doc): string {
  const value = (v: string | string[]): string => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v))
  const head = Object.entries(front).flatMap(([k, v]) => (v?.length ? [`${k}: ${value(v)}`] : []))
  return `---\n${head.join('\n')}\n---\n\n${docToMarkdown(doc, { escape: true })}\n`
}

/** local time with its offset, as `2026-01-05T14:00:00-03:00` */
export function localIso(ms: number): string {
  const d = new Date(ms), off = -d.getTimezoneOffset()
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}${off < 0 ? '-' : '+'}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`
}
