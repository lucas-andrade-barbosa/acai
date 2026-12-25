/** A calendar with invented meetings around the present, for demo and test runs. */
import type { CalendarEvent } from '@shared/types'
import type { CalendarSource, SourceEvent } from './source'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const person = (name: string, email: string, extra: Partial<CalendarEvent['attendees'][number]> = {}) => ({ name, email, self: false, organizer: false, response: 'accepted', ...extra })
const me = person('Você', 'voce@exemplo.com.br', { self: true })

/** `made` keeps what was created, for as long as the app runs */
export function fakeSource(now: () => number = Date.now, made: SourceEvent[] = []): CalendarSource {
  return {
    async calendars() {
      return [
        { id: 'work', name: 'Trabalho (demonstração)', color: '#6d2e8c', visible: true, writable: true, main: true },
        { id: 'birthdays', name: 'Aniversários (demonstração)', color: '#3f9873', visible: false, writable: false, main: false },
      ]
    },
    async create(_calendarId, event) {
      if (!made.some((e) => e.key === event.requestId)) {
        made.push({
          key: event.requestId, title: event.title, startsAt: event.startsAt, endsAt: event.endsAt, allDay: false, location: event.location || null, joinUrl: null,
          description: event.description, seriesId: null, status: 'confirmed', attendees: event.guests.map((email) => person(email, email)),
        })
      }
      return { url: null, key: event.requestId }
    },
    async find(_calendarId, event) { return made.some((e) => e.key === event.requestId) ? { url: null, key: event.requestId } : null },
    async read(_calendarId, key) {
      const e = made.find((m) => m.key === key)
      return e ? {
        title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, location: e.location ?? '', description: e.description ?? '', guests: e.attendees.map((a) => a.email),
        version: JSON.stringify(e), editable: true, online: false, people: e.attendees,
      } : null
    },
    async update(_calendarId, key, _current, { guests, location, ...changes }) {
      const e = made.find((m) => m.key === key)
      if (e) Object.assign(e, changes, location === undefined ? {} : { location: location || null }, guests ? { attendees: guests.map((email) => person(email, email)) } : {})
    },
    async remove(_calendarId, key) { const at = made.findIndex((m) => m.key === key); if (at >= 0) made.splice(at, 1) },
    async events(calendarId, from, to) {
      // anchored to the hour, so a meeting keeps its identity from one read to the next
      const anchor = Math.floor(now() / HOUR) * HOUR
      const soon = Math.ceil((now() + 2 * MINUTE) / (5 * MINUTE)) * 5 * MINUTE
      const make = (key: string, title: string, startsAt: number, minutes: number, more: Partial<SourceEvent> = {}): SourceEvent => ({
        key, title, startsAt, endsAt: startsAt + minutes * MINUTE, allDay: false, location: null, joinUrl: null, description: '', seriesId: null, status: 'confirmed', attendees: [], ...more,
      })
      const list = calendarId === 'birthdays'
        ? [make('birthday', 'Aniversário da Bia', anchor + 3 * DAY, 60)]
        : [
            make('kickoff', 'Kickoff do projeto Aurora', soon, 30, {
              joinUrl: 'https://meet.google.com/abc-defg-hij', description: 'Alinhar escopo e prazos.',
              attendees: [person('Marina Alves', 'marina@cliente.com.br', { organizer: true }), person('Rui Prado', 'rui@cliente.com.br'), me],
            }),
            make('weekly', 'Revisão semanal', anchor + DAY + 2 * HOUR, 45, {
              seriesId: 'weekly', joinUrl: 'https://zoom.us/j/100200300', attendees: [person('Caio Nunes', 'caio@exemplo.com.br', { organizer: true }), me],
            }),
            make('lunch', 'Almoço', anchor + 2 * DAY, 60),
            make('gone', 'Reunião cancelada', anchor + DAY, 30, { status: 'cancelled', attendees: [me] }),
            ...made,
          ]
      return list.filter((e) => e.startsAt < to && e.endsAt > from)
    },
  }
}

/**
 * The addresses a demo run answers: a private one with a meeting tomorrow, and a company's that refuses.
 * Every other address answers as unreachable.
 */
export function fakeFeeds(now: () => number): (url: string) => Promise<Response> {
  const stamp = (at: number): string => new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, '')
  return async (url) => {
    if (url.includes('/private-demo/')) {
      const at = Math.floor(now() / HOUR) * HOUR + DAY
      return new Response(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//acai//demo//EN', 'X-WR-CALNAME:Agenda de demonstração',
        'BEGIN:VEVENT', 'UID:demo-1', `DTSTAMP:${stamp(now())}`, `DTSTART:${stamp(at)}`, `DTEND:${stamp(at + HOUR)}`, 'SUMMARY:Planejamento (demonstração)', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'))
    }
    return new Response('', { status: url.includes('/busy-demo/') ? 429 : url.includes('/company-demo/') ? 403 : url.includes('/public/') ? 404 : 503 })
  }
}
