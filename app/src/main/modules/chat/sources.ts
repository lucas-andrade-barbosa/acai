import { AppError } from '@shared/contract'
import type { NoteDetail } from '@shared/contracts/notes'
import { docToMarkdown } from '@shared/doc'
import { ownNotesHref } from '@shared/sources'
import type { ChatScope, Citation, Id, NoteSummary } from '@shared/types'
import type { Ctx, Services } from '../../core/module'
import { aiLines, anyRedacted, expiredAt, fence, inert, linesGone, ownLines, personName, show, tokens, transcriptLines, typedAddresses, type Line } from '../../material'

/** `at` is where the text begins in the whole line */
interface Piece extends Line { at: number }
export interface Opened { n: number; id: Id; title: string; /** as it was when it was first shown */ note: NoteDetail; head: string; spoken: Piece[]; own: Piece[]; ai: Piece[]; typed: Set<string> }
/** What is kept of a source. Transcript words are looked up from `segments` each time, so none stay behind when a line goes. */
export interface Cite extends Citation { segments: Id[]; at: number }
export const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
export const wordsOf = (s: string): string[] => (plain(s).match(/[\p{L}\p{N}]{3,}/gu) ?? [])

const PIECE = 800
/** A line too long to be shown at once becomes several, each with its own number. */
const pieces = (lines: Line[]): Piece[] => lines.flatMap((l) => {
  const out: Piece[] = []
  for (let at = 0; at < l.text.length;) {
    const space = l.text.lastIndexOf(' ', at + PIECE)
    const end = at + PIECE >= l.text.length ? l.text.length : space > at ? space + 1 : at + PIECE
    out.push({ ...l, at, text: l.text.slice(at, end), ...(end - at < l.text.length ? { ref: `${l.ref}.${out.length + 1}` } : {}) })
    at = end
  }
  return out
})

/**
 * What one answer may look at. Notes get a number the first time they are shown, and only numbered notes can be read, so a
 * model cannot reach outside the conversation's scope by naming something. `room` is what is left to show, in tokens.
 */
export class Sources {
  private notes: Opened[] = []
  private known = new Map<string, Piece>()
  /** every line of the notes whose text was looked at */
  private texts = new Map<Id, Piece[]>()
  /** the lines the model was given, the only ones it can cite */
  readonly lines = new Map<string, Piece>()
  constructor(private ctx: Ctx, readonly scope: ChatScope, public room: number, private samples?: Set<Id>) {}

  open(id: Id): Opened {
    const known = this.notes.find((o) => o.id === id)
    if (known) return known
    const note = this.ctx.use('notes').get(id)
    if (note.trashedAt) throw trashed()
    const n = this.notes.length + 1
    const people = note.people.filter((p) => !p.isMe).map(personName)
    // most notes are only named, so their lines are read when something asks for them
    let text: Pick<Opened, 'spoken' | 'own' | 'ai'> | undefined
    const lines = () => {
      if (text) return text
      text = { spoken: pieces(transcriptLines(this.ctx.db, id, `${n}.`)), own: pieces(ownLines(docToMarkdown(note.userDoc), id, `${n}.N`)), ai: pieces(aiLines(docToMarkdown(note.aiDoc), id, `${n}.R`)) }
      const all = [...text.spoken, ...text.own, ...text.ai]
      for (const l of all) this.known.set(l.ref, l)
      this.texts.set(id, all)
      return text
    }
    const opened: Opened = {
      n, id, title: note.title.trim(), note, head: `Note ${n}: "${inert(note.title.replace(/\s+/g, ' ') || '(untitled)')}", ${day(new Date(when(note)))}${people.length ? `, with ${inert(people.join(', '))}` : ''}`,
      get spoken() { return lines().spoken }, get own() { return lines().own }, get ai() { return lines().ai },
      typed: typedAddresses(note),
    }
    this.notes.push(opened)
    return opened
  }
  get opened(): Id[] { return this.notes.map((o) => o.id) }
  /** The notes an answer rests on: a title in a list does not count, unless the answer repeats it. */
  used(answer: string): Id[] {
    const given = new Set([...this.lines.values()].map((l) => l.noteId))
    return this.notes.filter((o) => given.has(o.id) || (o.title.length > 3 && answer.includes(o.title))).map((o) => o.id)
  }
  /** Remembers what was shown so far; the function goes back to it. */
  mark(): () => void {
    const { room } = this, notes = this.notes.length, lines = [...this.lines]
    return () => { this.room = room; this.notes.length = notes; this.lines.clear(); for (const [ref, l] of lines) this.lines.set(ref, l) }
  }
  /** how many notes the model was given to the last line */
  get whole(): number { return this.notes.filter((o) => this.texts.get(o.id)?.every((l) => this.lines.has(l.ref))).length }
  /** whether the model was given every line of a text */
  shown(lines: Piece[]): boolean { return lines.every((l) => this.lines.has(l.ref)) }
  numbered(n: number): Opened | undefined { return this.notes[n - 1] }
  /** addresses the person typed themselves, in the notes looked at so far */
  typed(): string[] { return this.notes.flatMap((o) => [...o.typed]) }

  /** Takes from the room; what does not fit is left out, whole lines at a time. */
  spend(text: string, most = this.room): string {
    const limit = Math.min(most, this.room)
    if (tokens(text) <= limit) { this.room -= tokens(text); this.give(text.split('\n')); return text }
    let used = 0
    const kept: string[] = []
    for (const l of text.split('\n')) { used += tokens(l) + 1; if (used > limit) break; kept.push(l) }
    this.room -= Math.min(used, limit)
    this.give(kept)
    return kept.length ? `${kept.join('\n')}\n(cut here: there was no room for more)` : ''
  }
  private give(shown: string[]): void {
    for (const l of shown) { const line = this.known.get(/^\[([^\]]+)\] /.exec(l)?.[1] ?? ''); if (line) this.lines.set(line.ref, line) }
  }

  /** The notes in the scope that fit, by the date of the meeting, newest first. */
  list(o: { person?: string; from?: number; to?: number; words?: string } = {}): NoteSummary[] {
    const notes = this.ctx.use('notes'), s = this.scope
    const all = s.kind === 'note' ? notes.summary([s.noteId]) : s.kind === 'notes' ? notes.summary([...new Set(s.noteIds)]) : notes.list({
      limit: 1_000_000, ...place(s),
    })
    const who = o.person && plain(o.person), words = wordsOf(o.words ?? ''), out = this.leftOut()
    return all.filter((n) => !out.has(n.id) && !n.trashedAt && (o.from === undefined || when(n) >= o.from) && (o.to === undefined || when(n) < o.to)
      && (!who || n.people.some((p) => plain(`${p.name} ${p.email ?? ''}`).includes(who)) || plain(n.title).includes(who)) && words.every((w) => plain(n.title).includes(w))).sort((a, b) => when(b) - when(a))
  }
  /** The sample is asked about only when it is what the person pointed at. */
  private leftOut(): Set<Id> { return this.wide ? this.samples ??= this.ctx.use('notes').samples() : new Set() }
  private get wide(): boolean { return this.scope.kind !== 'note' && this.scope.kind !== 'notes' }
  heads(list: { id: Id }[]): string { return list.map((n) => this.open(n.id).head).join('\n') }

  /** Lines about something, with what was said right before and after. */
  passages(query: string, limit = 12): { text: string; found: number } {
    const wanted = new Map<Id, Set<string>>()
    const words = wordsOf(query)
    // left out by the search itself: found only in the sample, the words would not be looked for one by one in the other notes
    for (const hit of this.ctx.use('library').search(query, { scope: this.scope, limit, noSample: this.wide })) {
      const note = this.open(hit.noteId)
      const refs = wanted.get(hit.noteId) ?? new Set<string>()
      wanted.set(hit.noteId, refs)
      if (hit.segmentId) {
        const at = note.spoken.findIndex((l) => l.segments.includes(hit.segmentId!))
        if (at >= 0) for (const l of note.spoken.slice(Math.max(0, at - 1), at + 3)) refs.add(l.ref)
      } else {
        const scored = [...note.own, ...note.ai].map((l) => ({ l, score: words.filter((w) => plain(l.text).includes(w)).length })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
        for (const { l } of scored.slice(0, 5)) refs.add(l.ref)
      }
    }
    const text = [...wanted].map(([id, refs]) => {
      const note = this.open(id)
      return [note.head, show([...note.own, ...note.ai, ...note.spoken].filter((l) => refs.has(l.ref)))].filter(Boolean).join('\n')
    }).join('\n\n')
    return { text, found: wanted.size }
  }

  /** The note from its beginning or from line `from`, up to `size` tokens. Lines keep their numbers, so reading goes on where it stopped. */
  read(o: Opened, { from, size = Infinity }: { from?: string; size?: number } = {}): string {
    const all = ([["The person's own notes:", o.own], ['Notes written by AI:', o.ai], ['Transcript:', o.spoken]] as const).flatMap(([title, lines]) => lines.map((l) => ({ title, l })))
    const start = from ? all.findIndex(({ l }) => l.ref === from) : 0
    if (start < 0) return 'There is no line with this number in the note.'
    const out = [o.head]
    let used = tokens(o.head) + 20, title = ''
    for (const x of all.slice(start)) {
      const add = [...(x.title === title ? [] : [x.title]), show([x.l])]
      used += add.reduce((n, l) => n + tokens(l) + 1, 0)
      if (used > size && title) { out.push(`(the note goes on from line ${x.l.ref})`); break }
      out.push(...add)
      title = x.title
    }
    return all.length ? out.join('\n') : `${o.head}\n(empty)`
  }
}

/** How many notes a question about `scope` reaches now, and the newest `limit` by name; null when what it is about, or every note of it, is gone. */
export function reach(ctx: Ctx, scope: ChatScope, limit: number): Reached | null {
  const there = (table: 'folders' | 'people' | 'companies', id: Id) => !!ctx.db.get(`SELECT 1 FROM ${table} WHERE id = :id`, { id })
  if (scope.kind === 'folder' && !there('folders', scope.folderId)) return null
  if (scope.kind === 'person' && !there('people', scope.personId)) return null
  if (scope.kind === 'company' && !there('companies', scope.companyId)) return null
  const picked = scope.kind === 'note' ? [scope.noteId] : scope.kind === 'notes' ? scope.noteIds : null
  const found = ctx.use('notes').brief(picked ? { ids: picked } : place(scope), limit)
  return found.total || !picked ? found : null
}
export type Reached = ReturnType<Services['notes']['brief']>
const place = (s: ChatScope) => (s.kind === 'folder' ? { folderId: s.folderId } : s.kind === 'person' ? { personId: s.personId } : s.kind === 'company' ? { companyId: s.companyId } : {})
/** Whether a conversation about `scope` may look at all these notes now. */
export function within(ctx: Ctx, scope: ChatScope, ids: Id[], samples = ctx.use('notes').samples()): boolean {
  // what was said about the sample on its own page does not go along when the conversation widens
  if (scope.kind === 'all' && ids.some((id) => samples.has(id))) return false
  const open = new Set(new Sources(ctx, scope.kind === 'all' ? { kind: 'notes', noteIds: ids } : scope, 0, samples).list().map((n) => n.id))
  return ids.every((id) => open.has(id))
}
/** when a note's meeting was */
export const when = (n: Pick<NoteSummary, 'startedAt' | 'createdAt'>): number => n.startedAt ?? n.createdAt
export const trashed = (): AppError => new AppError('chat_note_trashed', 'This note is in the trash. Restore it first.')
/** Said when a text the person still sees may no longer be put in a note. */
export const sourceLost = (): AppError => new AppError('chat_source_lost', 'A line this was written from was deleted or redacted.')
export const quoteOf = (text: string): string => text.replace(/^\s*(#+|[-*+]|\d+[.)])\s+/, '').slice(0, 400)

export const NONE: ReadonlySet<Id> = new Set()
/** Deleted lines that the person can still bring back. */
export function heldLines(ctx: Ctx): ReadonlySet<Id> { try { return ctx.use('recording').undoable() } catch { return NONE } }
/**
 * What becomes of a text written at `at` from these lines of a note. 'gone': the note was deleted for good, or a line was
 * redacted or deleted. 'held': the deletion can still be undone, so the text is hidden and nothing is written. 'here': it
 * stays, also when the lines went because the transcript reached the age the person set for it.
 */
export function sourceState(ctx: Ctx, held: ReadonlySet<Id>, noteId: Id, lines: Id[], at: number): 'here' | 'held' | 'gone' {
  const { db } = ctx
  if (!ctx.use('notes').exists(noteId)) return 'gone'
  if (!linesGone(db, lines)) return 'here'
  if (anyRedacted(db, lines)) return 'gone'
  const expired = expiredAt(db, noteId)
  // notes whose transcript went before that was written down have no line left
  if (expired === null ? !db.get('SELECT 1 FROM segments WHERE note_id = :noteId', { noteId }) : at <= expired) return 'here'
  return linesGone(db, lines.filter((id) => !held.has(id))) ? 'gone' : 'held'
}

/** Numbers the lines an answer cites, in the order they appear. */
export class Cited {
  readonly list: Cite[] = []
  private keys: string[] = []
  number(l: Piece): number {
    const key = l.href + (l.startMs === null || l.at ? l.ref : '')
    const known = this.keys.indexOf(key)
    if (known >= 0) return known + 1
    this.keys.push(key)
    this.list.push({ noteId: l.noteId, segmentId: l.segments[0] ?? null, startMs: l.startMs, quote: quoteOf(l.text), ...(l.href === ownNotesHref(l.noteId) ? { own: true } : {}), segments: l.segments, at: l.at })
    return this.list.length
  }
}
export const day = (d: Date): string => `${d.toLocaleDateString('en', { weekday: 'long' })} ${iso(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const material = (body: string): string => fence('notes', body || '(nothing)')
