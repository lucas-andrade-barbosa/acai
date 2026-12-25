import { MARK_CLOSE, MARK_OPEN, type SearchHit } from '@shared/contracts/library'
import { docToMarkdown } from '@shared/doc'
import { withoutSources } from '@shared/sources'
import { clock } from '@shared/text'
import type { ChatScope, Id } from '@shared/types'
import type { Db } from '../../core/db'
import type { Services } from '../../core/module'
import type { LibraryService } from '../../services'
import type { Lang } from '../../language'
import { sampleSql } from '../notes/sample'
import { words } from './words'

export interface SearchFilter { noteIds?: Id[]; folderId?: Id; tagId?: Id; personId?: Id; companyId?: Id; from?: number; to?: number; noSample?: boolean }
type Hit = ReturnType<LibraryService['search']>[number]
interface NoteHit { id: string; snippet: string }
interface SegmentHit { id: string; note_id: string; start_ms: number; speaker: string | null; source: string; snippet: string }
type Row = Omit<SegmentHit, 'snippet'> & { row: number; text: string }

/** Words that match almost everything; left out when a question is searched word by word. */
const COMMON = new Set(('a o as os ao aos um uma uns umas de do da dos das em no na nos nas por pelo pela pelos pelas para pra com sem que quem qual quais quando onde como e ou se foi ser são é ele ela eles elas eu nós você sobre mais me meu minha nosso nossa isso este esta esse essa the an of in on at to for with by and or is are was were be been it this that these those what who which when where how why did do does i we you he she they my our your about from').split(' ').map(plain))
function plain(w: string): string { return w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase() }
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu
/** a longer query would hold the app up */
const MOST_WORDS = 16
/** The different words of a query. Text pasted from some programs carries accents as separate characters. A long query keeps the words that say something. */
function tokens(query: string): string[] {
  const all = [...new Map((query.normalize('NFC').match(WORD) ?? []).map((w) => [plain(w), w])).values()]
  if (all.length <= MOST_WORDS) return all
  const useful = meaningful(all)
  return (useful.length ? useful : all).slice(0, MOST_WORDS)
}
const meaningful = (words: string[]): string[] => words.filter((w) => !COMMON.has(plain(w)))

/** One word, or the words between quotes, which have to follow each other. `open`: the last word may be unfinished. */
interface Term { words: string[]; open: boolean }
/** Very short words must match whole; from three letters on they may be unfinished. */
const single = (w: string): Term => ({ words: [w], open: w.length > 2 })
const quote = (t: Term): string => `"${t.words.join(' ')}"${t.open ? '*' : ''}`
/** For what is searched word by word: words like "de" only count when there are no others. */
const wanted = (words: string[]): Term[] => { const useful = meaningful(words); return (useful.length ? useful : words).map(single) }

/** What was typed in the search box: the terms a note must have, and the small words that only help to put the best first. */
interface Asked { must: Term[]; small: Term[]; /** the last word is so short that it may be only the beginning of one */ begun: boolean }
function asked(query: string): Asked {
  const phrases: Term[] = [], loose: string[] = []
  let last = ''
  for (const [, inside, end, outside] of query.normalize('NFC').matchAll(/["“”„«»]([^"“”„«»]*)(["“”„«»]|$)|([^"“”„«»]+)/g)) {
    const words: string[] = (inside ?? outside)!.match(WORD) ?? []
    last = ''
    if (inside === undefined) { loose.push(...words); last = words.at(-1) ?? ''; continue }
    // a quote still being typed: its last word counts from three letters on
    if (!end && words.length > 1 && words.at(-1)!.length < 3) words.pop()
    if (words.length) phrases.push({ words: words.slice(0, MOST_WORDS), open: !end && words.at(-1)!.length > 2 })
  }
  const all = [...new Map(loose.map((w) => [plain(w), w])).values()], useful = meaningful(all)
  const must = [...phrases, ...useful.map(single)], small = all.filter((w) => !useful.includes(w)).map(single)
  const begun = (terms: Term[]) => !!last && last.length < 3 && terms.length <= MOST_WORDS && terms.at(-1)!.words[0] === last
  if (!must.length) return { must: small.slice(0, MOST_WORDS), small: [], begun: begun(small) }
  return { must: must.slice(0, MOST_WORDS), small: small.slice(0, Math.max(0, MOST_WORDS - must.length)), begun: begun(must) }
}

const LONGEST = 24
/** Where the words of a text are, and for each term which of them it covers. */
function look(text: string, terms: Term[]): { words: RegExpMatchArray[]; hit: boolean[]; times: number[] } {
  const words = [...text.matchAll(WORD)], folded = words.map(([w]) => plain(w)), hit = words.map(() => false)
  const times = terms.map((t) => {
    const parts = t.words.map(plain)
    let n = 0
    for (let i = 0; i + parts.length <= folded.length; i++) {
      if (!parts.every((p, k) => (t.open && k === parts.length - 1 ? folded[i + k]!.startsWith(p) : folded[i + k] === p))) continue
      n++
      for (let k = 0; k < parts.length; k++) hit[i + k] = true
    }
    return n
  })
  return { words, hit, times }
}
/** The part of a line around the first word found, with every word found marked. Asking SQLite for it would run the whole match again for each line. */
function excerpt(text: string, terms: Term[]): string {
  const { words: all, hit } = look(text, terms)
  const from = all.length > LONGEST ? Math.max(0, Math.min(hit.indexOf(true) - 6, all.length - LONGEST)) : 0
  const to = Math.min(all.length, from + LONGEST)
  let at = from ? all[from]!.index! : 0, out = from ? '…' : ''
  for (let i = from; i < to; i++) if (hit[i]) {
    const start = all[i]!.index!, end = start + all[i]![0].length
    out += text.slice(at, start) + MARK_OPEN + text.slice(start, end) + MARK_CLOSE
    at = end
  }
  return to < all.length ? `${out}${text.slice(at, all[to - 1]!.index! + all[to - 1]![0].length)}…` : out + text.slice(at)
}

const strip = (s: string): string => s.replaceAll(MARK_OPEN, '').replaceAll(MARK_CLOSE, '')

/** how far down the ranking to look for other notes */
const MOST_LINES = 20_000
/** up to this many lines are read one by one instead of through the index; reading them takes well under a tenth of a second */
const FEW_LINES = 8000
/** for words that are not all in one place: how many lines of each are listed, and how many notes and lines are then looked at */
const APART = { listed: 5000, notes: 200, lines: 4000 }

export class Library implements LibraryService {
  constructor(private db: Db, private notes: () => Services['notes'], private lang: () => Lang) {}

  /** For prompts and tools. Looks for all the words first, then for any of the meaningful ones, so a whole question also finds something. */
  search(query: string, opts: { scope?: ChatScope; limit?: number; noSample?: boolean } = {}): Hit[] {
    const limit = opts.limit ?? 20
    const filter = { ...scopeFilter(opts.scope), ...(opts.noSample ? { noSample: true } : {}) }
    const all = tokens(query)
    if (!all.length) return []
    const found = this.ranked(all, 'AND', filter, limit)
    const useful = meaningful(all)
    if (found.length || !useful.length) return found
    return this.ranked(useful, 'OR', filter, limit)
  }

  /**
   * For the search page and the palette: one row per note. Words like "de" are not required, words between quotes must be as written,
   * and a last word of one or two letters, probably unfinished, never leaves the list empty.
   */
  find(query: string, filter: SearchFilter, limit: number): SearchHit[] {
    const { must, small, begun } = asked(query)
    let hits = new Map<Id, Omit<SearchHit, 'note'>>()
    if (!must.length) {
      if (query.trim() || !Object.values(filter).some((v) => v !== undefined)) return []
      const { where, params } = conditions(filter)
      for (const r of this.db.all<{ id: string }>(`SELECT n.id FROM notes n WHERE ${where} ORDER BY n.created_at DESC, n.id DESC LIMIT :limit`, { ...params, limit })) hits.set(r.id, { snippet: '', passages: [] })
    } else {
      hits = this.having(must, small, begun, filter, limit)
      if (!hits.size && begun && must.length > 1) hits = this.having(must.slice(0, -1), small, false, filter, limit)
    }
    return this.notes().summary([...hits.keys()].slice(0, limit)).map((note) => ({ note, ...hits.get(note.id)! }))
  }
  private having(must: Term[], small: Term[], begun: boolean, filter: SearchFilter, limit: number): Map<Id, Omit<SearchHit, 'note'>> {
    const hits = new Map<Id, Omit<SearchHit, 'note'>>()
    // among titles and notes the best of every beginning can be found; among the lines of all transcripts "a…" would take too long
    const inText = begun ? must.with(-1, { ...must.at(-1)!, open: true }) : must
    const all = inText.map(quote)
    for (const h of this.inNotes(small.length ? `${all.join(' AND ')} AND (${[...all, ...small.map(quote)].join(' OR ')})` : all.join(' AND '), filter, limit)) hits.set(h.id, { snippet: h.snippet, passages: [] })
    const add = (s: SegmentHit) => {
      const hit = hits.get(s.note_id) ?? { snippet: '', passages: [] }
      hit.passages.push({ segmentId: s.id, startMs: s.start_ms, speaker: s.speaker, snippet: s.snippet })
      hits.set(s.note_id, hit)
    }
    this.inTranscripts(must, 'AND', filter, { notes: limit, perNote: 3 }).forEach(add)
    if (hits.size < limit && must.length > 1) this.apart(must, inText, filter, limit - hits.size, new Set(hits.keys())).forEach(add)
    // nothing has it as a word: the newest lines with a word that begins so
    if (!hits.size && begun && must.length === 1) this.inTranscripts(inText, 'AND', filter, { notes: limit, perNote: 3 }).forEach(add)
    return hits
  }

  markdown(noteId: Id, parts: { people?: boolean; userNotes?: boolean; aiNotes?: boolean; transcript?: boolean }): string {
    const n = this.notes().get(noteId)
    const w = words[this.lang()]
    const when = new Date(n.startedAt ?? n.createdAt).toLocaleString(this.lang(), { dateStyle: 'long', timeStyle: 'short' })
    // someone known only by an address is shown by the part before the @
    const people = parts.people ? n.people.map((p) => p.name.split('@')[0]).join(', ') : ''
    const out = [`# ${n.title.replace(/\s+/g, ' ').trim() || w.untitled}`, [when, people].filter(Boolean).join(' · ')]
    const section = (title: string, body: string) => { if (body.trim()) out.push(`## ${title}`, body) }
    if (parts.aiNotes) section(w.aiNotes, docToMarkdown(n.aiDoc && withoutSources(n.aiDoc)))
    if (parts.userNotes) section(w.myNotes, docToMarkdown(n.userDoc && withoutSources(n.userDoc)))
    if (parts.transcript) {
      const rows = this.db.all<{ start_ms: number; speaker: string | null; source: string; text: string }>('SELECT start_ms, speaker, source, text FROM segments WHERE note_id = :noteId AND final = 1 AND redacted = 0 AND hidden = 0 ORDER BY start_ms', { noteId })
      const lines: string[] = []
      let last = ''
      for (const r of rows) {
        const who = r.speaker ?? (r.source === 'mic' ? w.me : w.them)
        if (who === last) lines[lines.length - 1] += ` ${r.text.trim()}`
        else lines.push(`**${who}** (${clock(r.start_ms)}): ${r.text.trim()}`)
        last = who
      }
      section(w.transcript, lines.join('\n\n'))
    }
    return `${out.join('\n\n')}\n`
  }

  /** Notes and transcript lines come from two indexes whose scores cannot be compared, so they are merged by position. */
  private ranked(words: string[], join: 'AND' | 'OR', filter: SearchFilter, limit: number): Hit[] {
    const notes = this.inNotes(words.map((w) => quote(single(w))).join(` ${join} `), filter, limit).map((h, i): Hit => ({ noteId: h.id, segmentId: null, startMs: null, snippet: strip(h.snippet), score: 1.2 / (i + 1) }))
    const spoken = this.inTranscripts(wanted(words), join, filter, { notes: limit, perNote: filter.noteIds?.length === 1 ? limit : 5 }).slice(0, limit).map((s, i): Hit => ({ noteId: s.note_id, segmentId: s.id, startMs: s.start_ms, snippet: strip(s.snippet), score: 1 / (i + 1) }))
    return [...notes, ...spoken].sort((a, b) => b.score - a.score).slice(0, limit)
  }
  // In both queries the index is the outer loop (CROSS JOIN) and gives rows already in order, so scoring, joins and snippets
  // stop at the limit. Sorting by anything else would build a snippet for every match, which takes minutes on a large library.
  private inNotes(match: string, filter: SearchFilter, limit: number): NoteHit[] {
    const { where, params } = conditions(filter)
    return this.db.all<NoteHit>(`SELECT n.id, snippet(notes_fts, -1, :open, :close, '…', 24) AS snippet FROM notes_fts CROSS JOIN notes n ON n.rowid = notes_fts.rowid
      WHERE notes_fts MATCH :match AND rank MATCH 'bm25(8.0, 2.0, 2.0)' AND ${where} ORDER BY rank LIMIT :limit`, { ...params, match, limit, open: MARK_OPEN, close: MARK_CLOSE })
  }
  /** The best lines first, a few per note, so one long conversation about the subject does not hide the other notes. */
  private inTranscripts(terms: Term[], join: 'AND' | 'OR', filter: SearchFilter, most: { notes: number; perNote: number }): SegmentHit[] {
    const { where, params } = conditions(filter)
    // only words like "de", or a beginning of one or two letters: they are in most lines, and the newest lines are as good as any
    const begins = terms.some((t) => t.open && t.words.length === 1 && t.words[0]!.length < 3)
    const useful = !begins && terms.some((t) => t.words.length > 1 || !COMMON.has(plain(t.words[0]!)))
    const lines = this.fewLines(terms, join, filter, begins) ?? this.db.raw.prepare(`SELECT s.rowid AS row, s.note_id FROM segments_fts CROSS JOIN segments s ON s.rowid = segments_fts.rowid CROSS JOIN notes n ON n.id = s.note_id
      WHERE segments_fts MATCH :match AND s.redacted = 0 AND s.hidden = 0 AND ${where} ORDER BY ${useful ? 'rank' : 'segments_fts.rowid DESC'} LIMIT ${useful ? MOST_LINES : MOST_LINES / 10}`).iterate({ ...params, match: terms.map(quote).join(` ${join} `) }) as Iterable<{ row: number; note_id: string }>
    const perNote = new Map<string, number>(), rows: number[] = []
    for (const { row, note_id } of lines) {
      const n = perNote.get(note_id) ?? 0
      if (n < most.perNote) { rows.push(row); perNote.set(note_id, n + 1) }
      if (perNote.size >= most.notes || rows.length >= most.notes * most.perNote || (filter.noteIds?.length === 1 && rows.length >= most.perNote)) break
    }
    const byRow = new Map(this.lines(rows).map((l) => [l.row, l]))
    return rows.flatMap((r) => { const l = byRow.get(r); return l ? hitOf(l, terms) : [] })
  }
  /**
   * The same lines when a filter leaves few of them: reading those is quicker than ranking every match in the library and dropping most.
   * They are scored like the index does (BM25); equal ones come from the newest note first. Null when there are too many to read, unless `newest` says that the newest will do.
   */
  private fewLines(terms: Term[], join: 'AND' | 'OR', filter: SearchFilter, newest: boolean): { row: number; note_id: string }[] | null {
    if (!Object.values(filter).some((v) => v !== undefined)) return null
    const { where, params } = conditions(filter)
    const from = `FROM notes n CROSS JOIN segments s ON s.note_id = n.id AND s.redacted = 0 AND s.hidden = 0 WHERE ${where}`
    if (!newest && this.db.get<{ n: number }>(`SELECT count(*) AS n FROM (SELECT 1 ${from} LIMIT ${FEW_LINES + 1})`, params)!.n > FEW_LINES) return null
    const starts = terms.map((t) => plain(t.words[0]!))
    const found: { row: number; note_id: string; times: number[]; size: number }[] = []
    let size = 0, count = 0
    for (const l of this.db.all<{ row: number; note_id: string; text: string }>(`SELECT s.rowid AS row, s.note_id, s.text ${from} ORDER BY n.created_at DESC, n.id, s.start_ms LIMIT ${FEW_LINES}`, params)) {
      size += l.text.length; count++
      const text = plain(l.text)
      if (!starts[join === 'AND' ? 'every' : 'some']((w) => text.includes(w))) continue
      const { times } = look(l.text, terms)
      if (times[join === 'AND' ? 'every' : 'some']((n) => n > 0)) found.push({ row: l.row, note_id: l.note_id, times, size: l.text.length })
    }
    const weight = terms.map((_, i) => { const n = found.filter((l) => l.times[i]).length; return Math.log(1 + (count - n + 0.5) / (n + 0.5)) })
    const score = (l: (typeof found)[number]) => l.times.reduce((sum, n, i) => sum + (weight[i]! * n * 2.2) / (n + 1.2 * (0.25 + (0.75 * l.size * count) / size)), 0)
    return found.map((l) => ({ l, score: score(l) })).sort((a, b) => b.score - a.score).map(({ l }) => l)
  }
  private lines(rows: number[]): Row[] { return rows.length ? this.db.all<Row>('SELECT rowid AS row, id, note_id, start_ms, speaker, source, text FROM segments WHERE rowid IN (SELECT value FROM json_each(:rows)) ORDER BY start_ms', { rows: JSON.stringify(rows) }) : [] }

  /**
   * Notes that have every term, but not all in one place: "acme" in the title and "contrato" in the conversation. The newest come first,
   * each with the lines that show what its title and text do not have. `inText` are the same terms, as they count there.
   */
  private apart(terms: Term[], inText: Term[], filter: SearchFilter, most: number, known: ReadonlySet<Id>): SegmentHit[] {
    const { where, params } = conditions(filter)
    let candidates = null as Set<Id> | null
    /** for each term, the notes that have it in the title or text, and its lines in each; null for one said too often to be listed */
    const written: Set<Id>[] = [], spoken: (Map<Id, number[]> | null)[] = []
    for (const [i, t] of terms.entries()) {
      const mine = new Set(this.db.all<{ id: string }>('SELECT n.id FROM notes_fts CROSS JOIN notes n ON n.rowid = notes_fts.rowid WHERE notes_fts MATCH :match', { match: quote(inText[i]!) }).map((r) => r.id))
      written.push(mine)
      const match = quote(t)
      if (this.db.get<{ n: number }>('SELECT count(*) AS n FROM (SELECT rowid FROM segments_fts WHERE segments_fts MATCH :match LIMIT :limit)', { match, limit: APART.listed + 1 })!.n > APART.listed) { spoken.push(null); continue }
      const rows = this.db.all<{ row: number; id: string }>('SELECT s.rowid AS row, s.note_id AS id FROM segments_fts CROSS JOIN segments s ON s.rowid = segments_fts.rowid WHERE segments_fts MATCH :match AND s.redacted = 0 AND s.hidden = 0', { match })
      const lines = new Map<Id, number[]>()
      for (const { row, id } of rows) { const list = lines.get(id); if (list) list.push(row); else lines.set(id, [row]) }
      spoken.push(lines)
      candidates = new Set([...(candidates ?? new Set([...mine, ...lines.keys()]))].filter((id) => mine.has(id) || lines.has(id)))
      if (!candidates.size) return []
    }
    const notes = this.db.all<{ id: string }>(`SELECT n.id FROM notes n WHERE (:ids IS NULL OR n.id IN (SELECT value FROM json_each(:ids))) AND ${where} ORDER BY n.created_at DESC LIMIT ${APART.notes + known.size}`, { ...params, ids: candidates && JSON.stringify([...candidates].filter((id) => !known.has(id))) })
    const starts = terms.map((t) => plain(t.words[0]!)), out: SegmentHit[] = []
    let room = APART.lines, shown = 0
    for (const { id } of notes) {
      if (shown >= most || room <= 0) break
      if (known.has(id)) continue
      const missing = new Set([...terms.keys()].filter((i) => !written[i]!.has(id)))
      const kept: Row[] = []
      const take = (l: Row, times: number[]) => { let adds = false; times.forEach((x, i) => { if (x && missing.delete(i)) adds = true }); if (adds) kept.push(l) }
      const count = (times: number[]) => times.filter(Boolean).length
      const near = this.lines([...new Set([...missing].flatMap((i) => spoken[i]?.get(id)?.slice(0, 50) ?? []))]).map((l) => ({ l, times: look(l.text, terms).times }))
      for (const { l, times } of near.sort((a, b) => count(b.times) - count(a.times) || a.l.text.length - b.l.text.length)) take(l, times)
      // what is left is said in so many meetings that it is soon found in this one, if it is there at all
      if (missing.size) for (const l of this.db.raw.prepare('SELECT rowid AS row, id, note_id, start_ms, speaker, source, text FROM segments WHERE note_id = :id AND redacted = 0 AND hidden = 0 ORDER BY start_ms').iterate({ id }) as Iterable<Row>) {
        const text = plain(l.text)
        if ([...missing].some((i) => text.includes(starts[i]!))) take(l, look(l.text, terms).times)
        if (!missing.size || --room <= 0) break
      }
      if (missing.size || !kept.length) continue
      shown++
      out.push(...kept.slice(0, 3).sort((a, b) => a.start_ms - b.start_ms).map((l) => hitOf(l, terms)))
    }
    return out
  }
}
const hitOf = ({ row: _row, text, ...l }: Row, terms: Term[]): SegmentHit => ({ ...l, snippet: excerpt(text, terms) })

function scopeFilter(scope: ChatScope | undefined): SearchFilter {
  switch (scope?.kind) {
    case 'note': return { noteIds: [scope.noteId] }
    case 'notes': return { noteIds: scope.noteIds }
    case 'folder': return { folderId: scope.folderId }
    case 'person': return { personId: scope.personId }
    case 'company': return { companyId: scope.companyId }
    default: return {}
  }
}
function conditions(f: SearchFilter): { where: string; params: Record<string, string | number> } {
  const where = ['n.trashed_at IS NULL']
  const params: Record<string, string | number> = {}
  const add = (name: string, value: string | number | undefined, sql: string) => { if (value !== undefined) { where.push(sql); params[name] = value } }
  add('noteIds', f.noteIds && JSON.stringify(f.noteIds), 'n.id IN (SELECT value FROM json_each(:noteIds))')
  // a folder includes its subfolders
  add('folderId', f.folderId, `n.id IN (WITH RECURSIVE t(id) AS (SELECT :folderId UNION SELECT c.id FROM folders c JOIN t ON c.parent_id = t.id)
    SELECT note_id FROM note_folders WHERE folder_id IN (SELECT id FROM t))`)
  add('tagId', f.tagId, 'n.id IN (SELECT note_id FROM note_tags WHERE tag_id = :tagId)')
  add('personId', f.personId, 'n.id IN (SELECT note_id FROM note_people WHERE person_id = :personId)')
  add('companyId', f.companyId, 'n.id IN (SELECT np.note_id FROM note_people np JOIN people p ON p.id = np.person_id WHERE p.company_id = :companyId)')
  add('from', f.from, 'n.created_at >= :from')
  add('to', f.to, 'n.created_at <= :to')
  if (f.noSample) where.push(`NOT ${sampleSql()}`)
  return { where: where.join(' AND '), params }
}
