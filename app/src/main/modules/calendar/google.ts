/** Google Calendar API v3: https://developers.google.com/workspace/calendar/api/v3/reference */
import { AppError } from '@shared/contract'
import type { OAuthConfig } from '../../lib/oauth'
import { findJoinUrl, htmlToText, unescapeHtml } from './links'
import type { CalendarSource, SourceEvent } from './source'

export const googleOAuth = (clientId: string, clientSecret: string | null, write = false, account?: string): OAuthConfig => ({
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  clientId, clientSecret,
  scopes: ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', write ? 'https://www.googleapis.com/auth/calendar.events' : 'https://www.googleapis.com/auth/calendar.events.readonly'],
  // the address fills in the account; without `consent` a second sign-in brings no refresh token
  authParams: { access_type: 'offline', prompt: 'consent', ...(account ? { login_hint: account } : {}) },
})

const BASE = 'https://www.googleapis.com/calendar/v3'
/** asks the API with a valid token and returns its JSON */
export type Get = <T>(url: string, headers?: Record<string, string>) => Promise<T>
export type Post = <T>(url: string, body: unknown) => Promise<T>
/** like `Get`, with null for what the service does not have */
export type Look = <T>(url: string, headers?: Record<string, string>) => Promise<T | null>
/** A change to something that exists. Answers null when the service sends nothing back. */
export type Write = (method: 'PATCH' | 'DELETE', url: string, body?: unknown, headers?: Record<string, string>) => Promise<void>

interface GList { items?: { id: string; summary?: string; summaryOverride?: string; backgroundColor?: string; primary?: boolean; selected?: boolean; deleted?: boolean; accessRole?: string }[]; nextPageToken?: string }
interface GTime { dateTime?: string; date?: string }
interface GEvent {
  id: string; status?: string; eventType?: string; transparency?: string; summary?: string; description?: string; location?: string; hangoutLink?: string; recurringEventId?: string
  start?: GTime; end?: GTime
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] }
  attendees?: { email?: string; displayName?: string; self?: boolean; organizer?: boolean; responseStatus?: string; resource?: boolean }[]
}
/** kinds that are not meetings */
const SKIP = new Set(['workingLocation', 'birthday'])
/** these are not meetings either, but the time is taken */
const BLOCKS = new Set(['outOfOffice', 'focusTime'])

const epoch = (t: GTime): number => {
  if (t.dateTime) return Date.parse(t.dateTime)
  const [y, m, d] = (t.date ?? '').split('-').map(Number)
  return new Date(y!, m! - 1, d!).getTime()
}

/** Google reads descriptions as HTML: without this, what stands between `<` and `>` would be missing from the invitation. */
const toHtml = (text: string): string => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
const fromHtml = (html: string): string => (/<[a-z!/]/i.test(html) ? htmlToText(html) : unescapeHtml(html))
/** our own id for an event (base32hex): the service refuses a second one with it, but says that it may not notice at the moment of creating */
const eventId = (requestId: string): string => requestId.replaceAll('-', '').toLowerCase()

async function pages<T extends { nextPageToken?: string }>(get: Get, url: URL): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < 20; i++) {
    const page = await get<T>(url.href)
    out.push(page)
    if (!page.nextPageToken) break
    url.searchParams.set('pageToken', page.nextPageToken)
  }
  return out
}

export function googleSource(get: Get, post: Post, look: Look, write: Write): CalendarSource {
  const one = (calendarId: string, key: string): string => `${BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(key)}`
  const telling = (tell: boolean): string => `?sendUpdates=${tell ? 'all' : 'none'}`
  return {
    async read(calendarId, key) {
      const e = await look<GEvent & { etag?: string; organizer?: { self?: boolean }; recurrence?: string[] }>(one(calendarId, key))
      if (!e || e.status === 'cancelled' || !e.start || !e.end) return null
      return {
        title: e.summary ?? '', startsAt: epoch(e.start), endsAt: epoch(e.end), location: e.location ?? '', description: fromHtml(e.description ?? ''),
        guests: (e.attendees ?? []).filter((a) => a.email && !a.self && !a.organizer && !a.resource).map((a) => a.email!.toLowerCase()),
        version: e.etag ?? '', editable: !!e.organizer?.self && !!e.start.dateTime && !e.recurrence && !e.recurringEventId,
        // the meeting's link is kept apart from the description, which can be rewritten
        online: false, people: e.attendees ?? [],
      }
    },
    async update(calendarId, key, current, changes, tell) {
      const people = current.people as { email?: string; self?: boolean; organizer?: boolean; resource?: boolean }[]
      const guests = changes.guests
      // the list is replaced as a whole, so whoever stays goes back as they came, answer included
      const attendees = guests && [
        ...people.filter((a) => a.self || a.organizer || a.resource || guests.includes(a.email?.toLowerCase() ?? '')),
        ...guests.filter((g) => !people.some((a) => a.email?.toLowerCase() === g)).map((email) => ({ email })),
      ]
      await write('PATCH', `${one(calendarId, key)}${telling(tell)}`, {
        ...(changes.title !== undefined ? { summary: changes.title } : {}),
        ...(changes.location !== undefined ? { location: changes.location } : {}),
        ...(changes.description !== undefined ? { description: toHtml(changes.description) } : {}),
        ...(changes.startsAt !== undefined ? { start: { dateTime: new Date(changes.startsAt).toISOString() } } : {}),
        ...(changes.endsAt !== undefined ? { end: { dateTime: new Date(changes.endsAt).toISOString() } } : {}),
        ...(attendees ? { attendees } : {}),
      }, { 'if-match': current.version })
    },
    async remove(calendarId, key, current, tell) {
      await write('DELETE', `${one(calendarId, key)}${telling(tell)}`, undefined, { 'if-match': current.version })
    },
    async calendars() {
      const lists = await pages<GList>(get, new URL(`${BASE}/users/me/calendarList?maxResults=250`))
      return lists.flatMap((l) => l.items ?? []).filter((c) => !c.deleted).map((c) => ({
        id: c.id, name: c.summaryOverride ?? c.summary ?? c.id, color: c.backgroundColor ?? null, visible: !!(c.primary || c.selected),
        writable: c.accessRole === 'owner' || c.accessRole === 'writer', main: !!c.primary,
      }))
    },
    async create(calendarId, event) {
      const url = `${BASE}/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=all`
      const made = await post<{ htmlLink?: string }>(url, {
        id: eventId(event.requestId),
        summary: event.title, location: event.location || undefined, description: toHtml(event.description) || undefined,
        start: { dateTime: new Date(event.startsAt).toISOString() }, end: { dateTime: new Date(event.endsAt).toISOString() },
        attendees: event.guests.map((email) => ({ email })),
      })
      return { url: made.htmlLink ?? null, key: eventId(event.requestId) }
    },
    async find(calendarId, event) {
      const found = await look<{ status?: string; htmlLink?: string }>(`${BASE}/calendars/${encodeURIComponent(calendarId)}/events/${eventId(event.requestId)}`)
      // a deleted event keeps its id and answers as cancelled
      return found && found.status !== 'cancelled' ? { url: found.htmlLink ?? null, key: eventId(event.requestId) } : null
    },
    async events(calendarId, from, to) {
      const url = new URL(`${BASE}/calendars/${encodeURIComponent(calendarId)}/events`)
      url.search = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString() }).toString()
      const lists = await pages<{ items?: GEvent[]; nextPageToken?: string }>(get, url)
      return lists.flatMap((l) => l.items ?? []).flatMap((e): SourceEvent[] => {
        if (!e.start || !e.end || (e.eventType && SKIP.has(e.eventType))) return []
        const description = fromHtml(e.description ?? '')
        const people = (e.attendees ?? []).filter((a) => a.email && !a.resource).map((a) => ({
          name: a.displayName ?? null, email: a.email!.toLowerCase(), self: !!a.self, organizer: !!a.organizer, response: a.responseStatus ?? null,
        }))
        return [{
          key: e.id, seriesId: e.recurringEventId ?? null, title: e.summary ?? '', startsAt: epoch(e.start), endsAt: epoch(e.end), allDay: !e.start.dateTime,
          location: e.location ?? null, description,
          joinUrl: findJoinUrl(e.hangoutLink, e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri, e.location, description),
          status: e.status === 'cancelled' ? 'cancelled' : e.status === 'tentative' ? 'tentative' : 'confirmed', attendees: people,
          ...(e.transparency === 'transparent' ? { free: true } : {}), ...(BLOCKS.has(e.eventType ?? '') ? { block: true } : {}),
        }]
      })
    },
  }
}

/** The address of the account: the id of its primary calendar. */
export async function googleAccountName(get: Get): Promise<string> {
  const me = await get<{ id?: string }>(`${BASE}/users/me/calendarList/primary`)
  if (!me.id) throw new AppError('oauth_failed', 'The account could not be read.')
  return me.id
}
