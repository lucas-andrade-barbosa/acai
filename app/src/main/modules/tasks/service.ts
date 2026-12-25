import { AppError } from '@shared/contract'
import { addBoxes, boxesOf, changeBoxes, oneLine, type Box, type BoxChange } from '@shared/boxes'
import { clock } from '@shared/clock'
import type { TaskItem, TaskOrder, TaskState } from '@shared/contracts/tasks'
import { fold, matches } from '@shared/text'
import type { Doc, Id } from '@shared/types'
import { fromJson, newId } from '../../core/db'
import type { Ctx } from '../../core/module'
import type { SaidOfTasks, TasksService } from '../../services'
import { isSample, sampleSql } from '../notes/sample'
import { best, closest, markOf, pair, retells, stillSaid, whoSays } from './match'

type Field = 'userDoc' | 'aiDoc'
/** what the person decided about a task */
type Kept = 'owner' | 'due' | 'title' | 'added'
interface Task { id: Id; note_id: Id; title: string; owner_id: Id | null; due_at: number | null; status: 'open' | 'done' | 'dismissed'; segment_id: Id | null; external: string; created_at: number; kept: string; lines: string }
interface Seen { doc: Field; position: number; task_id: Id; mark: string; checked: number }
interface NoteRow { id: Id; user_doc: string | null; ai_doc: string | null; status: string; source: 'live'; meta: string }
/** A checkbox of a note and its task. */
interface Tied { box: Box; at: number; task: Task }

const SELF = new Set(['eu', 'me', 'i', 'yo', 'ich', 'moi', 'je', 'io'])
const done = (t: Task): boolean => t.status !== 'open'
const keeps = (t: Task, what: Kept): boolean => t.kept.split(' ').includes(what)
const likely = (box: Box, t: Task) => ({ line: !!box.segmentId && box.segmentId === t.segment_id, given: keeps(t, 'owner') })
const keep = (t: Task, what: Kept): void => { if (!keeps(t, what)) t.kept = `${t.kept} ${what}`.trim() }

/**
 * Action items. A task and its checkbox in the note are one thing: the notes stay as they are written, `task_boxes` says
 * which box is which task, and a change on either side is carried to the other.
 */
export class Tasks implements TasksService {
  /** Tasks whose checkbox went away while the app runs: cutting and pasting a line, or undoing, brings the same one back. */
  private gone = new Map<string, Task>()
  private closed = false
  constructor(private ctx: Ctx, private changed: () => void) {}

  // ---- the page
  list(o: { state: TaskState; by: TaskOrder; mine: boolean; query: string; limit: number }): { items: TaskItem[]; total: number; any: boolean } {
    const { db } = this.ctx
    const from = `FROM tasks t JOIN notes n ON n.id = t.note_id AND n.trashed_at IS NULL AND NOT ${sampleSql()} LEFT JOIN people p ON p.id = t.owner_id`
    const own = "EXISTS (SELECT 1 FROM task_boxes b WHERE b.task_id = t.id AND b.doc = 'userDoc')"
    const at = 'COALESCE(n.started_at, n.created_at)'
    const order = { due: '', person: "p.id IS NULL, p.is_me DESC, p.name COLLATE NOCASE, p.id,", meeting: `${at} DESC, n.id,` }[o.by]
    const rows = db.all<Task & { name: string | null; is_me: number | null; note_title: string; note_at: number; own: number; line: Id | null; start_ms: number | null }>(
      `SELECT t.*, p.name, p.is_me, n.title AS note_title, ${at} AS note_at, ${own} AS own, s.id AS line, s.start_ms ${from}
        LEFT JOIN segments s ON s.id = t.segment_id AND s.note_id = t.note_id AND s.redacted = 0 AND s.hidden = 0
        WHERE t.status ${o.state === 'open' ? '=' : '<>'} 'open' ${o.mine ? `AND (p.is_me = 1 OR (t.owner_id IS NULL AND ${own}))` : ''}
        ORDER BY ${order} t.due_at IS NULL, t.due_at, ${at} DESC, t.created_at, t.rowid`)
    const found = o.query.trim() ? rows.filter((r) => matches(`${r.title} ${r.name ?? ''} ${r.note_title}`, o.query)) : rows
    return {
      total: found.length, any: rows.length > 0 || !!db.get(`SELECT 1 ${from} LIMIT 1`),
      items: found.slice(0, o.limit).map((r) => ({
        // what the person wrote or chose is not a proposal: a name in their own notes, or anything set here
        proposed: { owner: r.owner_id !== null && !keeps(r, 'owner') && !(r.own && whoSays(r.title)), due: r.due_at !== null && !keeps(r, 'due') },
        id: r.id, title: r.title, done: done(r), dueAt: r.due_at, owner: r.owner_id && r.name !== null ? { id: r.owner_id, name: r.name, isMe: !!r.is_me } : null,
        noteId: r.note_id, noteTitle: r.note_title, noteAt: r.note_at, own: !!r.own, line: r.line === null ? null : { id: r.line, startMs: r.start_ms! },
      })),
    }
  }

  update(id: Id, patch: { done?: boolean | undefined; title?: string | undefined; ownerId?: Id | null | undefined; dueAt?: number | null | undefined }): void {
    this.ctx.db.tx(() => {
      const task = this.task(id), was = task.title
      if (patch.done !== undefined && patch.done !== done(task)) task.status = patch.done ? 'done' : 'open'
      if (patch.dueAt !== undefined) { task.due_at = patch.dueAt; keep(task, 'due') }
      if (patch.ownerId !== undefined) {
        if (patch.ownerId && !this.ctx.db.get('SELECT 1 FROM people WHERE id = :id', { id: patch.ownerId })) throw new AppError('person_not_found', 'This person no longer exists.')
        task.owner_id = patch.ownerId; keep(task, 'owner')
      }
      if (patch.title !== undefined && oneLine(patch.title) !== was) {
        this.free(task)
        task.title = oneLine(patch.title); keep(task, 'title')
        if (patch.ownerId === undefined) this.readOwner(task, was)
      } else if (patch.ownerId !== undefined) task.title = this.named(task, was)
      this.save(task)
      this.write(task, (box) => ({ checked: done(task), text: patch.title !== undefined ? task.title : patch.ownerId !== undefined ? this.named(task, box.text) : box.text }))
    })
    this.changed()
  }

  remove(id: Id): void {
    const task = this.task(id)
    this.ctx.db.tx(() => {
      this.free(task)
      this.write(task, null)
      this.ctx.db.run('DELETE FROM tasks WHERE id = :id', { id })
    })
    this.gone.set(`${task.note_id} ${markOf(task.title)}`, task)
    this.changed()
  }

  // ---- the notes
  /** A note's text changed: its tasks follow, and the other checkboxes of a task that changed follow it. In a `whole` other text only a line that clearly says the same is the same task. */
  follow(noteId: Id, whole = false): void {
    const { db } = this.ctx
    const note = this.note(noteId)
    if (!note || isSample({ source: note.source, meta: fromJson(note.meta, {}) })) return
    // the model's text comes in pieces, and says nothing about the tasks until it is whole
    const fields: Field[] = note.status === 'processing' ? ['userDoc'] : ['userDoc', 'aiDoc']
    const docs = { userDoc: this.boxes(note.user_doc), aiDoc: this.boxes(note.ai_doc) }
    const seen = this.seen(noteId), rows = this.of(noteId)
    const same = (f: Field) => { const s = seen.filter((b) => b.doc === f); return s.length === docs[f].length && s.every((b, i) => b.position === docs[f][i]!.at && b.mark === markOf(docs[f][i]!.box.text) && !!b.checked === docs[f][i]!.box.checked) }
    // a box can lag behind its task, ticked elsewhere while the model wrote; and someone added to the meeting may be who a task starts with
    const state = new Map(rows.map((t) => [t.id, done(t)]))
    const settled = seen.every((b) => !!b.checked === !!state.get(b.task_id)) && !rows.some((t) => !t.owner_id && !keeps(t, 'owner') && this.ownerIn(noteId, t.title))
    if (fields.every(same) && settled) return

    db.tx(() => {
      const tasks = new Map(rows.map((t) => [t.id, t]))
      // where the words of a task changed: its other boxes that said the same are reworded too
      const reworded = new Map<Id, string>()
      const tied: Record<Field, Tied[]> = { userDoc: [], aiDoc: [] }
      for (const f of ['userDoc', 'aiDoc'] as const) {
        const before = seen.filter((b) => b.doc === f), now = docs[f]
        if (!fields.includes(f)) continue
        const marks = now.map((b) => markOf(b.box.text))
        const pairs = pair(before.map((b) => b.mark), marks, !whole)
        if (whole) {
          const found = new Set(pairs), old = before.map((o, b) => (found.has(b) ? undefined : tasks.get(o.task_id)))
          for (const [a, b] of closest(now.map((b, a) => (pairs[a]! >= 0 ? null : b.box.text)), old.map((t) => t?.title ?? null), (a, b) => likely(now[a]!.box, old[b]!))) pairs[a] = b
        }
        const said = (id: Id, mark: string) => before.some((b, i) => b.task_id === id && b.mark === mark && pairs.some((p, k) => p === i && marks[k] === mark))
        const taken = new Set<Id>(), had = new Set(before.map((b) => b.task_id))
        now.forEach(({ box, at }, i) => {
          const old = before[pairs[i]!]
          let task = old && tasks.get(old.task_id)
          // one of two boxes with the same words got others: it is another task from here on
          if (old && task && old.mark !== marks[i] && (taken.has(task.id) || said(task.id, old.mark))) task = undefined
          if (old && task) {
            if (old.mark !== marks[i]) { const was = task.title; if (!reworded.has(task.id)) reworded.set(task.id, old.mark); task.title = box.text; keep(task, 'title'); this.readOwner(task, was) }
            if (!!old.checked !== box.checked) task.status = box.checked ? 'done' : 'open'
          } else {
            // one that is ticked in one text and not in the other is two: joining them would change what one of them says
            const other = (t: Task) => tied.userDoc.some((b) => b.task === t) || seen.some((b) => b.doc !== f && b.task_id === t.id)
            task = [...tasks.values()].find((t) => !taken.has(t.id) && !had.has(t.id) && markOf(t.title) === marks[i] && (!other(t) || done(t) === box.checked))
            if (task && !other(task) && done(task) !== box.checked) task.status = box.checked ? 'done' : 'open'
            task ??= (f === 'aiDoc' && !before.length ? this.alike(box, tied.userDoc.map((b) => b.task).filter((t) => !taken.has(t.id) && done(t) === box.checked)) : undefined) ?? this.create(noteId, box)
            if (f === 'aiDoc' && before.length && !tasks.has(task.id)) keep(task, 'added')
            tasks.set(task.id, task)
          }
          if (box.segmentId) task.segment_id = box.segmentId
          if (!task.owner_id && !keeps(task, 'owner')) this.readOwner(task, '')
          taken.add(task.id)
          tied[f].push({ box, at, task })
        })
      }
      const present = new Set([...tied.userDoc, ...tied.aiDoc].map((b) => b.task.id))
      for (const b of seen) if (!fields.includes(b.doc)) present.add(b.task_id)
      for (const t of tasks.values()) {
        if (present.has(t.id)) this.save(t)
        // one that never had a checkbox came from an import, and stays
        else if (seen.some((b) => b.task_id === t.id)) { this.gone.set(`${noteId} ${markOf(t.title)}`, t); db.run('DELETE FROM tasks WHERE id = :id', { id: t.id }) }
      }
      const texts: Partial<Record<Field, Doc>> = {}
      for (const f of fields) {
        const doc = fromJson<Doc | null>(f === 'userDoc' ? note.user_doc : note.ai_doc, null)
        const next = this.tie(noteId, f, doc, tied[f], ({ box, task }) => ({ checked: done(task), text: reworded.get(task.id) === markOf(box.text) ? task.title : box.text }))
        if (next) texts[f] = next
      }
      if (texts.userDoc || texts.aiDoc) this.ctx.use('notes').update(noteId, texts)
    })
    this.changed()
  }

  /** People in the text have another name: its tasks say so too, and nobody decided anything about them. */
  renamed(noteId: Id, field: Field, was: Doc, now: Doc): void {
    const { db } = this.ctx, before = boxesOf(was), after = boxesOf(now), seen = this.seen(noteId), tasks = this.of(noteId)
    const other = seen.filter((b) => b.doc === field && before[b.position]?.text !== after[b.position]?.text && b.mark === markOf(before[b.position]!.text))
    if (!other.length) return
    db.tx(() => {
      for (const b of other) {
        const text = after[b.position]!.text, task = tasks.find((t) => t.id === b.task_id)
        db.run('UPDATE task_boxes SET mark = :mark WHERE note_id = :noteId AND doc = :field AND position = :position', { noteId, field, position: b.position, mark: markOf(text) })
        if (task && markOf(task.title) === b.mark) this.save({ ...task, title: text })
      }
    })
    this.changed()
  }

  /**
   * The AI notes were written again, or an earlier version came back: finds the tasks they already had, gives them what
   * the person did to those, and adds the ones the person touched that the new text leaves out. Returns the text to store.
   */
  rewritten(noteId: Id, doc: Doc, said: SaidOfTasks | null): Doc {
    const note = this.note(noteId)
    if (!note || isSample({ source: note.source, meta: fromJson(note.meta, {}) })) return doc
    const whole = this.ctx.db.tx(() => this.carry(noteId, doc, said))
    this.changed()
    return whole
  }
  private carry(noteId: Id, doc: Doc, said: SaidOfTasks | null): Doc {
    const { db } = this.ctx
    const boxes = this.boxes(doc)
    const seen = this.seen(noteId), tasks = this.of(noteId)
    if (!boxes.length && !seen.some((b) => b.doc === 'aiDoc')) return doc
    const here = (t: Task, f: Field) => seen.some((b) => b.task_id === t.id && b.doc === f)
    const found = new Map<number, Task>()
    const standing = this.standing(noteId), stands = (t: Task) => here(t, 'userDoc') || standing(t)
    const free = () => tasks.filter((t) => ![...found.values()].includes(t))
    boxes.forEach(({ box }, i) => { const mark = markOf(box.text); const t = free().find((t) => markOf(t.title) === mark || (stands(t) && seen.some((b) => b.task_id === t.id && b.mark === mark))); if (t) found.set(i, t) })
    const left = free().filter((t) => !here(t, 'userDoc') && standing(t))
    for (const [i, b] of closest(boxes.map(({ box }, i) => (found.has(i) ? null : box.text)), left.map((t) => t.title), (i, b) => likely(boxes[i]!.box, left[b]!))) found.set(i, left[b]!)

    const texts = new Map<number, string>()
    const tied = boxes.map(({ box, at }, i): Tied => {
      const mark = markOf(box.text)
      let task = found.get(i) ?? this.alike(box, free().filter((t) => here(t, 'userDoc')))
      const known = !!task
      if (!task) {
        // the same words twice in one text are one task
        const twin = boxes.findIndex((b, k) => k < i && markOf(b.box.text) === mark)
        task = found.get(twin) ?? this.create(noteId, box)
      }
      found.set(i, task)
      const mine = here(task, 'userDoc'), due = said?.due.get(at) ?? null
      if (said) task.lines = JSON.stringify(box.sources.flatMap((s) => { const lines = said.lines.get(s); return lines?.length ? lines : [''] }))
      else if (markOf(task.title) !== mark) task.lines = ''
      if (known && !mine && !keeps(task, 'title')) task.title = box.text
      if (box.segmentId) task.segment_id = box.segmentId
      if (!keeps(task, 'owner') && (said || !known)) { const owner = this.ownerIn(noteId, box.text); if (owner || !mine) task.owner_id = owner }
      if (!keeps(task, 'due') && said && (due !== null || !mine)) task.due_at = due
      texts.set(at, keeps(task, 'title') && !mine ? task.title : keeps(task, 'owner') ? this.named(task, box.text) : box.text)
      if (!mine && !keeps(task, 'title')) task.title = texts.get(at)!
      return { box, at, task }
    })
    // what the person did is not lost because the model left the task out this time, unless what it says was removed from the note
    const lost = tasks.filter((t) => here(t, 'aiDoc') && !here(t, 'userDoc') && !tied.some((b) => b.task === t))
    const back = lost.filter((t) => (done(t) || t.kept) && standing(t))
    for (const t of lost) if (!back.includes(t)) db.run('DELETE FROM tasks WHERE id = :id', { id: t.id })
    for (const t of new Set(tied.map((b) => b.task))) this.save(t)
    const text = changeBoxes(doc, (_box, at) => { const b = tied.find((b) => b.at === at); return b ? { checked: done(b.task), text: texts.get(at)! } : null })
    const whole = addBoxes(text, back.map((t) => {
      const s = t.segment_id ? db.get<{ start_ms: number }>('SELECT start_ms FROM segments WHERE id = :id AND note_id = :noteId AND redacted = 0 AND hidden = 0', { id: t.segment_id, noteId }) : undefined
      return { text: t.title, checked: done(t), source: s ? { noteId, segmentId: t.segment_id!, label: clock(s.start_ms) } : null }
    }))
    // the added ones stand in the last list, so the places are read again from the finished text
    const waiting = [...tied.map((b) => ({ task: b.task, mark: markOf(texts.get(b.at)!) })), ...back.map((task) => ({ task, mark: markOf(task.title) }))]
    const order = this.boxes(whole).flatMap((b) => {
      const i = waiting.findIndex((w) => w.mark === markOf(b.box.text) && done(w.task) === b.box.checked)
      return i < 0 ? [] : [{ ...b, task: waiting.splice(i, 1)[0]!.task }]
    })
    this.tie(noteId, 'aiDoc', null, order, ({ box }) => box)
    return whole
  }

  /** What the person did to the tasks of the AI notes, for the model to use the same words. */
  decided(noteId: Id): string[] {
    const written = new Set(this.seen(noteId).filter((b) => b.doc === 'aiDoc').map((b) => b.task_id)), standing = this.standing(noteId)
    return this.of(noteId).filter((t) => written.has(t.id) && (done(t) || t.kept) && standing(t)).map((t) => t.title)
  }
  /** The text of the new note holds the same checkboxes, one note after the other, so each is tied to the copy of its task from the start. */
  copy(to: Id, from: { id: Id; lines: Map<Id, Id> }[]): void {
    const { db } = this.ctx, now = Date.now(), above = { userDoc: 0, aiDoc: 0 }
    for (const { id: noteId, lines } of from) {
      const line = (id: string) => lines.get(id) ?? id, copies = new Map<Id, Id>()
      for (const t of this.of(noteId)) {
        copies.set(t.id, newId())
        // what it became in another service belongs to the first one
        this.insert({ ...t, id: copies.get(t.id)!, note_id: to, segment_id: t.segment_id && line(t.segment_id), lines: t.lines && JSON.stringify(fromJson<string[]>(t.lines, []).map(line)), external: '{}' }, now)
      }
      for (const b of this.seen(noteId)) db.run('INSERT INTO task_boxes (note_id, doc, position, task_id, mark, checked) VALUES (:to, :doc, :position, :task, :mark, :checked)',
        { to, doc: b.doc, position: b.position + above[b.doc], task: copies.get(b.task_id)!, mark: b.mark, checked: b.checked })
      const note = this.note(noteId)!
      above.userDoc += boxesOf(fromJson<Doc | null>(note.user_doc, null)).length
      above.aiDoc += boxesOf(fromJson<Doc | null>(note.ai_doc, null)).length
    }
    this.changed()
  }
  /**
   * Tells the tasks whose words may be used again: all the lines they were written from are still in the transcript, or, when
   * those are not known, every word of theirs is still in the note. A line that was redacted, hidden or deleted takes its tasks along.
   */
  private standing(noteId: Id): (t: Task) => boolean {
    const rows = this.ctx.db.all<{ id: Id; text: string }>('SELECT id, text FROM segments WHERE note_id = :noteId AND redacted = 0 AND hidden = 0', { noteId })
    const left = new Set(rows.map((r) => r.id)), text = `${rows.map((r) => r.text).join('\n')}\n${this.ctx.use('notes').get(noteId).userText}`
    return (t) => {
      const lines = fromJson<string[]>(t.lines, []), known = lines.filter(Boolean)
      if ((t.segment_id && !left.has(t.segment_id)) || known.some((l) => !left.has(l))) return false
      return keeps(t, 'added') || (lines.length > 0 && known.length === lines.length) || stillSaid(t.title, text)
    }
  }

  /** Notes whose checkboxes were never read: from before there were tasks, or from an older backup. A few at a time. */
  async catchUp(): Promise<void> {
    const { db, log, settings } = this.ctx
    const box = '%"taskItem"%'
    const waiting = db.all<{ id: Id }>(`SELECT n.id FROM notes n WHERE (n.user_doc LIKE :box OR n.ai_doc LIKE :box) AND NOT EXISTS (SELECT 1 FROM task_boxes b WHERE b.note_id = n.id) ORDER BY n.created_at DESC`, { box })
    for (const [i, { id }] of waiting.entries()) {
      if (i % 20 === 19) await new Promise((resolve) => setImmediate(resolve))
      // a restore replaces the notes, and everything is read again after it
      if (this.closed || !db.writable) return
      try { this.follow(id) } catch (e) { log.warn('tasks not read', { noteId: id, code: (e as { code?: string }).code }) }
    }
    settings.set('tasks.read', true)
  }
  /** Another library took this one's place. */
  forget(): void { this.gone.clear() }
  /** The app is closing, and the database with it. */
  leave(): void { this.closed = true }

  // ---- internals
  private task(id: Id): Task {
    const task = this.ctx.db.get<Task>('SELECT * FROM tasks WHERE id = :id', { id })
    if (!task) throw new AppError('task_not_found', 'This task no longer exists.')
    return task
  }
  private of(noteId: Id): Task[] { return this.ctx.db.all<Task>('SELECT * FROM tasks WHERE note_id = :noteId ORDER BY created_at, rowid', { noteId }) }
  private seen(noteId: Id): Seen[] { return this.ctx.db.all<Seen>('SELECT doc, position, task_id, mark, checked FROM task_boxes WHERE note_id = :noteId ORDER BY doc, position', { noteId }) }
  private note(id: Id): NoteRow | undefined { return this.ctx.db.get<NoteRow>('SELECT id, user_doc, ai_doc, status, source, meta FROM notes WHERE id = :id', { id }) }
  /** An empty checkbox is not a task yet. */
  private boxes(doc: string | Doc | null): { box: Box; at: number }[] {
    return boxesOf(typeof doc === 'string' ? fromJson<Doc | null>(doc, null) : doc).map((box, at) => ({ box, at })).filter((b) => b.box.text)
  }

  private create(noteId: Id, box: Box): Task {
    const key = `${noteId} ${markOf(box.text)}`, before = this.gone.get(key)
    this.gone.delete(key)
    const now = Date.now()
    const task: Task = before && !this.ctx.db.get('SELECT 1 FROM tasks WHERE id = :id', { id: before.id })
      ? { ...before, status: box.checked ? 'done' : 'open', owner_id: before.owner_id && this.ctx.db.get('SELECT 1 FROM people WHERE id = :id', { id: before.owner_id }) ? before.owner_id : null }
      : { id: newId(), note_id: noteId, title: box.text, owner_id: this.ownerIn(noteId, box.text), due_at: null, status: box.checked ? 'done' : 'open', segment_id: box.segmentId, external: '{}', created_at: now, kept: '', lines: '' }
    this.insert(task, now)
    return task
  }
  private insert(t: Task, now: number): void {
    this.ctx.db.run(`INSERT INTO tasks (id, note_id, title, owner_id, due_at, status, segment_id, external, created_at, updated_at, kept, lines)
      VALUES (:id, :noteId, :title, :owner, :due, :status, :segment, :external, :createdAt, :now, :kept, :lines)`,
    { id: t.id, noteId: t.note_id, title: t.title, owner: t.owner_id, due: t.due_at, status: t.status, segment: t.segment_id, external: t.external, createdAt: t.created_at, now, kept: t.kept, lines: t.lines })
  }
  private save(t: Task): void {
    this.ctx.db.run(`UPDATE tasks SET title = :title, owner_id = :owner, due_at = :due, status = :status, segment_id = :segment, kept = :kept, lines = :lines, updated_at = :now
      WHERE id = :id AND (title, owner_id, due_at, status, segment_id, kept, lines) IS NOT (:title, :owner, :due, :status, :segment, :kept, :lines)`,
    { id: t.id, title: t.title, owner: t.owner_id, due: t.due_at, status: t.status, segment: t.segment_id, kept: t.kept, lines: t.lines, now: Date.now() })
  }

  /** Writes down which box is which task, as the text will be stored, and returns that text when it differs from `doc`. */
  private tie(noteId: Id, field: Field, doc: Doc | null, tied: Tied[], want: (b: Tied) => { checked: boolean; text: string }): Doc | null {
    const { db } = this.ctx
    const next = new Map(tied.map((b) => [b.at, want(b)]))
    db.run('DELETE FROM task_boxes WHERE note_id = :noteId AND doc = :field', { noteId, field })
    for (const b of tied) {
      const w = next.get(b.at)!
      db.run('INSERT INTO task_boxes (note_id, doc, position, task_id, mark, checked) VALUES (:noteId, :field, :at, :task, :mark, :checked)', { noteId, field, at: b.at, task: b.task.id, mark: markOf(w.text), checked: w.checked })
    }
    if (!doc || tied.every((b) => { const w = next.get(b.at)!; return w.checked === b.box.checked && w.text === b.box.text })) return null
    return changeBoxes(doc, (_box, at) => next.get(at) ?? null)
  }

  /** Carries a change made to a task into the checkboxes of its note, or takes them out. Text the model is still writing gets it at the end. */
  private write(task: Task, want: ((box: Box) => { checked: boolean; text: string }) | null): void {
    const noteId = task.note_id, note = this.note(noteId)
    if (!note) return
    const tasks = new Map(this.of(noteId).map((t) => [t.id, t]))
    const seen = this.seen(noteId), texts: Partial<Record<Field, Doc>> = {}
    for (const f of ['userDoc', 'aiDoc'] as const) {
      const doc = fromJson<Doc | null>(f === 'userDoc' ? note.user_doc : note.ai_doc, null)
      const at = new Set(seen.filter((b) => b.doc === f && b.task_id === task.id).map((b) => b.position))
      if (!doc || !at.size || (f === 'aiDoc' && note.status === 'processing')) continue
      let differs = !want
      const next = changeBoxes(doc, (box, i): BoxChange => {
        if (!at.has(i)) return null
        const c = want?.(box)
        if (c && (c.checked !== box.checked || c.text !== box.text)) differs = true
        return c ?? 'remove'
      })
      if (!differs) continue
      // taking one out moves the places of those after it
      const left = seen.filter((b) => b.doc === f && (want || b.task_id !== task.id))
      this.tie(noteId, f, null, this.boxes(next).map((b, i) => ({ ...b, task: tasks.get(left[i]!.task_id)! })), ({ box }) => box)
      texts[f] = next
    }
    if (texts.userDoc || texts.aiDoc) this.ctx.use('notes').update(noteId, texts)
  }
  /** Words and lines of the AI notes cannot be changed while the model writes them. */
  private free(task: Task): void {
    if (this.note(task.note_id)?.status === 'processing' && this.seen(task.note_id).some((b) => b.task_id === task.id && b.doc === 'aiDoc')) throw new AppError('task_writing', 'The notes are being written.')
  }

  // ---- who
  /** The model repeats what the person wrote in their own notes: the same task, told with more detail. */
  private alike(box: Box, own: Task[]): Task | undefined {
    if (!box.sources.some((s) => /[?&]view=mine/.test(s))) return undefined
    return best(own.map((t) => ({ a: box, b: t, like: retells(box.text, t.title) })))[0]?.[1]
  }
  /** The person a task starts with, as in `Ana: …`: someone of the meeting, or the only one in the app with that name. Nobody is made up. */
  private ownerIn(noteId: Id, text: string): Id | null {
    const who = whoSays(text)?.who
    if (!who) return null
    const { db } = this.ctx, name = fold(who)
    if (SELF.has(name)) return db.get<{ id: Id }>('SELECT id FROM people WHERE is_me = 1')?.id ?? null
    const one = (found: { id: Id }[]): Id | null => (found.length === 1 ? found[0]!.id : null)
    const there = db.all<{ id: Id; name: string }>('SELECT p.id, p.name FROM note_people np JOIN people p ON p.id = np.person_id WHERE np.note_id = :noteId', { noteId })
    return one(there.filter((p) => fold(p.name) === name)) ?? one(there.filter((p) => fold(p.name).startsWith(`${name} `)))
      ?? (there.some((p) => fold(p.name).startsWith(name)) ? null : one(db.all<{ id: Id }>('SELECT id FROM people WHERE name = :who COLLATE NOCASE LIMIT 2', { who })))
  }
  /** Follows the name at the start of a task when that name changed. An owner chosen on the page, whom the words never named, stays. */
  private readOwner(task: Task, was: string): void {
    if (whoSays(task.title)?.who === whoSays(was)?.who) return
    const owner = this.ownerIn(task.note_id, task.title)
    if (!owner && (!task.owner_id || this.ownerIn(task.note_id, was) !== task.owner_id)) return
    task.owner_id = owner
    if (was) keep(task, 'owner')
  }
  /** The same words with the task's owner at the start, where another person's name stands. */
  private named(task: Task, text: string): string {
    const said = whoSays(text), who = said && this.ownerIn(task.note_id, text)
    if (!said || !who || who === task.owner_id) return text
    const name = task.owner_id && this.ctx.db.get<{ name: string }>('SELECT name FROM people WHERE id = :id', { id: task.owner_id })?.name
    return name ? `${name}: ${said.rest}` : said.rest
  }
}
