import { open } from 'node:fs/promises'
import { AppError } from '@shared/contract'
import type { AgainChoices, AgainOption, AgainState } from '@shared/contracts/again'
import type { Engine } from '@shared/contracts/transcribe'
import type { Id, Segment } from '@shared/types'
import type { Bus } from '../../core/bus'
import { fromJson, newId, toJson, type Db, type Migration } from '../../core/db'
import type { Logger } from '../../core/log'
import { both, fit, holding, inside, merge, minus, moves, plan, secrets, sieve, union, type Read, type Span } from './match'
import { RATE } from './ports'
import { UNDO_MS } from './recorder'
import type { RecordingStore, SavedLine } from './store'
import { HEAD, type Tapes } from './tape'

/** Reads finished sound with an engine and model of the person's choice, whatever new recordings use. */
export interface RereadService {
  options(language: string): AgainOption[]
  /** year and month of the prices in them */
  pricesOf: string
  read(pcm: Int16Array, choice: { engine: Engine; model: string; language: string }, o: { signal: AbortSignal; onProgress(done: number): void; /** asked before each stretch that this computer reads itself */ turn(): Promise<void>; /** why it waits for the service, null when it goes on */ waiting(code: string | null): void }):
    Promise<{ said: Read[]; /** the service did not take these */ refused: Span[] }>
}
/** What is being read right now, for whoever ends the app: it would have to start again. */
export interface AgainService { running(): { title: string; /** a service was asked, and would be asked anew */ charges: boolean } | null }
declare module '../../core/module' { interface Services { reread: RereadService; again: AgainService } }

/** what `Date.now()` says, in the database */
const NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)"
export const AGAIN_MIGRATION: Migration = {
  id: 'recording/003-again',
  sql: `
-- one row for each note: what was read again (\`fresh\` while it waits for an answer) with the time it stands for (\`covered\`), the time nothing
-- was heard of (\`silenced\`) and how many lines were left out for deleted words (\`cut\`); then the lines there were at first, when some of those
-- were taken out for the same reason (\`old_gaps\`), the lines in their place, and the tasks that were pointed to other lines
CREATE TABLE transcript_again (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, fresh INTEGER NOT NULL, engine TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL,
  gaps INTEGER NOT NULL DEFAULT 0, key TEXT NOT NULL, covered TEXT NOT NULL, silenced TEXT NOT NULL DEFAULT '[]', cut INTEGER NOT NULL DEFAULT 0, read TEXT NOT NULL,
  old TEXT, old_gaps TEXT NOT NULL DEFAULT '[]', placed TEXT, tasks TEXT NOT NULL DEFAULT '[]', used_at INTEGER);
-- when a line was said that another one took the place of: links to it lead to what is said there now
CREATE TABLE replaced_lines (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL);
CREATE INDEX replaced_lines_by_note ON replaced_lines(note_id);
-- when deleted lines were said, without their words
CREATE TABLE removed_speech (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX removed_speech_by_note ON removed_speech(note_id);
-- redacted words, and hidden lines that only repeat redacted or deleted ones, leave a mark however they are deleted: with the whole
-- transcript, by the rule for old ones, or by hand. In a note that is deleted itself there is nothing left to read again.
CREATE INDEX segments_redacted ON segments(note_id) WHERE redacted = 1;
CREATE TRIGGER removed_speech_redacted AFTER DELETE ON segments WHEN old.redacted = 1 BEGIN
  INSERT OR REPLACE INTO removed_speech (id, note_id, start_ms, end_ms, at) SELECT old.id, old.note_id, old.start_ms, old.end_ms, ${NOW} WHERE EXISTS (SELECT 1 FROM notes WHERE id = old.note_id); END;
CREATE TRIGGER removed_speech_repeated AFTER DELETE ON segments WHEN old.hidden = 1 AND old.redacted = 0 BEGIN
  INSERT OR REPLACE INTO removed_speech (id, note_id, start_ms, end_ms, at) SELECT old.id, old.note_id, old.start_ms, old.end_ms, ${NOW} WHERE EXISTS (SELECT 1 FROM notes WHERE id = old.note_id)
    AND (SELECT TOTAL(MIN(end_ms, old.end_ms) - MAX(start_ms, old.start_ms)) FROM (SELECT start_ms, end_ms FROM segments WHERE note_id = old.note_id AND redacted = 1 UNION SELECT start_ms, end_ms FROM removed_speech WHERE note_id = old.note_id)
      WHERE start_ms < old.end_ms AND end_ms > old.start_ms) > (old.end_ms - old.start_ms) / 2.0; END;
-- the mark that the file still holds deleted words; the feature that uses it may not have made it yet
CREATE TABLE IF NOT EXISTS privacy_scrub (id INTEGER PRIMARY KEY CHECK (id = 1));
CREATE TRIGGER again_scrub_deleted AFTER DELETE ON transcript_again BEGIN INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub); END;
CREATE TRIGGER again_scrub_changed AFTER UPDATE OF read, old ON transcript_again BEGIN INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub); END;`,
}
interface Row { note_id: Id; fresh: number; engine: Engine; model: string; at: number; gaps: number; key: string; covered: string; silenced: string; cut: number; read: string; old: string | null; old_gaps: string; placed: string | null; tasks: string; used_at: number | null }
type Gap = Span & { id: Id }
/** the line a task points to and all those it was written from: at first, and since the new transcript */
interface MovedTask { id: Id; from: Id | null; to: Id | null; linesFrom: string; linesTo: string }
type Change = (text: string) => string
/** what a removal does to words that only arrive after it */
interface Late { change: Change; /** they are not read again where they were said */ mark(said: Span[]): void }
export type How = 'words' | 'nothing' | 'part' | 'failed' | 'later'
/** Sound whose words were never written down: they go into the transcript there is, and are no other version of it. */
interface Owed { sounds: Id[]; /** `part`: the engine did not take all of it; `later`: there is no model any more */ over(how: How): void }
interface Job { noteId: Id; owed: Owed | null; title: string; charges: boolean; /** the note had a transcript when this began */ had: boolean; stop: AbortController; /** personal data taken out of the note since it began */ changes: Late[]; done: number; since: number; heldMs: number; held: boolean; waiting: string | null }
/** what a deletion also took out of the other versions, while it can be undone */
interface Taken { noteId: Id; at: number; read: Read[]; covered: Span[]; old: SavedLine[]; marks: Id[]; /** everything, when the whole transcript was deleted */ row?: Row }

/** longer sound is read in pieces, each cut where it is most quiet */
const PIECE = 60 * 60 * RATE
const LOOK_BACK = 30 * RATE
const TELL_MS = 500
const LOOK_MS = 1000

export interface AgainDeps {
  db: Db; store: RecordingStore; tapes: Tapes; bus: Bus; log: Logger
  reread(): RereadService
  title(noteId: Id): string
  /** the note is recorded, or its last words are still being written */
  recorded(noteId: Id): boolean
  /** anything is recorded */
  recording(): boolean
  /** what a voice is called while nobody named it */
  label(voice: string): string | null
  /** what may be kept of a line: the person can have personal data left out of new transcripts */
  keepable(text: string): string
  tell: { changed(noteId: Id): void; done(e: { noteId: Id; title: string; used: boolean }): void; failed(e: { noteId: Id; title: string; code: string }): void; lines(noteId: Id): void }
}

/** Transcribes the kept sound of a note again. The new lines wait beside the old ones until the person says yes, and the old ones can come back. */
export class Again {
  private job: Job | null = null
  private taken = new Map<string, Taken>()
  constructor(private d: AgainDeps) {}

  choices(noteId: Id, language: string): AgainChoices {
    const sounds = this.d.tapes.files(noteId), removed = this.removed(noteId), old = this.d.store.lines(noteId)
    const stays = plan(old, sounds.map(span), removed).stays.filter((l) => !l.hidden), lines = union(stays)
    return {
      options: this.d.reread().options(language), pricesOf: this.d.reread().pricesOf, soundMs: sounds.reduce((ms, s) => ms + s.ms, 0), stays: stays.length,
      // a line that only lost its personal data is not deleted: it is one of those that stay
      leftOut: removed.filter((r) => inside(r, lines) <= (r.endMs - r.startMs) / 2).length,
    }
  }
  state(noteId: Id): AgainState {
    const row = this.row(noteId), job = this.job?.noteId === noteId ? this.job : null
    const spent = job ? Date.now() - job.since - job.heldMs : 0
    return {
      job: job && { done: job.done, held: job.held, waiting: job.waiting, leftMs: job.done >= 0.02 && spent > 2000 ? Math.round(spent * (1 - job.done) / job.done) : null },
      ready: row?.fresh ? { engine: row.engine, model: row.model, at: row.at, gaps: row.gaps } : null,
      previous: row?.old ? { at: row.used_at! } : null,
    }
  }
  start(noteId: Id, choice: { engine: Engine; model: string; language: string }, owed: Owed | null = null): void {
    if (this.job) throw new AppError('again_running', 'Another transcript is being written again.')
    this.free(noteId)
    if (!this.d.tapes.files(noteId).length) throw new AppError('again_no_sound', 'This note has no sound.')
    const option = this.d.reread().options(choice.language).find((o) => o.engine === choice.engine && o.model === choice.model)
    if (!option) throw new AppError('again_failed', 'There is no such model.')
    if (option.gap) throw new AppError(option.gap, `Speech is not set up: ${option.gap}`)
    const job = this.job = { noteId, owed, title: this.d.title(noteId), charges: option.sendsTo !== null, had: this.d.store.lines(noteId).length > 0, stop: new AbortController(), changes: [], done: 0, since: Date.now(), heldMs: 0, held: false, waiting: null }
    this.d.tell.changed(noteId)
    void this.run(job, choice)
  }
  running(): ReturnType<AgainService['running']> { return this.job && { title: this.job.title, charges: this.job.charges } }
  cancel(noteId?: Id): void {
    const { job } = this
    if (!job || (noteId && job.noteId !== noteId)) return
    job.stop.abort()
    this.job = null
    this.d.tell.changed(job.noteId)
  }
  /** Another library took this one's place: what was being read belongs to the old one. */
  restored(): void {
    const { job } = this
    if (!job) return
    this.cancel()
    this.d.tell.failed({ noteId: job.noteId, title: job.title, code: 'again_restored' })
  }
  compare(noteId: Id): { before: Segment[]; after: Segment[]; stays: Id[]; cut: number } {
    const { old, lines, stays, cut } = this.next(noteId, this.ready(noteId))
    return { before: old.filter((l) => !l.hidden), after: lines.filter((l) => !l.hidden), stays: stays.map((l) => l.id), cut }
  }
  /** The transcript there was at first is the one that is kept, however many times another one takes over. */
  accept(noteId: Id): void {
    const row = this.ready(noteId)
    this.free(noteId)
    this.d.db.tx(() => {
      const { old, lines, stays } = this.next(noteId, row)
      if (!lines.length) throw new AppError('again_empty', 'There are no words in the new transcript.')
      // what stays is not touched: a redacted line that is deleted, even for a moment, leaves a mark
      const here = new Set(lines.map((l) => l.id)), same = new Set(stays)
      this.d.store.remove(noteId, old.filter((l) => !here.has(l.id)).map((l) => l.id))
      this.d.store.saveAll(lines.filter((l) => !same.has(l)))
      const placed = new Set(fromJson<Id[]>(row.placed ?? '[]', []))
      // with what was recorded since the first time
      const first = row.old ? [...fromJson<SavedLine[]>(row.old, []), ...old.filter((l) => !placed.has(l.id))].sort(inOrder) : old
      const tasks = this.move(noteId, old, lines, fromJson<MovedTask[]>(row.tasks, []))
      this.d.db.run('UPDATE transcript_again SET fresh = 0, old = :old, placed = :placed, tasks = :tasks, used_at = :at WHERE note_id = :noteId',
        { noteId, old: first.length ? toJson(first) : null, placed: toJson(lines.map((l) => l.id)), tasks: toJson(first.length ? tasks : []), at: row.old ? row.used_at : Date.now() })
    })
    this.swapped(noteId)
  }
  /** Lines recorded or removed since then stay recorded and removed. Where an old line has removed words in it, the new ones stay. */
  undo(noteId: Id): void {
    const row = this.row(noteId)
    if (!row?.old) throw new AppError('again_gone', 'The earlier transcript is not there any more.')
    this.free(noteId)
    this.d.db.tx(() => {
      const placed = new Set(fromJson<Id[]>(row.placed ?? '[]', [])), now = this.d.store.lines(noteId)
      const covered = minus([{ startMs: 0, endMs: Number.MAX_SAFE_INTEGER }], fromJson<Gap[]>(row.old_gaps, []))
      const { stays, read: back } = fit(now.filter((l) => placed.has(l.id)), { read: fromJson<SavedLine[]>(row.old!, []), covered, silenced: [] }, this.removed(noteId, row.used_at!))
      const still = new Set(stays.map((l) => l.id)), used = new Set([...still, ...now.filter((l) => !placed.has(l.id)).map((l) => l.id)])
      this.d.store.remove(noteId, [...placed].filter((id) => !still.has(id)))
      const names = this.d.store.names(noteId)
      this.d.store.saveAll(back.map((l) => ({ ...l, id: used.has(l.id) ? newId() : l.id, speaker: l.named || !l.voice ? l.speaker : names(l.source, l.voice) ?? this.d.label(l.voice) })))
      const lines = this.d.store.lines(noteId), here = new Set(lines.map((l) => l.id))
      for (const t of fromJson<MovedTask[]>(row.tasks, [])) {
        if (t.from && here.has(t.from)) this.d.db.run('UPDATE tasks SET segment_id = :from WHERE id = :id AND segment_id = :to', { id: t.id, from: t.from, to: t.to })
        this.d.db.run('UPDATE tasks SET lines = :linesFrom WHERE id = :id AND lines = :linesTo', { id: t.id, linesFrom: t.linesFrom, linesTo: t.linesTo })
      }
      this.move(noteId, now, lines, [])
      this.d.db.run("UPDATE transcript_again SET fresh = 1, old = NULL, old_gaps = '[]', placed = NULL, tasks = '[]', used_at = NULL WHERE note_id = :noteId", { noteId })
      if (row.read === '[]') this.drop(noteId)
    })
    this.swapped(noteId)
  }
  /** The line that now has the words of one that a link was made to. */
  whereIs(noteId: Id, lineId: Id): Id | null {
    return this.d.db.get<{ id: Id }>(`SELECT s.id FROM replaced_lines r JOIN segments s ON s.note_id = r.note_id AND s.start_ms < r.end_ms AND s.end_ms > r.start_ms
      WHERE r.id = :lineId AND r.note_id = :noteId AND s.redacted = 0 AND s.hidden = 0 ORDER BY MIN(s.end_ms, r.end_ms) - MAX(s.start_ms, r.start_ms) DESC, s.start_ms LIMIT 1`, { noteId, lineId })?.id ?? null
  }
  discard(noteId: Id): void {
    const row = this.row(noteId)
    if (!row?.fresh) return
    if (row.old) this.d.db.run("UPDATE transcript_again SET fresh = 0, read = '[]' WHERE note_id = :noteId", { noteId })
    else this.drop(noteId)
    this.d.tell.changed(noteId)
  }
  forget(noteId: Id): void {
    const row = this.row(noteId)
    if (!row?.old) return
    if (row.fresh) this.d.db.run("UPDATE transcript_again SET old = NULL, old_gaps = '[]', placed = NULL, tasks = '[]', used_at = NULL WHERE note_id = :noteId", { noteId })
    else this.drop(noteId)
    this.d.tell.changed(noteId)
  }

  // ---- what happens to the lines meanwhile
  /** Lines were deleted: they are not read again, and leave the versions that wait. `all` takes the versions too, but what was deleted line by line stays unread. */
  removing<T extends { undo: string }>(noteId: Id, lines: Segment[], all: boolean, remove: () => T): T {
    // a transcript without lines has no versions, so they are gone as soon as this returns
    const row = this.row(noteId), done = remove()
    this.noteRemoved(noteId, lines, all, done.undo, row)
    return done
  }
  private noteRemoved(noteId: Id, lines: Segment[], all: boolean, undo: string, before: Row | undefined): void {
    if (all) {
      // what is being read would bring it all back
      this.cancel(noteId)
      if (before) this.drop(noteId)
      // redacted lines left marks as they went, which go when the lines are back
      this.keep(undo, { noteId, at: before?.at ?? 0, read: [], covered: [], old: [], marks: lines.map((l) => l.id), ...(before ? { row: before } : {}) })
      return before && this.d.tell.changed(noteId)
    }
    const gone = lines.filter((l) => !l.hidden), now = Date.now()
    if (!gone.length) return
    this.d.db.tx(() => {
      for (const l of gone) this.d.db.run('INSERT OR REPLACE INTO removed_speech (id, note_id, start_ms, end_ms, at) VALUES (:id, :noteId, :startMs, :endMs, :now)', { id: l.id, noteId, startMs: l.startMs, endMs: l.endMs, now })
      const row = this.row(noteId), secret = secrets(this.d.store.lines(noteId).filter((l) => l.hidden), gone)
      this.keep(undo, { noteId, at: row?.at ?? 0, marks: lines.map((l) => l.id), ...(row ? this.scrub(row, secret, secret) : { read: [], covered: [], old: [] }), ...(before && !row ? { row: before } : {}) })
    })
    // the two may be beside each other on the screen
    if (before) this.d.tell.changed(noteId)
  }
  /** Takes the words said at these times out of what waits and out of the earlier transcript, for good and not only out of sight. */
  private scrub(row: Row, fromRead: Span[], fromOld: Span[]): Pick<Taken, 'read' | 'covered' | 'old'> {
    const covered = fromJson<Span[]>(row.covered, []), next = sieve(fromJson<Read[]>(row.read, []), covered, minus(fromRead, fromJson<Span[]>(row.silenced, [])))
    const earlier = sieve(fromJson<SavedLine[]>(row.old ?? '[]', []), [], union(fromOld))
    if (next.gone.length || earlier.gone.length) {
      this.rewrite(row, { read: next.read, covered: next.covered, cut: row.cut + next.gone.length, old: earlier.read, gaps: [...fromJson<Gap[]>(row.old_gaps, []), ...earlier.gone.map(({ id, startMs, endMs }) => ({ id, startMs, endMs }))] })
    }
    return { read: next.gone, covered: both(covered, union(next.gone)), old: earlier.gone }
  }
  /** A line that was deleted while it was still being said went on: the rest of it is deleted too. */
  droppedOn(line: Segment): void {
    try { this.d.db.run('UPDATE removed_speech SET start_ms = MIN(start_ms, :startMs), end_ms = MAX(end_ms, :endMs) WHERE id = :id', { id: line.id, startMs: line.startMs, endMs: line.endMs }) } catch (e) { this.d.log.error('the rest of a deleted line was not marked', e) }
  }
  /**
   * Personal data was taken out of these lines, and `change` takes the same out of any text. The kept sound still says it, so it is not
   * read there again, nor where another version of the transcript has it; the versions lose what they say at those times, however another
   * engine wrote it. What this returns takes it back.
   */
  amended(noteId: Id, lines: Span[], change: Change): () => void {
    const before = this.row(noteId), marks: Id[] = [], out = [...this.taken.values()].filter((o) => o.noteId === noteId)
    const clean = <T extends { text: string }>(from: T[]): T[] => from.map((l) => ({ ...l, text: change(l.text) }))
    const cleaned = (row: Row): Row => ({ ...row, read: JSON.stringify(clean(fromJson<Read[]>(row.read, []))), old: row.old && JSON.stringify(clean(fromJson<SavedLine[]>(row.old, []))) })
    const mark = (said: Span[]): void => {
      const spans = said.map((s) => ({ id: newId(), startMs: s.startMs, endMs: s.endMs }))
      this.d.db.run("INSERT INTO removed_speech (id, note_id, start_ms, end_ms, at) SELECT value ->> 'id', :noteId, value ->> 'startMs', value ->> 'endMs', :now FROM json_each(:spans)", { noteId, now: Date.now(), spans: toJson(spans) })
      marks.push(...spans.map((s) => s.id))
    }
    const reads = (row?: Row): Read[] => fromJson(row?.read ?? '[]', []), olds = (row?: Row): SavedLine[] => fromJson(row?.old ?? '[]', [])
    // each transcript by itself, with what a deletion took out of it
    const held = [
      ...holding([...reads(before), ...out.flatMap((o) => o.read)], change), ...holding([...olds(before), ...out.flatMap((o) => o.old)], change),
      ...out.flatMap((o) => [...holding(reads(o.row), change), ...holding(olds(o.row), change)]),
    ]
    this.d.db.tx(() => {
      const said = [...lines, ...held]
      mark(said)
      if (!before) return
      const next = cleaned(before), secret = secrets(this.d.store.lines(noteId).filter((l) => l.hidden), said)
      this.d.db.run('UPDATE transcript_again SET read = :read, old = :old WHERE note_id = :noteId', { noteId, read: next.read, old: next.old })
      this.scrub(next, secret, secret)
    })
    const left = this.row(noteId), { job } = this, late: Late = { change, mark }
    // what a deletion took out of them can still come back
    const taken = out.map((o) => {
      const was = { read: o.read, old: o.old, row: o.row }, now = { read: clean(o.read), old: clean(o.old), row: o.row && cleaned(o.row) }
      Object.assign(o, now)
      return { o, was, now: toJson(now) }
    })
    if (job?.noteId === noteId) job.changes.push(late)
    if (before) this.d.tell.changed(noteId)
    return () => {
      this.d.db.run('DELETE FROM removed_speech WHERE id IN (SELECT value FROM json_each(:ids))', { ids: toJson(marks) })
      if (job) job.changes = job.changes.filter((c) => c !== late)
      // something else may have been taken out since: that stays out
      for (const { o, was, now } of taken) if (toJson({ read: o.read, old: o.old, row: o.row }) === now) Object.assign(o, was)
      // whatever happened to the versions since stays
      if (!before || toJson(this.row(noteId)) !== toJson(left)) return
      this.d.db.run('UPDATE transcript_again SET read = :read, covered = :covered, cut = :cut, old = :old, old_gaps = :old_gaps WHERE note_id = :note_id',
        { note_id: noteId, read: before.read, covered: before.covered, cut: before.cut, old: before.old, old_gaps: before.old_gaps })
      this.d.tell.changed(noteId)
    }
  }
  private keep(undo: string, out: Taken): void {
    this.taken.set(undo, out)
    setTimeout(() => this.taken.delete(undo), UNDO_MS).unref()
  }
  /** The deletion was undone. */
  broughtBack(undo: string): void {
    const out = this.taken.get(undo)
    this.taken.delete(undo)
    if (!out) return
    this.d.db.tx(() => {
      this.d.db.run('DELETE FROM removed_speech WHERE id IN (SELECT value FROM json_each(:ids))', { ids: toJson(out.marks) })
      const row = this.row(out.noteId)
      if (out.row && !row) {
        this.d.db.run(`INSERT INTO transcript_again (note_id, fresh, engine, model, at, gaps, key, covered, silenced, cut, read, old, old_gaps, placed, tasks, used_at)
          VALUES (:note_id, :fresh, :engine, :model, :at, :gaps, :key, :covered, :silenced, :cut, :read, :old, :old_gaps, :placed, :tasks, :used_at)`, { ...out.row })
        return
      }
      if (row?.at !== out.at || (!out.read.length && !out.old.length)) return
      const back = new Set(out.old.map((l) => l.id))
      this.rewrite(row, {
        read: [...fromJson<Read[]>(row.read, []), ...out.read].sort(inOrder), covered: union([...fromJson<Span[]>(row.covered, []), ...out.covered]), cut: row.cut - out.read.length,
        old: [...fromJson<SavedLine[]>(row.old ?? '[]', []), ...out.old].sort(inOrder), gaps: fromJson<Gap[]>(row.old_gaps, []).filter((g) => !back.has(g.id)),
      })
      // a line that also has words in it that are still deleted
      const hidden = this.d.store.lines(out.noteId).filter((l) => l.hidden)
      this.scrub(this.row(out.noteId)!, secrets(hidden, this.removed(out.noteId)), secrets(hidden, this.removed(out.noteId, row.used_at ?? 0)))
    })
    if (this.row(out.noteId)) this.d.tell.changed(out.noteId)
  }
  /** The transcript is gone, by the person's rule or by hand: no other version of it stays. */
  emptied(noteId: Id): void {
    const reading = this.job?.noteId === noteId && this.job.had, row = this.row(noteId)
    if ((!reading && !row) || this.d.store.lines(noteId).length) return
    if (reading) this.cancel(noteId)
    if (row) { this.drop(noteId); this.d.tell.changed(noteId) }
  }

  // ---- internals
  private row(noteId: Id): Row | undefined { return this.d.db.get<Row>('SELECT * FROM transcript_again WHERE note_id = :noteId', { noteId }) }
  private ready(noteId: Id): Row {
    const row = this.row(noteId)
    if (!row?.fresh) throw new AppError('again_gone', 'There is no new transcript.')
    return row
  }
  private drop(noteId: Id): void { this.d.db.run('DELETE FROM transcript_again WHERE note_id = :noteId', { noteId }) }
  private rewrite(row: Row, to: { read: Read[]; covered: Span[]; cut: number; old: SavedLine[]; gaps: Gap[] }): void {
    this.d.db.run('UPDATE transcript_again SET read = :read, covered = :covered, cut = :cut, old = :old, old_gaps = :gaps WHERE note_id = :noteId',
      { noteId: row.note_id, read: toJson(to.read), covered: toJson(to.covered), cut: to.cut, old: row.old ? toJson(to.old) : null, gaps: toJson(to.gaps) })
  }
  /** Remembers when the lines that are gone were said, points tasks to where the words went, and says which tasks that were. `known` are those of the time before. */
  private move(noteId: Id, from: SavedLine[], to: SavedLine[], known: MovedTask[]): MovedTask[] {
    const { db } = this.d, tasks = new Map(known.map((t) => [t.id, t])), here = new Set(to.map((l) => l.id))
    const gone = from.filter((l) => !here.has(l.id))
    db.run("INSERT OR REPLACE INTO replaced_lines (id, note_id, start_ms, end_ms) SELECT value ->> 'id', :noteId, value ->> 'startMs', value ->> 'endMs' FROM json_each(:gone)", { noteId, gone: toJson(gone.map(({ id, startMs, endMs }) => ({ id, startMs, endMs }))) })
    const went = new Map(moves(gone, to).map((m) => [m.from, m.to])), now = (line: Id): Id => went.get(line) ?? line
    for (const t of db.all<{ id: Id; line: Id | null; lines: string }>("SELECT id, segment_id AS line, lines FROM tasks WHERE note_id = :noteId AND (segment_id IS NOT NULL OR lines <> '')", { noteId })) {
      const next = { to: t.line && now(t.line), linesTo: t.lines && JSON.stringify(fromJson<Id[]>(t.lines, []).map(now)) }, before = tasks.get(t.id)
      if (next.to === t.line && next.linesTo === t.lines) continue
      db.run('UPDATE tasks SET segment_id = :to, lines = :linesTo WHERE id = :id', { id: t.id, ...next })
      // what it had at first, unless that was changed since
      tasks.set(t.id, { id: t.id, from: before?.to === t.line ? before.from : t.line, linesFrom: before?.linesTo === t.lines ? before.linesFrom : t.lines, ...next })
    }
    return [...tasks.values()]
  }
  private removed(noteId: Id, since = 0): Span[] {
    return this.d.db.all<{ startMs: number; endMs: number }>('SELECT start_ms AS startMs, end_ms AS endMs FROM removed_speech WHERE note_id = :noteId AND at >= :since', { noteId, since })
  }
  private free(noteId: Id): void { if (this.d.recorded(noteId)) throw new AppError('again_recording', 'This note is being recorded.') }
  /** The transcript as it would be now, whatever was named, deleted or recorded since the sound was read. */
  private next(noteId: Id, row: Row): { old: SavedLine[]; lines: SavedLine[]; stays: SavedLine[]; cut: number } {
    const { store } = this.d, old: SavedLine[] = store.lines(noteId)
    const { stays, read, cut } = fit(old, { read: fromJson<Read[]>(row.read, []), covered: fromJson<Span[]>(row.covered, []), silenced: fromJson<Span[]>(row.silenced, []) }, this.removed(noteId))
    return { old, stays, cut: row.cut + cut, lines: merge(noteId, old, stays, read, { key: row.key, voices: store.voices(noteId), named: (source, voice) => store.nameOf(noteId, source, voice, ''), label: (v) => this.d.label(v) }) }
  }
  private swapped(noteId: Id): void {
    this.d.tell.lines(noteId)
    this.d.tell.changed(noteId)
    // notes written from the other words may say something else
    this.d.bus.emit('note.updated', { id: noteId, fields: ['transcript', 'speakers'] })
  }

  private async run(job: Job, choice: { engine: Engine; model: string; language: string }): Promise<void> {
    const { noteId, title, stop: { signal } } = job
    try {
      const { read, covered, silenced, gaps } = await this.read(job, choice)
      // a backup is being put in place: what it brings decides whether this still counts
      while (!this.d.db.writable && !signal.aborted) await pause(LOOK_MS, signal)
      if (signal.aborted) return
      // silence, or a language it does not know: nothing to compare with
      if (!read.length && !gaps && job.owed) { this.job = null; this.d.tell.changed(noteId); return job.owed.over('nothing') }
      if (!read.length) throw gaps ? new AppError('speech_refused', 'The service took none of it.') : new AppError('again_empty', 'No words were understood.')
      const now = this.d.store.lines(noteId), had = now.length > 0
      for (const c of job.changes) c.mark(holding(read, c.change))
      // words deleted while they were being read are never written down
      const kept = sieve(read, covered, minus(secrets(now, this.removed(noteId)), silenced))
      if (!had && !kept.read.length && !job.owed) throw new AppError('again_empty', 'Nothing is left of it.')
      const written = kept.read.map((r) => ({ ...r, text: job.changes.reduce((text, c) => c.change(text), this.d.keepable(r.text)) }))
      if (job.owed) {
        const added = this.add(noteId, written)
        this.job = null
        this.d.tell.changed(noteId)
        if (added) this.d.tell.done({ noteId, title, used: true })
        return job.owed.over(gaps ? 'part' : 'words')
      }
      this.d.db.run(`INSERT INTO transcript_again (note_id, fresh, engine, model, at, gaps, key, covered, silenced, cut, read) VALUES (:noteId, 1, :engine, :model, :at, :gaps, :key, :covered, :silenced, :cut, :read)
        ON CONFLICT (note_id) DO UPDATE SET fresh = 1, engine = excluded.engine, model = excluded.model, at = excluded.at, gaps = excluded.gaps, key = excluded.key, covered = excluded.covered, silenced = excluded.silenced, cut = excluded.cut, read = excluded.read`,
      { noteId, engine: choice.engine, model: choice.model, at: Date.now(), gaps, key: newId(), covered: toJson(kept.covered), silenced: toJson(silenced), cut: kept.gone.length, read: toJson(written) })
      this.job = null
      const used = !had && !this.d.recorded(noteId)
      if (used) this.accept(noteId); else this.d.tell.changed(noteId)
      this.d.tell.done({ noteId, title, used })
    } catch (e) {
      if (signal.aborted) return
      const code = (e as { code?: unknown }).code
      this.d.log.error('the sound was not read again', e)
      if (this.job === job) this.job = null
      this.d.tell.changed(noteId)
      if (job.owed && (code === 'speech_no_model' || code === 'speech_missing')) return job.owed.over('later')
      job.owed?.over('failed')
      this.d.tell.failed({ noteId, title, code: typeof code === 'string' && /^(again|speech)_/.test(code) ? code : 'again_failed' })
    }
  }
  /** Adds lines at their time. Those that are there are not touched, and nothing they say comes twice. */
  private add(noteId: Id, read: Read[]): boolean {
    const { store } = this.d, old: SavedLine[] = store.lines(noteId), here = new Set(old), there = union(old.filter((l) => !l.hidden))
    const fresh = read.filter((r) => inside(r, there) <= Math.max(500, (r.endMs - r.startMs) / 4))
    const lines = merge(noteId, old, old, fresh, { key: newId(), voices: store.voices(noteId), named: (source, voice) => store.nameOf(noteId, source, voice, ''), label: (v) => this.d.label(v) }).filter((l) => !here.has(l))
    store.saveAll(lines)
    if (lines.length) this.swapped(noteId)
    return lines.length > 0
  }
  private async read(job: Job, choice: { engine: Engine; model: string; language: string }): Promise<{ read: Read[]; covered: Span[]; silenced: Span[]; gaps: number }> {
    const { noteId, owed, stop: { signal } } = job, sounds = this.d.tapes.files(noteId).filter((s) => !owed || owed.sounds.includes(s.id)), all = sounds.reduce((ms, s) => ms + s.ms, 0)
    const read: Read[] = [], gaps: Span[] = [], silenced: Span[] = []
    let past = 0, parts = 0, told = 0
    const progress = (ms: number): void => {
      job.done = Math.min(1, (past + ms) / all)
      if (Date.now() - told > TELL_MS) { told = Date.now(); this.d.tell.changed(noteId) }
    }
    const turn = async (): Promise<void> => {
      const from = Date.now()
      while (this.d.recording() && !signal.aborted) { if (!job.held) { job.held = true; this.d.tell.changed(noteId) }; await pause(LOOK_MS, signal) }
      if (job.held) { job.held = false; job.heldMs += Date.now() - from; this.d.tell.changed(noteId) }
    }
    let since = 0
    const waiting = (code: string | null): void => {
      if (code && !job.waiting) since = Date.now()
      if (!code && job.waiting) job.heldMs += Date.now() - since
      if (code !== job.waiting) { job.waiting = code; this.d.tell.changed(noteId) }
    }
    for (const s of sounds) {
      for await (const { pcm, atMs } of pieces(s.path)) {
        signal.throwIfAborted()
        const startMs = s.startMs + atMs, ms = pcm.length / RATE * 1000
        // as late as possible: the person may delete more while the rest is read
        const lines = this.d.store.lines(noteId), secret = plan(lines, sounds.map(span), this.removed(noteId)).quiet
        const quiet = both([{ startMs, endMs: startMs + ms }], owed ? union([...secret, ...lines.filter((l) => !l.hidden)]) : secret)
        silenced.push(...quiet)
        for (const q of quiet) {
          pcm.fill(0, Math.max(0, Math.floor((q.startMs - startMs) * RATE / 1000)), Math.max(0, Math.ceil((q.endMs - startMs) * RATE / 1000)))
        }
        const { said, refused } = await this.d.reread().read(pcm, choice, { signal, turn, waiting, onProgress: (done) => progress(ms * done) })
        const here = <T extends Span>(r: T): T => ({ ...r, startMs: startMs + r.startMs, endMs: startMs + r.endMs })
        for (const r of said) read.push({ ...here(r), part: parts + r.part })
        gaps.push(...refused.map(here))
        parts = Math.max(parts, ...read.map((r) => r.part + 1))
        past += ms
        progress(0)
      }
    }
    // what was refused or silenced counts as not kept, so the lines that are there stay, or come back when a deletion is undone
    return { read, covered: minus(sounds.map(span), [...gaps, ...silenced]), silenced: union(silenced), gaps: gaps.length }
  }
}

const span = (s: { startMs: number; ms: number }): Span => ({ startMs: s.startMs, endMs: s.startMs + s.ms })
const inOrder = (a: Span, b: Span): number => a.startMs - b.startMs
const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((done) => {
  const end = (): void => { clearTimeout(t); signal.removeEventListener('abort', end); done() }
  const t = setTimeout(end, ms)
  signal.addEventListener('abort', end, { once: true })
})

/** The sound of a file this app wrote, an hour at a time so that a long one does not fill the memory. */
export async function* pieces(path: string, most = PIECE, lookBack = LOOK_BACK): AsyncGenerator<{ pcm: Int16Array; atMs: number }> {
  const file = await open(path, 'r')
  try {
    const end = Math.floor(((await file.stat()).size - HEAD) / 2)
    for (let at = 0; at < end;) {
      let pcm = new Int16Array(Math.min(most, end - at))
      const bytes = new Uint8Array(pcm.buffer)
      let got = 0
      while (got < bytes.length) {
        const { bytesRead } = await file.read(bytes, got, bytes.length - got, HEAD + at * 2 + got)
        if (!bytesRead) throw new Error('the sound file became shorter')
        got += bytesRead
      }
      if (at + pcm.length < end) pcm = pcm.subarray(0, calm(pcm, pcm.length - lookBack))
      yield { pcm, atMs: at / RATE * 1000 }
      at += pcm.length
    }
  } finally { await file.close() }
}
/** The middle of the quietest fifth of a second from here on. */
function calm(pcm: Int16Array, from: number): number {
  const size = RATE / 5
  let best = pcm.length, least = Infinity
  for (let at = Math.max(0, from); at + size <= pcm.length; at += size) {
    let sum = 0
    for (let i = at; i < at + size; i++) sum += Math.abs(pcm[i]!)
    if (sum < least) { least = sum; best = at + size / 2 }
  }
  return best
}
