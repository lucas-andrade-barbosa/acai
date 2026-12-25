import type { EventChanges, NewEvent } from '@shared/contracts/calendar'
import type { CalendarEvent } from '@shared/types'

/** What every kind of calendar gives back. `key` names one occurrence and stays the same from one read to the next. */
export type SourceEvent = Omit<CalendarEvent, 'id' | 'accountId' | 'calendarId'> & {
  key: string
  /** marked in the calendar as leaving the time free */
  free?: boolean
  /** takes the time without being a meeting (out of office, focus): only for finding free times, never listed */
  block?: boolean
}
/** `main` is the person's own main calendar at the service */
export interface SourceCalendar { id: string; name: string; color: string | null; visible: boolean; writable: boolean; main: boolean }
export type Draft = Omit<NewEvent, 'accountId' | 'calendarId'>
/** One event read from the service to be changed. */
export interface Remote {
  title: string; startsAt: number; endsAt: number; location: string; description: string; guests: string[]
  version: string
  /** the person organises it and it is one timed event, not a series or a whole day */
  editable: boolean
  online: boolean
  /** the guests as the service keeps them, so that those who stay keep their answers */
  people: unknown[]
}
export interface CalendarSource {
  calendars(): Promise<SourceCalendar[]>
  events(calendarId: string, from: number, to: number): Promise<SourceEvent[]>
  /** `url` is the event's page at the service */
  create?(calendarId: string, event: Draft): Promise<{ url: string | null; key?: string }>
  /** The event an earlier `create` made with this request id, or null when the calendar does not have it. */
  find?(calendarId: string, event: Pick<Draft, 'requestId' | 'startsAt' | 'endsAt'>): Promise<{ url: string | null; key?: string } | null>
  /** `key` as `create` gave it; null when the calendar no longer has the event */
  read?(calendarId: string, key: string): Promise<Remote | null>
  /** `tell`: the guests are e-mailed about it */
  update?(calendarId: string, key: string, current: Remote, changes: EventChanges, tell: boolean): Promise<void>
  remove?(calendarId: string, key: string, current: Remote, tell: boolean): Promise<void>
}
