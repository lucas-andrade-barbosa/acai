/**
 * Rules the person set up: when something happens to a note, queue it to a destination. A rule is the approval for
 * sending without a preview, so it names where and what, is off until switched on, acts only on what happens after
 * that, and sends each note once (or, to a webhook, tells once of each edit and each link). What has to wait (a summary not written yet, many notes at once) waits in the queue,
 * where switching the rule off reaches it.
 */
import { AppError } from '@shared/contract'
import type { Asking, Automation, AutomationRun, NoticePost, PauseReason, RuleNotice, Stopped, Trigger } from '@shared/contracts/automations'
import { BUSY, destinationSchema, type Destination, type Held } from '@shared/contracts/connectors'
import { noticeSetting, noticeText, saysSound, type NoticeLang } from '@shared/told'
import type { Id, Note, NoteStatus } from '@shared/types'
import { FILING_GRACE } from '@shared/contracts/calendar'
import { fromJson, newId, type Migration } from '../../core/db'
import type { Ctx } from '../../core/module'

export const MIGRATIONS: Migration[] = [{
  id: 'automations/001-rules',
  sql: `
CREATE TABLE automation_rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, trigger TEXT NOT NULL, destination TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
-- the name is kept here too: history outlives the rule
CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  delivery_id TEXT, error_code TEXT, error_message TEXT, created_at INTEGER NOT NULL, UNIQUE (rule_id, note_id));`,
}, {
  id: 'automations/002-since',
  sql: `
-- since: when it was switched on or last changed; told: its failure was already shown; place: names of what was chosen there
ALTER TABLE automation_rules ADD COLUMN since INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automation_rules ADD COLUMN told INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automation_rules ADD COLUMN place TEXT NOT NULL DEFAULT '';
-- why the app itself switched it off; the person switching it on again clears it
ALTER TABLE automation_rules ADD COLUMN paused TEXT;
UPDATE automation_rules SET enabled = 0;
-- when a note's summary was first written: writing it again does not make an old note a new one
CREATE TABLE automation_written (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, at INTEGER NOT NULL);`,
}, {
  id: 'automations/003-asked',
  // a send the person was asked about: only their answer lets it go, however few are left
  sql: 'ALTER TABLE automation_runs ADD COLUMN asked INTEGER NOT NULL DEFAULT 0;',
}, {
  id: 'automations/004-notice',
  // notice: what a rule about recordings posts, word for word as it was approved; sound: whether what went said that the sound is kept; place: where that run went, which a later change to the rule does not alter
  sql: "ALTER TABLE automation_rules ADD COLUMN notice TEXT; ALTER TABLE automation_runs ADD COLUMN notice INTEGER NOT NULL DEFAULT 0; ALTER TABLE automation_runs ADD COLUMN sound INTEGER NOT NULL DEFAULT 0; ALTER TABLE automation_runs ADD COLUMN place TEXT NOT NULL DEFAULT '';",
}, {
  id: 'automations/005-occasions',
  // a note can be edited or shared many times: each has an occasion of its own; it is empty where a note goes once, and 'notice' for what is posted as its recording begins
  sql: `
ALTER TABLE automation_runs RENAME TO automation_runs_before;
CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  delivery_id TEXT, error_code TEXT, error_message TEXT, created_at INTEGER NOT NULL, asked INTEGER NOT NULL DEFAULT 0, occasion TEXT NOT NULL DEFAULT '',
  notice INTEGER NOT NULL DEFAULT 0, sound INTEGER NOT NULL DEFAULT 0, place TEXT NOT NULL DEFAULT '', UNIQUE (rule_id, note_id, occasion));
INSERT INTO automation_runs (id, rule_id, rule_name, note_id, delivery_id, error_code, error_message, created_at, asked, occasion, notice, sound, place)
  SELECT id, rule_id, rule_name, note_id, delivery_id, error_code, error_message, created_at, asked, CASE WHEN notice THEN 'notice' ELSE '' END, notice, sound, place FROM automation_runs_before ORDER BY rowid;
DROP TABLE automation_runs_before;`,
}, {
  id: 'automations/006-follow-edits',
  sql: 'ALTER TABLE automation_rules ADD COLUMN follow_edits INTEGER NOT NULL DEFAULT 0;',
}]

/** What happened to a note. `ready`: its summary was just written. */
export type Happened = { kind: 'ready' | 'created' | 'edited' | 'shared' } | { kind: 'folder' | 'tag'; targetId: Id }

/** Notes filed or tagged together that go without asking. */
export const FEW = 5
/** How long a new or edited note is left alone before it is told: by then it has a title, and typing is one edit. */
export const QUIET = 60_000
export { FILING_GRACE }
/** what only a destination for events takes: anywhere else each edit would leave one more copy */
const EVENTS_ONLY = new Set<Trigger['kind']>(['created', 'edited', 'shared'])

/** Ends that leave open whether it arrived: it is not posted a second time. */
const UNSURE = new Set(['uncertain', 'interrupted', 'maybe_there', 'stopped_partway', 'stopped_partway_unsure'])
/** why a send was cancelled when the person undid the filing: nothing left, so filing the note again sends it */
const UNFILED = 'filing_undone'
/** A rule about recordings sends none of these. */
const NOTHING = { summary: false, notes: false, transcript: false, people: false }

const asAppError = (e: unknown): AppError => (e instanceof AppError ? e : new AppError('internal', e instanceof Error ? e.message : String(e)))

interface Row { id: string; name: string; trigger: string; destination: string; enabled: number; since: number; place: string; paused: PauseReason | null; notice: string | null; follow_edits: number }
/** `early`: approved while a speech model was awaited, so it says that the sound is kept */
type Approved = RuleNotice & { early?: true }
interface Rule { id: Id; name: string; trigger: Trigger; destination: Destination; enabled: boolean; since: number; place: string; paused: PauseReason | null; notice: Approved | null; followEdits: boolean }

export class Automations {
  /** rules whose notes are still arriving, so it is not known yet how many came together */
  private gathering = new Map<Id, NodeJS.Timeout>()
  private stopped = false
  /** notes the calendar just filed, with the moment their sends may go */
  private filed = new Map<Id, number>()
  /** when the calendar last filed each note, for as long as the app is open: so is the notice that can undo it */
  private filedAt = new Map<Id, number>()
  /** the recording that began last: a pause and going on is not another one */
  private began = ''

  constructor(private ctx: Ctx, private changed: () => void, private waits: { gather: number; slip: number }) {}

  /** What the last run left: a filing cut short is counted now. */
  start(): void {
    this.ctx.use('connectors').allowRules(this.allowed)
    for (const { rule_id } of this.ctx.db.all<{ rule_id: string }>(`SELECT DISTINCT r.rule_id FROM automation_runs r JOIN deliveries d ON d.id = r.delivery_id WHERE d.status = 'queued' AND d.held = 'ask'`)) this.gathered(rule_id)
  }
  stop(): void {
    this.stopped = true
    for (const timer of this.gathering.values()) clearTimeout(timer)
    this.gathering.clear()
  }

  private rules(): Rule[] {
    return this.ctx.db.all<Row>('SELECT * FROM automation_rules ORDER BY created_at, rowid').map((r) => ({
      id: r.id, name: r.name, trigger: fromJson<Trigger>(r.trigger, { kind: 'ready' }), destination: destinationSchema.parse(fromJson(r.destination, {})), enabled: !!r.enabled, since: r.since, place: r.place, paused: r.paused, notice: fromJson<Approved | null>(r.notice, null), followEdits: !!r.follow_edits,
    }))
  }

  list(): Automation[] {
    return this.rules().map(({ since: _, ...rule }) => ({ ...rule, problem: this.problem(rule.trigger, rule.destination, rule.notice) }))
  }

  /** Whether the sound is kept although the person did not ask for that: until there is a speech model. */
  private waiting(): boolean { try { return !this.ctx.settings.get<boolean>('recording.keepSound') && !!this.ctx.use('recording').keepsSound?.() } catch { return false } }
  /** The notice as it would be posted now. */
  private noticeNow(lang: NoticeLang, sound = this.waiting()): string {
    const all = this.ctx.settings.all()
    return noticeText({ own: (all[noticeSetting(lang)] as string | undefined) ?? '', lang, sound: sound || all['recording.keepSound'] === true, channel: true }).text
  }
  /** The words the person approved are still the right ones. Those from when a model was awaited say that the sound is kept, and go on saying it. */
  private holds(notice: Approved | null): boolean { return !!notice && (notice.text === this.noticeNow(notice.lang) || (!!notice.early && notice.text === this.noticeNow(notice.lang, true))) }
  private problem(trigger: Trigger, destination: Destination, notice: Approved | null): string | null {
    if ('targetId' in trigger) {
      const group = trigger.kind === 'tag' ? 'tag' : 'folder'
      if (!this.ctx.db.get(`SELECT 1 FROM ${group}s WHERE id = :id`, { id: trigger.targetId })) return `${group}_missing`
    }
    try {
      const { posts, events } = this.ctx.use('connectors').checkDestination(destination)
      if (trigger.kind === 'recording' && !posts) return 'notice_place'
      if (EVENTS_ONLY.has(trigger.kind) && !events) return 'events_only'
    } catch (e) { return asAppError(e).code }
    return trigger.kind === 'recording' && !this.holds(notice) ? 'notice_changed' : null
  }

  save(asked: { id?: Id | undefined; name: string; trigger: Trigger; destination: Destination; notice?: RuleNotice | undefined; followEdits?: boolean | undefined }): { id: Id } & Stopped {
    const about = asked.trigger.kind === 'recording'
    const input = { ...asked, destination: about ? { ...asked.destination, include: NOTHING } : asked.destination, notice: about && asked.notice ? { ...asked.notice, ...(this.waiting() ? { early: true as const } : {}) } : null }
    const problem = this.problem(input.trigger, input.destination, input.notice)
    if (problem) throw new AppError(problem, 'This automation cannot run as set up.')
    const id = input.id ?? newId()
    const { place, events, updates } = this.ctx.use('connectors').checkDestination(input.destination)
    const follow = !!asked.followEdits && input.trigger.kind === 'folder'
    if (follow && !updates) throw new AppError('cannot_update', 'What this destination creates cannot be kept up to date by itself.')
    // what happened is part of what is sent
    const options = events ? { event: input.trigger.kind, ...('targetId' in input.trigger ? { target: input.trigger.targetId } : {}) } : input.destination.options
    const values = { id, name: input.name, trigger: JSON.stringify(input.trigger), destination: JSON.stringify({ ...input.destination, options }), notice: input.notice && JSON.stringify(input.notice), place, follow: follow ? 1 : 0, now: Date.now() }
    let stopped: Stopped = { cancelled: 0, sending: 0 }
    if (input.id) {
      if (!this.ctx.db.run('UPDATE automation_rules SET name = :name, trigger = :trigger, destination = :destination, notice = :notice, place = :place, follow_edits = :follow, since = :now, told = 0 WHERE id = :id', values)) throw new AppError('not_found', 'This automation no longer exists.')
      this.knowWritten()
      // what was waiting was meant for the rule as it was
      stopped = this.cancelWaiting(id)
    } else this.ctx.db.run('INSERT INTO automation_rules (id, name, trigger, destination, notice, place, follow_edits, created_at) VALUES (:id, :name, :trigger, :destination, :notice, :place, :follow, :now)', values)
    this.changed()
    return { id, ...stopped }
  }

  setEnabled(id: Id, enabled: boolean): Stopped {
    this.ctx.db.run('UPDATE automation_rules SET since = CASE WHEN enabled = 0 THEN :now ELSE since END, told = 0, paused = NULL, enabled = :enabled WHERE id = :id', { id, enabled: enabled ? 1 : 0, now: Date.now() })
    if (enabled) this.knowWritten()
    const stopped = enabled ? { cancelled: 0, sending: 0 } : this.cancelWaiting(id)
    this.changed()
    return stopped
  }

  /**
   * Switches off every rule that is on and says why on each, until the person switches it on again. For when what
   * keeps a note from going twice can no longer be trusted: a restored library does not know what went out after the
   * backup was made.
   */
  pauseAll(reason: PauseReason): Stopped {
    for (const timer of this.gathering.values()) clearTimeout(timer)
    this.gathering.clear()
    const total = { cancelled: 0, sending: 0 }
    for (const { id } of this.ctx.db.all<{ id: string }>('UPDATE automation_rules SET enabled = 0, paused = :reason WHERE enabled = 1 RETURNING id', { reason })) {
      const { cancelled, sending } = this.cancelWaiting(id)
      total.cancelled += cancelled
      total.sending += sending
    }
    this.changed()
    return total
  }

  remove(id: Id): Stopped {
    this.ctx.db.run('DELETE FROM automation_rules WHERE id = :id', { id })
    const stopped = this.cancelWaiting(id)
    this.changed()
    return stopped
  }

  /** Whatever has a summary now had it before the rule. */
  private knowWritten(): void {
    this.ctx.db.run(`INSERT OR IGNORE INTO automation_written (note_id, at) SELECT id, 0 FROM notes WHERE ai_text != '' AND status NOT IN (${BUSY.map((s) => `'${s}'`).join(', ')})`)
  }

  private cancelWaiting(ruleId: Id): Stopped {
    const stopped = this.ctx.use('connectors').cancelUpdates(ruleId)
    for (const { delivery_id } of this.ctx.db.all<{ delivery_id: string }>(`SELECT r.delivery_id FROM automation_runs r JOIN deliveries d ON d.id = r.delivery_id WHERE r.rule_id = :ruleId AND d.status IN ('queued', 'sending')`, { ruleId })) {
      const was = this.ctx.use('connectors').cancel(delivery_id, 'rule_changed')
      if (was) stopped[was]++
    }
    return stopped
  }

  runs(limit: number): AutomationRun[] {
    return this.ctx.db.all<{ id: string; rule_name: string; note_id: string; note_title: string; created_at: number; delivery_id: string | null; error_code: string | null; error_message: string | null }>(
      `SELECT r.id, r.rule_name, r.note_id, n.title AS note_title, r.created_at, r.delivery_id, r.error_code, r.error_message
       FROM automation_runs r JOIN notes n ON n.id = r.note_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT :limit`, { limit })
      .map((r) => {
        const sent = r.delivery_id ? this.ctx.use('connectors').delivery(r.delivery_id) : null
        return {
          id: r.id, automationName: r.rule_name, noteId: r.note_id, noteTitle: r.note_title, at: r.created_at,
          deliveryId: sent?.id ?? null, status: sent?.status ?? 'failed', waiting: sent?.waiting ?? null,
          errorCode: sent ? sent.errorCode : r.error_code, errorMessage: sent ? sent.errorMessage : r.error_message, cause: sent?.cause ?? null, url: sent?.url ?? null,
        }
      })
  }

  /**
   * Where a rule that is on sends this note: what the connections ask before queueing without a preview, and again
   * before each attempt. A note taken out of the folder, or whose tag or link was removed, is no longer the rule's.
   */
  allowed = (ruleId: Id, noteId: Id): (Destination & { notice?: string }) | null => {
    const rule = this.rules().find((r) => r.id === ruleId && r.enabled)
    if (!rule) return null
    const t = rule.trigger
    if (t.kind === 'shared') return this.openToOthers(noteId) ? rule.destination : null
    if (!('targetId' in t)) return rule.destination
    const note = this.ctx.use('notes').get(noteId)
    if (!(t.kind === 'tag' ? note.tagIds : note.folderIds).includes(t.targetId)) return null
    if (t.kind !== 'recording') return rule.destination
    // it says that a recording is going on, in the words the person approved: once either is not so, nothing goes
    const { notice } = rule
    return notice && this.recording(noteId) !== null && this.holds(notice) ? { ...rule.destination, notice: notice.text } : null
  }

  // ---- the notice about a recording
  /** When the recording of this note that is going on began; null when there is none. */
  private recording(noteId: Id): number | null {
    let now
    try { now = this.ctx.use('recording').state() } catch { return null }
    if (now.noteId !== noteId || now.startedAt === null) return null
    // while a paused one goes on again the devices open once more: it is the same recording. A new one has not begun yet
    const same = now.state === 'starting' && this.began === `${noteId} ${now.startedAt}`
    return same || now.state === 'recording' || now.state === 'paused' ? now.startedAt : null
  }
  /**
   * For the folders the note is in as its recording begins, once the calendar has tied it to its event, which files it with its series.
   * Posted a moment later: nobody has to be told of a recording that was a slip and ended at once.
   */
  recordingBegan(noteId: Id): void {
    const at = this.recording(noteId)
    if (this.stopped || at === null || this.began === `${noteId} ${at}`) return
    this.began = `${noteId} ${at}`
    const { folderIds } = this.ctx.use('notes').get(noteId)
    const rules = this.rules().flatMap((r) => (r.enabled && r.trigger.kind === 'recording' && folderIds.includes(r.trigger.targetId) ? [r.id] : []))
    if (!rules.length) return
    setTimeout(() => { this.goesOn(noteId, at, rules).catch((e: unknown) => { this.ctx.log.error('notice failed', e) }) }, this.waits.slip)
  }
  private async goesOn(noteId: Id, at: number, ids: Id[]): Promise<void> {
    if (this.stopped || this.recording(noteId) !== at) return
    // paused at once, or just going on again: it counts from then
    if (this.ctx.use('recording').state().state !== 'recording') { this.began = ''; return }
    for (const id of ids) {
      // as the rule and the note are by now: the person may have switched it off, changed it or taken the note out
      const rule = this.rules().find((r) => r.id === id), { folderIds } = this.ctx.use('notes').get(noteId)
      if (rule?.enabled && rule.trigger.kind === 'recording' && folderIds.includes(rule.trigger.targetId)) await this.post(rule, noteId, at)
    }
  }
  /** Not where it is, is on its way or may be: not in a later recording of the note, nor by another rule that leads to the same channel. */
  private async post(rule: Rule, noteId: Id, at: number): Promise<void> {
    const place = (connectionId: string, options: Record<string, unknown>): string => JSON.stringify([connectionId, Object.entries(options).filter(([, v]) => v).sort()])
    // by its key: the text is not kept once it is there, and the rule or its history may be gone
    const there = this.ctx.db.all<{ rule: string; status: string; error_code: string | null; unsure: number; connection_id: string; options: string }>(
      "SELECT rule, status, error_code, unsure, connection_id, options FROM deliveries WHERE note_id = :noteId AND key LIKE 'notice:%'", { noteId })
      .some((d) => ((d.status !== 'failed' && d.status !== 'cancelled') || d.unsure || UNSURE.has(d.error_code ?? ''))
        && (d.rule === rule.id || place(d.connection_id, fromJson<Record<string, unknown>>(d.options, {})) === place(rule.destination.connectionId, rule.destination.options)))
    if (there) return
    const problem = this.problem(rule.trigger, rule.destination, rule.notice)
    await this.deliver(rule, noteId, { key: `notice:${rule.id}:${noteId}:${at}`, occasion: 'notice', problem: problem ? new AppError(problem, 'The notice was not posted.') : null })
  }
  /** Too late to say that it is going on. One on its way arrives, or is not tried again: `allowed` no longer lets it. */
  recordingEnded(noteId: Id): void {
    for (const r of this.ctx.db.all<{ rule_id: string; delivery_id: string }>(`SELECT r.rule_id, r.delivery_id FROM automation_runs r JOIN deliveries d ON d.id = r.delivery_id WHERE r.note_id = :noteId AND r.notice = 1 AND d.status = 'queued'`, { noteId })) {
      if (this.ctx.use('connectors').cancel(r.delivery_id, 'notice_off') === 'cancelled') this.tell(r.rule_id, true)
    }
  }
  notices(noteId: Id): NoticePost[] {
    const connectors = this.ctx.use('connectors')
    return this.ctx.db.all<{ id: string; rule_id: string; rule_name: string; delivery_id: string | null; error_code: string | null; error_message: string | null; created_at: number; sound: number; place: string }>(
      'SELECT * FROM automation_runs WHERE note_id = :noteId AND notice = 1 ORDER BY created_at, rowid', { noteId }).map((r) => {
      const sent = r.delivery_id ? connectors.delivery(r.delivery_id) : null
      const errorCode = sent ? sent.errorCode : r.error_code
      const status = sent?.status === 'done' ? (sent.onlyTaken ? 'sent' : 'posted') : sent?.status === 'queued' || sent?.status === 'sending' ? 'sending' : UNSURE.has(errorCode ?? '') ? 'unsure' : 'failed'
      return { id: r.id, service: sent?.providerName ?? '', place: r.place || r.rule_name, status, at: sent?.updatedAt ?? r.created_at, sound: !!r.sound, errorCode, errorMessage: sent ? sent.errorMessage : r.error_message }
    })
  }

  justFiled(noteId: Id): void {
    this.filed.set(noteId, Date.now() + FILING_GRACE)
    this.filedAt.set(noteId, Date.now())
  }
  private grace(noteId: Id): number {
    const left = (this.filed.get(noteId) ?? 0) - Date.now()
    if (left <= 0) this.filed.delete(noteId)
    return Math.max(left, 0)
  }
  unfiled(noteId: Id, folderIds: Id[]): { sent: string[] } {
    this.filed.delete(noteId)
    const connectors = this.ctx.use('connectors')
    const sent = new Set<string>()
    const rules = new Map(this.rules().map((r) => [r.id, r]))
    const filedAt = this.filedAt.get(noteId) ?? 0
    for (const run of this.ctx.db.all<{ rule_id: string; rule_name: string; delivery_id: string; created_at: number }>('SELECT rule_id, rule_name, delivery_id, created_at FROM automation_runs WHERE note_id = :noteId AND delivery_id IS NOT NULL', { noteId })) {
      const rule = rules.get(run.rule_id), trigger = rule?.trigger
      const here = (trigger?.kind === 'folder' || trigger?.kind === 'recording') && folderIds.includes(trigger.targetId)
      // one deleted or changed since it ran after the filing: what it sent cannot be laid to the folder any more, but it left
      if (!here && !(run.created_at >= filedAt && (!rule || rule.since >= run.created_at))) continue
      const was = here ? connectors.cancel(run.delivery_id, UNFILED) : null
      // read after calling it off: one that waited to try again after a lost answer may have arrived all the same
      const now = connectors.delivery(run.delivery_id)
      // one that cannot be called back, has arrived, or ended without telling whether it did
      if (was === 'sending' || now?.status === 'done' || now?.status === 'sending' || UNSURE.has(now?.errorCode ?? '')) sent.add(run.rule_name)
    }
    this.changed()
    return { sent: [...sent] }
  }

  /** The note says something else now: rules that follow it bring up to date what they created. */
  follow(noteId: Id): void {
    if (this.stopped) return
    for (const rule of this.rules()) if (rule.enabled && rule.followEdits && rule.trigger.kind === 'folder') this.ctx.use('connectors').followEdit(rule.id, noteId)
  }
  /** A send that was on its way while the note changed has arrived with the older text. */
  arrived(deliveryId: Id): void {
    const sent = this.stopped ? null : this.ctx.use('connectors').delivery(deliveryId)
    if (sent) this.follow(sent.noteId)
  }

  private openToOthers(noteId: Id): boolean {
    try { return this.ctx.use('shareLinks').openToOthers(noteId) } catch { return false }
  }
  private hasTranscript(noteId: Id): boolean { return this.ctx.use('connectors').hasTranscript(noteId) }
  /** What this note still lacks of what the rule sends. A summary that was chosen is always waited for, whatever else is there. */
  private lacks({ trigger, destination: { include } }: Rule, note: Note): Held | null {
    if (include.summary) return note.aiText.trim() ? null : 'summary'
    // a note just created waits until there is something in it
    if (['ready', 'edited', 'shared'].includes(trigger.kind) || (!include.notes && !include.transcript)) return null
    return (include.notes && note.userText.trim()) || (include.transcript && this.hasTranscript(note.id)) ? null : 'content'
  }

  /** Notes brought from outside stay put, so a script or another tool cannot loop through here; the sample is nobody's meeting. */
  private ours(note: Note): boolean { return note.source !== 'import' && note.source !== 'demo' && note.trashedAt === null }

  async happened(noteId: Id, event: Happened): Promise<void> {
    // kept with no rule on too: a rule switched on later must know what came before it
    if (event.kind === 'ready') this.ctx.db.run('INSERT OR IGNORE INTO automation_written (note_id, at) VALUES (:noteId, :now)', { noteId, now: Date.now() })
    const rules = this.rules().filter((r) => r.enabled)
    if (!rules.length) return
    const note = this.ctx.use('notes').get(noteId)
    if (!this.ours(note)) return
    for (const rule of rules) {
      const t = rule.trigger
      if (event.kind === 'ready') {
        if (t.kind === 'ready' && this.firstWritten(noteId)! >= rule.since) await this.queue(rule, noteId, this.lacks(rule, note))
      } else if (!('targetId' in event)) {
        if (t.kind === event.kind && (event.kind !== 'created' || note.createdAt >= rule.since)) await this.queue(rule, noteId, this.lacks(rule, note), event.kind === 'shared' ? 0 : QUIET, event.kind !== 'created')
      } else if (t.kind === event.kind && t.targetId === event.targetId) {
        // one or many: known when no more arrive
        await this.queue(rule, noteId, 'ask')
        this.ask(rule.id)
        this.gather(rule.id)
      }
    }
    if (event.kind === 'ready') this.goOn(noteId, true)
    if (event.kind === 'edited') this.typed(note)
  }

  /**
   * An event that waits for the note to have something goes a while after the last word, not at the first, and waits again if the text is
   * gone. A note sent whole does not: it goes only once, and what is typed before a meeting is not yet the note.
   */
  private typed(note: Note): void {
    const connectors = this.ctx.use('connectors')
    for (const run of this.held(`r.note_id = :id AND (d.held = 'content' OR (d.held IS NULL AND d.quiet IS NOT NULL AND d.attempts = 0))`, note.id)) {
      const rule = this.rules().find((r) => r.id === run.rule_id)
      // an edit was told by now, and what sends none of the text does not wait for it; `event` is there only where events are told
      if (!rule?.destination.options['event'] || rule.trigger.kind === 'edited' || !(rule.destination.include.notes || rule.destination.include.transcript)) continue
      const held = this.lacks(rule, note)
      if (held === run.held) { if (!held) connectors.renew(run.delivery_id, QUIET) } else this.free(run, note, QUIET)
    }
  }

  /** An event that may have arrived was given up because the note changed: it is told again as the note is now, unless a newer one already does. */
  async outdated(deliveryId: Id, ruleId: Id, noteId: Id): Promise<void> {
    const rule = this.rules().find((r) => r.id === ruleId && r.enabled)
    const newer = this.ctx.db.get(`SELECT 1 FROM automation_runs r JOIN deliveries d ON d.id = r.delivery_id WHERE r.rule_id = :ruleId AND r.note_id = :noteId AND r.notice = 0
      AND r.rowid > (SELECT rowid FROM automation_runs WHERE delivery_id = :deliveryId) AND d.status IN ('queued', 'sending', 'done')`, { ruleId, noteId, deliveryId })
    // what a rule posts as a recording begins is no event: only a recording fires it
    if (rule && rule.trigger.kind !== 'recording' && !newer) await this.queue(rule, noteId, this.lacks(rule, this.ctx.use('notes').get(noteId)), 0, true)
  }

  async created(noteId: Id): Promise<void> {
    if (!this.stopped && this.ctx.use('notes').exists(noteId)) await this.happened(noteId, { kind: 'created' })
  }

  /** The note stopped being recorded or written, with a summary or without: what cannot go yet shows up as waiting. */
  async settled(noteId: Id, status: NoteStatus): Promise<void> {
    if (this.stopped || BUSY.includes(status)) return
    const rules = this.rules().filter((r) => r.enabled)
    if (!rules.length) return
    const notes = this.ctx.use('notes')
    if (!notes.exists(noteId)) return
    const note = notes.get(noteId)
    if (!this.ours(note)) return
    const written = this.firstWritten(noteId)
    for (const rule of rules) {
      const over = status === 'failed' || (status === 'ready' && note.endedAt !== null && note.endedAt >= rule.since)
      if (rule.trigger.kind === 'ready' && over && (written === null || written >= rule.since)) await this.queue(rule, noteId, 'summary')
    }
    this.goOn(noteId, false)
  }

  private firstWritten(noteId: Id): number | null { return this.ctx.db.get<{ at: number }>('SELECT at FROM automation_written WHERE note_id = :noteId', { noteId })?.at ?? null }

  /** Lets go what waited for this note's summary or content, if it is there. */
  private goOn(noteId: Id, written: boolean): void {
    const note = this.ctx.use('notes').get(noteId)
    for (const run of this.held(`r.note_id = :id AND d.held IN ('summary', 'content')`, noteId)) {
      // a summary counts once it is finished and the note named, not when its last word is in
      if (run.held === 'summary' && !written) continue
      this.free(run, note)
    }
  }
  private held(where: string, id: Id): { id: Id; rule_id: Id; note_id: Id; delivery_id: Id; held: Held | null; asked: number }[] {
    return this.ctx.db.all(`SELECT r.id, r.rule_id, r.note_id, d.id AS delivery_id, d.held, r.asked FROM automation_runs r JOIN deliveries d ON d.id = r.delivery_id WHERE d.status = 'queued' AND ${where} ORDER BY r.created_at, r.rowid`, { id })
  }
  private free(run: { rule_id: Id; delivery_id: Id; held: Held | null }, note: Note, wait = 0): void {
    const connectors = this.ctx.use('connectors')
    const rule = this.rules().find((r) => r.id === run.rule_id)
    if (!rule || !this.allowed(rule.id, note.id)) { connectors.cancel(run.delivery_id, 'rule_changed'); return }
    const held = this.lacks(rule, note)
    if (held !== run.held) connectors.release(run.delivery_id, { held, wait: Math.max(wait, this.grace(note.id)) })
  }

  // ---- many at once
  private gather(ruleId: Id, ms = this.waits.gather): void {
    clearTimeout(this.gathering.get(ruleId))
    this.gathering.set(ruleId, setTimeout(() => this.gathered(ruleId), ms))
  }
  /** Once more than a few wait it is a question, and whatever joins it is part of it: written down as each is filed. */
  private ask(ruleId: Id): void {
    const runs = this.held(`d.held = 'ask' AND r.rule_id = :id`, ruleId)
    if (runs.length <= FEW && !runs.some((r) => r.asked)) return
    this.ctx.db.run(`UPDATE automation_runs SET asked = 1 WHERE rule_id = :ruleId AND delivery_id IN (SELECT value FROM json_each(:ids))`, { ruleId, ids: JSON.stringify(runs.map((r) => r.delivery_id)) })
  }
  private gathered(ruleId: Id): void {
    this.gathering.delete(ruleId)
    // while a backup is restored nothing can be written; after it nothing is left to gather
    if (!this.ctx.db.writable) { this.gather(ruleId, 1000); return }
    const runs = this.held(`d.held = 'ask' AND r.rule_id = :id`, ruleId)
    if (!runs.some((r) => r.asked)) for (const run of runs) this.free(run, this.ctx.use('notes').get(run.note_id))
    this.changed()
  }
  /** Counts what a yes would send now: not what was trashed, cancelled or taken out of the folder or tag since. */
  asking(): Asking[] {
    const found = new Map<Id, Asking>()
    for (const r of this.ctx.db.all<{ id: Id; name: string; note_id: Id; run: Id }>(`SELECT r.rule_id AS id, r.rule_name AS name, r.note_id, r.id AS run FROM automation_runs r JOIN deliveries d ON d.id = r.delivery_id
      WHERE d.status = 'queued' AND d.held = 'ask' ORDER BY r.created_at, r.rowid`)) {
      if (this.gathering.has(r.id) || !this.allowed(r.id, r.note_id)) continue
      const asking = found.get(r.id)
      if (asking) { asking.count++; asking.runs.push(r.run) } else found.set(r.id, { id: r.id, name: r.name, count: 1, runs: [r.run] })
    }
    return [...found.values()]
  }
  /** `asked`: the runs the person was shown. One filed since was not in the question, and goes on waiting for an answer of its own. */
  answer(ruleId: Id, send: boolean, asked: Id[]): { count: number } {
    const shown = new Set(asked)
    const runs = this.held(`d.held = 'ask' AND r.rule_id = :id`, ruleId).filter((r) => shown.has(r.id))
    for (const run of runs) {
      if (send) this.free(run, this.ctx.use('notes').get(run.note_id))
      else this.ctx.use('connectors').cancel(run.delivery_id)
    }
    this.changed()
    return { count: runs.length }
  }

  /** The person does not want to wait for the summary: the note goes with what it has of the rest. */
  sendNow(runId: Id): void {
    const run = this.held(`r.id = :id AND d.held IN ('summary', 'content')`, runId)[0]
    if (!run) throw new AppError('nothing_waiting', 'This send is not waiting any more.')
    const rule = this.rules().find((r) => r.id === run.rule_id)
    const note = this.ctx.use('notes').get(run.note_id)
    if (!rule || !this.allowed(rule.id, note.id)) throw new AppError('rule_changed', 'The automation is off, was changed or no longer covers this note.')
    if (BUSY.includes(note.status)) throw new AppError('note_busy', 'The note is still being recorded or written.')
    const { include } = rule.destination
    const summary = include.summary && !!note.aiText.trim()
    if (!summary && !(include.notes && note.userText.trim()) && !(include.transcript && this.hasTranscript(note.id))) throw new AppError('nothing_to_send', 'The note has nothing yet of what this automation sends.')
    this.ctx.use('connectors').release(run.delivery_id, { withoutSummary: include.summary && !summary })
  }

  // ---- what failed
  finished(ruleId: Id, status: 'done' | 'failed'): void {
    if (status === 'failed') this.tell(ruleId, this.rules().find((r) => r.id === ruleId)?.trigger.kind === 'recording')
    else this.ctx.db.run('UPDATE automation_rules SET told = 0 WHERE id = :ruleId', { ruleId })
  }
  /** Once, until it works again or the person changes it: a service that is down must not raise a notice for each note. `always`: people in a call were not told, which the person has to know each time. */
  private tell(ruleId: Id, always = false): void {
    const rule = this.ctx.db.get<{ name: string }>('UPDATE automation_rules SET told = 1 WHERE id = :ruleId AND (told = 0 OR :always) RETURNING name', { ruleId, always: always ? 1 : 0 })
    if (rule) this.ctx.bus.emit('automation.failed', { id: ruleId, name: rule.name, recording: always })
  }

  /** `again`: each time it happens is told, except while the last time has not been: that one will tell of the note as it is then. */
  private async queue(rule: Rule, noteId: Id, held: Held | null, wait = 0, again = false): Promise<void> {
    const before = this.ctx.db.get<{ delivery_id: string | null; occasion: string }>('SELECT delivery_id, occasion FROM automation_runs WHERE rule_id = :rule AND note_id = :noteId AND notice = 0 ORDER BY rowid DESC LIMIT 1', { rule: rule.id, noteId })
    const undone = before?.delivery_id ? this.ctx.use('connectors').delivery(before.delivery_id) : null
    if (undone?.status === 'cancelled' && undone.errorCode === UNFILED) {
      const occasion = newId()
      await this.deliver(rule, noteId, { key: `auto:${rule.id}:${noteId}:${occasion}`, occasion, held, wait })
      return
    }
    if (before?.delivery_id) {
      const connectors = this.ctx.use('connectors')
      if (!again || connectors.renew(before.delivery_id, wait)) return
      // it may have arrived as the note was: what it says now goes as a delivery of its own, and that one is not tried again
      if (connectors.delivery(before.delivery_id)?.status === 'queued') connectors.cancel(before.delivery_id)
    }
    const occasion = again && (!before || before.delivery_id) ? newId() : before?.occasion ?? ''
    await this.deliver(rule, noteId, { key: `auto:${rule.id}:${noteId}${occasion && `:${occasion}`}`, occasion, held, wait })
  }
  /** Queues it and writes down what came of it, in place of an earlier run for the same note and occasion. */
  private async deliver(rule: Rule, noteId: Id, { key, occasion, held = null, wait = 0, problem = null }: { key: string; occasion: string; held?: Held | null; wait?: number; problem?: AppError | null }): Promise<void> {
    const connectors = this.ctx.use('connectors')
    let deliveryId: Id | null = null
    let error = problem
    let { place } = rule
    try {
      const { provider, account } = connectors.checkDestination(rule.destination)
      place ||= account
      if (!error) deliveryId = (await connectors.deliver({ provider, action: rule.destination.action, noteId, key, options: { rule: rule.id }, held, wait })).deliveryId
    } catch (e) { error ??= asAppError(e) }
    this.ctx.db.run(`INSERT INTO automation_runs (id, rule_id, rule_name, note_id, delivery_id, error_code, error_message, created_at, occasion, notice, sound, place)
      VALUES (:id, :rule, :name, :noteId, :delivery, :code, :message, :now, :occasion, :notice, :sound, :place)
      ON CONFLICT (rule_id, note_id, occasion) DO UPDATE SET rule_name = :name, delivery_id = :delivery, error_code = :code, error_message = :message, created_at = :now, notice = :notice, sound = :sound, place = :place`,
    { id: newId(), rule: rule.id, name: rule.name, noteId, delivery: deliveryId, code: error?.code ?? null, message: error?.message ?? null, now: Date.now(), occasion, notice: rule.notice ? 1 : 0, sound: rule.notice && saysSound(rule.notice.text, rule.notice.lang) ? 1 : 0, place })
    if (error) this.tell(rule.id, !!rule.notice)
    this.changed()
  }
}
