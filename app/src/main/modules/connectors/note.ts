/** A note as it leaves the app: only what the person chose to include. */
import type { Include } from '@shared/contracts/connectors'
import { boxesOf } from '@shared/boxes'
import { docToPlain, docToMarkdown } from '@shared/doc'
import { dropSources, forOthers, withoutSources } from '@shared/sources'
import type { Doc, DocNode, Id } from '@shared/types'
import type { Ctx } from '../../core/module'
import { appLanguage } from '../../language'
import { AppError } from '@shared/contract'
import { isSample } from '../notes/sample'

export interface NoteExport {
  id: Id
  title: string
  createdAt: number
  startedAt: number | null
  endedAt: number | null
  /** when the meeting happened, in the person's format */
  date: string
  lang: 'pt-BR' | 'en'
  people: { name: string; email: string | null; isMe: boolean }[]
  /** the others in the meeting with an address: for finding contacts and addressing drafts, not part of the text */
  attendees: { name: string; email: string }[]
  folders: string[]
  tags: string[]
  event: { title: string; startsAt: number; endsAt: number; joinUrl: string | null } | null
  /** Markdown; empty when not included or not written */
  summary: string
  notes: string
  transcript: string
  /** open action items */
  tasks: { /** stays the same when the item is reworded; null for a checkbox that is not a task yet */ id: Id | null; title: string; owner: string | null; ownerEmail: string | null; dueAt: number | null }[]
  /** everything above as one Markdown document, without the title */
  body: string
}

const HEAD = {
  'pt-BR': { people: 'Participantes', summary: 'Resumo', notes: 'Anotações', transcript: 'Transcrição', untitled: 'Reunião sem título', me: 'Eu', them: 'Outros', picture: 'imagem' },
  en: { people: 'People', summary: 'Summary', notes: 'Notes', transcript: 'Transcript', untitled: 'Untitled meeting', me: 'Me', them: 'Them', picture: 'picture' },
}

export function language(ctx: Ctx): 'pt-BR' | 'en' {
  try { return appLanguage(ctx.settings) } catch { return 'pt-BR' }
}

const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/** boxes written in the notes, the unchecked ones unless `all` */
function boxes(doc: Doc | null, all = false): string[] {
  const out: string[] = []
  const text = (n: DocNode): string => (n.type === 'text' ? n.text ?? '' : (n.content ?? []).map(text).join(''))
  const walk = (n: DocNode): void => {
    if (n.type === 'taskItem' && (all || !n.attrs?.checked) && n.content?.[0]) { const t = text(n.content[0]).trim(); if (t) out.push(t) }
    n.content?.forEach(walk)
  }
  doc?.content?.forEach(walk)
  return out
}

/** The words of every action item of the note, done ones too: what is not here any more was reworded or taken out. */
export function itemTitles(ctx: Ctx, noteId: Id): string[] {
  const { aiDoc, userDoc } = ctx.use('notes').get(noteId)
  const recorded = ctx.db.all<{ title: string }>('SELECT title FROM tasks WHERE note_id = :noteId', { noteId }).map((t) => dropSources(t.title))
  return [...recorded, ...[aiDoc, userDoc].flatMap((doc) => boxes(doc && withoutSources(doc), true))]
}

/** The addresses a CRM looks up, and how many it leaves out, which the preview says. */
const LOOKED_UP = 30
export const contacts = (note: NoteExport): string[] => note.attendees.slice(0, LOOKED_UP).map((a) => a.email)
export const notLookedUp = (note: NoteExport): number => Math.max(0, note.attendees.length - LOOKED_UP)
/** The parts a CRM writes, with the addresses it finds the people by. */
export const forCrm = (note: NoteExport) => ({ lang: note.lang, emails: contacts(note), more: notLookedUp(note), title: note.title, date: note.date, body: note.body })

/** A text that goes in place of the note. `toNote`: to the note's people when nobody is named in the options; otherwise to nobody. */
export interface Message { title: string; text: string; toNote: boolean }

/**
 * `addresses: false` leaves out who the others are, also for finding contacts and addressing drafts: a rule's send has no preview to show them in.
 * With `message`, that text goes and nothing of the note's does.
 */
export function exportNote(ctx: Ctx, noteId: Id, include: Include, { addresses = true, message = null }: { addresses?: boolean; message?: Message | null } = {}): NoteExport {
  const stored = ctx.use('notes').get(noteId)
  if (isSample(stored)) throw new AppError('note_sample', 'The sample note is not sent anywhere.')
  const attendees = (all: boolean) => (addresses && all ? stored.people : []).flatMap((p) => (p.email && !p.isMe ? [{ name: p.name, email: p.email }] : []))
  if (message) {
    return {
      id: noteId, title: message.title.trim(), createdAt: stored.createdAt, startedAt: null, endedAt: null, date: '', lang: language(ctx),
      people: [], attendees: attendees(message.toNote), folders: [], tags: [], event: null, summary: '', notes: '', transcript: '', tasks: [], body: message.text.trim(),
    }
  }
  // links back into the app mean nothing outside it, and name its notes; a picture's address and a link to a file name the person's folders
  const note = { ...stored, aiDoc: outside(stored.aiDoc, HEAD[language(ctx)].picture), userDoc: outside(stored.userDoc, HEAD[language(ctx)].picture) }
  const lang = language(ctx)
  const head = HEAD[lang]
  const names = (table: 'folders' | 'tags', ids: Id[]) => ctx.db.all<{ name: string }>(`SELECT name FROM ${table} WHERE id IN (SELECT value FROM json_each(:ids)) ORDER BY name`, { ids: JSON.stringify(ids) }).map((r) => r.name)
  const event = note.eventId ? ctx.db.get<{ title: string; starts_at: number; ends_at: number; join_url: string | null }>('SELECT title, starts_at, ends_at, join_url FROM events WHERE id = :id', { id: note.eventId }) : undefined
  const segments = include.transcript
    ? ctx.db.all<{ source: string; speaker: string | null; start_ms: number; text: string }>('SELECT source, speaker, start_ms, text FROM segments WHERE note_id = :noteId AND redacted = 0 AND hidden = 0 AND final = 1 ORDER BY start_ms', { noteId })
    : []
  // action items are part of the text: each comes from the text it is written in, in the words used there, and leaving people out drops their owners
  const written = { userDoc: include.notes ? boxesOf(stored.userDoc) : [], aiDoc: include.summary ? boxesOf(stored.aiDoc) : [] }
  const recorded = ctx.db.all<{ id: Id; title: string; name: string | null; email: string | null; due_at: number | null; own: number | null; ai: number | null }>(
    `SELECT t.id, t.title, p.name, p.email, t.due_at,
      (SELECT min(position) FROM task_boxes b WHERE b.task_id = t.id AND b.doc = 'userDoc') AS own, (SELECT min(position) FROM task_boxes b WHERE b.task_id = t.id AND b.doc = 'aiDoc') AS ai
      FROM tasks t LEFT JOIN people p ON p.id = t.owner_id WHERE t.note_id = :noteId AND t.status = 'open' ORDER BY t.created_at, t.rowid`, { noteId })
    .flatMap((t) => {
      const title = t.own === null && t.ai === null ? (include.summary || include.notes ? dropSources(t.title) : undefined) : (written.userDoc[t.own ?? -1] ?? written.aiDoc[t.ai ?? -1])?.text
      return title ? [{ ...t, title }] : []
    })
  const tasks = recorded.length
    ? recorded.map((t) => ({ id: t.id, title: t.title, owner: include.people ? t.name : null, ownerEmail: include.people ? t.email : null, dueAt: t.due_at }))
    : [...new Set([...boxes(include.summary ? note.aiDoc : null), ...boxes(include.notes ? note.userDoc : null)])].map((title) => ({ id: null, title, owner: null, ownerEmail: null, dueAt: null }))
  const people = include.people ? note.people.map((p) => ({ name: p.name, email: p.email, isMe: p.isMe })) : []
  const summary = include.summary ? docToMarkdown(note.aiDoc, { highlight: false }) : ''
  const notes = include.notes ? docToMarkdown(note.userDoc, { highlight: false }) : ''
  const transcript = segments.map((s) => `[${clock(s.start_ms)}] ${s.speaker ?? (s.source === 'mic' ? head.me : head.them)}: ${s.text}`).join('\n\n')
  const at = note.startedAt ?? event?.starts_at ?? note.createdAt
  const date = new Date(at).toLocaleString(lang, { dateStyle: 'long', timeStyle: 'short' })
  const section = (title: string, text: string) => (text.trim() ? `## ${title}\n\n${text.trim()}` : '')
  const body = [
    people.length ? `**${head.people}:** ${people.map((p) => p.name || p.email).join(', ')}` : '',
    // the model's notes stand on their own; the heading only tells two blocks apart
    summary && notes ? section(head.summary, summary) : summary,
    summary && notes ? section(head.notes, notes) : notes,
    section(head.transcript, transcript),
  ].filter((s) => s.trim()).join('\n\n')
  return {
    id: note.id, title: note.title.trim() || head.untitled, createdAt: note.createdAt, startedAt: note.startedAt, endedAt: note.endedAt, date, lang,
    people, attendees: attendees(true), folders: names('folders', note.folderIds), tags: names('tags', note.tagIds),
    event: event ? { title: event.title, startsAt: event.starts_at, endsAt: event.ends_at, joinUrl: event.join_url } : null,
    summary, notes, transcript, tasks, body,
  }
}

/** A document as it can be read elsewhere: no link into the app, nothing that names a file of this computer. A picture that stays here leaves only a word, so that readers know there is one. */
function outside(doc: Doc | null, picture: string): Doc | null {
  if (!doc) return null
  const walk = (n: DocNode): DocNode => (n.content ? { ...n, content: n.content.map((c) => (c.type === 'image' && !c.attrs?.src ? { type: 'paragraph', content: [{ type: 'text', text: `(${picture})` }] } : walk(c))) } : n)
  return walk(forOthers(doc) as DocNode) as Doc
}

/** Puts WhatsApp's own tildes around what is struck through, which plain text would lose. */
function struck(n: DocNode): DocNode {
  if (!n.content) return n
  const content = n.content.map(struck)
  const is = (c: DocNode | undefined): boolean => c?.type === 'text' && !!c.marks?.some((m) => m.type === 'strike')
  for (let start = 0; start < content.length; start++) {
    if (!is(content[start])) continue
    let end = start
    while (is(content[end + 1])) end++
    const words = [...content.keys()].slice(start, end + 1).filter((k) => content[k]!.text!.trim())
    if (words.length) {
      // a tilde next to a space strikes nothing
      const first = words[0]!, last = words.at(-1)!
      const a = content[first]!.text!, lead = a.length - a.trimStart().length
      content[first] = { ...content[first]!, text: `${a.slice(0, lead)}~${a.slice(lead)}` }
      const b = content[last]!.text!, tail = b.trimEnd().length
      content[last] = { ...content[last]!, text: `${b.slice(0, tail)}~${b.slice(tail)}` }
    }
    start = end
  }
  return { ...n, content }
}

/** The summary as bare text, or the person's own notes while there is none. No people and no addresses. */
export function forWhatsApp(ctx: Ctx, noteId: Id): { title: string; date: string; body: string; from: 'summary' | 'notes' | null } {
  // the title and date come from the export; the text from the documents, so that no mark of Markdown goes
  const { title, date } = exportNote(ctx, noteId, { summary: false, notes: false, transcript: false, people: false }, { addresses: false })
  const stored = ctx.use('notes').get(noteId)
  if (stored.trashedAt) throw new AppError('note_trashed', 'The note is in the trash.')
  const words = (doc: Doc | null): string => { const out = outside(doc, HEAD[language(ctx)].picture); return out ? docToPlain(struck(out as DocNode) as Doc).replace(/\n{3,}/g, '\n\n').trim() : '' }
  const summary = words(stored.aiDoc), own = words(stored.userDoc)
  return { title, date, body: summary || own, from: summary ? 'summary' : own ? 'notes' : null }
}

/** The same for a message in the person's own mail, with whom to address it to, which the person sees and can change before it is opened. */
export function forMail(ctx: Ctx, noteId: Id): ReturnType<typeof forWhatsApp> & { to: string[] } {
  const { people } = ctx.use('notes').get(noteId)
  return { ...forWhatsApp(ctx, noteId), to: [...new Set(people.flatMap((p) => (p.email && !p.isMe ? [p.email.toLowerCase()] : [])))] }
}
