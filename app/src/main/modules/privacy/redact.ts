import type { NoteDetail } from '@shared/contracts/notes'
import type { Doc } from '@shared/types'
import type { Db } from '../../core/db'
import { fingerprint } from '../../fingerprint'
import { createMask } from './mask'

/** Takes personal data out of a stored transcript, and out of what was copied from it. */

export type Lang = 'pt-BR' | 'en'

type Kind = 'CPF' | 'CARD' | 'PHONE' | 'EMAIL'
interface Value { kind: Kind; value: string }

const LABELS: Record<'pt' | 'en', Record<Kind, string>> = {
  pt: { CPF: '[CPF]', CARD: '[cartão]', PHONE: '[telefone]', EMAIL: '[e-mail]' },
  en: { CPF: '[CPF]', CARD: '[card]', PHONE: '[phone]', EMAIL: '[email]' },
}
const labels = (lang: Lang): Record<Kind, string> => LABELS[lang === 'en' ? 'en' : 'pt']

/** what a person typed that looks like a marker is their text, not a value */
const LITERAL = /^\[[a-z]+\\?_\d+\]$/i
const TOKEN = /\[(EMAIL|CARD|CPF|PHONE)_\d+\]/g

/** A line as the mask reads it, once: the values in it, and the line with any of them swapped. */
function mark(line: string): { values: Value[]; fill(swap: (value: Value) => string | null): string } {
  const mask = createMask(), found = new Map<string, Value>(), values: Value[] = []
  // with no digit and no @ there is nothing the mask looks for
  const out = /[\d@]/.test(line) ? mask.hide(line) : line
  for (const [token, kind] of out.matchAll(TOKEN)) {
    const value = mask.show(token)
    if (LITERAL.test(value)) continue
    found.set(token, { kind: kind as Kind, value })
    values.push(found.get(token)!)
  }
  return { values, fill: (swap) => (out === line ? line : out.replace(TOKEN, (token) => { const v = found.get(token); return v ? swap(v) ?? v.value : mask.show(token) })) }
}

/** A line without what the mask takes for personal data, and the values that left it. */
export function redactText(text: string, lang: Lang): { text: string; values: Value[] } {
  const line = mark(text)
  return { text: line.fill((v) => labels(lang)[v.kind]), values: line.values }
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** between two digits of one number, however it was written again, bold and italics included */
const GAP = String.raw`[\s.,()/*_~-]{0,4}`
const spelled = (digits: string): string => [...digits].join(GAP)

/** A Brazilian number apart from the country code, a leading zero and the area code, which a copy may leave out. */
function phone(value: string): { area: string; local: string } {
  let digits = value.replace(/\D/g, '')
  if (digits.length >= 12 && digits.startsWith('55')) digits = digits.slice(2)
  // no area code has a zero in it, which tells "011 …" from "0800 …"
  if (/^0[1-9][1-9]\d{8,9}$/.test(digits)) digits = digits.slice(1)
  return /^[1-9][1-9]\d{8,9}$/.test(digits) ? { area: digits.slice(0, 2), local: digits.slice(2) } : { area: '', local: digits }
}

/** One value however it was written: what the person ticks or leaves. */
export function valueId({ kind, value }: Value): string {
  if (kind === 'EMAIL') return `${kind}:${value.toLowerCase()}`
  return `${kind}:${kind === 'PHONE' ? phone(value).local : value.replace(/\D/g, '')}`
}

/** A number is found again in any grouping, with or without the country and area codes; an address in any case. */
function pattern({ kind, value }: Value): RegExp {
  // the dot that ends a sentence is not more of the address, the one before "br" is
  // underscores before it are italics, unless more of an address is before them
  if (kind === 'EMAIL') return new RegExp(`(?<![\\p{L}\\p{N}.%+-]_*)${escaped(value)}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, 'giu')
  let body = spelled(value.replace(/\D/g, ''))
  if (kind === 'PHONE') {
    const { area, local } = phone(value)
    body = area ? `(?:(?:\\+?${spelled('55')}${GAP})?(?:0${GAP})?${spelled(area)}${GAP})?${spelled(local)}` : spelled(local)
  }
  return new RegExp(`(?<![\\p{L}\\p{N}])[+(]{0,2}${body}(?![\\p{L}\\p{N}])`, 'gu')
}

/** Markdown writes a sign that is only text with a backslash before it. */
const ESCAPED = /\\([!-/:-@[-`{-~])/g
interface Span { from: number; to: number; id: string; label: string }

/**
 * Where those values are in a text, read as it shows: without the backslashes of Markdown, which go away with a value.
 * One expression for them all, so that a text is read once however many there are.
 */
function finder(values: Value[], lang: Lang): (text: string) => Span[] {
  // the longest first: where two begin at one place, the whole number is taken and not its head
  const sorted = [...values].sort((a, b) => b.value.length - a.value.length)
  const each = [...new Map(sorted.map((v) => [pattern(v).source, { id: valueId(v), label: labels(lang)[v.kind] }])).entries()]
  const all = each.length ? new RegExp(each.map(([source]) => `(${source})`).join('|'), 'giu') : null
  return (text) => {
    if (!all || !/[\d@]/.test(text)) return []
    // where a backslash was, counted without the ones before it
    const cuts: number[] = []
    const plain = text.includes('\\') ? text.replace(ESCAPED, (_all, sign: string, at: number) => { cuts.push(at - cuts.length); return sign }) : text
    let passed = 0
    return [...plain.matchAll(all)].map((m) => {
      while (cuts[passed]! < m.index) passed++
      const from = m.index + passed
      while (cuts[passed]! < m.index + m[0].length) passed++
      const [, value] = each[m.findIndex((group, i) => i > 0 && group !== undefined) - 1]!
      return { from, to: m.index + m[0].length + passed, ...value }
    })
  }
}

const splice = (text: string, spans: Span[]): string => {
  let out = '', last = 0
  for (const s of spans) { out += text.slice(last, s.from) + s.label; last = s.to }
  return out + text.slice(last)
}

interface Piece { type: 'text'; text: string }
const isText = (node: unknown): node is Piece => !!node && typeof node === 'object' && (node as Piece).type === 'text' && typeof (node as Piece).text === 'string'

/** Text nodes that follow one another, as when part of a number is bold: what is found runs across them. */
function across(pieces: Piece[], find: (text: string) => Span[]): Piece[] {
  let texts = pieces.map((p) => p.text)
  for (const { from, to, label } of find(texts.join('')).reverse()) {
    let at = 0
    texts = texts.map((text) => {
      const start = at
      at += text.length
      if (at <= from || start >= to) return text
      // the marker goes where the value began, and the rest of it goes away
      return text.slice(0, Math.max(0, from - start)) + (start <= from ? label : '') + text.slice(to - start)
    })
  }
  return pieces.map((p, i) => ({ ...p, text: texts[i]! })).filter((p) => p.text)
}

/** Removes those values from any stored cell: plain text, or JSON, where only the strings are touched. */
export function cleaner(values: Value[], lang: Lang): <T>(cell: T) => T {
  const find = finder(values, lang)
  const plain = (s: string): string => splice(s, find(s))
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return plain(v)
    if (Array.isArray(v)) {
      const out: unknown[] = []
      for (let i = 0; i < v.length;) {
        let end = i
        while (end < v.length && isText(v[end])) end++
        if (end === i) { out.push(walk(v[i])); i++; continue }
        for (const piece of across(v.slice(i, end) as Piece[], find)) out.push(piece)
        i = end
      }
      return out
    }
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v
  }
  return <T>(cell: T): T => {
    if (typeof cell !== 'string') return walk(cell) as T
    if (/^\s*[[{]/.test(cell)) {
      let parsed: unknown
      try { parsed = JSON.parse(cell) } catch { return plain(cell) as T }
      const out = JSON.stringify(walk(parsed))
      return (out === JSON.stringify(parsed) ? cell : out) as T
    }
    return plain(cell) as T
  }
}

/**
 * Where words taken from notes are kept, column by column: what is beside them (who a message goes to, the account it goes
 * from, the program that asked) is not note text, and changing it would break it.
 * With a note column the table's rows belong to one note; without one they may quote any.
 * The note's other transcripts (`transcript_again`) are not here: `recording` cleans them itself, see `amend`.
 */
const COPIES: [table: string, noteColumn: string | null, words: string[]][] = [
  ['note_versions', 'note_id', ['doc', 'text']], ['enhance_state', 'note_id', ['pending', 'instructions']],
  ['own_versions', 'note_id', ['doc', 'put']], ['own_note_versions', 'note_id', ['doc', 'text']],
  ['around_followups', 'note_id', ['data']], ['api_changes', 'note_id', ['what', 'other']],
  ['chat_changes', 'note_id', ['base', 'doc']], ['tasks', 'note_id', ['title']],
  ['chat_threads', null, ['title']], ['chat_messages', null, ['content', 'citations', 'meta']],
  ['around_briefs', null, ['data']], ['deliveries', 'note_id', ['written']], ['api_requests', null, ['words', 'filters']],
]

export interface Cell { table: string; key: Record<string, unknown>; column: string; before: string; after: string }
export interface Line { id: string; startMs: number; before: string; after: string }
/** One value found in the transcript, with the lines it is in as each would read without it. */
export interface Found { id: string; kind: Kind; text: string; lines: Line[]; /** its lines that are kept out of sight */ hidden: number }
export interface Plan {
  found: Found[]
  /** the lines that change */
  lines: Line[]
  cells: Cell[]
  /** the note's own text that changes, as it was and as it will be */
  note: { before: NotePatch; after: NotePatch } | null
  /** removes the chosen values from other text */
  clean: <T>(cell: T) => T
}
type NotePatch = Partial<Pick<NoteDetail, 'title' | 'userDoc' | 'aiDoc' | 'meta'>>

const quoted = (name: string): string => `"${name.replace(/"/g, '""')}"`
const has = (db: Db, table: string): boolean => !!db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = :table", { table })

/**
 * What taking the personal data out of a note's transcript would change. Nothing is written.
 * `chosen` are the ids of the values to remove; without it, all that are found. `list` is for showing them one by one.
 */
export function planRedaction(db: Db, note: NoteDetail, lang: Lang, chosen?: ReadonlySet<string>, list = true): Plan {
  const rows = db.all<{ id: string; startMs: number; text: string; hidden: number }>('SELECT id, start_ms AS startMs, text, hidden OR redacted AS hidden FROM segments WHERE note_id = :id ORDER BY start_ms, rowid', { id: note.id })
  const read = rows.map((row) => ({ row, ...mark(row.text) }))
  const values = read.flatMap((line) => line.values)
  /** a line without the values named: what the mask finds, and then the same ones written another way */
  const without = (line: (typeof read)[number], ids: ReadonlySet<string>, find: (text: string) => Span[]): string => {
    const text = line.fill((v) => (ids.has(valueId(v)) ? labels(lang)[v.kind] : null))
    return splice(text, find(text))
  }

  const found: Found[] = []
  if (list) {
    const byId = new Map<string, Value[]>()
    for (const v of values) byId.set(valueId(v), [...byId.get(valueId(v)) ?? [], v])
    const each = new Map([...byId].map(([id, mine]) => {
      const entry: Found = { id, kind: mine[0]!.kind, text: mine[0]!.value, lines: [], hidden: 0 }
      found.push(entry)
      return [id, { entry, only: new Set([id]), find: finder(mine, lang) }] as const
    }))
    const any = finder(values, lang)
    // only the values a line may hold are tried on it
    for (const line of read) {
      for (const id of new Set([...line.values.map(valueId), ...any(line.row.text).map((s) => s.id)])) {
        const { entry, only, find } = each.get(id)!, after = without(line, only, find)
        if (after === line.row.text) continue
        if (line.row.hidden) entry.hidden++
        else entry.lines.push({ id: line.row.id, startMs: line.row.startMs, before: line.row.text, after })
      }
    }
  }

  const ids = chosen ?? new Set(values.map(valueId)), taken = values.filter((v) => ids.has(valueId(v)))
  const clean = cleaner(taken, lang), lines: Line[] = [], cells: Cell[] = []
  if (!taken.length) return { found, lines, cells, note: null, clean }

  // every line: one that only repeats a number without its area code is not found by itself
  const find = finder(taken, lang)
  for (const line of read) {
    const row = line.row, after = without(line, ids, find)
    if (after === row.text) continue
    lines.push({ id: row.id, startMs: row.startMs, before: row.text, after })
    cells.push({ table: 'segments', key: { id: row.id }, column: 'text', before: row.text, after })
  }
  for (const [table, noteColumn, words] of COPIES) {
    if (!has(db, table)) continue
    const columns = db.all<{ name: string; pk: number }>(`PRAGMA table_info(${quoted(table)})`)
    const keys = columns.filter((c) => c.pk).map((c) => c.name)
    const texts = words.filter((w) => columns.some((c) => c.name === w))
    if (!keys.length || !texts.length) continue
    const rows = db.all<Record<string, unknown>>(`SELECT ${[...keys, ...texts].map(quoted).join(', ')} FROM ${quoted(table)}${noteColumn ? ` WHERE ${quoted(noteColumn)} = :id` : ''}`, noteColumn ? { id: note.id } : {})
    for (const row of rows) {
      for (const column of texts) {
        const before = row[column]
        if (typeof before !== 'string') continue
        const after = clean(before)
        if (after !== before) cells.push({ table, key: Object.fromEntries(keys.map((k) => [k, row[k]])), column, before, after })
      }
    }
  }

  const before: NotePatch = {}, after: NotePatch = {}
  for (const field of ['title', 'userDoc', 'aiDoc', 'meta'] as const) {
    const next = clean(note[field])
    if (JSON.stringify(next) === JSON.stringify(note[field])) continue
    Object.assign(before, { [field]: note[field] })
    Object.assign(after, { [field]: next })
  }
  return { found, lines, cells, note: Object.keys(after).length ? { before, after } : null, clean }
}

/**
 * What the notes writer remembers of its own text, so that it goes on telling it from the person's: without this, a note
 * it wrote would look edited by hand and never be written again.
 */
export function fingerprints(db: Db, noteId: string, note: Plan['note'], cells: Cell[]): Cell[] {
  const out: Cell[] = [], print = (doc: string): string => { try { return fingerprint(JSON.parse(doc) as Doc) } catch { return '' } }
  const follow = (table: string, key: Record<string, unknown>, column: string, held: string | null | undefined, before: string, after: string): void => {
    if (held && before && held === before && after !== before) out.push({ table, key, column, before, after })
  }
  if (note?.after.aiDoc && has(db, 'enhance_state')) {
    const row = db.get<{ written: string; last: string }>('SELECT written, last FROM enhance_state WHERE note_id = :noteId', { noteId })
    const before = fingerprint(note.before.aiDoc ?? null), after = fingerprint(note.after.aiDoc)
    for (const column of ['written', 'last'] as const) follow('enhance_state', { note_id: noteId }, column, row?.[column], before, after)
  }
  if (has(db, 'enhance_versions')) {
    for (const c of cells) {
      if (c.table !== 'note_versions' || c.column !== 'doc') continue
      const row = db.get<{ written: string }>('SELECT written FROM enhance_versions WHERE version_id = :id', { id: c.key['id'] as string })
      follow('enhance_versions', { version_id: c.key['id'] }, 'written', row?.written, print(c.before), print(c.after))
    }
  }
  return out
}

/** Writes each cell, only where it still holds what was expected; `back` puts the old words in again. */
export function writeCells(db: Db, cells: Cell[], back = false): void {
  db.tx(() => {
    for (const c of cells) {
      const keys = Object.keys(c.key)
      db.run(`UPDATE ${quoted(c.table)} SET ${quoted(c.column)} = :next WHERE ${keys.map((k, i) => `${quoted(k)} = :k${i}`).join(' AND ')} AND ${quoted(c.column)} = :now`,
        { next: back ? c.before : c.after, now: back ? c.after : c.before, ...Object.fromEntries(keys.map((k, i) => [`k${i}`, c.key[k] as string])) })
    }
  })
}
