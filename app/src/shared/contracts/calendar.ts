import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { CalendarEvent } from '../types'

export type CalendarKind = 'ics' | 'file' | 'google' | 'microsoft'
export interface CalendarAccount {
  id: string; kind: CalendarKind; name: string; lastSyncAt: number | null
  /** code of the last failure, or null */
  error: string | null
  calendars: { id: string; name: string; color: string | null; visible: boolean; writable: boolean; /** the person's own main calendar */ main: boolean }[]
  /** connected with permission to create events */
  canWrite: boolean
  /** whose calendar an address is, when it says */
  service?: 'google' | 'microsoft'
  /** the person's address in a calendar read from an address or a file, when they marked it as theirs */
  ownAddress: string | null
}
/** `mine`: Açaí created it, in a calendar it may still write to, so it can be changed or deleted here. */
export type CalendarEventView = CalendarEvent & { calendarName: string; color: string | null; noteId: string | null; mine: boolean }

/** An event Açaí created, as the service has it now. */
export interface OwnEvent {
  eventId: string; calendarName: string; accountName: string
  /** the service e-mails the guests about every change, whether asked to or not (Microsoft) */
  alwaysTells: boolean
  title: string; startsAt: number; endsAt: number; location: string; description: string; guests: string[]
  /** it has an online meeting, whose text lives in the description */
  online: boolean
  /** changes whenever the event does: nothing is written over a change the person has not seen */
  version: string
}

/** An event whose creation the service never confirmed. Kept until the person has seen what became of it, also after the app was closed. */
export interface UnconfirmedEvent {
  requestId: string; accountId: string; calendarId: string; calendarName: string; accountName: string; title: string; startsAt: number
  /** null while it is not known */
  outcome: 'found' | 'missing' | null
  /** the event's page once found, the calendar's until then */
  url: string | null
}
export interface FreeTimes {
  status: 'ok' | 'no_calendar'
  /** when this was worked out */
  now: number
  /** the zone of the working hours */
  zone: string
  slots: { startsAt: number; endsAt: number; tentative: boolean }[]
  /** calendars that could not be read, so a time may not really be free */
  stale: string[]
}
/** Whether an account's error means that its access no longer works, so that only signing in again helps. A renewal can be refused for more than its age: the service may no longer know the client. */
export const accessEnded = (error: string | null): boolean => error === 'auth_expired' || error === 'oauth_failed'
/** how far ahead the home screen looks */
export const COMING_DAYS = 7

const id = z.object({ id: z.string() })

/** What may stand before the @ without quotes (RFC 5322), then a full domain, also one with an ending such as `xn--p1ai`. zod's own refuses `p&d@…` and that ending. */
const ADDRESS = /^[\w!#$%&'*+/=?^`{|}~-]+(?:\.[\w!#$%&'*+/=?^`{|}~-]+)*@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]*[a-z\d])$/i
const guest = z.email({ pattern: ADDRESS })
/** whether an invitation can be sent there; the screen asks the same as `createEvent` */
export const isGuest = (address: string): boolean => guest.safeParse(address).success

export const newEventSchema = z.object({
  accountId: z.string(), calendarId: z.string(),
  /** the same for every try of one event, so the service can recognise another try; Google does not promise that it always does */
  requestId: z.uuid(),
  title: z.string().trim().min(1).max(500),
  startsAt: z.number().int(), endsAt: z.number().int(),
  /** they are e-mailed an invitation */
  guests: z.array(guest).max(50).default([]),
  location: z.string().trim().max(500).default(''),
  description: z.string().max(8000).default(''),
}).refine((e) => e.endsAt > e.startsAt && e.endsAt - e.startsAt <= 14 * 86_400_000, { path: ['endsAt'], message: 'ends after it starts, within two weeks' })
export type NewEvent = z.output<typeof newEventSchema>

export const eventChangesSchema = z.object({
  title: z.string().trim().min(1).max(500),
  startsAt: z.number().int(), endsAt: z.number().int(),
  location: z.string().trim().max(500),
  description: z.string().max(8000),
  /** the whole list after the change; only addresses that are new to the event have to pass `isGuest` */
  guests: z.array(z.string().max(320)).max(200),
}).partial()
export type EventChanges = z.output<typeof eventChangesSchema>

/** A note that was just filed with its repeating meeting: what the notice says, and what its "Undo" takes back. */
export interface Filed { noteId: string; title: string; folders: { id: string; name: string }[] }
/** how long a note filed by itself stays here alone, so that the notice can undo it before anything leaves */
export const FILING_GRACE = 60_000
/** `shared`: folders shared with others that the note had already been sent to. `sent`: automations whose send had already left, or may have, which undoing does not take back */
export interface FilingUndone { removed: string[]; sent: string[]; shared: string[] }

export const calendarContract = defineContract('calendar', {
  accounts: method(noInput).returns<CalendarAccount[]>(),
  /** a private calendar address (iCal/ICS) */
  addLink: method(z.object({ url: z.string().trim().min(8).max(2000), name: z.string().trim().max(120).optional() })).returns<CalendarAccount>(),
  /** what the clipboard holds, when it is a calendar's address and nothing otherwise; asked only while the guide waits for one */
  clipboardAddress: method(noInput).returns<{ kind: 'ics' | 'embed' | 'page' | null; /** only for `ics`: no other text leaves the main process */ url: string | null }>(),
  /** reads an address without keeping anything; fails as `addLink` would */
  tryLink: method(z.object({ url: z.string().trim().min(8).max(2000) })).returns<void>(),
  /** the next event of one account, from its own events; `read` is false when the account could not be read */
  nextEvent: method(id).returns<{ read: boolean; event: { title: string; startsAt: number; allDay: boolean } | null }>(),
  addFile: method(z.object({ name: z.string().max(200), content: z.string().max(10_000_000) })).returns<CalendarAccount>(),
  /**
   * Opens the service's sign-in page and waits for the answer. `write` also asks for creating events. `accountId` signs in again to an
   * account that is connected already, with at least what it could do; the person may still choose another one there.
   */
  connect: method(z.object({ kind: z.enum(['google', 'microsoft']), write: z.boolean().default(false), accountId: z.string().optional() })).returns<CalendarAccount>(),
  /** the same sign-in page once more, for whoever closed it; nothing when none is waited for */
  reopenSignIn: method(noInput).returns<void>(),
  cancelConnect: method(noInput).returns<void>(),
  remove: method(id).returns<void>(),
  setCalendarVisible: method(z.object({ accountId: z.string(), calendarId: z.string(), visible: z.boolean() })).returns<void>(),
  sync: method(noInput).returns<void>(),
  /** for the New event screen only, which shows exactly this to the person first; nothing else in the app may create */
  createEvent: method(newEventSchema).returns<{ url: string | null }>(),
  /** an event Açaí created, read from the service now, to change or delete it */
  ownEvent: method(z.object({ eventId: z.string() })).returns<OwnEvent>(),
  /** only what `changes` names is written. For the edit screen, which shows it first; nothing else may change events */
  updateEvent: method(z.object({ eventId: z.string(), version: z.string(), changes: eventChangesSchema, tellGuests: z.boolean() })).returns<void>(),
  deleteEvent: method(z.object({ eventId: z.string(), version: z.string(), tellGuests: z.boolean() })).returns<void>(),
  unconfirmed: method(noInput).returns<UnconfirmedEvent[]>(),
  dismissUnconfirmed: method(z.object({ requestId: z.string() })).returns<void>(),
  setOwnAddress: method(z.object({ accountId: z.string(), address: z.string().max(200) })).returns<void>(),
  /** events that have not ended, soonest first */
  upcoming: method(z.object({ days: z.number().int().min(1).max(60).default(7), limit: z.number().int().min(1).max(200).default(40) })).returns<CalendarEventView[]>(),
  event: method(id).returns<CalendarEventView | null>(),
  /** times with nothing in the shown calendars, worked out on this computer */
  freeTimes: method(z.object({ length: z.number().int().min(5).max(480).optional() })).returns<FreeTimes>(),
  /** opens the event's note, creating it with title and people the first time */
  openNote: method(z.object({ eventId: z.string() })).returns<{ noteId: string }>(),
  /** ties a note to an event, or unties it */
  link: method(z.object({ noteId: z.string(), eventId: z.string().nullable() })).returns<void>(),
  /** takes a note out of those of `folderIds` that the filing of its repeating meeting put it in, and stops what was still to be sent */
  undoFiling: method(z.object({ noteId: z.string(), folderIds: z.array(z.string()).min(1).max(100) })).returns<FilingUndone>(),
  /** events near the time of a note, to choose from */
  suggestions: method(z.object({ noteId: z.string() })).returns<CalendarEventView[]>(),
}, {} as { changed: null; filed: Filed })
