/** What the edit screen does, apart from drawing: which event is open and what would change. */
import { create } from 'zustand'
import { calendarContract, type EventChanges, type OwnEvent } from '@shared/contracts/calendar'
import type { AppError } from '@shared/contract'
import { client } from '../../core/api'
import { t } from '../../core/i18n'
import { toast, toastError } from '../../ui'
import { guestsIn } from './new-event-state'
import { fieldValue } from './when'

const calendar = client(calendarContract)

export interface EditState {
  eventId: string | null
  /** as last read; null until the first reading */
  event: OwnEvent | null
  /** what the calendar has now is not known: nothing can be sent until it is read again */
  stale: boolean
  /** why the last reading failed */
  failed: { code: string; message: string } | null
  /** what the last try came to, on screen until one is settled */
  notice: 'changed' | 'lost' | null
  /** an earlier try got no answer and may still arrive */
  unsure: boolean
  edits: Partial<Fields>
  step: 'form' | 'review' | 'delete'
  tell: boolean
  busy: boolean
}
const CLOSED: EditState = { eventId: null, event: null, stale: false, failed: null, notice: null, unsure: false, edits: {}, step: 'form', tell: false, busy: false }
export const useEditEvent = create<EditState>(() => CLOSED)

/** Tries that got no answer, by event, and when: closing the screen does not settle them. */
const unanswered = new Map<string, number>()
/** after this long, a try without an answer is not coming anymore */
const DOUBT = 10 * 60_000
/** only the newest reading counts */
let reading = 0

export function editEvent(eventId: string): void {
  if (useEditEvent.getState().busy) return
  useEditEvent.setState({ ...CLOSED, eventId, unsure: Date.now() - (unanswered.get(eventId) ?? -Infinity) < DOUBT })
  void look()
}
/** Not while the change is on its way: closing would look like giving up on it. */
export function closeEdit(): void {
  if (useEditEvent.getState().busy) return
  reading++
  useEditEvent.setState(CLOSED)
}
/** Nobody is told unless the person says so on the very screen they send from. */
export const openStep = (step: EditState['step']): void => { useEditEvent.setState({ step, tell: false }) }
export const edit = (more: Partial<Fields>): void => { useEditEvent.setState((s) => ({ edits: { ...s.edits, ...more } })) }

/** Reads the event from the calendar. What the person typed and what they were told stay, whatever comes of it. */
export async function look(): Promise<void> {
  const { eventId } = useEditEvent.getState()
  if (!eventId) return
  const mine = ++reading
  useEditEvent.setState({ failed: null })
  try {
    const event = await calendar.ownEvent({ eventId })
    if (mine === reading) useEditEvent.setState((s) => ({ event, stale: false, edits: s.event ? carried(s.event, event, s.edits) : s.edits }))
  } catch (e) {
    if (mine === reading) useEditEvent.setState({ failed: { code: (e as AppError).code, message: (e as Error).message } })
  }
}

/** Whether there are guests to tell, whether the service tells them anyway, and whether they may hear of it a second time. */
export function telling({ event, edits, step, unsure }: EditState): { guests: boolean; must: boolean; twice: boolean } {
  const guests = !!event && (event.guests.length > 0 || (step !== 'delete' && changesOf(event, edits).added.length > 0))
  const must = guests && event.alwaysTells
  // Google refuses the second of two changes made from the same reading; Outlook takes both
  return { guests, must, twice: must && unsure }
}

/** Sends exactly what is on screen: the reviewed changes, or the deletion. */
export async function sendEdit(): Promise<void> {
  const state = useEditEvent.getState()
  const { eventId, event, stale, step, edits, tell, busy } = state
  if (busy || stale || !eventId || !event || step === 'form') return
  const target = { eventId, version: event.version, tellGuests: tell && telling(state).guests }
  useEditEvent.setState({ busy: true })
  try {
    if (step === 'review') await calendar.updateEvent({ ...target, changes: changesOf(event, edits).changes })
    else await calendar.deleteEvent(target)
    unanswered.delete(eventId)
    useEditEvent.setState(CLOSED)
    toast(t(step === 'review' ? 'calendar.edit.done' : 'calendar.edit.deleted'))
  } catch (e) {
    const code = (e as AppError).code
    if (code === 'calendar_changed' || code === 'calendar_edit_uncertain') {
      const lost = code === 'calendar_edit_uncertain'
      if (lost) unanswered.set(eventId, Date.now())
      // read again, so that what is compared is what the calendar has now
      useEditEvent.setState({ busy: false, step: 'form', stale: true, notice: lost ? 'lost' : 'changed', unsure: state.unsure || lost })
      void look()
      return
    }
    useEditEvent.setState({ busy: false })
    toastError(e)
    if (code === 'calendar_gone') closeEdit()
  }
}

export interface Fields { title: string; start: string; end: string; guests: string; location: string; description: string }
export const fieldsOf = (e: OwnEvent): Fields => ({
  title: e.title, start: fieldValue(e.startsAt), end: fieldValue(e.endsAt), guests: e.guests.join(', '), location: e.location, description: e.description,
})

/** What the fields show. An end the person did not touch moves with the start, so the event stays as long as it is by now. */
export function fieldsNow(event: OwnEvent, edits: Partial<Fields>): Fields {
  const was = fieldsOf(event), now = { ...was, ...edits }
  const moved = new Date(now.start).getTime() - new Date(was.start).getTime()
  if (edits.end === undefined && moved) now.end = fieldValue(new Date(was.end).getTime() + moved)
  return now
}

/**
 * Only what differs from the event as it is now. `edits` holds what the person touched: the rest follows the calendar,
 * so reading the event again never brings back an old value.
 */
export function changesOf(event: OwnEvent, edits: Partial<Fields>): { changes: EventChanges; added: string[]; removed: string[]; wrong: string[]; times: boolean } {
  const was = fieldsOf(event), now = fieldsNow(event, edits)
  const changes: EventChanges = {}
  if (now.title.trim() !== was.title.trim()) changes.title = now.title.trim()
  if (now.start !== was.start) changes.startsAt = new Date(now.start).getTime()
  if (now.end !== was.end) changes.endsAt = new Date(now.end).getTime()
  if (now.location.trim() !== was.location.trim()) changes.location = now.location.trim()
  if (now.description !== was.description) changes.description = now.description
  const { invited, wrong } = now.guests === was.guests ? { invited: event.guests, wrong: [] } : guestsIn(now.guests)
  const added = invited.filter((g) => !event.guests.includes(g)), removed = event.guests.filter((g) => !invited.includes(g))
  if (added.length || removed.length) changes.guests = invited
  const from = changes.startsAt ?? event.startsAt, to = changes.endsAt ?? event.endsAt
  return { changes, added, removed, wrong: wrong.filter((a) => added.includes(a)), times: from < to && to - from <= 14 * 86_400_000 }
}

/**
 * What the person changed, for the event as the calendar has it now. A field put back as it was is no change: kept, it would undo
 * what someone else wrote there meanwhile. Who the person added and took out is put on the list there is now, for the same reason.
 */
export function carried(before: OwnEvent, after: OwnEvent, edits: Partial<Fields>): Partial<Fields> {
  const was = fieldsOf(before), differs = (k: keyof Fields) => edits[k] !== undefined && edits[k].trim() !== was[k].trim()
  // an end chosen for another start was chosen, whatever it is
  const kept: Partial<Fields> = Object.fromEntries(Object.entries(edits).filter(([k]) => k === 'guests' || differs(k as keyof Fields) || (k === 'end' && differs('start'))))
  if (kept.guests === undefined || before.guests.join() === after.guests.join()) return kept
  const { added, removed } = changesOf(before, edits)
  return { ...kept, guests: [...new Set([...after.guests.filter((g) => !removed.includes(g)), ...added])].join(', ') }
}
