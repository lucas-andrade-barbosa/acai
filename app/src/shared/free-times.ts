/** Times with nothing in the person's calendars. Only moments go in and come out: no titles, no people. */
import { wallClock, zonedToEpoch } from './zoned'

export interface Busy { startsAt: number; endsAt: number; /** not sure to happen: the time is still offered, marked */ tentative: boolean }
export interface WorkingHours {
  /** 0 is Sunday */
  days: number[]
  /** "09:00", on the clock of `zone` */
  from: string
  to: string
  zone: string
  /** minutes: a free stretch shorter than this is not offered */
  gap: number
  /** minutes of each time offered */
  length: number
}
export interface Slot { startsAt: number; endsAt: number; tentative: boolean }

const MINUTE = 60_000, QUARTER = 15 * MINUTE
const MOST = 300
const next = (at: number): number => Math.ceil(at / QUARTER) * QUARTER
export const dayKey = (year: number, month: number, day: number): string => `${year}-${month}-${day}`
const clock = (value: string): [number, number] => { const [h, m] = value.split(':').map(Number); return [h ?? 0, m ?? 0] }

/**
 * `days` calendar days from today. `whole` are days taken or in doubt from end to end, by `dayKey`: an all-day event is
 * a date, the same in every zone.
 */
export function freeSlots(busy: Busy[], whole: Map<string, { tentative: boolean }>, hours: WorkingHours, now: number, days = 14): Slot[] {
  const out: Slot[] = []
  const length = hours.length * MINUTE, least = Math.max(hours.gap, hours.length) * MINUTE
  if (length <= 0) return out
  const today = wallClock(now, hours.zone)
  const taken = busy.filter((b) => !b.tentative).sort((a, b) => a.startsAt - b.startsAt)
  const unsure = busy.filter((b) => b.tentative)
  for (let i = 0; i < days && out.length < MOST; i++) {
    // counted in calendar days: a day with a clock change is not 24 hours long
    const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i))
    const y = date.getUTCFullYear(), m = date.getUTCMonth() + 1, d = date.getUTCDate()
    const all = whole.get(dayKey(y, m, d))
    if (!hours.days.includes(date.getUTCDay()) || (all && !all.tentative)) continue
    // times are counted from where the free stretch starts, not from now: they stay put as the clock moves
    const open = zonedToEpoch(y, m, d, ...clock(hours.from), 0, hours.zone)
    const close = zonedToEpoch(y, m, d, ...clock(hours.to), 0, hours.zone)
    const stretches: [number, number][] = []
    let free = open
    for (const b of taken) {
      if (b.endsAt <= free || b.startsAt >= close) continue
      if (b.startsAt > free) stretches.push([free, b.startsAt])
      free = b.endsAt
    }
    if (close > free) stretches.push([free, close])
    for (const [a, z] of stretches) {
      const start = next(a)
      if (z - start < least) continue
      for (let s = start; s + length <= z && out.length < MOST; s += length) {
        if (s >= now) out.push({ startsAt: s, endsAt: s + length, tentative: !!all || unsure.some((u) => u.startsAt < s + length && u.endsAt > s) })
      }
    }
  }
  return out
}

/** a time this close is not ticked by itself, nor told by the chat */
export const NOTICE = 60 * MINUTE

/** The first two times of the first three days that have any, none starting before `from`. */
export function suggested(slots: Slot[], zone: string, from: number): number[] {
  const days = new Map<string, number[]>()
  for (const s of slots) {
    if (s.tentative || s.startsAt < from) continue
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(s.startsAt)
    const list = days.get(day) ?? []
    if (list.length < 2) days.set(day, [...list, s.startsAt])
    if (days.size > 3) { days.delete(day); break }
  }
  return [...days.values()].flat()
}

const zoneName = (zone: string, lang: string, at: number): string =>
  new Intl.DateTimeFormat(lang, { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? zone
const offset = (zone: string, lang: string, at: number): string =>
  new Intl.DateTimeFormat(lang, { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? ''

/**
 * The text that is copied: the chosen times, by day, with the zone named and the offset of each day beside it, and the
 * guest's clock when asked. It says nothing of what fills the other hours, nor which times are in doubt.
 */
export function slotsText(slots: Pick<Slot, 'startsAt' | 'endsAt'>[], o: { lang: 'pt-BR' | 'en'; zone: string; guestZone?: string; mark?: (slot: Slot) => boolean }): string {
  if (!slots.length) return ''
  const sorted = [...slots].sort((a, b) => a.startsAt - b.startsAt)
  const guest = o.guestZone && o.guestZone !== o.zone ? o.guestZone : null
  const time = (at: number, zone: string) => new Intl.DateTimeFormat(o.lang, { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(at)
  const weekday = (at: number, zone: string) => new Intl.DateTimeFormat(o.lang, { timeZone: zone, weekday: 'long' }).format(at)
  const days = new Map<string, string[]>()
  for (const s of sorted) {
    const day = `${new Intl.DateTimeFormat(o.lang, { timeZone: o.zone, weekday: 'long', day: 'numeric', month: 'long' }).format(s.startsAt)} (${offset(o.zone, o.lang, s.startsAt)})`
    let line = `${time(s.startsAt, o.zone)}-${time(s.endsAt, o.zone)}`
    if (guest) {
      const other = weekday(s.startsAt, guest) === weekday(s.startsAt, o.zone) ? '' : `${weekday(s.startsAt, guest)}, `
      line += ` [${other}${time(s.startsAt, guest)}-${time(s.endsAt, guest)} ${offset(guest, o.lang, s.startsAt)}]`
    }
    if (o.mark?.(s as Slot)) line += o.lang === 'en' ? ' (maybe)' : ' (talvez)'
    days.set(day, [...(days.get(day) ?? []), line])
  }
  const first = sorted[0]!.startsAt
  const name = (zone: string) => `${zoneName(zone, o.lang, first)} (${zone})`
  const head = o.lang === 'en'
    ? `Times that work, in ${name(o.zone)}${guest ? `; in brackets, ${name(guest)}` : ''}:`
    : `Horários possíveis, no ${name(o.zone)}${guest ? `; entre colchetes, ${name(guest)}` : ''}:`
  return `${head}\n\n${[...days].map(([day, lines]) => `${day}: ${lines.join(', ')}`).join('\n')}`
}
