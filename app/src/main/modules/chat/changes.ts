import { AppError } from '@shared/contract'
import type { ChangeField, NoteChange } from '@shared/contracts/chat'
import { docText, docToMarkdown, markdownToDoc } from '@shared/doc'
import { dropSources } from '@shared/sources'
import type { NoteDetail } from '@shared/contracts/notes'
import type { Doc, Id } from '@shared/types'
import { fromJson, newId, toJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { fingerprint } from '../../fingerprint'
import { addressesIn, anyRedacted, inert, linkPointers, linksOf, onlyLinksTo, tidyLinks, typedAddresses, type Line } from '../../material'
import { isPlain, rebuild } from './rebuild'
import { heldLines, NONE, sourceLost, sourceState, trashed } from './sources'

interface Row { id: string; message_id: string; note_id: string; field: ChangeField; base: string; doc: string; state: NoteChange['state']; created_at: number }
/** The transcript lines a stored text gives as its sources. */
const cited = (doc: string): { noteId: Id; line: Id }[] => [...linksOf(fromJson<Doc>(doc, { type: 'doc' }))].flatMap((url) => {
  const [, noteId, query] = /^acai:\/note\/([^?]+)\?(.*)$/.exec(url) ?? [], line = new URLSearchParams(query).get('line')
  return noteId && line ? [{ noteId, line }] : []
})
/** What the model asked for: `base` is the text as it was shown to the model, `doc` the text in its place. */
export interface Proposal { noteId: Id; field: ChangeField; base: Doc; doc: Doc }

export const CHANGES_MIGRATION = {
  id: 'chat/003-changes',
  // the text goes away with the answer it came with and with its note, and the file is rewritten afterwards (see privacy/scrub.ts)
  sql: `CREATE TABLE chat_changes (
      id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      field TEXT NOT NULL, base TEXT NOT NULL, doc TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
    CREATE INDEX chat_changes_by_message ON chat_changes(message_id);
    CREATE INDEX chat_changes_by_note ON chat_changes(note_id);
    CREATE TABLE IF NOT EXISTS privacy_scrub (id INTEGER PRIMARY KEY CHECK (id = 1));
    CREATE TRIGGER privacy_scrub_chat_changes AFTER DELETE ON chat_changes BEGIN
      INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub); END;`,
}

/**
 * Changes to a note's text that an answer proposed. A proposal is only kept here: the note changes when the person accepts
 * it, and only while its text is still the one the proposal was made from.
 */
export class Changes {
  constructor(private ctx: Ctx, private tell: (id: Id) => void) {}

  /** One proposal for each text in an answer: asking again puts the newer one in its place. */
  propose(messageId: Id, p: Proposal): Id {
    const id = newId()
    this.ctx.db.tx(() => {
      this.ctx.db.run('DELETE FROM chat_changes WHERE message_id = :messageId AND note_id = :noteId AND field = :field', { messageId, noteId: p.noteId, field: p.field })
      this.ctx.db.run('INSERT INTO chat_changes (id, message_id, note_id, field, base, doc, created_at) VALUES (:id, :messageId, :noteId, :field, :base, :doc, :now)',
        { id, messageId, noteId: p.noteId, field: p.field, base: toJson(p.base), doc: toJson(p.doc), now: Date.now() })
    })
    return id
  }
  of(messageId: Id): NoteChange[] { return this.ctx.db.all<Row>('SELECT * FROM chat_changes WHERE message_id = :messageId ORDER BY created_at, rowid', { messageId }).filter((r) => r.state === 'accepted' || this.source(r) === 'here').map((r) => this.view(r)) }

  /** Puts the proposed text in the note, or `text` when the person changed it first. Answers which text of which note changed. */
  accept(id: Id, text?: string): Pick<Proposal, 'noteId' | 'field'> {
    const row = this.row(id)
    if (row.state !== 'open') throw new AppError('chat_change_done', 'This change was already answered.')
    // the conversation may have been open since before a line was deleted: it reads the proposals again
    if (this.source(row) !== 'here') { this.tell(id); throw sourceLost() }
    const { note, now } = this.now(row)
    if (note.trashedAt) throw trashed()
    const base = fromJson<Doc>(row.base, { type: 'doc' }), proposed = fromJson<Doc>(row.doc, { type: 'doc' })
    if (fingerprint(now) !== fingerprint(base)) throw new AppError('chat_change_late', 'The text changed after this was proposed.')
    const doc = text === undefined ? proposed : rebuild(text.replace(/\r\n/g, '\n'), proposed, { exact: true, parse: (md) => markdownToDoc(md, { breaks: true }), also: base })
    if (!docText(doc).trim()) throw new AppError('chat_change_empty', 'There is no text to put in the note.')
    this.ctx.db.tx(() => {
      this.put(note, row.field, doc, text === undefined ? new Set() : addressesIn(markdownToDoc(text)), proposed)
      this.ctx.db.run("UPDATE chat_changes SET state = 'accepted', doc = :doc WHERE id = :id", { id, doc: toJson(doc) })
    })
    this.tell(id)
    return { noteId: row.note_id, field: row.field }
  }
  refuse(id: Id): void {
    if (this.row(id).state !== 'open') throw new AppError('chat_change_done', 'This change was already answered.')
    this.ctx.db.run("UPDATE chat_changes SET state = 'refused' WHERE id = :id", { id })
    this.tell(id)
  }
  /** Takes the answer back: the proposal is open again, and a note it changed has its earlier text again, unless it was changed since. Null when no note changed. */
  reopen(id: Id): Pick<Proposal, 'noteId' | 'field'> | null {
    const row = this.row(id)
    this.ctx.db.tx(() => {
      if (row.state === 'accepted') {
        const { note, now } = this.now(row)
        if (note.trashedAt) throw trashed()
        if (fingerprint(now) !== fingerprint(fromJson<Doc | null>(row.doc, null))) throw new AppError('chat_undo_late', 'The text was changed since, so it was not taken out.')
        const base = fromJson<Doc>(row.base, { type: 'doc' })
        this.put(note, row.field, base, addressesIn(base), null)
      }
      this.ctx.db.run("UPDATE chat_changes SET state = 'open' WHERE id = :id", { id })
    })
    this.tell(id)
    return row.state === 'accepted' ? { noteId: row.note_id, field: row.field } : null
  }
  /** What is not in a note yet goes with its sources; while a deleted line can still come back, it is only not shown. */
  clean(threadId?: Id, expiring?: ReadonlySet<Id>): void {
    const held = heldLines(this.ctx)
    for (const r of this.ctx.db.all<Row>(`SELECT * FROM chat_changes WHERE state <> 'accepted' ${threadId ? 'AND message_id IN (SELECT id FROM chat_messages WHERE thread_id = :threadId)' : ''}`, threadId ? { threadId } : {})) {
      if (this.source(r, held, expiring) === 'gone') this.ctx.db.run('DELETE FROM chat_changes WHERE id = :id', { id: r.id })
    }
  }
  /** A deleted line that the note itself gives as a source says nothing about the proposal. */
  private source(r: Row, held = heldLines(this.ctx), expiring?: ReadonlySet<Id>): 'here' | 'held' | 'gone' {
    const had = new Set(cited(r.base).map((c) => c.line))
    const all = cited(r.doc).map((c) => (had.has(c.line) ? (anyRedacted(this.ctx.db, [c.line]) ? 'gone' : 'here') : sourceState(this.ctx, expiring?.has(c.noteId) ? NONE : held, c.noteId, [c.line], r.created_at)))
    return all.includes('gone') ? 'gone' : all.includes('held') ? 'held' : 'here'
  }

  private put(note: NoteDetail, field: ChangeField, doc: Doc, own: Set<string>, proposed: Doc | null): void {
    if (field === 'aiDoc') { this.ctx.use('enhance').replace(note.id, doc); return }
    const notes = this.ctx.use('notes')
    notes.rewrite(note.id, doc)
    // an address only the proposal had was not typed by the person, so it must not become one they trust
    const typed = typedAddresses(note), offered = proposed ? addressesIn(proposed) : new Set<string>()
    const fromAi = [...addressesIn(doc)].filter((url) => !typed.has(url) && (offered.has(url) || !own.has(url)))
    if (fromAi.length) notes.update(note.id, { meta: { ...note.meta, fromAi: [...new Set([...(note.meta.fromAi ?? []) as string[], ...fromAi])] } })
  }
  private now(row: Row): { note: NoteDetail; now: Doc | null } { const note = this.ctx.use('notes').get(row.note_id); return { note, now: note[row.field] } }
  private row(id: Id): Row {
    const row = this.ctx.db.get<Row>('SELECT * FROM chat_changes WHERE id = :id', { id })
    if (!row) throw new AppError('chat_change_gone', 'This change no longer exists.')
    return row
  }
  private view(r: Row): NoteChange {
    const { note, now } = this.now(r), doc = fromJson<Doc | null>(r.doc, null), base = fromJson<Doc | null>(r.base, null)
    const read = (d: Doc | null) => dropSources(docToMarkdown(d))
    return { id: r.id, noteId: r.note_id, title: note.title, field: r.field, state: r.state, late: r.state !== 'refused' && (!!note.trashedAt || fingerprint(now) !== fingerprint(r.state === 'open' ? base : doc)), before: read(base), after: read(doc), old: base, new: doc }
  }
}

// ---- from what a model wrote to a text for a note

const REF = /^(\s*(?:(?:[-*+]|\d+[.)])\s+)?)\[\d+\.[NR]\d+(?:\.(\d+))?\] ?/
const IMAGE = /^!\[[^\]]*\]\(acai-file:[^)\s]+\)$/
/**
 * The text a model wrote, as a document. The model saw the note as numbered lines, so numbers it copied are taken off and
 * each line is a paragraph; `[[1.4]]` becomes a link to what was said for the AI notes, and goes for the person's own.
 * What it left as it was is the same block as before.
 */
export function written(markdown: string, o: { field: ChangeField; note: Pick<NoteDetail, 'id' | 'userDoc' | 'aiDoc' | 'meta'>; lines: Map<string, Line> }): Doc {
  const base = o.note[o.field], old = docToMarkdown(base)
  const sources = new Map([...o.lines].filter(([, l]) => l.noteId === o.note.id && l.startMs !== null))
  // a line of the AI notes given as a source stands for the sources that line has
  const had = new Map<string, string>()
  if (o.field === 'aiDoc') {
    const n = [...o.lines.values()].find((l) => l.noteId === o.note.id)?.ref.split('.')[0]
    for (const [i, l] of old.split('\n').filter((x) => dropSources(x).trim()).entries()) had.set(`${n}.R${i + 1}`, [...l.matchAll(/\[[^\]\n]*\]\(acai:\/note\/[^)]*\)/g)].map((m) => m[0]).join(' '))
    for (const [ref, l] of o.lines) if (had.get(whole(ref))) sources.set(ref, l)
  }
  // a line of the note may begin with what looks like a number of these
  const own = new Set(inert(dropSources(old)).split('\n').filter((l) => REF.test(l)))
  const lines: string[] = []
  for (const l of markdown.replace(/\r\n/g, '\n').split('\n')) {
    // a long line was shown in pieces, each with a number
    if (own.has(l)) lines.push(l)
    else if (Number(REF.exec(l)?.[2]) > 1 && lines.length) lines[lines.length - 1] += l.replace(REF, ''); else lines.push(l.replace(REF, '$1'))
  }
  const shown = inert(old), images = new Set(old.split('\n').map((l) => l.trim()).filter((l) => IMAGE.test(l)))
  // the model saw these signs in place of the ones that open a tag, or a quote
  const signs = (l: string): string => (!/[‹›]/.test(old) ? l.replace(/‹/g, '<').replace(/›/g, '>') : /^>/m.test(old) ? l.replace(/^(?:› ?)+/, (s) => s.replace(/›/g, '>')) : l)
  const parse = (part: string): Doc => {
    let code = false
    const md = part.split('\n').map(signs).flatMap((l, i, all) => {
      if (l.startsWith('```')) code = !code
      const next = all[i + 1], quote = /^(?:> ?)*/.exec(l)![0], after = next === undefined ? '' : /^(?:> ?)*/.exec(next)![0]
      if (code || next === undefined || quote.trimEnd() !== after.trimEnd() || !isPlain(l.slice(quote.length)) || !isPlain(next.slice(after.length))) return [l]
      return shown.includes(inert(`${l.trimEnd()}  \n${next.trimEnd()}`)) ? [`${l.trimEnd()}  `] : [l, quote.trimEnd()]
    }).map((l) => (images.has(l.trim()) ? l : tidyLinks(l))).join('\n')
    return markdownToDoc(linkPointers(md, o.field === 'aiDoc' ? sources : new Map<string, Line>(), (l) => had.get(whole(l.ref)) || `[${l.label}](${l.href})`))
  }
  const allowed = new Set([...typedAddresses({ userDoc: o.note.userDoc, meta: o.note.meta }), ...(base ? linksOf(base) : []), ...[...sources.values()].map((l) => l.href)])
  return onlyLinksTo(rebuild(lines.join('\n'), base, { parse }), allowed)
}

/** `1.R3.2`, a piece of a line, as `1.R3` */
const whole = (ref: string): string => ref.split('.').slice(0, 2).join('.')
