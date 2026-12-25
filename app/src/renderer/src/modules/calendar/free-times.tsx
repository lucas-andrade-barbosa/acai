/** Times with nothing in the person's calendars: pick some and copy them as text. Nothing is sent or created here. */
import { useEffect, useMemo, useState } from 'react'
import { Copy } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { calendarContract, type FreeTimes } from '@shared/contracts/calendar'
import { NOTICE, slotsText, suggested } from '@shared/free-times'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, Dialog, Field, Input, Select, Spinner, toast, toastError } from '../../ui'
import { closeFreeTimes, useFreeTimes } from './free-times-state'

const calendar = client(calendarContract)
const app = client(appContract)

const LENGTHS = [15, 30, 45, 60, 90, 120]
const GAPS = [0, 15, 30, 45, 60, 90, 120]
/** 4 January 2026 was a Sunday */
const weekday = (day: number, lang: string): string => new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' }).format(Date.UTC(2026, 0, 4 + day))
const zones = (): string[] => Intl.supportedValuesOf('timeZone')

function useTimes(length?: number) {
  const query = useQuery(`calendar.free:${length ?? ''}`, () => calendar.freeTimes(length ? { length } : {}))
  useEvent(calendarContract, 'changed', query.reload)
  const { reload } = query
  // what has passed leaves the list
  useEffect(() => { const timer = setInterval(reload, 60_000); return () => clearInterval(timer) }, [reload])
  return query
}

function Hours() {
  const { t, lang } = useT()
  const [days, setDays] = useSetting<number[]>('calendar.freeDays')
  const [from, setFrom] = useSetting<string>('calendar.freeFrom')
  const [to, setTo] = useSetting<string>('calendar.freeTo')
  const [zone, setZone] = useSetting<string>('calendar.freeZone')
  const [gap, setGap] = useSetting<number>('calendar.freeGap')
  const [length, setLength] = useSetting<number>('calendar.freeLength')
  const minutes = (list: number[], value: number) => (list.includes(value) ? list : [...list, value].sort((a, b) => a - b)).map((n) => ({ value: String(n), label: t('calendar.free.minutes', { n }) }))
  return (
    <details className="rounded-xl border border-line px-4 py-2">
      <summary className="cursor-pointer text-[13px] font-medium">{t('calendar.free.hours')}</summary>
      <div className="space-y-3 py-3">
        <div role="group" aria-label={t('calendar.free.days')} className="flex flex-wrap gap-1">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <Button key={d} size="sm" variant={days.includes(d) ? 'soft' : 'ghost'} aria-pressed={days.includes(d)} onClick={() => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}>{weekday(d, lang)}</Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-3">
          <Field label={t('calendar.free.from')}><Input type="time" value={from} onChange={(e) => { if (e.target.value) setFrom(e.target.value) }} /></Field>
          <Field label={t('calendar.free.to')} error={to <= from ? t('calendar.free.badHours') : null}><Input type="time" value={to} onChange={(e) => { if (e.target.value) setTo(e.target.value) }} /></Field>
        </div>
        <div className="flex flex-wrap gap-3">
          <Labelled label={t('calendar.free.length')}><Select label={t('calendar.free.length')} value={String(length)} options={minutes(LENGTHS, length)} onChange={(v) => setLength(Number(v))} /></Labelled>
          <Labelled label={t('calendar.free.gap')}><Select label={t('calendar.free.gap')} value={String(gap)} options={minutes(GAPS, gap)} onChange={(v) => setGap(Number(v))} /></Labelled>
          <Labelled label={t('calendar.free.zone')}><Select label={t('calendar.free.zone')} value={zone} options={[{ value: '', label: t('calendar.free.zone.this') }, ...zones().map((z) => ({ value: z, label: z }))]} onChange={setZone} /></Labelled>
        </div>
      </div>
    </details>
  )
}
const Labelled = ({ label, children }: { label: string; children: React.ReactNode }) => <div className="space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{label}</span>{children}</div>

/** What could not be read, or why there is nothing to show. */
function Notes({ data }: { data: FreeTimes }) {
  const { t } = useT()
  if (data.status === 'no_calendar') {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="min-w-40 flex-1 text-[13px] text-ink-2">{t('calendar.free.noCalendar')}</p>
        <Button size="sm" onClick={() => { closeFreeTimes(); go('/settings/calendar') }}>{t('calendar.connectOne')}</Button>
      </div>
    )
  }
  return (
    <>
      {!!data.stale.length && <p role="alert" className="text-[12px] text-danger">{t('calendar.free.stale', { names: data.stale.join(', ') })}</p>}
      {!data.slots.length && <p role="status" className="text-[13px] text-ink-2">{t('calendar.free.none')}</p>}
    </>
  )
}

function Panel({ asked }: { asked: string | null }) {
  const { t, lang } = useT()
  const times = useTimes()
  const [picked, setPicked] = useState<number[] | null>(null)
  const [language, setLanguage] = useState<'pt-BR' | 'en'>(asked?.startsWith('en') ? 'en' : asked?.startsWith('pt') ? 'pt-BR' : lang)
  const [guestZone, setGuestZone] = useState('')
  const data = times.data
  // measured from when the screen opened, so that the ticks do not move while it is read
  const [opened] = useState(() => Date.now())
  const chosen = useMemo(() => picked ?? (data ? suggested(data.slots, data.zone, opened + NOTICE) : []), [picked, data, opened])
  const slots = data?.slots.filter((s) => chosen.includes(s.startsAt)) ?? []
  const text = data ? slotsText(slots, { lang: language, zone: data.zone, ...(guestZone ? { guestZone } : {}) }) : ''
  const days = new Map<string, FreeTimes['slots']>()
  for (const s of data?.slots ?? []) {
    const label = new Intl.DateTimeFormat(lang, { timeZone: data!.zone, weekday: 'long', day: 'numeric', month: 'long' }).format(s.startsAt)
    days.set(label, [...(days.get(label) ?? []), s])
  }
  const clock = (at: number) => new Intl.DateTimeFormat(lang, { timeZone: data!.zone, hour: '2-digit', minute: '2-digit' }).format(at)
  const copy = () => app.copy({ text }).then(() => toast(t('common.copied'))).catch(toastError)

  return (
    <Dialog open onClose={closeFreeTimes} title={t('calendar.free')} description={t('calendar.free.hint')} width={560} footer={
      <>
        <Button variant="ghost" onClick={closeFreeTimes}>{t('common.close')}</Button>
        <Button variant="primary" icon={Copy} disabled={!text} onClick={() => void copy()}>{t('common.copy')}</Button>
      </>
    }>
      <div className="max-h-[60vh] space-y-3 overflow-y-auto">
        <Hours />
        {times.error ? <p role="alert" className="text-[12px] text-danger">{times.error.message}</p> : !data ? <Spinner /> : (
          <>
            <Notes data={data} />
            {[...days].map(([day, list]) => (
              <fieldset key={day}>
                <legend className="mb-1 text-[12px] font-medium text-ink-2 first-letter:uppercase">{day}</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {list.map((s) => (
                    <label key={s.startsAt} className="flex items-center gap-1.5 text-[13px]">
                      <input type="checkbox" checked={chosen.includes(s.startsAt)} onChange={(e) => setPicked(e.target.checked ? [...chosen, s.startsAt] : chosen.filter((x) => x !== s.startsAt))} />
                      {clock(s.startsAt)}-{clock(s.endsAt)}
                      {s.tentative && <span className="text-[11px] text-ink-3">{t('calendar.free.tentative')}</span>}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            {data.status === 'ok' && (
              <div className="flex flex-wrap gap-3">
                <Labelled label={t('calendar.free.language')}><Select label={t('calendar.free.language')} value={language} options={[{ value: 'pt-BR', label: 'Português' }, { value: 'en', label: 'English' }]} onChange={setLanguage} /></Labelled>
                <Labelled label={t('calendar.free.guestZone')}><Select label={t('calendar.free.guestZone')} value={guestZone} options={[{ value: '', label: t('calendar.free.guestZone.none') }, ...zones().map((z) => ({ value: z, label: z }))]} onChange={setGuestZone} /></Labelled>
              </div>
            )}
            {text && <section aria-label={t('calendar.free.preview')}><pre className="selectable rounded-lg border border-line bg-fill px-3 py-2 font-sans text-[12px]/5 break-words whitespace-pre-wrap">{text}</pre></section>}
          </>
        )}
      </div>
    </Dialog>
  )
}

export function FreeTimesHost() {
  const { open, lang } = useFreeTimes()
  return open ? <Panel asked={lang} /> : null
}

/** Inside the New event screen: a free time picked here becomes the event's. */
export function FreeChoices({ length, onPick }: { length: number; onPick: (startsAt: number, endsAt: number) => void }) {
  const { t, lang } = useT()
  const times = useTimes(Math.min(480, Math.max(5, Math.round(length / 60_000))))
  if (!times.data) return times.error ? <p role="alert" className="text-[12px] text-danger">{times.error.message}</p> : <Spinner size={13} />
  return (
    <div className="space-y-2">
      <Notes data={times.data} />
      <div role="group" aria-label={t('calendar.free')} className="flex flex-wrap gap-1">
        {times.data.slots.slice(0, 16).map((s) => (
          <Button key={s.startsAt} size="sm" variant="soft" onClick={() => onPick(s.startsAt, s.endsAt)}>
            {new Date(s.startsAt).toLocaleString(lang, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{s.tentative ? ` ${t('calendar.free.tentative')}` : ''}
          </Button>
        ))}
      </div>
    </div>
  )
}
