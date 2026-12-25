/** A new calendar event: everything that will be created is on screen, and only the button here creates it. */
import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { calendarContract, type UnconfirmedEvent } from '@shared/contracts/calendar'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, Dialog, Field, Input, Select, Spinner, toastError } from '../../ui'
import { ServiceButton } from './service-button'
import { Progress, SignInButtons, useSignInStatus, Warning } from './sign-in'
import { isService, NAME, signIn, useSignIn } from './sign-in-state'
import { closeNewEvent, defaultTarget, guestsIn, openPage, send, settle, targetsOf, useNewEvent, type Proposal, type Target } from './new-event-state'
import { FreeChoices } from './free-times'
import { useNotice, useNoticeWordings } from '../privacy/notice'
import { MOST, NoticeButton, withNotice } from './notice'
import { dayLabel, fieldValue, skippedTo, whenText } from './when'

const calendar = client(calendarContract)

/** Calendars an event can be created in. Undefined until they are known. */
export function useWritable(): Target[] | undefined {
  const query = useQuery('calendar.writable', () => calendar.accounts())
  useEvent(calendarContract, 'changed', query.reload)
  return query.data && targetsOf(query.data)
}
function useUnconfirmed(): UnconfirmedEvent[] {
  const query = useQuery('calendar.unconfirmed', () => calendar.unconfirmed())
  useEvent(calendarContract, 'changed', query.reload)
  return query.data ?? []
}

/** Creating events is asked for here, the first time it is wanted, and not when the calendar is connected to be read. */
function Permission() {
  const { t } = useT()
  const accounts = useQuery('calendar.new.accounts', () => calendar.accounts())
  useEvent(calendarContract, 'changed', accounts.reload)
  const status = useSignInStatus()
  const waiting = useSignIn((s) => s.waiting)
  if (!accounts.data || !status.data) return <Spinner />
  const mine = accounts.data.flatMap((a) => (isService(a.kind) && status.data![a.kind].ready ? [{ ...a, kind: a.kind }] : []))
  if (!mine.length && !status.data.google.ready && !status.data.microsoft.ready) return <p role="alert" className="text-[13px] text-ink-2">{t('calendar.new.cannot')}</p>
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-ink-2">{t(mine.length ? 'calendar.new.noCalendar' : 'calendar.new.connect')}</p>
      {!mine.length ? <SignInButtons status={status.data} write /> : (
        <>
          {!waiting && <div className="flex flex-col items-start gap-3">{mine.map((a) => (
            <div key={a.id} role="group" aria-label={a.name} className="max-w-full space-y-1.5">
              <p className="truncate text-[13px] font-medium">{a.name}</p>
              <ServiceButton service={a.kind} onClick={() => void signIn(a.kind, { account: a, write: true })}>{t('calendar.continue', { name: NAME[a.kind] })}</ServiceButton>
            </div>
          ))}</div>}
          {mine.map((a) => <Progress key={a.id} account={a.id} write />)}
          {!waiting && <p className="text-[12px] text-ink-2">{t('calendar.signin.write')}</p>}
          {mine.some((a) => a.kind === 'google') && <Warning status={status.data} />}
        </>
      )}
    </div>
  )
}

function Form({ proposal }: { proposal: Proposal & { requestId: string } }) {
  const { t, lang } = useT()
  const { busy, sent, unsure } = useNewEvent()
  const calendars = useWritable()
  const unconfirmed = useUnconfirmed()
  const nextHour = Math.ceil(Date.now() / 3_600_000) * 3_600_000
  const [picked, setPicked] = useState<string | null>(null)
  const [title, setTitle] = useState(proposal.title ?? '')
  const [start, setStart] = useState(() => fieldValue(proposal.startsAt ?? nextHour))
  const [end, setEnd] = useState(() => fieldValue(proposal.endsAt ?? (proposal.startsAt ?? nextHour) + 30 * 60_000))
  const [guests, setGuests] = useState((proposal.guests ?? []).join(', '))
  const [location, setLocation] = useState(proposal.location ?? '')
  const notice = useNotice({ event: true }).text
  const wordings = useNoticeWordings()
  const [always] = useSetting<boolean>('calendar.notice')
  const [written, setDescription] = useState<string | null>(null)
  // there from the start for whoever asked for that in the settings; seen, changed and removed here like the rest.
  // Until the person touches it, it says what the notice says now: whether the sound is kept is only known a moment later
  const description = written ?? sent?.event.description ?? (always ? withNotice(proposal.description ?? '', notice, wordings) : null) ?? proposal.description ?? ''
  const [looking, setLooking] = useState(false)

  // chosen once: a calendar added or renamed while the screen is open must not become the one the event goes to
  if (picked === null && calendars?.length) setPicked(defaultTarget(calendars)?.value ?? '')
  useEffect(() => { settle(unconfirmed) }, [unconfirmed])

  const target = sent?.target ?? calendars?.find((c) => c.value === picked)
  const { invited, wrong } = guestsIn(guests)
  const from = new Date(start).getTime(), to = new Date(end).getTime()
  const times = from < to && to - from <= 14 * 86_400_000
  const ready = !!sent || (!!target && !!title.trim() && times && !wrong.length && invited.length <= 50)
  const lost = unsure ? unconfirmed.find((u) => u.requestId === proposal.requestId) : undefined
  const zone = (style: 'long' | 'shortOffset'): string => new Intl.DateTimeFormat(lang, { timeZoneName: style })
    .formatToParts(new Date(Number.isFinite(from) ? from : Date.now())).find((p) => p.type === 'timeZoneName')?.value ?? ''
  const skipped = (value: string): string | null => {
    const at = skippedTo(value)
    return at === null ? null : t('calendar.new.skipped', { time: new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) })
  }
  const options = sent ? [sent.target] : calendars ?? []
  const asking = !!calendars && !options.length

  return (
    <Dialog open onClose={closeNewEvent} title={t('calendar.new')} width={520} footer={
      <>
        <Button variant="ghost" disabled={busy} onClick={closeNewEvent}>{t(unsure ? 'common.close' : 'common.cancel')}</Button>
        {!asking && <Button variant="primary" disabled={!ready || busy} onClick={() => { if (target) void send(target, { title: title.trim(), startsAt: from, endsAt: to, guests: invited, location: location.trim(), description }) }}>
          {t(busy ? 'calendar.new.sending' : unsure ? 'calendar.new.again' : invited.length ? 'calendar.new.createInvite' : 'calendar.new.create')}
        </Button>}
      </>
    }>
      {unsure && (
        <div className="mb-3 space-y-2">
          <p role="alert" className="text-[12px] text-danger">{t(lost?.outcome === 'missing' ? 'calendar.new.missing' : 'calendar.new.unsure')}</p>
          {lost?.url && <Button size="sm" onClick={() => openPage(lost.url!)}>{t('calendar.new.open')}</Button>}
        </div>
      )}
      {/* what was prepared or typed stays in sight, and is still there once allowed */}
      {asking && <div className="mb-4 rounded-xl border border-line px-4 py-3"><Permission /></div>}
      <fieldset disabled={busy || unsure} className="min-w-0 space-y-3">
        {options.length > 0 && (
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-ink-2">{t('calendar.new.calendar')}</span>
            <Select label={t('calendar.new.calendar')} className="w-full" value={target?.value ?? ''} onChange={setPicked}
              options={[...(target ? [] : [{ value: '', label: t('calendar.new.choose') }]), ...options.map((c) => ({ value: c.value, label: c.label }))]} />
          </div>
        )}
        <Field label={t('calendar.new.title')}><Input value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-48 flex-1"><Field label={t('calendar.new.start')} error={skipped(start)}><Input type="datetime-local" value={start} onChange={(e) => {
            // the length stays when the start moves
            const at = new Date(e.target.value).getTime()
            if (Number.isFinite(at) && to > from) setEnd(fieldValue(at + (to - from)))
            setStart(e.target.value)
          }} /></Field></div>
          <div className="min-w-48 flex-1"><Field label={t('calendar.new.end')} error={times ? skipped(end) : t('calendar.new.badTimes')}><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></Field></div>
        </div>
        <Button size="sm" variant="ghost" icon={Clock} aria-expanded={looking} onClick={() => setLooking(!looking)}>{t('calendar.free')}</Button>
        {looking && <FreeChoices length={times ? to - from : 30 * 60_000} onPick={(at, until) => { setStart(fieldValue(at)); setEnd(fieldValue(until)); setLooking(false) }} />}
        <Field label={t('calendar.new.guests')} hint={t('calendar.new.guests.hint')} error={wrong.length ? t('calendar.new.badGuests', { list: wrong.join(', ') }) : null}>
          <Input value={guests} onChange={(e) => setGuests(e.target.value)} />
        </Field>
        <Field label={t('calendar.new.location')}><Input value={location} maxLength={500} onChange={(e) => setLocation(e.target.value)} /></Field>
        <label className="block space-y-1.5">
          <span className="block text-[12px] font-medium text-ink-2">{t('calendar.new.description')}</span>
          <textarea value={description} maxLength={MOST} rows={3} onChange={(e) => setDescription(e.target.value)} className="selectable w-full rounded-lg border border-line bg-fill px-3 py-2 text-[13px]" />
        </label>
        <NoticeButton description={description} onChange={setDescription} />
        {target && <p role="status" className="text-[12px] break-words text-ink-2">{t(invited.length ? 'calendar.new.invites' : 'calendar.new.noInvites', { list: invited.join(', '), name: target.label })}</p>}
        {times && <p className="text-[12px] text-ink-2 first-letter:uppercase">{whenText(from, to, lang)}</p>}
        <p className="text-[12px] text-ink-2">{t('calendar.new.zone', { zone: `${zone('long')} (${zone('shortOffset')})` })}</p>
      </fieldset>
    </Dialog>
  )
}

export function NewEventHost() {
  const proposal = useNewEvent((s) => s.proposal)
  return proposal ? <Form key={proposal.requestId} proposal={proposal} /> : null
}

/** On the home screen: events that got no answer from the service, and what became of them. */
export function Unconfirmed() {
  const { t, lang } = useT()
  const rows = useUnconfirmed()
  if (!rows.length) return null
  return (
    <ul aria-label={t('calendar.unconfirmed')} className="mb-6 space-y-2">
      {rows.map((u) => (
        <li key={u.requestId} className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-raised px-4 py-3">
          <p role="status" className="min-w-48 flex-1 text-[13px] break-words text-ink-2">{t(`calendar.unconfirmed.${u.outcome ?? 'unknown'}`, { title: u.title, day: dayLabel(u.startsAt, lang, t), name: u.calendarName ? `${u.calendarName} · ${u.accountName}` : u.accountName })}</p>
          {u.url && <Button size="sm" onClick={() => openPage(u.url!)}>{t('calendar.new.open')}</Button>}
          <Button size="sm" variant="ghost" aria-label={t('calendar.unconfirmed.dismissNamed', { title: u.title })} onClick={() => calendar.dismissUnconfirmed({ requestId: u.requestId }).catch(toastError)}>{t('calendar.unconfirmed.dismiss')}</Button>
        </li>
      ))}
    </ul>
  )
}
