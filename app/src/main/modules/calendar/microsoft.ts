/** Microsoft Graph calendar: https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview */
import { AppError } from '@shared/contract'
import type { OAuthConfig } from '../../lib/oauth'
import type { Get, Look, Post, Write } from './google'
import { findJoinUrl, htmlToText } from './links'
import type { CalendarSource, SourceEvent } from './source'

/** `tenant` is `common` for any account, or the organisation's id or domain for an app registered for it alone. */
export const microsoftOAuth = (clientId: string, tenant = 'common', write = false, account?: string): OAuthConfig => ({
  authUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
  tokenUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
  clientId, redirectHost: 'localhost',
  scopes: ['offline_access', 'User.Read', write ? 'Calendars.ReadWrite' : 'Calendars.Read'],
  // someone signing in again is not asked which account
  authParams: account ? { login_hint: account } : { prompt: 'select_account' },
})

const BASE = 'https://graph.microsoft.com/v1.0'
type Page<T> = { value?: T[]; '@odata.nextLink'?: string }
interface MPerson { emailAddress?: { name?: string; address?: string }; type?: string; status?: { response?: string } }
interface MEvent {
  id: string; subject?: string; body?: { content?: string }; location?: { displayName?: string }; isAllDay?: boolean; isCancelled?: boolean; showAs?: string
  onlineMeeting?: { joinUrl?: string } | null; onlineMeetingUrl?: string | null; seriesMasterId?: string | null
  start: { dateTime: string }; end: { dateTime: string }
  attendees?: MPerson[]; organizer?: MPerson; responseStatus?: { response?: string }
  /** only on events that were created with one */
  transactionId?: string | null; webLink?: string
  changeKey?: string; isOrganizer?: boolean; isOnlineMeeting?: boolean; type?: string
}

/** With the UTC preference, times come without an offset. All-day events are dates, kept as dates. */
const epoch = (dateTime: string, allDay: boolean): number => {
  if (!allDay) return Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(dateTime) ? dateTime : `${dateTime}Z`)
  const [y, m, d] = dateTime.slice(0, 10).split('-').map(Number)
  return new Date(y!, m! - 1, d!).getTime()
}
const response = (r: string | undefined): string | null => (!r || r === 'none' ? null : r === 'notResponded' ? 'needs-action' : r === 'tentativelyAccepted' ? 'tentative' : r)

async function pages<T>(get: Get, url: string, headers?: Record<string, string>): Promise<T[]> {
  const out: T[] = []
  let next: string | undefined = url
  for (let i = 0; next && i < 40; i++) {
    const page: Page<T> = await get<Page<T>>(next, headers)
    out.push(...(page.value ?? []))
    next = page['@odata.nextLink']
    // the token only ever goes to the service that issued it
    if (next && !next.startsWith(`${BASE}/`)) break
  }
  return out
}

const UTC = { prefer: 'outlook.timezone="UTC"' }
const time = (at: number) => ({ dateTime: new Date(at).toISOString().slice(0, 19), timeZone: 'UTC' })
const invite = (address: string) => ({ type: 'required', emailAddress: { address } })

export function microsoftSource(get: Get, post: Post, self: string, look: Look, write: Write): CalendarSource {
  const one = (calendarId: string, key: string): string => `${BASE}/me/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(key)}`
  // invitations may name any of the account's addresses
  const mine = new Set([self.toLowerCase()])
  /** the person's own main calendar, where the event's answer is theirs */
  let primary = ''
  const between = (calendarId: string, from: number, to: number): Promise<MEvent[]> => {
    const url = new URL(`${BASE}/me/calendars/${encodeURIComponent(calendarId)}/calendarView`)
    url.search = new URLSearchParams({ startDateTime: new Date(from).toISOString(), endDateTime: new Date(to).toISOString(), $top: '200' }).toString()
    return pages<MEvent>(get, url.href, UTC)
  }
  return {
    async calendars() {
      const me = await get<{ mail?: string; userPrincipalName?: string }>(`${BASE}/me`)
      for (const address of [me.mail, me.userPrincipalName]) if (address) mine.add(address.toLowerCase())
      const list = await pages<{ id: string; name?: string; hexColor?: string; isDefaultCalendar?: boolean; canEdit?: boolean }>(get, `${BASE}/me/calendars?$top=100`)
      primary = list.find((c) => c.isDefaultCalendar)?.id ?? ''
      return list.map((c) => ({ id: c.id, name: c.name ?? 'Calendar', color: c.hexColor || null, visible: !!c.isDefaultCalendar, writable: !!c.canEdit, main: !!c.isDefaultCalendar }))
    },
    async read(calendarId, key) {
      const e = await look<MEvent>(one(calendarId, key), UTC)
      if (!e || e.isCancelled) return null
      const people = e.attendees ?? []
      return {
        title: e.subject ?? '', startsAt: epoch(e.start.dateTime, !!e.isAllDay), endsAt: epoch(e.end.dateTime, !!e.isAllDay),
        location: e.location?.displayName ?? '', description: htmlToText(e.body?.content ?? ''),
        guests: people.filter((p) => p.emailAddress?.address && p.type !== 'resource').map((p) => p.emailAddress!.address!.toLowerCase()).filter((a) => !mine.has(a)),
        version: e.changeKey ?? '', editable: !!e.isOrganizer && !e.isAllDay && !e.seriesMasterId && e.type !== 'seriesMaster',
        // the meeting's own text is part of the description here: rewriting it would break the meeting
        online: !!e.isOnlineMeeting, people,
      }
    },
    async update(calendarId, key, current, changes) {
      const people = current.people as MPerson[]
      const guests = changes.guests
      const attendees = guests && [
        // rooms and the person's own addresses are not among the guests shown, so they are never taken out
        ...people.filter((p) => p.type === 'resource' || mine.has(p.emailAddress?.address?.toLowerCase() ?? '') || guests.includes(p.emailAddress?.address?.toLowerCase() ?? '')),
        ...guests.filter((g) => !people.some((p) => p.emailAddress?.address?.toLowerCase() === g)).map(invite),
      ]
      await write('PATCH', one(calendarId, key), {
        ...(changes.title !== undefined ? { subject: changes.title } : {}),
        ...(changes.location !== undefined ? { location: { displayName: changes.location } } : {}),
        ...(changes.description !== undefined ? { body: { contentType: 'text', content: changes.description } } : {}),
        ...(changes.startsAt !== undefined ? { start: time(changes.startsAt) } : {}),
        ...(changes.endsAt !== undefined ? { end: time(changes.endsAt) } : {}),
        ...(attendees ? { attendees } : {}),
      })
    },
    async remove(calendarId, key) { await write('DELETE', one(calendarId, key)) },
    async create(calendarId, event) {
      const made = await post<{ id?: string; webLink?: string }>(`${BASE}/me/calendars/${encodeURIComponent(calendarId)}/events`, {
        transactionId: event.requestId,
        subject: event.title, start: time(event.startsAt), end: time(event.endsAt),
        body: { contentType: 'text', content: event.description },
        ...(event.location ? { location: { displayName: event.location } } : {}),
        attendees: event.guests.map(invite),
      })
      return { url: made.webLink ?? null, ...(made.id ? { key: made.id } : {}) }
    },
    async find(calendarId, event) {
      const found = (await between(calendarId, event.startsAt, event.endsAt)).find((e) => e.transactionId?.toLowerCase() === event.requestId.toLowerCase() && !e.isCancelled)
      return found ? { url: found.webLink ?? null, key: found.id } : null
    },
    async events(calendarId, from, to) {
      return (await between(calendarId, from, to)).map((e): SourceEvent => {
        const allDay = !!e.isAllDay
        const description = htmlToText(e.body?.content ?? '')
        const organizer = e.organizer?.emailAddress?.address?.toLowerCase()
        const people = [...(e.organizer ? [e.organizer] : []), ...(e.attendees ?? [])]
          .filter((p) => p.emailAddress?.address && p.type !== 'resource')
          .map((p) => {
            const email = p.emailAddress!.address!.toLowerCase()
            const own = mine.has(email)
            return { name: p.emailAddress!.name ?? null, email, self: own, organizer: email === organizer, response: response(own ? e.responseStatus?.response : p.status?.response) }
          })
        // declined, but invited through an alias that is not listed: the event's own answer still says so
        if (calendarId === primary && e.responseStatus?.response === 'declined' && !people.some((p) => p.self)) {
          people.push({ name: null, email: self.toLowerCase(), self: true, organizer: false, response: 'declined' })
        }
        return {
          key: e.id, seriesId: e.seriesMasterId ?? null, title: e.subject ?? '', startsAt: epoch(e.start.dateTime, allDay), endsAt: epoch(e.end.dateTime, allDay), allDay,
          location: e.location?.displayName || null, description,
          joinUrl: findJoinUrl(e.onlineMeeting?.joinUrl, e.onlineMeetingUrl, e.location?.displayName, description),
          status: e.isCancelled ? 'cancelled' : e.showAs === 'tentative' ? 'tentative' : 'confirmed',
          ...(e.showAs === 'free' || e.showAs === 'workingElsewhere' ? { free: true } : {}),
          // the organizer also appears among the attendees
          attendees: [...new Map(people.map((p) => [p.email, p])).values()],
        }
      })
    },
  }
}

export async function microsoftAccountName(get: Get): Promise<string> {
  const me = await get<{ mail?: string; userPrincipalName?: string }>(`${BASE}/me`)
  const name = me.mail ?? me.userPrincipalName
  if (!name) throw new AppError('oauth_failed', 'The account could not be read.')
  return name
}
