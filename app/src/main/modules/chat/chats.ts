import { AppError } from '@shared/contract'
import { cutEffort } from '@shared/ai-models'
import { citeHref, filesTooBig, MOST_NAMED, type ChatFile, type MessageMeta, type OutsideAsk, type OutsideUsed, type Reach, type ScopeChoice } from '@shared/contracts/chat'
import { docText, markdownToDoc } from '@shared/doc'
import { clock } from '@shared/clock'
import { lineHref, noteHref, ownNotesHref } from '@shared/sources'
import type { ChatMessage, ChatScope, ChatThread, DocNode, Id } from '@shared/types'
import { fromJson, newId, toJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { addressesIn, fence, inert, linksOf, transcriptLines, typedAddresses } from '../../material'
import type { AskService, OutsideCall } from '../../services'
import { Engine, type Turn } from './engine'
import { Changes } from './changes'
import { stillThere } from './prepare'
import { heldLines, NONE, quoteOf, reach, sourceLost, sourceState, trashed, within, type Cite } from './sources'

interface ThreadRow { id: string; title: string; scope: string; pinned: number; created_at: number; updated_at: number }
interface MessageRow { id: string; thread_id: string; role: 'user' | 'assistant'; content: string; citations: string; model: string | null; created_at: number; meta: string }
interface Job { abort: AbortController; done: Promise<void>; model?: string | undefined; message: Id; /** what waits for the person, only here */ asks: Waiting[] }
interface Waiting { shown: OutsideAsk; end(answer: 'yes' | 'no' | 'late'): void }
export interface Tell { threads(): void; message(m: ChatMessage): void; removed(threadId: Id, ids: Id[]): void; /** a proposed change was accepted, refused or taken back */ answered(change: Id): void }

const TELL_MS = process.env.NODE_ENV === 'test' ? 1 : 70
const SAVE_MS = 1500
/** a question to the person does not hold an answer for ever */
const WAIT_MS = 10 * 60_000
/** how many uses of outside tools are kept with an answer */
const USES = 30

export class Chats implements AskService {
  private jobs = new Map<Id, Job>()
  /** what each answer added to a note, once for each time, until the app closes */
  private inserted = new Map<Id, { noteId: Id; added: DocNode[] }[]>()
  readonly changes: Changes
  private heldBefore = ''
  constructor(private ctx: Ctx, private engine: Engine, private tell: Tell) { this.changes = new Changes(ctx, (id) => tell.answered(id)) }

  // ---- conversations
  threads(o: { noteId?: Id | undefined; query?: string | undefined; limit: number }): ChatThread[] {
    const where = ['1 = 1']
    if (o.noteId) where.push("json_extract(scope, '$.noteId') = :noteId")
    if (o.query?.trim()) where.push("(title LIKE :like ESCAPE '\\' OR id IN (SELECT thread_id FROM chat_messages WHERE content LIKE :like ESCAPE '\\'))")
    return this.ctx.db.all<ThreadRow>(`SELECT * FROM chat_threads WHERE ${where.join(' AND ')} ORDER BY pinned DESC, updated_at DESC, rowid DESC LIMIT :limit`, {
      limit: o.limit, ...(o.noteId ? { noteId: o.noteId } : {}), ...(o.query?.trim() ? { like: `%${o.query.trim().replace(/[\\%_]/g, '\\$&')}%` } : {}),
    }).map(toThread)
  }
  get(id: Id): { thread: ChatThread; messages: ChatMessage[]; busy: boolean } {
    const job = this.jobs.get(id)
    return { thread: this.thread(id), messages: this.messages(id).map((m) => (m.id === job?.message ? withAsks(m, job) : m)), busy: !!job }
  }
  rename(id: Id, title: string): void { this.thread(id); this.ctx.db.run('UPDATE chat_threads SET title = :title WHERE id = :id', { id, title }); this.tell.threads() }
  pin(id: Id, pinned: boolean): void { this.ctx.db.run('UPDATE chat_threads SET pinned = :pinned WHERE id = :id', { id, pinned }); this.tell.threads() }
  setScope(id: Id, scope: ChatScope): void { this.thread(id); this.ctx.db.run('UPDATE chat_threads SET scope = :scope WHERE id = :id', { id, scope: JSON.stringify(scope) }); this.tell.threads() }
  async remove(id: Id): Promise<void> {
    await this.stop(id)
    this.ctx.db.run('DELETE FROM chat_threads WHERE id = :id', { id })
    this.tell.threads()
  }
  /** A deleted note takes the conversations about it along. */
  async forget(noteId: Id): Promise<void> {
    for (const t of this.threads({ noteId, limit: 1000 })) if (t.scope.kind === 'note') await this.remove(t.id)
    this.clean({ noteId })
    this.tell.threads()
  }
  /**
   * Takes out of other answers what came from notes deleted for good and from redacted or deleted lines: each quote, and the
   * lines of text that give it as their source. What came from a line that can still be brought back stays stored, and
   * `message` leaves it out.
   */
  clean(o: { noteId?: Id; threadId?: Id } = {}, expiring?: ReadonlySet<Id>): void {
    this.changes.clean(o.threadId, expiring)
    const { db } = this.ctx, held = heldLines(this.ctx)
    for (const r of db.all<MessageRow>("SELECT * FROM chat_messages WHERE json_extract(meta, '$.prepared') IS NOT NULL" + (o.threadId ? ' AND thread_id = :threadId' : ''), o.threadId ? { threadId: o.threadId } : {})) {
      const { prepared = [], ...meta } = fromJson<MessageMeta>(r.meta, {}), left = stillThere(this.ctx, prepared, held)
      if (left.length < prepared.length) db.run('UPDATE chat_messages SET meta = :meta WHERE id = :id', { id: r.id, meta: toJson({ ...meta, ...(left.length ? { prepared: left } : {}), removed: true }) })
    }
    for (const r of db.all<MessageRow>(`SELECT * FROM chat_messages WHERE citations <> '[]' ${o.noteId ? 'AND instr(citations, :noteId)' : ''} ${o.threadId ? 'AND thread_id = :threadId' : ''}`, { ...o })) {
      const left = this.without(r, ['gone'], held, expiring)
      if (left) db.run('UPDATE chat_messages SET content = :content, citations = :citations, meta = :meta WHERE id = :id', { id: r.id, content: left.content, citations: JSON.stringify(left.cites), meta: toJson({ ...fromJson<MessageMeta>(r.meta, {}), removed: true }) })
    }
  }
  /** An answer without what came from sources in one of these states; null when there is none. */
  private without(r: MessageRow, states: string[], held: ReadonlySet<Id>, expiring?: ReadonlySet<Id>): { content: string; cites: Cite[] } | null {
    const cites = fromJson<Cite[]>(r.citations, []), bad = cites.map((c) => !!c.noteId && states.includes(sourceState(this.ctx, expiring?.has(c.noteId) ? NONE : held, c.noteId, c.segments, r.created_at)))
    if (!bad.includes(true)) return null
    return {
      content: r.content.split('\n').filter((l) => !bad.some((b, i) => b && l.includes(`](${citeHref(i + 1)})`))).join('\n').trim(),
      cites: cites.map((c, i): Cite => (bad[i] ? { noteId: '', segmentId: null, startMs: null, quote: '', segments: [], at: 0 } : c)),
    }
  }
  /**
   * Once a transcript is gone for its age, nothing tells the lines the person had deleted or redacted from the others, so what
   * came from them goes now, also from a line that could still be brought back.
   */
  expiring(noteIds: Id[]): void {
    this.clean({}, new Set(noteIds))
    this.tell.threads()
  }
  /** Lines were deleted or brought back: the conversations on screen are read again. */
  linesChanged(): void {
    const now = [...heldLines(this.ctx)].sort().join()
    if (now === this.heldBefore) return
    this.heldBefore = now
    this.tell.threads()
  }

  // ---- asking
  send(o: { threadId?: Id | undefined; scope?: ChatScope | undefined; text: string; shown?: string | undefined; typed?: string | undefined; model?: string | undefined; files: ChatFile[]; /** a recipe running by itself */ alone?: boolean }): { threadId: Id } {
    if (o.threadId && this.jobs.has(o.threadId)) throw new AppError('chat_busy', 'Wait for the answer or stop it first.')
    if (filesTooBig(o.files)) throw new AppError('chat_files_big', 'The files are too large together.')
    this.engine.check({ question: { role: 'user', text: o.text, files: o.files }, scope: o.threadId ? this.thread(o.threadId).scope : o.scope ?? { kind: 'all' }, model: o.model })
    const threadId = this.ctx.db.tx(() => {
      const id = o.threadId ? this.thread(o.threadId).id : this.create(o.scope ?? { kind: 'all' }, o.shown ?? o.text)
      const message = this.add(id, 'user', o.shown ?? o.text, { ...(o.files.length ? { files: o.files.map(({ name, mime }) => ({ name, mime })) } : {}), ...(o.shown ? { prompt: o.text, typed: o.typed ?? '', ...(o.model ? { model: o.model } : {}) } : {}) })
      for (const f of o.files) this.ctx.db.run('INSERT INTO chat_files (id, message_id, name, mime, data) VALUES (:id, :message, :name, :mime, :data)', { id: newId(), message: message.id, name: f.name, mime: f.mime, data: f.data })
      return id
    })
    this.tell.threads()
    this.reply(threadId, o.model, [], o.alone)
    return { threadId }
  }
  retry(id: Id, model?: string): void {
    if (this.jobs.has(id)) throw new AppError('chat_busy', 'Wait for the answer or stop it first.')
    const messages = this.messages(id)
    const last = messages.findLastIndex((m) => m.role === 'user')
    if (last < 0) throw new AppError('chat_nothing', 'There is no question to answer.')
    // a recipe that ran with a model of its own is answered again by that one, unless another was chosen
    if (!cutEffort(model ?? '').ref) model = (messages[last]!.meta as MessageMeta).model ?? model
    this.engine.check({ question: this.turn(messages[last]!), scope: this.thread(id).scope, model })
    const earlier = messages.slice(last + 1)
    this.drop(id, earlier.filter((m) => !answered(m)))
    this.reply(id, model, earlier.filter(answered))
  }
  private drop(threadId: Id, messages: ChatMessage[]): void {
    for (const { id } of messages) this.ctx.db.run('DELETE FROM chat_messages WHERE id = :id', { id })
    if (messages.length) this.tell.removed(threadId, messages.map((m) => m.id))
  }
  async stop(id: Id): Promise<void> { const job = this.jobs.get(id); job?.abort.abort(); await job?.done }
  /** Waits for the answer being written and returns it, whatever became of it. */
  async finished(id: Id): Promise<ChatMessage | undefined> { await this.jobs.get(id)?.done; return this.messages(id).at(-1) }
  busy(): boolean { return this.jobs.size > 0 }
  reading(noteId: Id): boolean {
    // a folder, a person, a company or everything may hold it
    return [...this.jobs.keys()].some((id) => { const s = this.thread(id).scope; return s.kind === 'note' ? s.noteId === noteId : s.kind !== 'notes' || s.noteIds.includes(noteId) })
  }
  answerAsk(id: Id, allow: boolean): void {
    if (this.locked()) throw new AppError('locked', 'Unlock the app first.')
    const waiting = [...this.jobs.values()].flatMap((j) => j.asks).find((w) => w.shown.id === id)
    if (!waiting) throw new AppError('chat_ask_gone', 'This was already answered.')
    waiting.end(allow ? 'yes' : 'no')
  }
  private locked(): boolean { try { return this.ctx.use('privacy').locked() } catch { return false } }
  /** Shows what a tool would send and waits: for the person, for the answer to be stopped, or for too long. */
  private wait(job: Job, call: OutsideCall, tell: () => void): Promise<'yes' | 'no' | 'late'> {
    return new Promise((resolve) => {
      const stop = () => waiting.end('no'), timer = setTimeout(() => waiting.end('late'), WAIT_MS)
      const waiting: Waiting = {
        shown: { id: newId(), ...call },
        end: (answer) => {
          clearTimeout(timer)
          job.abort.signal.removeEventListener('abort', stop)
          job.asks = job.asks.filter((w) => w !== waiting)
          tell()
          resolve(answer)
        },
      }
      if (job.abort.signal.aborted) { clearTimeout(timer); resolve('no'); return }
      job.abort.signal.addEventListener('abort', stop, { once: true })
      job.asks.push(waiting)
      tell()
    })
  }
  async leave(): Promise<void> { await Promise.all([...this.jobs.keys()].map((id) => this.stop(id))) }
  /** Run at start and after a restore: an answer cut short by the app ending, or caught by a backup, is marked, so it can be asked for again. What was looked up is only for while it is written. */
  recover(): void {
    this.ctx.db.run("UPDATE chat_messages SET meta = json_set(meta, '$.state', 'stopped') WHERE json_extract(meta, '$.state') = 'writing'")
    this.ctx.db.run("UPDATE chat_messages SET meta = json_remove(meta, '$.steps') WHERE json_extract(meta, '$.steps') IS NOT NULL")
  }

  async ask(question: string, scope: ChatScope, signal: AbortSignal = new AbortController().signal) {
    const { text, citations, stopped } = await this.engine.answer({ question: { role: 'user', text: question }, history: [], scope, signal })
    if (stopped === 'aborted') throw new AppError('ai_stopped', 'Stopped.')
    return { text, citations }
  }

  /** `before` are earlier answers to the same question. They stay until this one is there. */
  private reply(threadId: Id, model?: string, before: ChatMessage[] = [], alone = false): void {
    const { scope } = this.thread(threadId)
    const messages = this.messages(threadId)
    const last = messages.findLastIndex((m) => m.role === 'user')
    const earlier = messages.slice(0, last), question = this.turn(messages[last]!), history = this.history(earlier, scope)
    const message = this.add(threadId, 'assistant', '', { state: 'writing' })
    const abort = new AbortController(), job: Job = { abort, done: Promise.resolve(), model, message: message.id, asks: [] }
    let told = 0, saved = Date.now()
    const meta: MessageMeta = { state: 'writing' }
    const put = (now: { content?: string; citations?: Cite[]; model?: string }, force = false) => {
      Object.assign(message, now, { meta: { ...meta } })
      if (force || Date.now() - saved > SAVE_MS) {
        saved = Date.now()
        this.ctx.db.run('UPDATE chat_messages SET content = :content, citations = :citations, model = :model, meta = :meta WHERE id = :id', { id: message.id, content: message.content, citations: JSON.stringify((message.citations as Cite[]).map((c) => (c.segments.length ? { ...c, quote: '' } : c))), model: message.model, meta: toJson(message.meta) })
      }
      if (force || Date.now() - told > TELL_MS) { told = Date.now(); this.tell.message(withAsks(message, job)) }
    }
    const work = async () => {
      try {
        const a = await this.engine.answer({
          question, history, scope, model: model || undefined, signal: abort.signal, alone,
          onText: (content, citations) => put({ content, citations: [...citations] }),
          onStep: (step) => { meta.steps = [...(meta.steps ?? []), step].slice(-20); put({}, true) },
          propose: (change) => { this.changes.propose(message.id, change); meta.changes = true },
          prepare: (p) => { meta.prepared = [...(meta.prepared ?? []), p] },
          outside: {
            ask: (call) => this.wait(job, call, () => put({}, true)),
            // kept apart from the list, which has only the last uses
            told: (use) => { meta.outside = [...(meta.outside ?? []), use].slice(-USES); if (heardFrom(use)) meta.heard = true; put({}, true) },
            heard: earlier.some((m) => (m.meta as MessageMeta).heard),
            before: this.usedBy(earlier),
          },
          onRefused: (refused) => { if (refused.length) meta.refused = refused; else delete meta.refused },
        })
        // the steps name notes that the answer may not cite, and nothing would take those names out later
        delete meta.state; delete meta.steps
        if (a.stopped === 'aborted') meta.state = 'stopped'
        if (a.stopped === 'length') meta.cut = true
        if (a.withoutEffort) meta.withoutEffort = a.withoutEffort
        meta.notes = a.notes
        if (a.read) meta.read = a.read
        if (a.shortened.length) meta.shortened = a.shortened
        put({ content: a.text, citations: a.citations, model: a.model }, true)
        if (a.stopped !== 'aborted') this.drop(threadId, before); else if (!a.text && before.length) this.drop(threadId, [message])
      } catch (e) {
        delete meta.state; delete meta.steps
        meta.error = e instanceof AppError ? e.code : 'internal'
        if (!(e instanceof AppError)) this.ctx.log.error('answer failed', e)
        put({}, true)
      } finally {
        this.jobs.delete(threadId)
        this.ctx.db.run('UPDATE chat_threads SET updated_at = :now WHERE id = :threadId', { threadId, now: Date.now() })
        this.tell.threads()
      }
    }
    // the job is registered before any work, so its end always finds it
    this.jobs.set(threadId, job)
    job.done = Promise.resolve().then(work)
    this.tell.message(message)
  }
  private turn(m: ChatMessage, past = false): Turn {
    const files = m.role === 'user' ? this.ctx.db.all<{ name: string; mime: string; data: string }>(`SELECT name, mime, ${past ? "CASE WHEN mime LIKE 'image/%' THEN '' ELSE data END AS data" : 'data'} FROM chat_files WHERE message_id = :id ORDER BY rowid`, { id: m.id }) : []
    const { prompt, typed = '' } = m.meta as MessageMeta
    return { role: m.role, ...(prompt === undefined ? { text: m.content } : { text: prompt, typed }), ...(files.length ? { files } : {}) }
  }
  /** Earlier questions with their answers. Those that failed stay out, and so do those answered from notes the conversation may not look at now. */
  private history(messages: ChatMessage[], scope: ChatScope): Turn[] {
    const samples = this.ctx.use('notes').samples()
    return messages.flatMap((m, i) => {
      if (m.role !== 'user') return []
      const next = messages.findIndex((x, k) => k > i && x.role === 'user')
      const answer = messages.slice(i + 1, next < 0 ? undefined : next).findLast(answered)
      const notes = answer && (answer.meta as MessageMeta).notes
      return notes && within(this.ctx, scope, notes, samples) ? [this.turn(m, true), this.withChanges(answer)] : []
    })
  }

  /** The transcript lines and the notes these answers came from. A message in memory does not say which lines. */
  private usedBy(messages: ChatMessage[]): { lines: Id[]; notes: Id[] } {
    const rows = this.ctx.db.all<{ citations: string }>('SELECT citations FROM chat_messages WHERE id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify(messages.map((m) => m.id)) })
    const metas = messages.map((m) => m.meta as MessageMeta)
    return { lines: [...rows.flatMap((r) => fromJson<Cite[]>(r.citations, []).flatMap((c) => c.segments)), ...metas.flatMap((m) => m.prepared ?? []).flatMap((p) => p.lines)], notes: metas.flatMap((m) => m.notes ?? []) }
  }

  /** An earlier answer, with what it proposed and prepared: "even shorter" may be about a text that is not in the note. */
  private withChanges(m: ChatMessage): Turn {
    const { changes, prepared = [] } = m.meta as MessageMeta, first = this.turn(m)
    const turn = { ...first, text: [first.text, ...prepared.map((p) => fence(p.kind === 'message' ? 'prepared_message' : 'prepared_event', inert(p.text), { title: p.title, ...(p.kind === 'message' ? { where: p.where } : { start: new Date(p.startsAt).toString() }) }))].join('\n\n') }
    if (!changes) return turn
    const said = { open: 'not answered yet', accepted: 'accepted', refused: 'refused' }
    return { ...turn, text: [turn.text, ...this.changes.of(m.id).map((c) => fence('proposed_change', inert(c.after), { note: c.title, text: c.field === 'aiDoc' ? 'ai' : 'own', person: said[c.state] }))].join('\n\n') }
  }

  // ---- around an answer
  insert(messageId: Id, noteId: Id): void {
    const read = () => this.ctx.db.get<MessageRow>('SELECT * FROM chat_messages WHERE id = :messageId', { messageId })
    const shown = read()
    if (!shown) throw new AppError('chat_not_found', 'This message no longer exists.')
    // the conversation may have been open since before a line was deleted: what came from it does not go in
    this.clean({ threadId: shown.thread_id })
    const { citations, content } = this.message(read()!)
    if (content !== shown.content) {
      this.tell.threads()
      if (!content) throw sourceLost()
    }
    const markdown = content.replace(/ ?\[(\d+)\]\(acai:\/cite\/\d+\)/g, (_m, n: string) => {
      const c = citations[Number(n) - 1]
      return c?.noteId ? ` [${c.startMs === null ? '•' : clock(c.startMs)}](${c.segmentId ? lineHref(c.noteId, c.segmentId) : c.own ? ownNotesHref(c.noteId) : noteHref(c.noteId)})` : ''
    })
    const notes = this.ctx.use('notes')
    const note = notes.get(noteId), { userDoc } = note
    if (note.trashedAt) throw trashed()
    const before = isEmpty(userDoc?.content) ? [] : userDoc!.content!
    const doc = markdownToDoc(markdown), added = doc.content ?? []
    // an address only written out in the answer was not typed by the person, so it must not become one they trust
    const typed = typedAddresses(note), linked = new Set(linksOf(doc))
    const fromAi = [...addressesIn(doc)].filter((url) => !typed.has(url) && !linked.has(url))
    notes.update(noteId, { userDoc: { type: 'doc', content: [...before, ...added] }, ...(fromAi.length ? { meta: { ...note.meta, fromAi: [...new Set([...(note.meta.fromAi ?? []) as string[], ...fromAi])] } } : {}) })
    this.inserted.set(messageId, [...this.inserted.get(messageId) ?? [], { noteId, added }])
  }
  undoInsert(messageId: Id): Id {
    const late = (): AppError => new AppError('chat_undo_late', 'The text was changed since, so it was not taken out.')
    const notes = this.ctx.use('notes')
    const times = this.inserted.get(messageId) ?? [], last = times.at(-1)
    if (!last?.added.length) throw late()
    const { noteId, added } = last
    const content = notes.get(noteId).userDoc?.content ?? []
    // the editor may have stored the same text with other attributes
    const same = (n: DocNode | undefined, m: DocNode) => n?.type === m.type && docText({ type: 'doc', content: [n] }) === docText({ type: 'doc', content: [m] })
    const at = content.findLastIndex((_, i) => added.every((m, k) => same(content[i + k], m)))
    if (at < 0) throw late()
    const left = content.toSpliced(at, added.length)
    notes.update(noteId, { userDoc: { type: 'doc', content: left.length ? left : [{ type: 'paragraph' }] } })
    this.inserted.set(messageId, times.slice(0, -1))
    return noteId
  }
  scopes(query: string): ScopeChoice[] {
    const q = `%${query.trim().replace(/[\\%_]/g, '\\$&')}%`
    const { db } = this.ctx
    // the same count the person sees over the box once it is picked
    const choice = (scope: ChatScope, name: string): ScopeChoice => ({ scope, name, detail: String(reach(this.ctx, scope, 0)?.total ?? 0) })
    return [
      ...db.all<{ id: string; name: string }>("SELECT f.id, f.name FROM folders f WHERE f.name LIKE :q ESCAPE '\\' ORDER BY f.pinned DESC, f.name COLLATE NOCASE LIMIT 8", { q })
        .map((r) => choice({ kind: 'folder', folderId: r.id }, r.name)),
      ...db.all<{ id: string; name: string }>("SELECT p.id, p.name, count(n.id) AS n FROM people p JOIN note_people np ON np.person_id = p.id JOIN notes n ON n.id = np.note_id AND n.trashed_at IS NULL WHERE p.is_me = 0 AND (p.name LIKE :q ESCAPE '\\' OR p.email LIKE :q ESCAPE '\\') GROUP BY p.id ORDER BY n DESC, p.name COLLATE NOCASE LIMIT 8", { q })
        .map((r) => choice({ kind: 'person', personId: r.id }, r.name)),
      ...db.all<{ id: string; title: string; created_at: number }>("SELECT id, title, created_at FROM notes WHERE trashed_at IS NULL AND title LIKE :q ESCAPE '\\' ORDER BY created_at DESC LIMIT 8", { q })
        .map((r): ScopeChoice => ({ scope: { kind: 'note', noteId: r.id }, name: r.title, detail: String(r.created_at) })),
    ]
  }
  /** The notes the next question can look at. */
  reach(scope: ChatScope): Reach {
    const found = reach(this.ctx, scope, MOST_NAMED)
    return { gone: !found, ...(found ?? { total: 0, notes: [] }) }
  }
  names(scope: ChatScope | undefined, noteIds: Id[]): { scope: string | null; notes: Record<Id, string> } {
    const { db } = this.ctx
    const one = (sql: string, id: Id) => db.get<{ name: string }>(sql, { id })?.name ?? null
    const name = !scope || scope.kind === 'all' ? null : scope.kind === 'note' ? one('SELECT title AS name FROM notes WHERE id = :id', scope.noteId) : scope.kind === 'folder' ? one('SELECT name FROM folders WHERE id = :id', scope.folderId)
      : scope.kind === 'person' ? one('SELECT name FROM people WHERE id = :id', scope.personId) : scope.kind === 'company' ? one('SELECT name FROM companies WHERE id = :id', scope.companyId) : null
    return { scope: name, notes: Object.fromEntries(db.all<{ id: string; title: string }>('SELECT id, title FROM notes WHERE id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify(noteIds) }).map((r) => [r.id, r.title])) }
  }

  // ---- storage
  private thread(id: Id): ChatThread {
    const row = this.ctx.db.get<ThreadRow>('SELECT * FROM chat_threads WHERE id = :id', { id })
    if (!row) throw new AppError('chat_not_found', 'This conversation no longer exists.')
    return toThread(row)
  }
  private messages(threadId: Id): ChatMessage[] {
    this.clean({ threadId })
    return this.ctx.db.all<MessageRow>('SELECT * FROM chat_messages WHERE thread_id = :threadId ORDER BY created_at, rowid', { threadId }).map((r) => this.message(r))
  }
  /** As it may be shown and sent: without what came from a deleted line, also while that can still be undone. */
  private message(r: MessageRow): ChatMessage {
    const held = heldLines(this.ctx), left = held.size ? this.without(r, ['held', 'gone'], held) : null
    const { prepared, ...rest } = fromJson<MessageMeta>(r.meta, {}), there = held.size && prepared ? stillThere(this.ctx, prepared) : prepared
    const meta = { ...rest, ...(there?.length ? { prepared: there } : {}), ...(left || there?.length !== prepared?.length ? { removed: true } : {}) }
    const citations = (left?.cites ?? fromJson<Cite[]>(r.citations, [])).map(({ segments, at, ...c }) => ({
      ...c, quote: segments.length ? quoteOf(transcriptLines(this.ctx.db, c.noteId, '', segments).map((l) => l.text).join(' ').slice(at)) : c.quote,
    }))
    return { id: r.id, threadId: r.thread_id, role: r.role, content: left?.content ?? r.content, citations, model: r.model, createdAt: r.created_at, meta }
  }
  private create(scope: ChatScope, text: string): Id {
    const id = newId(), now = Date.now()
    const line = text.trim().split('\n')[0]!
    this.ctx.db.run('INSERT INTO chat_threads (id, title, scope, created_at, updated_at) VALUES (:id, :title, :scope, :now, :now)', { id, title: line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line, scope: JSON.stringify(scope), now })
    return id
  }
  private add(threadId: Id, role: ChatMessage['role'], content: string, meta: Record<string, unknown>): ChatMessage {
    const m: ChatMessage = { id: newId(), threadId, role, content, citations: [], model: null, createdAt: Date.now(), meta }
    this.ctx.db.run('INSERT INTO chat_messages (id, thread_id, role, content, created_at, meta) VALUES (:id, :threadId, :role, :content, :now, :meta)', { id: m.id, threadId, role, content, now: m.createdAt, meta: toJson(meta) })
    if (role === 'user') this.tell.message(m)
    return m
  }
}
const toThread = (r: ThreadRow): ChatThread => ({ id: r.id, title: r.title, scope: fromJson<ChatScope>(r.scope, { kind: 'all' }), pinned: !!r.pinned, createdAt: r.created_at, updatedAt: r.updated_at })
const withAsks = (m: ChatMessage, job: Job): ChatMessage => (job.asks.length ? { ...m, meta: { ...m.meta, asks: job.asks.map((w) => w.shown) } } : m)
/** whether words of the server may be in the answer */
const heardFrom = (u: OutsideUsed): boolean => u.outcome === 'done' || u.outcome === 'failed'
const answered = (m: ChatMessage): boolean => m.role === 'assistant' && !!m.content && !(m.meta as MessageMeta).error
const isEmpty = (content: DocNode[] | undefined): boolean => !content?.length || (content.length === 1 && content[0]!.type === 'paragraph' && !docText({ type: 'doc', content }).trim())
