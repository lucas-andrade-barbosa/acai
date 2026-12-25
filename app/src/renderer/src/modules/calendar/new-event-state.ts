/** What the New event screen does, apart from drawing: which calendar, what is sent, and what the person is told after. */
import { create } from 'zustand'
import { appContract } from '@shared/contracts/app'
import { calendarContract, COMING_DAYS, isGuest, type CalendarAccount, type NewEvent, type UnconfirmedEvent } from '@shared/contracts/calendar'
import type { AppError } from '@shared/contract'
import { client } from '../../core/api'
import { t } from '../../core/i18n'
import { getSetting } from '../../core/settings'
import { toast, toastError } from '../../ui'

const calendar = client(calendarContract)
const app = client(appContract)

/** What whoever opens the screen may fill in ahead, such as a proposal from chat; the person sees and can change all of it. */
export interface Proposal { title?: string; startsAt?: number; endsAt?: number; guests?: string[]; location?: string; description?: string }
/** A calendar an event can be created in. */
export interface Target { value: string; label: string; accountId: string; calendarId: string; main: boolean; visible: boolean }
export type Filled = Omit<NewEvent, 'requestId' | 'accountId' | 'calendarId'>

interface State {
  proposal: (Proposal & { requestId: string }) | null
  busy: boolean
  /** what went to the service, and where: while the answer is not known, only this very same event may go again */
  sent: { target: Target; event: NewEvent } | null
  /** no answer came: the event may exist */
  unsure: boolean
}
const CLOSED: State = { proposal: null, busy: false, sent: null, unsure: false }
export const useNewEvent = create<State>(() => CLOSED)

/** Opens the screen. One that waits for an answer stays: replacing it would lose the id by which the service can recognise the event. */
export function newEvent(proposal: Proposal = {}): void {
  if (!useNewEvent.getState().sent) useNewEvent.setState({ ...CLOSED, proposal: { ...proposal, requestId: crypto.randomUUID() } })
}
/** Not while sending: closing would look like giving up, and the event and its invitations would go all the same. */
export function closeNewEvent(): void {
  if (!useNewEvent.getState().busy) useNewEvent.setState(CLOSED)
}

export const targetsOf = (accounts: CalendarAccount[]): Target[] => accounts.filter((a) => a.canWrite).flatMap((a) => a.calendars.filter((c) => c.writable)
  .map((c) => ({ value: `${a.id} ${c.id}`, label: `${c.name} · ${a.name}`, accountId: a.id, calendarId: c.id, main: c.main, visible: c.visible })))
/** The person's own main calendar. Without one, the person chooses: another could be someone else's. */
export const defaultTarget = (targets: Target[]): Target | null => targets.find((c) => c.main) ?? (targets.length === 1 ? targets[0]! : null)

/** The addresses typed, each once, and those among them that cannot be invited. */
export function guestsIn(text: string): { invited: string[]; wrong: string[] } {
  const invited = [...new Set(text.split(/[\s,;]+/).map((a) => a.toLowerCase()).filter(Boolean))]
  return { invited, wrong: invited.filter((a) => !isGuest(a)) }
}

/** Why the home screen will not list an event that was created, if it will not. */
export function unseen(target: Target, event: Filled, now = Date.now()): 'hidden' | 'past' | 'later' | 'alone' | null {
  if (!target.visible) return 'hidden'
  if (event.endsAt <= now) return 'past'
  if (event.startsAt >= now + COMING_DAYS * 86_400_000) return 'later'
  const link = /https:\/\//i.test(`${event.location} ${event.description}`)
  return getSetting<boolean>('calendar.showWithoutPeople') === false && !event.guests.length && !link ? 'alone' : null
}

export const openPage = (url: string): void => { app.openExternal({ url }).catch(toastError) }

function announce({ target, event }: NonNullable<State['sent']>, url: string | null): void {
  const why = unseen(target, event)
  toast(why ? `${t('calendar.new.done')} ${t(`calendar.new.unseen.${why}`, { n: COMING_DAYS })}` : t('calendar.new.done'), {
    ...(why ? { ms: 10_000 } : {}), ...(url ? { action: { label: t('calendar.new.open'), run: () => openPage(url) } } : {}),
  })
}

/** Creates the event. After a try that got no answer, `filled` and `target` are ignored and the same event goes again. */
export async function send(target: Target, filled: Filled): Promise<void> {
  const { proposal, busy, sent: before, unsure } = useNewEvent.getState()
  if (busy || !proposal) return
  const sent = before ?? { target, event: { ...filled, requestId: proposal.requestId, accountId: target.accountId, calendarId: target.calendarId } }
  const mine = (): boolean => useNewEvent.getState().proposal?.requestId === sent.event.requestId
  useNewEvent.setState({ busy: true, sent })
  try {
    const { url } = await calendar.createEvent(sent.event)
    if (mine()) useNewEvent.setState(CLOSED)
    announce(sent, url)
  } catch (e) {
    const lost = (e as AppError).code === 'calendar_uncertain'
    // a refusal settles this try, not an earlier one that got no answer
    if (mine()) useNewEvent.setState({ busy: false, unsure: unsure || lost, sent: unsure || lost ? sent : null })
    if (!lost || unsure) toastError(e)
  }
}

/** The calendar was read again: closes the screen when the event it was unsure of turned out to be there. */
export function settle(rows: UnconfirmedEvent[]): void {
  const { sent, unsure, busy } = useNewEvent.getState()
  const row = unsure && !busy && rows.find((r) => r.requestId === sent?.event.requestId && r.outcome === 'found')
  if (!row || !sent) return
  useNewEvent.setState(CLOSED)
  announce(sent, row.url)
  calendar.dismissUnconfirmed({ requestId: row.requestId }).catch(toastError)
}
