import type { RepeatingMeeting, TemplateRule } from '@shared/contracts/enhance'
import { companyDomain } from '@shared/mail'
import { fold } from '@shared/text'
import type { CalendarEvent, Id, Note } from '@shared/types'
import { fromJson, type Db } from '../../core/db'

interface Person { email: string | null; company_id: string | null; domain: string | null; name: string | null }
interface Event { title: string; series_id: string | null; attendees: string }
export interface Signals { titles: string[]; who: 'alone' | 'company' | 'outside' | 'unknown'; /** other people in the note */ others: number; repeats: boolean; met: boolean }

/** Each of `words`, separated by commas, is a way to match: all its words start a word of the title. Up to two letters, the whole word, and a number to its end. */
export function titleHas(title: string, words: string): boolean {
  const text = fold(title.normalize('NFC')), letter = /[\p{L}\p{N}]/u, digit = /\p{N}/u
  const has = (word: string): boolean => {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      const next = text[at + word.length] ?? '', goesOn = word.length <= 2 ? letter : digit.test(word.slice(-1)) ? digit : null
      if (!letter.test(text[at - 1] ?? '') && !goesOn?.test(next)) return true
    }
    return false
  }
  return fold(words.normalize('NFC')).split(',').some((way) => { const all = way.split(/\s+/).filter(Boolean); return all.length > 0 && all.every(has) })
}

/** The person's rules for meetings of a certain type. They are looked at in the person's order and the first that fits a note decides. */
export class Rules {
  /** `own`: the person's addresses in all their calendars */
  constructor(private db: Db, private list: () => TemplateRule[], private exists: (templateId: Id) => boolean, private own: () => Set<string>) {}

  forNote(note: Pick<Note, 'id' | 'title' | 'titleSource' | 'eventId'>): TemplateRule | null {
    const rules = this.list().filter((r) => r.templateId === null || this.exists(r.templateId))
    if (!rules.length) return null
    const event = note.eventId ? this.db.get<Event>('SELECT title, series_id, attendees FROM events WHERE id = :id', { id: note.eventId }) : undefined
    // a name the AI gave comes from the notes, not from the person or the calendar
    const titles = [note.titleSource === 'ai' ? '' : note.title, event?.title ?? '']
    let who: ReturnType<Rules['who']> | undefined
    const rule = rules.find(({ when }) => {
      if (when.is === 'words') return titles.some((title) => titleHas(title, when.words))
      if (when.is === 'series') return event?.series_id === when.seriesId
      return (who ??= this.who(note.id, event)) === when.who
    })
    if (rule?.when.is !== 'series') return rule ?? null
    // the meeting may have got another name since the rule was made
    return { ...rule, when: { ...rule.when, title: this.repeating(rule.when.seriesId)[0]?.title ?? rule.when.title } }
  }

  /** What can be told about a meeting on this computer, for suggesting a template. */
  signals(note: Pick<Note, 'id' | 'title' | 'titleSource' | 'eventId'>): Signals {
    const event = note.eventId ? this.db.get<Event>('SELECT title, series_id, attendees FROM events WHERE id = :id', { id: note.eventId }) : undefined
    const own = this.own()
    const others = this.people('p.is_me = 0 AND p.id IN (SELECT person_id FROM note_people WHERE note_id = :noteId)', { noteId: note.id }).filter((p) => !p.email || !own.has(p.email.toLowerCase()))
    const who = this.who(note.id, event)
    // met before: someone here was also in an older note
    const met = who === 'outside' && !!this.db.get(`SELECT 1 FROM note_people a JOIN note_people b ON b.person_id = a.person_id AND b.note_id <> a.note_id
      JOIN notes n ON n.id = b.note_id JOIN notes mine ON mine.id = a.note_id JOIN people p ON p.id = a.person_id
      WHERE a.note_id = :noteId AND p.is_me = 0 AND n.trashed_at IS NULL AND n.created_at < mine.created_at`, { noteId: note.id })
    return { titles: [note.titleSource === 'ai' ? '' : note.title, event?.title ?? ''], who, others: others.length, repeats: !!event?.series_id, met }
  }

  /** Who a meeting is with, or `unknown`: neither that nobody else was there nor where someone is from is said without knowing it. */
  private who(noteId: Id, event: Event | undefined): 'alone' | 'company' | 'outside' | 'unknown' {
    const own = this.own()
    const others = this.people('p.is_me = 0 AND p.id IN (SELECT person_id FROM note_people WHERE note_id = :noteId)', { noteId }).filter((p) => !p.email || !own.has(p.email.toLowerCase()))
    if (!others.length) {
      // a room heard by one microphone and typed notes look the same with and without other people: only the event's own list tells
      const invited = fromJson<CalendarEvent['attendees']>(event?.attendees, [])
      if (!invited.length || invited.some((a) => !a.self && !own.has(a.email.toLowerCase()))) return 'unknown'
      const heard = this.db.get<{ other: number; voices: number }>("SELECT coalesce(sum(source <> 'mic'), 0) AS other, count(DISTINCT voice) AS voices FROM segments WHERE note_id = :noteId AND hidden = 0", { noteId })!
      return heard.other || heard.voices > 1 ? 'unknown' : 'alone'
    }
    const { me, domains } = this.mine(own)
    if (!me?.company_id && !domains.size) return 'unknown'
    const from = others.map((p) => {
      const address = p.email ? companyDomain(p.email) : null
      if (!p.company_id) return !address || !domains.size ? 'unknown' : domains.has(address) ? 'company' : 'outside'
      // one company can be there twice: typed by hand for one person, and made from the address of another
      if (p.company_id === me?.company_id || (p.domain && domains.has(p.domain)) || (me?.name && p.name && fold(p.name.trim()) === fold(me.name.trim()))) return 'company'
      return (address && domains.has(address)) || (p.domain && !domains.size) ? 'unknown' : 'outside'
    })
    return from.includes('outside') ? 'outside' : from.includes('unknown') ? 'unknown' : 'company'
  }
  private people(where: string, params: Record<string, string> = {}): Person[] {
    return this.db.all<Person>(`SELECT p.email, p.company_id, c.domain, c.name FROM people p LEFT JOIN companies c ON c.id = p.company_id WHERE ${where}`, params)
  }
  /** Who the person is, and the addresses their company is known by. */
  private mine(own: Set<string>): { me: Person | undefined; domains: Set<string> } {
    const [me] = this.people('p.is_me = 1')
    const domains = [me?.domain ?? null, ...[...(me?.email ? [me.email] : []), ...own].map(companyDomain)]
    return { me, domains: new Set(domains.filter((d) => d !== null)) }
  }

  /** The person's own company, as far as it is known, and whether an address of it is. */
  company(): { name: string | null; address: boolean } {
    const { me, domains } = this.mine(this.own())
    return { name: me?.name ?? [...domains][0] ?? null, address: domains.size > 0 }
  }
  /** The meetings that repeat in the calendars, with the title and the time of the latest. */
  repeating(only?: string): RepeatingMeeting[] {
    return this.db.all<{ series_id: string; title: string; at: number }>(`SELECT series_id, title, max(starts_at) AS at FROM events
      WHERE ${only === undefined ? 'series_id IS NOT NULL' : 'series_id = :only'} AND status <> 'cancelled' GROUP BY series_id ORDER BY title COLLATE NOCASE, at DESC LIMIT 500`, only === undefined ? {} : { only }).map((r) => ({ seriesId: r.series_id, title: r.title, startsAt: r.at }))
  }
}
