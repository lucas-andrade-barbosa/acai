/**
 * Reads an iCalendar (ICS) feed: recurring events with their moved and cancelled occurrences, in their own time zones.
 * Feeds come from outside and can be large or broken, so this runs in a worker (see feed.ts), one bad event is skipped
 * alone, and a series that never ends is given up on.
 */
import { createContext, runInContext } from 'node:vm'
import ICAL from 'ical.js'
import { AppError } from '@shared/contract'
import type { CalendarEvent } from '@shared/types'
import { formatFor, zonedToEpoch } from '@shared/zoned'
import { findJoinUrl, htmlToText } from './links'
import type { SourceEvent } from './source'
import { WINDOWS_ZONES } from './zones'

const DAY = 86_400_000
/** occurrences walked for one rule; a rule that is not fast-forwarded stops here */
const MAX_STEPS = 50_000
const SERIES_MS = 2000
type Attendee = CalendarEvent['attendees'][number]

export { zonedToEpoch }

/** The IANA zone a TZID means, when the feed does not describe it: also Outlook's Windows names and path-like ids. */
function knownZone(tzid: string): string | null {
  if (formatFor(tzid)) return tzid
  const windows = WINDOWS_ZONES[tzid]
  if (windows) return windows
  const tail = /([A-Za-z_]+\/[A-Za-z_+-]+)$/.exec(tzid.slice(-60))?.[1]
  return tail && formatFor(tail) ? tail : null
}

const BLOCK = (tag: string): RegExp => new RegExp(`^(?=BEGIN:${tag}[ \\t]*\\r?$)`, 'm')

/** Each component of one kind, parsed on its own; one that cannot be parsed is left out. */
function blocks(text: string, tag: 'VEVENT' | 'VTIMEZONE'): ICAL.Component[] {
  return text.split(BLOCK(tag)).slice(1).flatMap((part) => {
    const end = part.indexOf(`END:${tag}`)
    if (end < 0) return []
    try {
      const root = new ICAL.Component(ICAL.parse(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${part.slice(0, end)}END:${tag}\r\nEND:VCALENDAR`) as unknown[])
      return root.getAllSubcomponents(tag.toLowerCase())
    } catch { return [] }
  })
}

function parse(text: string): { name: string | null; zones: ICAL.Component[]; events: ICAL.Component[] } {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new AppError('calendar_not_ics', 'This is not a calendar.')
  try {
    const root = new ICAL.Component(ICAL.parse(text) as unknown[])
    return { name: str(root, 'x-wr-calname'), zones: root.getAllSubcomponents('vtimezone'), events: root.getAllSubcomponents('vevent') }
  } catch {
    // one broken event must not blank the whole calendar
    const events = blocks(text, 'VEVENT')
    if (!events.length) throw new AppError('calendar_not_ics', 'This calendar could not be read.')
    return { name: /^X-WR-CALNAME:(.*?)\r?$/m.exec(text)?.[1]?.trim() || null, zones: blocks(text, 'VTIMEZONE'), events }
  }
}

function str(c: ICAL.Component, name: string): string | null {
  const v = c.getFirstPropertyValue(name)
  return typeof v === 'string' && v.trim() ? v.trim() : null
}
const tzidOf = (p: ICAL.Property | null): string | null => {
  const v = p?.getParameter('tzid')
  return typeof v === 'string' ? v : null
}

/**
 * Where to start walking a rule so that years of past occurrences are not visited. Moves the start by whole periods,
 * which keeps the rule's rhythm; rules that count their occurrences have to be walked from the beginning.
 */
function fastForward(start: ICAL.Time, rule: ICAL.Recur, days: number): ICAL.Time {
  if (rule.count || days <= 0) return start
  const interval = rule.interval || 1
  const to = start.clone()
  if (rule.freq === 'SECONDLY' || rule.freq === 'MINUTELY' || rule.freq === 'HOURLY') {
    const step = interval * (rule.freq === 'HOURLY' ? 3600 : rule.freq === 'MINUTELY' ? 60 : 1)
    to.adjust(0, 0, 0, Math.floor((days * 86_400) / step) * step)
  } else if (rule.freq === 'DAILY' || rule.freq === 'WEEKLY') {
    const step = interval * (rule.freq === 'WEEKLY' ? 7 : 1)
    to.adjust(Math.floor(days / step) * step, 0, 0, 0)
  } else if (rule.freq === 'MONTHLY' && start.day <= 28) {
    const months = to.month - 1 + Math.floor(days / 31 / interval) * interval
    to.year += Math.floor(months / 12)
    to.month = (months % 12) + 1
  } else if (rule.freq === 'YEARLY' && !(start.month === 2 && start.day === 29)) {
    to.year += Math.floor(days / 366 / interval) * interval
  } else return start
  return to
}

export interface Feed { name: string | null; events: SourceEvent[] }

/** The feed's name and the events that touch the period, soonest first. */
export function readIcs(text: string, from: number, to: number): Feed {
  const parsed = parse(text)
  const zones = new Set<string>()
  for (const zone of parsed.zones) {
    try { ICAL.TimezoneService.register(zone); zones.add(str(zone, 'tzid') ?? '') } catch { /* a broken zone falls back to its name */ }
  }
  // Google names a person's own calendar after their address, a first guess of which attendee they are
  const self = parsed.name && /^[^\s@]+@[^\s@]+$/.test(parsed.name) ? parsed.name.toLowerCase() : null

  const epoch = (time: ICAL.Time, tzid: string | null): number => {
    if (time.isDate) return new Date(time.year, time.month - 1, time.day).getTime()
    if (time.zone === ICAL.Timezone.utcTimezone) return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second)
    const zone = tzid && !zones.has(tzid) ? knownZone(tzid) : null
    return zone ? zonedToEpoch(time.year, time.month, time.day, time.hour, time.minute, time.second, zone) : time.toJSDate().getTime()
  }

  const masters = new Map<string, ICAL.Component>()
  const overrides = new Map<string, ICAL.Component[]>()
  for (const v of parsed.events) {
    try {
      const uid = str(v, 'uid')
      if (!uid || !v.getFirstProperty('dtstart')) continue
      if (v.hasProperty('recurrence-id')) overrides.set(uid, [...(overrides.get(uid) ?? []), v])
      else masters.set(uid, v)
    } catch { /* skip this event */ }
  }

  function attendees(c: ICAL.Component): Attendee[] {
    const out = new Map<string, Attendee>()
    for (const p of [...c.getAllProperties('organizer'), ...c.getAllProperties('attendee')]) {
      const value = p.getFirstValue()
      const email = typeof value === 'string' ? value.replace(/^mailto:/i, '').trim().toLowerCase() : ''
      if (!email.includes('@') || p.getParameter('cutype') === 'RESOURCE' || p.getParameter('cutype') === 'ROOM') continue
      const cn = p.getParameter('cn')
      const label = typeof cn === 'string' && cn.trim() && cn.trim().toLowerCase() !== email ? cn.trim() : null
      const known = out.get(email) ?? { name: label, email, self: email === self, organizer: false, response: null }
      if (p.name === 'organizer') known.organizer = true
      else known.response = String(p.getParameter('partstat') ?? 'NEEDS-ACTION').toLowerCase()
      out.set(email, known)
    }
    return [...out.values()]
  }

  // what a component says is the same for all its occurrences
  const details = new Map<ICAL.Component, Omit<SourceEvent, 'key' | 'startsAt' | 'endsAt' | 'allDay' | 'seriesId'>>()
  function build(c: ICAL.Component, key: string, startsAt: number, endsAt: number, allDay: boolean, seriesId: string | null): SourceEvent {
    let same = details.get(c)
    if (!same) {
      const description = htmlToText(str(c, 'description') ?? '')
      const location = str(c, 'location')
      const status = str(c, 'status')?.toUpperCase()
      details.set(c, (same = {
        location, description, title: str(c, 'summary') ?? '',
        joinUrl: findJoinUrl(str(c, 'x-google-conference'), str(c, 'x-microsoft-skypeteamsmeetingurl'), str(c, 'conference'), str(c, 'url'), location, description),
        status: status === 'CANCELLED' ? 'cancelled' : status === 'TENTATIVE' ? 'tentative' : 'confirmed',
        attendees: attendees(c),
        // marked as leaving the time free: a holiday, a reminder
        ...(str(c, 'transp')?.toUpperCase() === 'TRANSPARENT' || str(c, 'x-microsoft-cdo-busystatus')?.toUpperCase() === 'FREE' ? { free: true } : {}),
      }))
    }
    return { ...same, key, seriesId, startsAt, endsAt, allDay }
  }

  const out: SourceEvent[] = []
  const inside = (startsAt: number, endsAt: number): boolean => startsAt < to && Math.max(endsAt, startsAt + 1) > from

  /** When an occurrence that starts at `start` ends. */
  function endOf(c: ICAL.Component, event: ICAL.Event, start: ICAL.Time): number {
    const tzid = tzidOf(c.getFirstProperty('dtstart'))
    const end = start.clone()
    end.addDuration(event.duration)
    const startsAt = epoch(start, tzid)
    const endsAt = epoch(end, tzidOf(c.getFirstProperty('dtend')) ?? tzid)
    // an all-day event without an end lasts its day
    return endsAt <= startsAt && start.isDate ? startsAt + DAY : endsAt
  }

  /**
   * The end of an all-day series. Most write the date, some with midnight or the last second of the day as if in UTC;
   * any other time in UTC is the end of the day where it was written, so it is taken as the moment it says.
   */
  const lastDay = (until: ICAL.Time): number => {
    const clock = until.hour * 3600 + until.minute * 60 + until.second
    if (until.isDate || until.zone !== ICAL.Timezone.utcTimezone || clock === 0 || clock === 86_399) return new Date(until.year, until.month - 1, until.day).getTime()
    return epoch(until, null)
  }

  /** An occurrence that was changed or moved on its own. Returns where it used to be. */
  function moved(uid: string, c: ICAL.Component): number {
    const event = new ICAL.Event(c, { exceptions: [] })
    const slot = epoch(event.recurrenceId, tzidOf(c.getFirstProperty('recurrence-id')))
    const startsAt = epoch(event.startDate, tzidOf(c.getFirstProperty('dtstart')))
    const endsAt = endOf(c, event, event.startDate)
    if (inside(startsAt, endsAt)) out.push(build(c, `${uid}/${slot}`, startsAt, endsAt, event.startDate.isDate, uid))
    return slot
  }

  function series(uid: string, c: ICAL.Component, replaced: Set<number>): void {
    const event = new ICAL.Event(c, { exceptions: [] })
    const tzid = tzidOf(c.getFirstProperty('dtstart'))
    const start = event.startDate
    const rules = c.getAllProperties('rrule').map((p) => p.getFirstValue() as unknown as ICAL.Recur)
    const extra = c.getAllProperties('rdate')
    const first = epoch(start, tzid)
    if (!rules.length && !extra.length) {
      const endsAt = endOf(c, event, start)
      if (inside(first, endsAt)) out.push(build(c, uid, first, endsAt, start.isDate, null))
      return
    }
    const lasts = Math.max(event.duration.toSeconds() * 1000, endOf(c, event, start) - first)
    /** occurrences by when they start; the first one is the event's own start */
    const found = new Map<number, { time: ICAL.Time; end: number | null }>([[first, { time: start, end: null }]])
    for (const property of extra) {
      const zone = tzidOf(property) ?? tzid
      for (const value of property.getValues() as unknown as (ICAL.Time | ICAL.Period)[]) {
        if (value instanceof ICAL.Period) found.set(epoch(value.start, zone), { time: value.start, end: epoch(value.getEnd(), zone) })
        else found.set(epoch(value, zone), { time: value, end: null })
      }
    }
    for (const rule of rules) {
      const until = !rule.until ? null : start.isDate ? lastDay(rule.until) : epoch(rule.until, tzid)
      if (until !== null && until + lasts + DAY < from) continue
      // the end is compared here, as times: the library mixes zones up when it does it
      const open = rule.clone()
      open.until = null as unknown as ICAL.Time
      const iterator = open.iterator(fastForward(start, rule, Math.floor((from - lasts - first) / DAY) - 40))
      for (let i = 0; i < MAX_STEPS; i++) {
        const next = iterator.next()
        if (!next) break
        const at = epoch(next, tzid)
        if (at >= to || (until !== null && at > until)) break
        if (at + Math.max(lasts, DAY) >= from) found.set(at, { time: next.clone(), end: null })
      }
    }
    for (const property of c.getAllProperties('exdate')) {
      const zone = tzidOf(property) ?? tzid
      for (const value of property.getValues() as unknown as ICAL.Time[]) found.delete(epoch(value, zone))
    }
    for (const [at, occurrence] of found) {
      if (replaced.has(at) || at >= to) continue
      const endsAt = occurrence.end ?? (at + lasts < from ? at : endOf(c, event, occurrence.time))
      if (inside(at, endsAt)) out.push(build(c, `${uid}/${at}`, at, endsAt, occurrence.time.isDate, uid))
    }
  }

  /** one piece of work each: a moved occurrence, or a series */
  const jobs: (() => void)[] = []
  for (const uid of new Set([...masters.keys(), ...overrides.keys()])) {
    // where each moved occurrence used to be, so the series does not list it twice
    const replaced = new Set<number>()
    for (const c of overrides.get(uid) ?? []) jobs.push(() => replaced.add(moved(uid, c)))
    const master = masters.get(uid)
    if (master) jobs.push(() => series(uid, master, replaced))
  }

  // One time limit covers the whole run: starting a timer for each of thousands of events costs far more than reading
  // them. The job running when time is up starts again with the whole limit, and is left out if that is not enough.
  // Each one left out halves the limit, so that a feed full of them does not use up the time for the whole calendar.
  let next = 0, limit = SERIES_MS
  /** how many events there were before each job, so that one cut short takes only its own back */
  const before: number[] = []
  const box = createContext({}) as { run?: () => void }
  box.run = () => {
    for (; next < jobs.length; next++) {
      before[next] = out.length
      try { jobs[next]!() } catch { /* this event is left out */ }
    }
  }
  while (next < jobs.length) {
    const first = next
    try { runInContext('run()', box, { timeout: limit }) } catch {
      out.length = before[next] ?? out.length
      if (next === first) { next++; limit = Math.max(200, limit / 2) }
    }
  }
  return { name: parsed.name, events: out.sort((a, b) => a.startsAt - b.startsAt) }
}
