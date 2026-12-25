/**
 * Both texts are made from notes and go stale with them: the lines given to the model are remembered by their hash, and a
 * text whose lines are no longer there (redacted, hidden, edited, deleted, the note trashed) is dropped. Nothing is sent
 * without being asked, unless the person turned that on for the service in use.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import type { AroundStatus, AutoKind, Brief, BriefItem, BriefNote, BriefSource, BriefState, Coming, FollowUp, FollowUpState } from '@shared/contracts/around'
import type { NoteDetail } from '@shared/contracts/notes'
import { docToMarkdown } from '@shared/doc'
import { fillIn, visible } from '@shared/recipes'
import { companyDomain } from '@shared/mail'
import type { CalendarEvent, Id } from '@shared/types'
import { fromJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { appLanguage } from '../../language'
import { locked } from '../../lock'
import { aiLines, DATA_RULE, fence, fitLines, inert, languageName, onlyLinksIn, ownLines, personName, shares, show, tokens, transcriptLines, typedAddresses, type Line } from '../../material'
import { STARTERS } from '../chat/starters'
import { isMeeting } from '../notifications/notifications'

/** the most earlier notes a brief looks at */
const MOST_NOTES = 12
/** of each person invited, the earlier notes named, and the most people looked up */
const LATEST = 3, MOST_PEOPLE = 200
/** how the calendars write an answer; anything else says nothing about it */
const ANSWERS: Record<string, Coming['response']> = { accepted: 'accepted', declined: 'declined', tentative: 'tentative', 'needs-action': 'waiting', needsaction: 'waiting' }
/** by itself, a brief is written this long before its meeting */
const AHEAD = 45 * 60_000
/** and tried this many times at most, this far apart */
const TRIES = 3, APART = 5 * 60_000
interface Job { done: Promise<void>; stop: AbortController; /** nobody asked for it: the setting it runs under */ auto: AutoKind | null }

/** note id -> hashes of the lines the model was given */
type Given = Record<Id, string[]>
interface StoredBrief extends Brief { given: Given }
interface StoredFollowUp { subject: string; body: string; writtenAt: number; edited: boolean; partial?: boolean; given: Given }

const hash = (l: Line): string => createHash('sha256').update(l.text).digest('base64url').slice(0, 16)
const starter = (id: string, lang: 'pt-BR' | 'en'): string => STARTERS.find((r) => r.id === id)!.prompt[lang]

const item = z.object({ text: z.string(), refs: z.array(z.string()).default([]) })
const briefAnswer = z.object({ agreed: z.array(item).default([]), open: z.array(item).default([]), unanswered: z.array(item).default([]) })
const ITEMS = { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } } }, required: ['text', 'refs'], additionalProperties: false } }
const followAnswer = z.object({ subject: z.string(), body: z.string().min(1) })

export class Around {
  private jobs = new Map<string, Job>()
  private closing = false

  constructor(private ctx: Ctx, private changed: () => void) {}

  busy(): boolean { return this.jobs.size > 0 }
  async leave(): Promise<void> {
    this.closing = true
    // a follow-up nobody asked for waits for the next start: its place in line was already taken from it
    for (const [key, job] of this.jobs) {
      if (job.auto === 'followUps' && this.ctx.db.writable) this.ctx.db.run('INSERT OR IGNORE INTO around_owed (note_id) SELECT id FROM notes WHERE id = :id', { id: key.slice('followUp:'.length) })
    }
    this.stop()
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done))
  }
  /** Stops what is being written, at once. */
  stop(which: (job: Job) => boolean = () => true): void {
    for (const job of this.jobs.values()) if (which(job)) job.stop.abort()
  }
  /** What runs by itself goes on only while its setting still allows this server. */
  recheck(): void {
    const { auto } = this.status()
    this.stop((job) => !!job.auto && !auto[job.auto])
  }

  // ---- what may be read
  private note(id: Id): NoteDetail | null {
    const notes = this.ctx.use('notes')
    if (!notes.exists(id)) return null
    const note = notes.get(id)
    return note.trashedAt !== null || notes.samples().has(id) ? null : note
  }
  /** Redacted and hidden transcript lines are left out by `transcriptLines`. */
  private lines(note: NoteDetail, n: number): { own: Line[]; ai: Line[]; spoken: Line[] } {
    return {
      own: ownLines(docToMarkdown(note.userDoc), note.id, `${n}.N`),
      ai: aiLines(docToMarkdown(note.aiDoc), note.id, `${n}.R`),
      spoken: transcriptLines(this.ctx.db, note.id, `${n}.`),
    }
  }
  private stillThere(given: Given): boolean {
    return Object.entries(given).every(([id, hashes]) => {
      const note = this.note(id)
      if (!note) return false
      const { own, ai, spoken } = this.lines(note, 1)
      const now = new Set([...own, ...ai, ...spoken].map(hash))
      return hashes.every((h) => now.has(h))
    })
  }
  /** Notes as material, up to `room` tokens in all: of each what was written first, then as much of the conversation as fits. `partial` when something did not. */
  private material(notes: NoteDetail[], room: number): { note: NoteDetail; text: string; lines: Line[]; partial: boolean }[] {
    const all = notes.map((note, i) => this.whole(note, i + 1))
    const share = shares(all.map((m) => m.size), room)
    return all.map(({ note, head, lines: every, size }, i) => {
      const lines = size <= share[i]! ? every : fitLines(every, share[i]! - tokens(head))
      return { note, text: lines.length ? `${head}\n${show(lines)}` : '', lines, partial: lines.length < every.length }
    })
  }
  private whole(note: NoteDetail, n: number): { note: NoteDetail; head: string; lines: Line[]; size: number } {
    const { own, ai, spoken } = this.lines(note, n)
    const when = new Date(note.startedAt ?? note.createdAt).toISOString().slice(0, 10)
    const people = note.people.filter((p) => !p.isMe).map(personName)
    const head = `Note ${n}: "${inert(note.title.replace(/\s+/g, ' ') || '(untitled)')}", ${when}${people.length ? `, with ${inert(people.join(', '))}` : ''}`
    const lines = [...own, ...ai, ...spoken]
    return { note, head, lines, size: tokens(head) + tokens(show(lines)) }
  }

  status(): AroundStatus {
    const to = this.ctx.use('ai').destination()
    const server = to && (to.url ? `${to.name} · ${to.model} (${to.url})` : to.name)
    const consent = to && (to.url ? `${to.provider}/${to.model}@${to.url}` : to.provider)
    const on = (key: string) => !!consent && this.ctx.settings.get<string>(key) === consent
    return { server, consent, auto: { briefs: on('around.autoBriefs'), followUps: on('around.autoFollowUps') } }
  }
  setAuto(kind: AutoKind, on: boolean, consent: string): void {
    if (on && consent !== this.status().consent) throw new AppError('around_provider_changed', 'The AI service changed. Look again before turning this on.')
    this.ctx.settings.set(kind === 'briefs' ? 'around.autoBriefs' : 'around.autoFollowUps', on ? consent : '')
    this.recheck()
    if (on && kind === 'briefs') {
      this.ctx.db.run('DELETE FROM around_tries')
      this.soon()
    }
    this.changed()
  }

  private run(key: string, auto: AutoKind | null, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const running = this.jobs.get(key)
    if (running && !running.stop.signal.aborted) {
      // asked for now: turning the setting off no longer stops it
      if (!auto) running.auto = null
      return running.done
    }
    if (!this.ctx.use('ai').ready()) return Promise.reject(new AppError('ai_not_set', 'Set up an AI service first.'))
    const stop = new AbortController()
    const done = work(stop.signal)
      // whatever the service throws once told to stop, what happened is that it was stopped
      .catch((e) => { throw stop.signal.aborted ? new DOMException('Stopped.', 'AbortError') : e })
      .finally(() => { if (this.jobs.get(key)?.stop === stop) this.jobs.delete(key); this.changed() })
    this.jobs.set(key, { done, stop, auto })
    this.changed()
    return done
  }
  private autoRunning(kind: AutoKind): boolean { return [...this.jobs.values()].some((j) => j.auto === kind) }

  // ---- before
  private event(id: Id): CalendarEvent | null { return this.ctx.use('calendar').event(id) }

  private addresses(): { person_id: string; email: string }[] {
    const { db } = this.ctx
    const aliases = db.get(`SELECT 1 FROM sqlite_master WHERE name = 'people_emails'`) ? db.all<{ person_id: string; email: string }>('SELECT person_id, email FROM people_emails') : []
    return [...db.all<{ person_id: string; email: string }>('SELECT id AS person_id, email FROM people WHERE is_me = 0 AND email IS NOT NULL'), ...aliases]
  }
  private others(event: CalendarEvent): Set<string> {
    const mine = new Set(this.ctx.db.all<{ email: string }>('SELECT email FROM people WHERE is_me = 1 AND email IS NOT NULL').map((r) => r.email.toLowerCase()))
    return new Set(event.attendees.filter((a) => !a.self).map((a) => a.email.toLowerCase()).filter((e) => !mine.has(e)))
  }
  /** Only what is already here, for the person to read: none of it goes to the AI, so a note with one of them alone may be named. */
  private coming(event: CalendarEvent): Coming[] {
    const { db } = this.ctx, others = this.others(event), aliased = !!db.get(`SELECT 1 FROM sqlite_master WHERE name = 'people_emails'`)
    const samples = this.ctx.use('notes').samples()
    // the invitation is written by somebody else
    const line = (text: string | null | undefined, max: number): string => visible(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
    const seen = new Set<string>(), out: Coming[] = []
    for (const a of event.attendees) {
      const email = a.email.toLowerCase()
      if (!others.has(email) || seen.has(email) || out.length >= MOST_PEOPLE) continue
      seen.add(email)
      const who = db.get<{ id: string; name: string; job_title: string | null; about: string; is_me: number; company: string | null; attended: number }>(`SELECT p.id, p.name, p.job_title, p.about, p.is_me, c.name AS company,
        EXISTS (SELECT 1 FROM note_people x WHERE x.person_id = p.id) AS attended FROM people p LEFT JOIN companies c ON c.id = p.company_id
        WHERE p.email = :email ${aliased ? 'OR p.id = (SELECT person_id FROM people_emails WHERE email = :email)' : ''} ORDER BY p.email = :email DESC LIMIT 1`, { email })
      if (who?.is_me || (who && seen.has(who.id))) continue
      if (who) seen.add(who.id)
      const live = !who ? [] : db.all<{ id: string; event_id: string | null; title: string; at: number }>(`SELECT n.id, n.event_id, n.title, coalesce(n.started_at, n.created_at) AS at FROM notes n JOIN note_people np ON np.note_id = n.id
        WHERE np.person_id = :id AND n.trashed_at IS NULL ORDER BY at DESC`, { id: who.id })
      const notes = live.filter((n) => n.at < event.startsAt && n.event_id !== event.id && !samples.has(n.id))
      // someone who is only in notes in the trash is in the trash with them
      const person = who && (live.length || !who.attended) ? { id: who.id, name: line(who.name, 200), company: line(who.company, 200), jobTitle: line(who.job_title, 200), about: line(who.about, 600) } : null
      const given = line(a.name, 200), answer = ANSWERS[(a.response ?? '').toLowerCase()] ?? null
      out.push({
        name: (given.toLowerCase() === email ? '' : given) || (person && person.name.toLowerCase() !== email ? person.name : '') || email,
        email, organizer: a.organizer, response: answer,
        person, notes: notes.length, latest: notes.slice(0, LATEST).map((n) => ({ noteId: n.id, title: n.title, at: n.at, byHand: false })),
      })
    }
    return [...out.filter((c) => c.response !== 'declined'), ...out.filter((c) => c.response === 'declined')]
  }
  private picks(eventId: Id): Map<Id, boolean> {
    return new Map(this.ctx.db.all<{ note_id: string; use: number }>('SELECT note_id, use FROM around_picks WHERE event_id = :eventId', { eventId }).map((r) => [r.note_id, !!r.use]))
  }
  private hasLines(id: Id): boolean {
    const note = this.note(id)
    return !!note && Object.values(this.lines(note, 1)).some((l) => l.length)
  }

  /**
   * Every note a brief of this event may use: the ones added by hand, then earlier notes of the same series, then earlier
   * notes of a meeting with exactly the people of this one. One shared person is not enough: what was said to them alone
   * stays out, unless the person adds it.
   */
  private tied(event: CalendarEvent): { id: Id; byHand: boolean }[] {
    const { db } = this.ctx
    const picks = this.picks(event.id)
    const others = this.others(event)
    const emails = new Map<Id, string[]>()
    for (const a of this.addresses()) emails.set(a.person_id, [...(emails.get(a.person_id) ?? []), a.email.toLowerCase()])
    const attendance = new Map<Id, Id[]>()
    for (const r of db.all<{ note_id: string; person_id: string }>('SELECT np.note_id, np.person_id FROM note_people np JOIN people p ON p.id = np.person_id WHERE p.is_me = 0')) {
      attendance.set(r.note_id, [...(attendance.get(r.note_id) ?? []), r.person_id])
    }
    const same = (noteId: Id): boolean => {
      const people = attendance.get(noteId)
      if (!people || !others.size) return false
      const found = new Set<string>()
      for (const person of people) {
        const invited = (emails.get(person) ?? []).filter((e) => others.has(e))
        if (!invited.length) return false
        for (const e of invited) found.add(e)
      }
      return found.size === others.size
    }
    const series = new Set(event.seriesId
      ? db.all<{ id: string }>('SELECT n.id FROM notes n JOIN events e ON e.id = n.event_id WHERE e.series_id = :series AND e.account_id = :account', { series: event.seriesId, account: event.accountId }).map((r) => r.id)
      : [])
    const earlier = db.all<{ id: string; event_id: string | null }>('SELECT id, event_id FROM notes WHERE trashed_at IS NULL AND coalesce(started_at, created_at) < :before ORDER BY coalesce(started_at, created_at) DESC', { before: event.startsAt })
      // the note of this very meeting is what is being prepared, not what came before
      .filter((n) => n.event_id !== event.id).map((n) => n.id)
    const byHand = [...picks].filter(([, use]) => use).map(([id]) => id)
    const out = new Map<Id, boolean>()
    for (const [ids, hand] of [[byHand, true], [earlier.filter((id) => series.has(id)), false], [earlier.filter(same), false]] as const) {
      for (const id of ids) if (!out.has(id) && (hand || picks.get(id) !== false) && this.hasLines(id)) out.set(id, hand)
    }
    return [...out].map(([id, hand]) => ({ id, byHand: hand }))
  }
  related(event: CalendarEvent): Id[] { return this.tied(event).slice(0, MOST_NOTES).map((n) => n.id) }

  private briefNote(id: Id, byHand: boolean): BriefNote[] {
    const note = this.note(id)
    return note ? [{ noteId: id, title: note.title, at: note.startedAt ?? note.createdAt, byHand }] : []
  }
  setNote(eventId: Id, noteId: Id, use: boolean): void {
    if (!this.note(noteId)) throw new AppError('not_found', 'This note is gone.')
    this.ctx.db.run('INSERT OR REPLACE INTO around_picks (event_id, note_id, use) VALUES (:eventId, :noteId, :use)', { eventId, noteId, use })
    this.jobs.get(`brief:${eventId}`)?.stop.abort()
    // made from other notes than the ones now chosen
    this.ctx.db.run('DELETE FROM around_briefs WHERE event_id = :eventId', { eventId })
    this.ctx.db.run('DELETE FROM around_tries WHERE event_id = :eventId', { eventId })
    this.changed()
  }
  candidates(eventId: Id, query: string): BriefNote[] {
    const event = this.event(eventId)
    if (!event) return []
    const used = new Set(this.related(event))
    const others = this.others(event)
    const addresses = this.addresses()
    const companies = new Set([...others].map(companyDomain).filter(Boolean))
    const near = new Set(addresses.filter((p) => others.has(p.email.toLowerCase()) || companies.has(companyDomain(p.email))).map((p) => p.person_id))
    const nearNotes = new Set(this.ctx.db.all<{ id: string }>('SELECT note_id AS id FROM note_people WHERE person_id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify([...near]) }).map((r) => r.id))
    const wanted = query.trim().toLowerCase()
    const all = this.ctx.db.all<{ id: string; title: string; event_id: string | null }>('SELECT id, title, event_id FROM notes WHERE trashed_at IS NULL ORDER BY coalesce(started_at, created_at) DESC')
      .filter((n) => !used.has(n.id) && n.event_id !== eventId && (!wanted || n.title.toLowerCase().includes(wanted)))
    // with nothing typed, only the notes that have someone to do with the meeting
    const list = [...all.filter((n) => nearNotes.has(n.id)), ...(wanted ? all.filter((n) => !nearNotes.has(n.id)) : [])]
    const out: BriefNote[] = []
    for (const n of list) {
      if (out.length >= 20) break
      if (this.hasLines(n.id)) out.push(...this.briefNote(n.id, false))
    }
    return out
  }

  private storedBrief(eventId: Id): StoredBrief | null {
    const row = this.ctx.db.get<{ data: string }>('SELECT data FROM around_briefs WHERE event_id = :eventId', { eventId })
    const stored = row ? fromJson<StoredBrief | null>(row.data, null) : null
    const event = stored && this.event(eventId)
    // also when a note no longer belongs: someone new was invited, or its people changed
    const allowed = new Set(event ? this.tied(event).map((n) => n.id) : [])
    if (stored && (!this.stillThere(stored.given) || (event && Object.keys(stored.given).some((id) => !allowed.has(id))))) {
      if (this.ctx.db.writable) this.ctx.db.run('DELETE FROM around_briefs WHERE event_id = :eventId', { eventId })
      return null
    }
    return stored
  }
  brief(eventId: Id): BriefState {
    const event = this.event(eventId)
    if (!event) return { event: null, coming: [], used: [], writing: false, brief: null }
    const stored = this.storedBrief(eventId)
    const { given, ...brief } = stored ?? { given: {} as Given }
    const picks = this.picks(eventId)
    const used = (stored ? Object.keys(given) : this.related(event)).flatMap((id) => this.briefNote(id, !!picks.get(id)))
    return { event: { id: event.id, title: event.title, startsAt: event.startsAt }, coming: this.coming(event), used, writing: this.jobs.has(`brief:${eventId}`), brief: stored ? { ...brief as Brief, partial: !!stored.partial } : null }
  }

  /** Writes the brief. With no notes about the meeting nothing is asked and nothing is made up. */
  async prepare(eventId: Id, auto: AutoKind | null = null): Promise<BriefState> {
    const event = this.event(eventId)
    if (!event) throw new AppError('not_found', 'This event is no longer in the calendar.')
    const related = this.related(event)
    if (related.length) {
      await this.run(`brief:${eventId}`, auto, (signal) => this.writeBrief(event, related, signal)).catch((e) => {
        // the person changed the notes, locked or turned it off while it was being written: nothing to report
        if (auto || (e as Error).name !== 'AbortError') throw e
      })
    }
    return this.brief(eventId)
  }
  private async writeBrief(event: CalendarEvent, related: Id[], signal: AbortSignal): Promise<void> {
    const ai = this.ctx.use('ai'), lang = appLanguage(this.ctx.settings)
    const all = this.material(related.map((id) => this.note(id)!), Math.floor(ai.limits({ tier: 'smart' }).input * 0.6))
    const notes = all.filter((m) => m.lines.length)
    const lines = new Map(notes.flatMap((m) => m.lines.map((l) => [l.ref, { line: l, note: m.note }] as const)))
    const who = event.attendees.filter((a) => !a.self).map((a) => personName({ name: a.name ?? a.email })).join(', ') || event.title
    const answer = await ai.json({
      tier: 'smart', signal, name: 'brief', schema: briefAnswer,
      jsonSchema: { type: 'object', properties: { agreed: ITEMS, open: ITEMS, unanswered: ITEMS }, required: ['agreed', 'open', 'unanswered'], additionalProperties: false },
      messages: [
        { role: 'system', content: [
          `You prepare a person for a meeting from their own earlier notes, and from nothing else. Write in ${languageName(lang)}.`,
          'agreed: what was agreed or decided. open: what somebody took on and has not been shown to be done. unanswered: questions that were asked and left without an answer.',
          'Each entry is one short sentence with, in refs, the numbers of the lines that say it, such as "2.14" or "1.N3". An entry with no such line does not exist: leave a list empty rather than guess.',
          DATA_RULE,
        ].join('\n') },
        { role: 'user', content: `${fence('notes', notes.map((m) => m.text).join('\n\n'))}\n\nThe meeting: ${inert(event.title)}\n${fillIn(starter('acai-prepare', lang), { [lang === 'en' ? 'person or company' : 'pessoa ou empresa']: inert(who) })}\nAnswer only with the three lists.` },
      ],
      fake: () => {
        const said = notes.map((m) => m.lines[0]!)
        return { text: JSON.stringify({ agreed: said.slice(0, 3).map((l) => ({ text: l.text.replace(/^[#\s*-]+/, ''), refs: [l.ref] })), open: [], unanswered: [] }) }
      },
    })
    signal.throwIfAborted()
    const sourced = (list: z.output<typeof item>[]): BriefItem[] => list.flatMap((entry) => {
      // a statement that points at no line it was given is not kept
      const sources = new Map<string, BriefSource>()
      for (const ref of entry.refs) {
        const found = lines.get(ref.replace(/^\[+|\]+$/g, ''))
        if (found) sources.set(found.line.href, { noteId: found.note.id, title: found.note.title, at: found.note.startedAt ?? found.note.createdAt, href: found.line.href })
      }
      return sources.size && entry.text.trim() ? [{ text: entry.text.trim(), sources: [...sources.values()].slice(0, 3) }] : []
    })
    const given: Given = Object.fromEntries(notes.map((m) => [m.note.id, m.lines.map(hash)]))
    // changed while it was being written: it is not of what is there now
    if (!this.stillThere(given)) throw new AppError('around_note_changed', 'The notes changed meanwhile. Try again.')
    const brief: StoredBrief = { agreed: sourced(answer.agreed), open: sourced(answer.open), unanswered: sourced(answer.unanswered), createdAt: Date.now(), partial: all.some((m) => m.partial), given }
    this.ctx.db.run('INSERT OR REPLACE INTO around_briefs (event_id, starts_at, data) VALUES (:id, :at, :data)', { id: event.id, at: event.startsAt, data: JSON.stringify(brief) })
  }

  /** Whether there is something to prepare from. */
  hasNotes(eventId: Id): boolean {
    const event = this.event(eventId)
    return !!event && this.related(event).length > 0
  }

  /** The next meeting about to begin that has no brief, when the person turned that on. One at a time. */
  soon(): void {
    if (this.closing || !this.status().auto.briefs || !this.ctx.db.writable || locked(this.ctx) || this.autoRunning('briefs')) return
    const now = Date.now()
    this.ctx.db.run('DELETE FROM around_briefs WHERE starts_at < :old', { old: now - 7 * 86_400_000 })
    for (const event of this.ctx.use('calendar').upcoming({ from: now, to: now + AHEAD })) {
      if (!isMeeting(event) || event.startsAt < now || this.storedBrief(event.id) || !this.related(event).length) continue
      const before = this.ctx.db.get<{ tries: number; at: number }>('SELECT tries, at FROM around_tries WHERE event_id = :id', { id: event.id })
      if (before && (before.tries >= TRIES || now - before.at < APART)) continue
      const count = (tries: number) => this.ctx.db.run('INSERT OR REPLACE INTO around_tries (event_id, tries, at) VALUES (:id, :tries, :at)', { id: event.id, tries, at: now })
      count((before?.tries ?? 0) + 1)
      this.prepare(event.id, 'briefs').then(() => this.soon()).catch((e) => {
        // stopped by a lock or by turning it off: not a try
        if ((e as Error).name === 'AbortError' && !this.closing && this.ctx.db.writable) this.ctx.db.run('DELETE FROM around_tries WHERE event_id = :id', { id: event.id })
        this.ctx.log.warn('brief not written', { code: (e as { code?: string }).code })
      })
      return
    }
  }

  /** What was made from a note that changed or was thrown away, and no longer stands, is dropped now. */
  sweep(noteId: Id): void {
    if (!this.ctx.db.writable) return
    const gone = !this.note(noteId)
    const followUps = () => this.ctx.db.all('SELECT 1 FROM around_followups WHERE note_id = :noteId', { noteId }).length
    const briefs = this.ctx.db.all<{ event_id: string; data: string }>('SELECT event_id, data FROM around_briefs WHERE instr(data, :noteId) > 0', { noteId })
    let dropped = 0
    for (const b of briefs) {
      const given = fromJson<StoredBrief | null>(b.data, null)?.given
      if (!given || !this.stillThere(given)) dropped += this.ctx.db.run('DELETE FROM around_briefs WHERE event_id = :id', { id: b.event_id })
    }
    if (!gone && followUps()) {
      this.storedFollowUp(noteId)
      if (!followUps()) dropped++
    }
    if (dropped) this.changed()
  }

  // ---- after
  /** A finished meeting with someone whose address is not of the person's own company. */
  private eligible(note: NoteDetail): boolean {
    // still being recorded or written, or not yet held
    if (['recording', 'paused', 'processing'].includes(note.status) || (note.startedAt ?? (note.eventId ? this.event(note.eventId)?.startsAt : null) ?? note.createdAt) > Date.now() || !Object.values(this.lines(note, 1)).some((l) => l.length)) return false
    const own = new Set(note.people.filter((p) => p.isMe && p.email).map((p) => companyDomain(p.email!)))
    for (const r of this.ctx.db.all<{ email: string }>('SELECT email FROM people WHERE is_me = 1 AND email IS NOT NULL')) own.add(companyDomain(r.email))
    own.delete(null)
    return note.people.some((p) => !p.isMe && p.email && !own.has(companyDomain(p.email)))
  }
  private storedFollowUp(noteId: Id): (FollowUp & { given: Given }) | null {
    const row = this.ctx.db.get<{ data: string }>('SELECT data FROM around_followups WHERE note_id = :noteId', { noteId })
    const stored = row ? fromJson<StoredFollowUp | null>(row.data, null) : null
    if (!stored || !this.note(noteId)) return null
    const outdated = !this.stillThere(stored.given)
    // what the person worked on is theirs, and is only marked; an untouched draft goes with its lines
    if (outdated && !stored.edited) {
      if (this.ctx.db.writable) this.ctx.db.run('DELETE FROM around_followups WHERE note_id = :noteId', { noteId })
      return null
    }
    return { ...stored, partial: !!stored.partial, outdated }
  }
  followUp(noteId: Id): FollowUpState {
    const note = this.note(noteId)
    const stored = this.storedFollowUp(noteId)
    const { given: _, ...followUp } = stored ?? { given: {} }
    return { eligible: !!note && this.eligible(note), writing: this.jobs.has(`followUp:${noteId}`), followUp: stored ? followUp as FollowUp : null }
  }
  /** What leaves for a draft: the person's text as it is stored. */
  followUpText(noteId: Id): { subject: string; body: string } {
    const stored = this.storedFollowUp(noteId)
    if (!stored) throw new AppError('no_follow_up', 'There is no follow-up message for this note any more.')
    return { subject: stored.subject, body: stored.body }
  }

  async writeFollowUp(noteId: Id): Promise<FollowUpState> {
    const note = this.note(noteId)
    if (!note || !this.eligible(note)) throw new AppError('not_eligible', 'This note has no meeting with people from outside to follow up.')
    await this.run(`followUp:${noteId}`, null, (signal) => this.write(note, signal))
    return this.followUp(noteId)
  }
  private async write(note: NoteDetail, signal: AbortSignal): Promise<void> {
    const ai = this.ctx.use('ai'), lang = appLanguage(this.ctx.settings)
    const { text, lines, partial } = this.material([note], Math.floor(ai.limits({ tier: 'smart' }).input * 0.6))[0]!
    const answer = await ai.json({
      tier: 'smart', signal, name: 'follow_up', schema: followAnswer,
      jsonSchema: { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'], additionalProperties: false },
      messages: [
        { role: 'system', content: [`You draft a message the person will check and send themselves. Use only the notes below, and no line numbers. Write in ${languageName(note.summaryLanguage ?? lang)}. body is Markdown without the subject line.`, DATA_RULE].join('\n') },
        { role: 'user', content: `${fence('notes', text)}\n\n${fillIn(starter('acai-email', lang))}` },
      ],
      fake: () => ({ text: JSON.stringify({ subject: note.title || (lang === 'en' ? 'Our meeting' : 'Nossa reunião'), body: `${lang === 'en' ? 'Thank you for the meeting.' : 'Obrigado pela reunião.'}\n\n${lines.slice(0, 3).map((l) => `- ${l.text.replace(/^[#\s*-]+/, '')}`).join('\n')}` }) }),
    })
    signal.throwIfAborted()
    const given: Given = { [note.id]: lines.map(hash) }
    if (!this.stillThere(given)) throw new AppError('around_note_changed', 'The note changed meanwhile. Try again.')
    this.store(note.id, { subject: answer.subject.replace(/\s+/g, ' ').trim().slice(0, 300), body: onlyLinksIn(answer.body.trim(), typedAddresses(note)).slice(0, 20_000), writtenAt: Date.now(), edited: false, partial, given })
  }
  private store(noteId: Id, data: StoredFollowUp): void {
    this.ctx.db.run('INSERT OR REPLACE INTO around_followups (note_id, data) VALUES (:noteId, :data)', { noteId, data: JSON.stringify(data) })
  }
  save(noteId: Id, subject: string, body: string): void {
    const stored = this.storedFollowUp(noteId)
    if (!stored) throw new AppError('no_follow_up', 'There is no follow-up message for this note any more.')
    // no `changed`: the screen being typed on already has this text
    this.store(noteId, { subject, body, writtenAt: stored.writtenAt, edited: true, partial: stored.partial, given: stored.given })
  }

  /** A meeting's notes were written. */
  enhanced(noteId: Id): void {
    if (!this.status().auto.followUps) return
    this.ctx.db.run('INSERT OR IGNORE INTO around_owed (note_id) SELECT id FROM notes WHERE id = :noteId', { noteId })
    this.goOn()
  }
  /** What waits for the app to be unlocked, or for the next start. One at a time. */
  goOn(): void {
    if (this.closing || !this.ctx.db.writable || locked(this.ctx) || this.autoRunning('followUps')) return
    for (const { note_id } of this.ctx.db.all<{ note_id: string }>('SELECT note_id FROM around_owed')) {
      this.ctx.db.run('DELETE FROM around_owed WHERE note_id = :id', { id: note_id })
      const note = this.note(note_id)
      if (!this.status().auto.followUps || !note || !this.eligible(note) || this.storedFollowUp(note_id)) continue
      this.run(`followUp:${note_id}`, 'followUps', (signal) => this.write(note, signal)).then(() => this.goOn()).catch((e) => {
        // stopped by a lock: it waits for the unlock. Turned off, it is dropped when its turn comes
        if ((e as Error).name === 'AbortError' && !this.closing && this.ctx.db.writable) this.ctx.db.run('INSERT OR IGNORE INTO around_owed (note_id) SELECT id FROM notes WHERE id = :id', { id: note_id })
        this.ctx.log.warn('follow-up not written', { code: (e as { code?: string }).code })
        this.goOn()
      })
      return
    }
  }
}
