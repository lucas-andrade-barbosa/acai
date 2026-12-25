import { AppError } from '@shared/contract'
import type { EnhanceState, NoteVersion, TemplateChoice, TemplateSuggestion } from '@shared/contracts/enhance'
import { docText, docToMarkdown, markdownToDoc } from '@shared/doc'
import type { Doc, Id, Note, Template } from '@shared/types'
import { fromJson, newId, toJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { halfHeard, locked } from '../../lock'
import { byRef, fitLines, linkPointers, onlyLinksTo, ownLines, personName, show, tidyLinks, tokens, transcriptLines, typedAddresses, withoutThinking, worthReading } from '../../material'
import type { EnhanceService, SaidOfTasks, TasksService } from '../../services'
import { aboutNotes, chooseTemplate, remember, type Remembered } from './choice'
import { takeDates } from './dates'
import { fakeNotes } from './fake'
import { fingerprint } from '../../fingerprint'
import { condensePrompt, titlePrompt, writePrompt } from './prompts'
import type { Rules } from './rules'
import { suggest } from './suggest'
import type { Templates } from './templates'

export interface RunOptions { templateId?: Id | null; instructions?: string; language?: string | null; /** goes by the instructions of the last attempt, when it failed */ again?: boolean; /** the outside program that asked */ by?: string }
interface Job { by?: string | undefined; abort: AbortController; done: Promise<void>; phase: 'reading' | 'writing'; part: { at: number; of: number } | null; /** the app is closing: leave a trace, so the work starts again next time */ quitting: boolean }
/** `written` is the fingerprint of the notes as the model left them, `last` of what this job put in the note most recently */
interface Row { note_id: string; error: string | null; cut: number; model: string | null; written: string; until_ms: number; last: string; pending: string | null; retold: number; choice: string | null; instructions: string | null }
interface VersionRow { id: string; template_id: string | null; doc: string; model: string | null; created_at: number; written: string | null; until_ms: number | null; retold: number | null; choice: string | null; from_chat: number | null; put: string | null }
/** Notes with what is known about them, so that bringing them back also brings back whether a person had edited them. */
interface Snapshot { doc: Doc | null; templateId: Id | null; model: string | null; written: string; until: number; retold?: boolean; choice?: string | null }
interface Pending { options: RunOptions; before: Snapshot; attempt: number }

/** why notes do not cover everything, as stored: 1 and 2 */
const CUT = ['room', 'empty'] as const
const KEEP_VERSIONS = 20
const SHOW_EVERY_MS = process.env.NODE_ENV === 'test' ? 5 : 400
/** room for instructions and the person's own notes around a part of the transcript */
const OVERHEAD = 1500
/** with less room than this, in tokens, what was said is not worth sending */
const LEAST = 500

export class Writer implements EnhanceService {
  private jobs = new Map<Id, Job>()
  private replaced: Parameters<EnhanceService['whenReplaced']>[0] = () => {}
  /** recordings that ended and whose last words are still coming */
  private owed = new Set<Id>()
  private closing = false
  constructor(private ctx: Ctx, private store: Templates, private rules: Rules, private tell: (noteId: Id, state: EnhanceState) => void) {}

  templates(): Template[] { return this.store.list().filter((t) => t.enabled) }
  busy(): boolean { return this.jobs.size > 0 }
  writing(noteId: Id): boolean { return this.jobs.has(noteId) }
  whenReplaced(keep: Parameters<EnhanceService['whenReplaced']>[0]): void { this.replaced = keep }

  state(noteId: Id): EnhanceState {
    const row = this.row(noteId), job = this.jobs.get(noteId)
    const note = this.ctx.use('notes').get(noteId)
    const until = this.spokenUntil(noteId)
    const template = this.choose(noteId)
    return {
      phase: job?.phase ?? 'idle', part: job?.part ?? null, error: job ? null : row?.error ?? null, cut: !job && row?.cut ? CUT[row.cut - 1] ?? 'room' : null,
      material: until > 0 || !!note.userText.trim(),
      outdated: !job && !!note.aiDoc && !!row?.written && (until > row.until_ms || (!!row.retold && until > 0)),
      template,
      suggestion: job ? null : this.suggestion(note, template),
      versions: this.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM note_versions WHERE note_id = :noteId', { noteId })!.n,
    }
  }

  /** Writes the notes and resolves when they are done. Rejects when they could not be written. */
  async run(noteId: Id, options: RunOptions = {}): Promise<void> { await this.begin(noteId, options).done }

  /** Checks that the notes can be written, then starts. The job never rejects unheard: its failure is also kept in the note's state. */
  begin(noteId: Id, { again, ...options }: RunOptions = {}, attempt = 1): { done: Promise<void> } {
    // a job that cannot save would stay "writing" until the app is restarted
    if (!this.ctx.db.writable) throw new AppError('restoring', 'A backup is being restored. Try again when it ends.')
    const note = this.ctx.use('notes').get(noteId)
    if (!this.ctx.use('ai').ready()) throw new AppError('ai_not_set', 'Connect an AI provider in the settings first.')
    if (note.status === 'recording' || note.status === 'paused') throw new AppError('enhance_recording', 'Finish the recording first.')
    if (!this.spokenUntil(noteId) && !note.userText.trim()) throw new AppError('enhance_nothing', 'There is no transcript and there are no notes yet.')
    // the template and the language are kept with the note; only this would be lost
    if (again) options.instructions ??= this.row(noteId)?.instructions ?? undefined
    const previous = this.jobs.get(noteId)
    // the person's own writing goes on, and a program waits for its turn
    if (previous && options.by) throw new AppError('enhance_busy', 'The notes are being written. Try again when they are done.')
    previous?.abort.abort()
    const job: Job = { by: options.by, abort: new AbortController(), phase: 'reading', part: null, quitting: false, done: Promise.resolve() }
    job.done = (async () => { await previous?.done.catch(() => {}); this.jobs.set(noteId, job); await this.work(noteId, options, job, attempt) })()
    job.done.catch(() => {})
    this.jobs.set(noteId, job)
    return job
  }

  async stop(noteId: Id, by?: string): Promise<void> {
    const job = this.jobs.get(noteId)
    if (by !== undefined && job?.by !== by) return
    job?.abort.abort()
    await job?.done.catch(() => {})
  }
  expect(noteId: Id): void { this.owed.add(noteId) }
  /** The app is closing. */
  async leave(): Promise<void> {
    this.closing = true
    for (const noteId of this.owed) if (!halfHeard(this.ctx, noteId)) this.afterRecording(noteId)
    for (const job of this.jobs.values()) { job.quitting = true; job.abort.abort() }
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done))
  }
  /** Run at start and after a restore: notes that were being written when the app ended go back to how they were, and are written again once. Also when the app is unlocked, for those that waited. */
  recover(): void {
    for (const r of this.ctx.db.all<Row>('SELECT * FROM enhance_state WHERE pending IS NOT NULL')) {
      const pending = fromJson<Pending | null>(r.pending, null)
      if (this.jobs.has(r.note_id)) continue
      try {
        if (pending) this.putBack(r.note_id, pending)
        if (this.ctx.use('notes').get(r.note_id).status === 'processing') this.ctx.use('notes').update(r.note_id, { status: 'ready' })
        if (locked(this.ctx)) continue
        this.ctx.db.run('UPDATE enhance_state SET pending = NULL WHERE note_id = :id', { id: r.note_id })
        if (pending && pending.attempt < 2 && this.ctx.use('ai').ready()) this.begin(r.note_id, pending.options, pending.attempt + 1)
      } catch (e) { this.ctx.log.warn('notes not resumed', { noteId: r.note_id, code: (e as { code?: string }).code }) }
    }
  }

  /** After a recording: writes unless the person turned it off, there is too little or nothing new, or they edited the notes by hand. While the app is locked or closing it is only written down, for `recover`. */
  afterRecording(noteId: Id): void {
    this.owed.delete(noteId)
    if (!this.ctx.settings.get<boolean>('enhance.auto') || !this.ctx.use('ai').ready()) return
    if (!this.ctx.use('notes').exists(noteId)) return
    const note = this.ctx.use('notes').get(noteId)
    const row = this.row(noteId)
    if (note.trashedAt || (note.aiDoc && (fingerprint(note.aiDoc) !== row?.written || this.spokenUntil(noteId) <= row.until_ms))) return
    if (!worthReading(this.ctx.db, note)) return
    if (!this.closing && !locked(this.ctx)) { this.begin(noteId); return }
    const before = this.snapshot(noteId)
    this.save(noteId, { last: fingerprint(before.doc), pending: toJson({ options: {}, before, attempt: 0 } satisfies Pending) })
  }

  /** People were named or lines brought back: what was written before does not know. */
  retold(noteId: Id): void {
    if (!this.row(noteId)) return
    this.save(noteId, { retold: 1 })
    this.ctx.db.run('UPDATE enhance_versions SET retold = 1 WHERE version_id IN (SELECT id FROM note_versions WHERE note_id = :noteId)', { noteId })
    this.say(noteId)
  }

  /** The person picks the template the next writing goes by. Nothing is written, and the notes there stay as they are. */
  pick(noteId: Id, templateId: Id | null): void {
    if (this.jobs.has(noteId)) throw new AppError('enhance_busy', 'The notes are being written.')
    this.ctx.use('notes').get(noteId)
    if (templateId && !this.store.get(templateId)) throw new AppError('template_not_found', 'This template no longer exists.')
    this.save(noteId, { choice: toJson({ templateId, by: 'person', before: aboutNotes(this.row(noteId)?.choice) } satisfies Remembered) })
    this.say(noteId)
  }

  /** Only where the usual way is to let the AI choose, so nothing the person, a folder or a rule chose is ever questioned. */
  private suggestion(note: Note, { templateId, from }: TemplateChoice): TemplateSuggestion | null {
    if (templateId !== null || from.by !== 'usual' || note.trashedAt || note.source === 'import') return null
    if (this.ctx.db.get('SELECT 1 FROM enhance_dismissed WHERE note_id = :id', { id: note.id })) return null
    return suggest(this.rules.signals(note), (id) => !!this.store.get(id)?.enabled)
  }
  dismissSuggestion(noteId: Id): void {
    this.ctx.use('notes').get(noteId)
    this.ctx.db.run('INSERT OR IGNORE INTO enhance_dismissed (note_id) VALUES (:noteId)', { noteId })
    this.say(noteId)
  }

  // ---- versions
  versions(noteId: Id): NoteVersion[] {
    return this.versionRows(noteId).map((v) => ({
      id: v.id, createdAt: v.created_at, model: v.model, templateName: v.template_id ? this.store.get(v.template_id)?.name ?? null : null, markdown: docToMarkdown(fromJson<Doc | null>(v.doc, null)),
    }))
  }
  /** A swap, so nothing is lost and doing it twice returns to where it started. `exact` is for a text the person accepted as it is; otherwise what they did to its tasks since is put into it. */
  restore(noteId: Id, versionId?: Id, exact = false): void {
    if (this.jobs.has(noteId)) throw new AppError('enhance_busy', 'The notes are being written.')
    const rows = this.versionRows(noteId)
    const version = versionId ? rows.find((v) => v.id === versionId) : rows[0]
    if (!version) throw new AppError('version_not_found', 'There is no such version.')
    const notes = this.ctx.use('notes')
    this.ctx.db.tx(() => {
      const put = rows[0]!.put ?? undefined
      // it leaves the list before the current notes join it, so a full list loses nothing
      this.ctx.db.run('DELETE FROM note_versions WHERE id = :id', { id: version.id })
      const stored = fromJson<Doc>(version.doc, { type: 'doc' }), doc = (exact ? null : this.tasks()?.rewritten(noteId, stored, null)) ?? stored
      this.keep(noteId, this.snapshot(noteId), version.from_chat ? fingerprint(doc) : '', put)
      notes.update(noteId, { aiDoc: doc, templateId: version.template_id && this.store.get(version.template_id) ? version.template_id : null }, null, exact)
      this.save(noteId, { error: null, instructions: null, cut: 0, model: version.model, written: version.written ?? '', until_ms: version.until_ms ?? 0, retold: version.retold ?? 0,
        choice: version.choice ?? (version.template_id ? toJson({ templateId: version.template_id, by: 'note' } satisfies Remembered) : null) })
    })
    this.say(noteId)
  }

  /** The text counts as the person's: `written` stays, so a later recording does not write over it. */
  replace(noteId: Id, doc: Doc): void {
    if (this.jobs.has(noteId)) throw new AppError('enhance_busy', 'The notes are being written.')
    const before = this.snapshot(noteId), print = fingerprint(doc)
    if (fingerprint(before.doc) === print) return
    // going back to a version is a swap, so going back and forth does not fill the list
    const same = this.versionRows(noteId).find((v) => fingerprint(fromJson<Doc | null>(v.doc, null)) === print)
    if (same) { this.restore(noteId, same.id, true); return }
    this.ctx.db.tx(() => { this.keep(noteId, before, print); this.ctx.use('notes').update(noteId, { aiDoc: doc }, null, true) })
    this.say(noteId)
  }

  // ---- the work
  private async work(noteId: Id, options: RunOptions, job: Job, attempt: number): Promise<void> {
    const notes = this.ctx.use('notes')
    if (!notes.exists(noteId)) { this.jobs.delete(noteId); return }
    const pending: Pending = { options, before: this.snapshot(noteId), attempt }
    const failed = this.row(noteId)?.error ?? null
    try {
      job.abort.signal.throwIfAborted()
      this.save(noteId, { error: null, cut: 0, last: fingerprint(pending.before.doc), pending: toJson(pending), retold: 0 })
      // kept from here, so that trying again after a failure still goes by it, and told apart from what the notes there were written with
      const asked = this.asked(options)
      if (asked) this.save(noteId, { choice: toJson({ ...remember(asked), before: aboutNotes(pending.before.choice) } satisfies Remembered) })
      if (options.language !== undefined) notes.update(noteId, { summaryLanguage: options.language })
      notes.update(noteId, { status: 'processing' })
      this.say(noteId)

      const until = this.spokenUntil(noteId)
      const written = await this.write(noteId, options, job, pending)
      job.abort.signal.throwIfAborted()
      this.ctx.db.tx(() => {
        this.noticeEdit(noteId, pending)
        this.keep(noteId, { ...pending.before, retold: pending.before.retold || !!this.row(noteId)?.retold })
        // the notes are done here; naming them must not hold them back, nor leave them unfinished if the app ends
        const doc = this.tasks()?.rewritten(noteId, written.doc, written.said) ?? written.doc
        this.change(noteId, options.by, { aiDoc: doc, templateId: written.template?.id ?? null, ...(notes.get(noteId).status === 'processing' ? { status: 'ready' as const } : {}) })
        if (options.by) this.replaced(options.by, noteId, pending.before.doc, true)
        this.save(noteId, { written: fingerprint(written.doc), until_ms: until, cut: written.cut ? CUT.indexOf(written.cut) + 1 : 0, model: written.model, pending: null, instructions: null, choice: toJson(remember(written.choice)) })
      })
      await this.nameNote(noteId, docText(written.doc), written.template, job)
      this.settle(noteId, job)
      this.ctx.bus.emit('note.enhanced', { id: noteId })
    } catch (e) {
      const stopped = job.abort.signal.aborted
      try {
        if (notes.exists(noteId)) {
          const mustReturn = !!this.row(noteId)?.pending
          if (mustReturn) this.putBack(noteId, pending)
          if (mustReturn && stopped) this.save(noteId, { choice: pending.before.choice ?? null })
          // when the app is closing the pending work stays written down
          const error = stopped ? null : e instanceof AppError ? e.code : 'internal'
          // what a program asked for is not taken up when the person tries again: that still goes by what they asked for themselves
          if (!job.quitting || !mustReturn) this.save(noteId, { pending: null, ...(options.by ? { error: stopped ? failed : error } : { error, instructions: stopped ? null : options.instructions ?? null }) })
        }
      } finally {
        // a database that refuses even this must not leave the job running for ever: what is pending is settled at the next start
        this.settle(noteId, job)
      }
      if (!stopped) { if (!(e instanceof AppError)) this.ctx.log.error('notes failed', e); throw e }
    }
  }
  /** `by`: the program that asked for it, whose change it then is. */
  private change(noteId: Id, by: string | undefined, values: Partial<Pick<Note, 'title' | 'titleSource' | 'aiDoc' | 'templateId' | 'status'>>): void {
    const notes = this.ctx.use('notes')
    if (by) notes.byProgram(noteId, () => notes.update(noteId, values))
    else notes.update(noteId, values)
  }
  /** Leaves the note's status alone when something else, such as a new recording, already changed it. */
  private settle(noteId: Id, job: Job): void {
    if (this.jobs.get(noteId) === job) this.jobs.delete(noteId)
    const notes = this.ctx.use('notes')
    if (!notes.exists(noteId)) return
    const note = notes.get(noteId)
    if (note.status === 'processing' && !this.jobs.has(noteId)) notes.update(noteId, { status: note.aiDoc || !this.row(noteId)?.error ? 'ready' : 'failed' })
    this.say(noteId)
  }
  private putBack(noteId: Id, pending: Pending): void {
    if (pending.before.retold) this.save(noteId, { retold: 1 })
    this.noticeEdit(noteId, pending)
    const notes = this.ctx.use('notes')
    const back = fingerprint(pending.before.doc)
    if (this.row(noteId)?.last === back) return
    this.ctx.db.tx(() => { this.save(noteId, { last: back }); notes.update(noteId, { aiDoc: pending.before.doc }) })
  }
  /**
   * The person may save an edit while the notes are being written. A document this job did not put there is theirs, and
   * becomes what a stop brings back and what the finished notes keep as the version before.
   */
  private noticeEdit(noteId: Id, pending: Pending): void {
    const doc = this.ctx.use('notes').get(noteId).aiDoc, now = fingerprint(doc), last = this.row(noteId)?.last ?? ''
    if (now === last) return
    // once new text was shown, the edit may be of that, so the notes from before it are kept as well
    if (last !== fingerprint(pending.before.doc)) {
      this.keep(noteId, pending.before)
      if (pending.options.by) this.replaced(pending.options.by, noteId, pending.before.doc, false)
    }
    pending.before = { ...pending.before, doc }
    this.save(noteId, { last: now, pending: toJson(pending) })
  }

  private async write(noteId: Id, options: RunOptions, job: Job, pending: Pending): Promise<{ doc: Doc; said: SaidOfTasks; cut: EnhanceState['cut']; model: string; template: Template | null; choice: TemplateChoice }> {
    const { db, settings } = this.ctx
    const ai = this.ctx.use('ai'), notes = this.ctx.use('notes')
    const signal = job.abort.signal
    const note = notes.get(noteId)
    const choice = this.asked(options) ?? this.choose(noteId)
    const template = choice.templateId === null ? null : this.store.get(choice.templateId)
    const language = this.language(note.summaryLanguage, template)
    const ownMarkdown = docToMarkdown(note.userDoc)
    const spoken = transcriptLines(db, noteId)
    const { input, most } = ai.limits()
    // what the person typed may use whatever a short transcript leaves free
    const typed = ownLines(ownMarkdown, noteId)
    const me = this.aboutMe()
    const own = fitLines(typed, Math.max(Math.floor(input / 3), input - OVERHEAD - tokens(me) - tokens(show(spoken))))
    let cut = own.length < typed.length, empty = false
    const lines = byRef(spoken, own)
    const folders = notes.folders().filter((f) => note.folderIds.includes(f.id)).map((f) => ({ name: f.name, instructions: f.instructions }))
    const compose = (material: string, condensed: boolean) => writePrompt({
      about: { title: note.titleSource === 'ai' ? '' : note.title, when: new Date(note.startedAt ?? note.createdAt).toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' }), people: note.people.map((p) => personName(p) + (p.isMe ? ' (Me)' : '')), folders, me },
      own, material, condensed, template, instructions: options.instructions ?? '', language, tasks: this.tasks()?.decided(noteId) ?? [],
    })

    let material = show(spoken), condensed = false
    // what goes with the material may leave it no room, and then reading a long meeting in parts would be paid for nothing
    const bare = compose('', true), free = most - tokens(bare.system) - tokens(bare.user) - 1
    if (free < Math.min(LEAST, tokens(material))) throw new AppError('ai_too_long', 'The instructions leave no room for the meeting in this model.')
    const room = Math.min(free, Math.max(LEAST, input - OVERHEAD - tokens(me) - tokens(show(own))))
    for (let round = 0; tokens(material) > room && round < 4; round++) {
      const size = Math.max(LEAST, Math.min(input, ai.limits({ tier: 'fast' }).input) - OVERHEAD), whole = material.split('\n')
      const parts = pack(whole, size)
      if (whole.some((l) => tokens(l) > size)) cut = true
      const out: string[] = []
      for (const [i, part] of parts.entries()) {
        job.part = { at: i + 1, of: parts.length }
        this.say(noteId)
        const p = condensePrompt(part, i + 1, parts.length, round > 0)
        let points = ''
        for (let attempt = 0; !points && attempt < 2; attempt++) {
          const reply = await ai.complete({ tier: 'fast', signal, messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }], fake: () => ({ text: part.split('\n').filter((_, k) => k % 8 === 0).map((l) => l.replace(/^\[([^\]]+)\] (.*)$/, '- $2 [[$1]]')).join('\n') }) })
          signal.throwIfAborted()
          points = withoutThinking(reply.text).trim()
          if (points && reply.stopped === 'length') cut = true
        }
        // small talk leaves nothing to note, but the person is told that a part is missing
        if (!points) { empty = true; continue }
        // it repeats what was said, so it is as little to be trusted as the transcript
        out.push(points.replace(/</g, '‹').replace(/>/g, '›'))
      }
      if (!out.length) throw new AppError('ai_bad_answer', 'The model returned nothing for any part of the meeting.')
      material = out.join('\n')
      condensed = true
    }
    // a model that does not shorten anything must not stop the notes from being written
    if (tokens(material) > room) { material = pack(material.split('\n'), room)[0]!; cut = true }

    job.phase = 'writing'; job.part = null
    this.say(noteId)
    const prompt = compose(material, condensed)
    const allowed = new Set([...typedAddresses(note), ...[...lines.values()].map((l) => l.href)])
    const finish = (text: string) => takeDates(onlyLinksTo(markdownToDoc(linkPointers(tidyLinks(withoutThinking(text)), lines)), allowed), [...lines.values()], note.startedAt ?? note.createdAt)
    let text = '', shown = 0
    const reply = await ai.complete({
      tier: 'smart', signal, messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }],
      onText: (d) => {
        text += d
        if (Date.now() - shown < SHOW_EVERY_MS || !withoutThinking(text).trim() || signal.aborted) return
        shown = Date.now()
        const { doc } = finish(text)
        this.ctx.db.tx(() => { this.noticeEdit(noteId, pending); this.save(noteId, { last: fingerprint(doc) }); this.change(noteId, options.by, { aiDoc: doc }) })
      },
      fake: () => ({ text: fakeNotes(template, spoken, own) }),
    })
    signal.throwIfAborted()
    const { doc, due } = finish(reply.text)
    if (!docText(doc).trim()) throw new AppError('ai_bad_answer', 'The model wrote nothing.')
    return { doc, said: { due, lines: new Map([...lines.values()].map((l) => [l.href, l.segments])) }, cut: cut || reply.stopped === 'length' ? 'room' : empty ? 'empty' : null, model: reply.model, template, choice }
  }

  /** Only a note without a name of its own gets one; a failure here never costs the notes. */
  private async nameNote(noteId: Id, text: string, template: Template | null, { by, abort: { signal } }: Job): Promise<void> {
    const notes = this.ctx.use('notes')
    const free = () => { const n = notes.get(noteId); return !n.title.trim() || n.titleSource === 'ai' }
    if (!this.ctx.settings.get<boolean>('enhance.title') || !free()) return
    try {
      const p = titlePrompt(text.slice(0, 6000), this.language(notes.get(noteId).summaryLanguage, template))
      const reply = await this.ctx.use('ai').complete({ tier: 'fast', signal, messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }], fake: () => ({ text: text.split('\n')[1]?.replace(/^[^:]{1,20}: /, '').split(' ').slice(0, 6).join(' ') ?? '' }) })
      const title = cleanTitle(reply.text)
      if (title && reply.stopped !== 'aborted' && free()) this.change(noteId, by, { title, titleSource: 'ai' })
    } catch (e) { this.ctx.log.warn('note not named', { noteId, code: (e as { code?: string }).code }) }
  }

  /** Tests and the demo may run without the module that keeps it. */
  private aboutMe(): string { try { return this.ctx.use('profile').about() } catch { return '' } }

  // ---- the template
  /** What the person picked for this run: a template, or `null` for none. A template deleted since counts as nothing picked. */
  private asked({ templateId }: RunOptions): TemplateChoice | null {
    return templateId === undefined || (templateId !== null && !this.store.get(templateId)) ? null : { templateId, from: { by: 'person' } }
  }
  private choose(noteId: Id): TemplateChoice {
    const cameAlong = this.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM note_versions WHERE note_id = :noteId AND id NOT IN (SELECT version_id FROM enhance_versions)', { noteId })!.n
    return chooseTemplate({ store: this.store, rules: this.rules, usual: this.ctx.settings.get<string>('enhance.template') }, this.ctx.use('notes').get(noteId), { ...this.row(noteId), cameAlong })
  }

  /** Tasks are another feature: without it the checkboxes are only text. */
  private tasks(): TasksService | null { try { return this.ctx.use('tasks') } catch { return null } }

  // ---- storage
  /** The note's own choice, then the template's, then the usual one; empty means as spoken. */
  private language(own: string | null, template: Template | null): string | null { return (own ?? template?.style.language ?? this.ctx.settings.get<string>('enhance.language')) || null }
  private row(noteId: Id): Row | undefined { return this.ctx.db.get<Row>('SELECT * FROM enhance_state WHERE note_id = :noteId', { noteId }) }
  private save(noteId: Id, patch: Partial<Omit<Row, 'note_id'>>): void {
    this.ctx.db.run('INSERT OR IGNORE INTO enhance_state (note_id) VALUES (:noteId)', { noteId })
    const keys = Object.keys(patch) as (keyof typeof patch)[]
    this.ctx.db.run(`UPDATE enhance_state SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE note_id = :noteId`, { ...patch, noteId })
  }
  private say(noteId: Id): void { if (this.ctx.use('notes').exists(noteId)) this.tell(noteId, this.state(noteId)) }
  private spokenUntil(noteId: Id): number { return this.ctx.db.get<{ v: number }>("SELECT coalesce(max(end_ms), 0) AS v FROM segments WHERE note_id = :noteId AND final = 1 AND redacted = 0 AND hidden = 0 AND trim(text) <> ''", { noteId })!.v }
  private versionRows(noteId: Id): VersionRow[] { return this.ctx.db.all<VersionRow>('SELECT v.id, v.template_id, v.doc, v.model, v.created_at, e.written, e.until_ms, e.retold, e.choice, e.from_chat, e.put FROM note_versions v LEFT JOIN enhance_versions e ON e.version_id = v.id WHERE v.note_id = :noteId ORDER BY v.created_at DESC, v.rowid DESC', { noteId }) }
  private snapshot(noteId: Id): Snapshot {
    const note = this.ctx.use('notes').get(noteId), row = this.row(noteId)
    return { doc: note.aiDoc, templateId: note.templateId, model: row?.model ?? null, written: row?.written ?? '', until: row?.until_ms ?? 0, retold: !!row?.retold, choice: row?.choice ?? null }
  }
  /** Puts notes among the versions. `put` is the text a change accepted in the chat now puts in their place, `last` the one put there before. */
  private keep(noteId: Id, s: Snapshot, put = '', last = this.versionRows(noteId)[0]?.put ?? undefined): void {
    const text = docText(s.doc)
    if (!s.doc || !text.trim()) return
    const id = newId()
    this.ctx.db.run('INSERT INTO note_versions (id, note_id, template_id, doc, text, model, created_at) VALUES (:id, :noteId, :template, :doc, :text, :model, :now)', { id, noteId, template: s.templateId, doc: toJson(s.doc), text, model: s.model, now: Date.now() })
    // a template picked for a try that failed says nothing about these notes
    const why = aboutNotes(s.choice)
    this.ctx.db.run('INSERT INTO enhance_versions (version_id, written, until_ms, retold, choice, from_chat, put) VALUES (:id, :written, :until, :retold, :choice, :fromChat, :put)', { id, put, fromChat: !!last && last === fingerprint(s.doc), written: s.written, until: s.until, retold: s.retold ?? false, choice: why && toJson(why) })
    // changes accepted in the chat, however many, do not push out what was there before them
    const newest = (of: string) => `SELECT id FROM (SELECT id FROM note_versions WHERE note_id = :noteId ${of} ORDER BY created_at DESC, rowid DESC LIMIT :max)`
    this.ctx.db.run(`DELETE FROM note_versions WHERE note_id = :noteId AND id NOT IN (${newest('')}) AND id NOT IN (${newest('AND id NOT IN (SELECT version_id FROM enhance_versions WHERE from_chat = 1)')})`, { noteId, max: KEEP_VERSIONS })
  }
}

/** Whole lines, grouped so that each group fits; one line larger than the room is cut. */
export function pack(lines: string[], room: number): string[] {
  const out: string[] = []
  let now: string[] = [], used = 0
  for (const line of lines) {
    const long = tokens(line), l = long > room ? line.slice(0, Math.floor(line.length * room / long)) : line, size = tokens(l) + 1
    if (now.length && used + size > room) { out.push(now.join('\n')); now = []; used = 0 }
    now.push(l); used += size
  }
  if (now.length) out.push(now.join('\n'))
  return out
}
export function cleanTitle(text: string): string {
  const line = withoutThinking(text).split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return line.replace(/^(#+|[-*]|title:|título:)\s*/i, '').replace(/[*_`]/g, '').replace(/^["'“”‘’«]+|["'“”‘’»]+$/g, '').replace(/[.。]$/, '').trim().slice(0, 120)
}
