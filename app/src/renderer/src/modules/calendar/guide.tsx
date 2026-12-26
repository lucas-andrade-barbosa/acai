/**
 * Connecting a calendar by its address, one step at a time, for someone who has never done it. The drawings are our own:
 * simple shapes with the words of the service's page. At the last step the address is taken from the clipboard when the
 * person comes back, and it is never shown.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, ExternalLink, FileUp, MousePointerClick, Settings } from 'lucide-react'
import { addressKind, isPublicAddress } from '@shared/calendar-address'
import { appContract } from '@shared/contracts/app'
import { calendarContract, type CalendarAccount } from '@shared/contracts/calendar'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { Button, cx, Dialog, Input, Spinner, toast, toastError } from '../../ui'
import { WeakKeys } from '../privacy/weak-keys'
import { ServiceButton } from './service-button'
import { dayLabel } from './when'
import { Progress, useSignInStatus, Warning } from './sign-in'
import { NAME, signIn, useSignIn, type Service } from './sign-in-state'

const calendar = client(calendarContract)
const app = client(appContract)

const PAGES: Record<Service, { label: string; url: string }[]> = {
  google: [{ label: 'calendar.guide.google.open', url: 'https://calendar.google.com/calendar/r/settings' }],
  microsoft: [{ label: 'calendar.guide.microsoft.work', url: 'https://outlook.office.com/calendar/' }, { label: 'calendar.guide.microsoft.home', url: 'https://outlook.live.com/calendar/' }],
}

/** A line of the drawn page. `mark` is where to click. */
function Item({ children, mark, dim, indent }: { children?: ReactNode; mark?: boolean; dim?: boolean; indent?: boolean }) {
  if (!children) return <span className="block h-2 w-3/5 rounded-full bg-fill" />
  return (
    <span className={cx('flex w-fit max-w-full items-center gap-2 rounded-md border px-2 py-1 text-[13px]', indent && 'ml-4', mark ? 'border-accent bg-raised font-semibold ring-2 ring-accent/40' : 'border-transparent', dim ? 'text-ink-3' : 'text-ink')}>
      <span className="min-w-0">{children}</span>
      {mark && <MousePointerClick size={15} className="shrink-0 text-accent" />}
    </span>
  )
}

function Drawing({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden className="mt-3 overflow-hidden rounded-xl border border-line bg-bg">
      <div className="flex gap-1 border-b border-line px-3 py-2">{[0, 1, 2].map((n) => <span key={n} className="size-2 rounded-full bg-fill" />)}</div>
      <div className="min-h-36 space-y-1.5 px-4 py-3">{children}</div>
    </div>
  )
}

/** what the person's own page says, in the words of that page */
function Picture({ service, step }: { service: Service; step: number }) {
  const { t } = useT()
  const w = (key: string) => t(`calendar.guide.${service}.draw.${key}`)
  if (step === 1) return <Drawing><Item>{w('title')}</Item><Item /><Item /><Item /></Drawing>
  if (service === 'google') {
    if (step === 2) return <Drawing><Item dim>{w('general')}</Item><Item /><Item /><Item dim>{w('mine')}</Item><Item indent mark>{t('calendar.guide.yourName')}</Item></Drawing>
    if (step === 3) return <Drawing><Item dim>{w('mine')}</Item><Item indent>{t('calendar.guide.yourName')}</Item><Item indent dim>{w('calendarSettings')}</Item><Item indent mark>{w('integrate')}</Item></Drawing>
    return <Drawing><Item dim>{w('public')}</Item><Item /><Item>{w('secret')}</Item><span className="flex items-center gap-2"><span className="flex-1 rounded-md bg-fill px-2 py-1 text-[13px] tracking-widest text-ink-3">••••••••••••</span><Item mark><Copy size={15} /></Item></span></Drawing>
  }
  if (step === 2) return <Drawing><Item mark><span className="flex items-center gap-1.5"><Settings size={14} />{w('settings')}</span></Item><Item indent>{w('calendar')}</Item><Item indent mark>{w('shared')}</Item></Drawing>
  if (step === 3) return <Drawing><Item>{w('publishTitle')}</Item><Item dim>{w('choose')}</Item><Item indent>{w('all')}</Item><Item mark>{w('publish')}</Item></Drawing>
  return <Drawing><Item dim>HTML</Item><Item mark>ICS</Item><Item mark><span className="flex items-center gap-1.5"><Copy size={14} />{w('copy')}</span></Item></Drawing>
}

type Failure = 'public' | 'page' | 'denied' | 'offline' | 'noAnswer' | 'other'
type Kind = 'ics' | 'embed' | 'page'
type Next = { read: boolean; event: { title: string; startsAt: number; allDay: boolean } | null }
function failure(url: string, e: unknown): Failure {
  const code = (e as { code?: string }).code
  const message = (e as Error).message ?? ''
  const open = isPublicAddress(url)
  if (code === 'calendar_not_ics' || code === 'calendar_bad_link') return open ? 'public' : 'page'
  if (code !== 'calendar_unreachable') return 'other'
  if (!navigator.onLine) return 'offline'
  // refused or not there is about the address; 429, 5xx or silence may pass
  if (/answered (401|403|404|410)/.test(message)) return open ? 'public' : 'denied'
  return 'noAnswer'
}

type End =
  /** `wrong`: what was copied last is not the address asked for */
  | { at: 'waiting'; wrong?: 'page' | 'public' }
  | { at: 'found'; url: string }
  | { at: 'testing' }
  | { at: 'done'; name: string; next: Next }
  | { at: 'failed'; why: Failure }

export function CalendarGuide({ service, onClose }: { service: Service; onClose: () => void }) {
  const { t, lang } = useT()
  const [step, setStep] = useState(1)
  const [end, setEnd] = useState<End>({ at: 'waiting' })
  const [typed, setTyped] = useState('')
  /** the company does not give the address */
  const [hidden, setHidden] = useState(false)
  const status = useSignInStatus().data
  const signing = useSignIn((s) => !!s.waiting)
  const file = useRef<HTMLInputElement>(null)
  const last = step === 4
  const waiting = last && !hidden && end.at === 'waiting'
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const signedIn = (): void => { if (alive.current) onClose() }

  /** what was taken last, so that coming back with the same clipboard says nothing again */
  const seen = useRef<string | null>(null)
  const take = useCallback((kind: Kind, url: string) => {
    seen.current = url || kind
    if (kind === 'embed') return setEnd({ at: 'waiting', wrong: 'public' })
    if (kind === 'page') return setEnd({ at: 'waiting', wrong: 'page' })
    if (!isPublicAddress(url)) return setEnd({ at: 'found', url })
    // it only opens when the calendar is public: found out at once
    setEnd({ at: 'testing' })
    calendar.tryLink({ url: url.trim() }).then(() => { if (alive.current) setEnd({ at: 'found', url }) }, (e) => {
      if (!alive.current) return
      const why = failure(url, e)
      setEnd(why === 'public' ? { at: 'waiting', wrong: 'public' } : { at: 'failed', why })
    })
  }, [])
  const look = useCallback((returned: boolean) => {
    calendar.clipboardAddress().then(({ kind, url }) => {
      if (kind && alive.current && !(returned && seen.current === (url || kind))) take(kind, url ?? '')
    }, toastError)
  }, [take])
  // only while this step waits, and only when the person comes back to the window
  useEffect(() => {
    if (!waiting) return
    const back = (): void => look(true)
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [waiting, look])

  const pasted = () => {
    setTyped('')
    const kind = addressKind(typed)
    // one that shows or publishes a calendar is told apart first; any other is tried at once, asked for by this click
    if (kind && (kind !== 'ics' || isPublicAddress(typed))) take(kind, typed.trim())
    else void connect(typed)
  }
  const connect = async (url: string, add: () => Promise<CalendarAccount> = () => calendar.addLink({ url: url.trim() })) => {
    setEnd({ at: 'testing' })
    try {
      const account = await add()
      const next = await calendar.nextEvent({ id: account.id }).catch(() => ({ read: false, event: null }))
      if (alive.current) { setHidden(false); setEnd({ at: 'done', name: account.name, next }) }
    } catch (e) {
      if (!alive.current) return
      const why = failure(url, e)
      setEnd(why === 'public' ? { at: 'waiting', wrong: 'public' } : { at: 'failed', why })
    }
  }

  // an all-day event has no time to tell
  const when = (e: { startsAt: number; allDay: boolean }): string => [dayLabel(e.startsAt, lang, t), ...(e.allDay ? [] : [new Date(e.startsAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })])].join(', ')

  const chosen = async (picked: File) => {
    setHidden(false)
    setStep(4)
    await connect('', async () => calendar.addFile({ name: picked.name, content: await picked.text() }))
  }

  const footer = end.at === 'done' ? <Button variant="primary" onClick={onClose}>{t('calendar.guide.finish')}</Button> : hidden ? (
    <>
      <Button variant="ghost" className="mr-auto" onClick={onClose}>{t('common.close')}</Button>
      <Button onClick={() => setHidden(false)}>{t('calendar.guide.back')}</Button>
    </>
  ) : (
    <>
      <Button variant="ghost" className="mr-auto" onClick={onClose}>{t('common.close')}</Button>
      {step > 1 && end.at !== 'testing' && <Button onClick={() => { setStep(step - 1); setEnd({ at: 'waiting' }) }}>{t('calendar.guide.back')}</Button>}
      {!last && <Button key="next" variant="primary" onClick={() => setStep(step + 1)}>{t('calendar.guide.next')}</Button>}
    </>
  )
  return (
    <Dialog open onClose={onClose} title={t(`calendar.guide.${service}.title`)} width={520} footer={footer}>
      {hidden && end.at !== 'done' ? (
        <div className="space-y-3 text-[13px]">
          <p role="status" className="text-[16px]/6 font-medium">{t(`calendar.guide.${service}.hidden`)}</p>
          <p className="font-medium text-danger">{t('calendar.guide.public')}</p>
          <p>{t('calendar.guide.ways')}</p>
          <ol className="list-decimal space-y-3 pl-5">
            {status?.[service].ready && (
              <li>
                {t('calendar.guide.signIn', { name: NAME[service], of: t(`calendar.of.${service}`) })}
                <div className="my-1.5"><ServiceButton service={service} disabled={signing} onClick={() => void signIn(service).then((account) => { if (account) signedIn() })}>{t('calendar.signIn', { name: NAME[service] })}</ServiceButton></div>
                <Progress account={null} service={service} onSignedIn={signedIn} />
                {service === 'google' && <Warning status={status} />}
              </li>
            )}
            <li>
              {t(`calendar.guide.${service}.ask`)}
              <blockquote className="my-2 max-h-40 overflow-y-auto rounded-lg border border-line bg-bg px-3 py-2 text-ink-2 select-text" tabIndex={0}>{t(`calendar.guide.${service}.message`)}</blockquote>
              <Button size="sm" icon={Copy} onClick={() => void app.copy({ text: t(`calendar.guide.${service}.message`) }).then(() => toast(t('calendar.guide.messageCopied')), toastError)}>{t('calendar.guide.copyMessage')}</Button>
            </li>
            <li>
              {t(`calendar.guide.${service}.personal`)}
              <div className="mt-1.5"><Button size="sm" onClick={() => { seen.current = null; setHidden(false); setStep(1); setEnd({ at: 'waiting' }) }}>{t('calendar.guide.restart')}</Button></div>
            </li>
            <li>
              {t(`calendar.guide.${service}.export`)}
              <input ref={file} type="file" accept=".ics,text/calendar" className="hidden" aria-label={t('calendar.file')} onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void chosen(picked) }} />
              <div className="mt-1.5"><Button size="sm" icon={FileUp} onClick={() => file.current?.click()}>{t('calendar.chooseFile')}</Button></div>
            </li>
          </ol>
        </div>
      ) : (
        <>
      {end.at !== 'done' && (
        <>
          <p className="text-[12px] text-ink-2" aria-live="polite">{t('calendar.guide.step', { n: step, of: 4 })}</p>
          <p className="mt-1 text-[16px]/6 font-medium">{t(`calendar.guide.${service}.${step}`)}</p>
        </>
      )}
      {step === 1 && (
        <>
          <div className="mt-3 flex flex-wrap gap-2">{PAGES[service].map((p) => <Button key={p.url} icon={ExternalLink} onClick={() => void app.openExternal({ url: p.url }).catch(toastError)}>{t(p.label)}</Button>)}</div>
          <p className="mt-2 text-[13px] text-ink-2">{t(`calendar.guide.${service}.account`)}</p>
        </>
      )}
      {(!last || end.at === 'waiting') && <Picture service={service} step={step} />}
      {waiting && (
        <div className="mt-3 space-y-2">
          <p role={end.wrong ? 'alert' : 'status'} className="text-[13px] font-medium">{t(end.wrong === 'public' ? 'calendar.guide.fail.public' : end.wrong === 'page' ? 'calendar.guide.page' : 'calendar.guide.waiting')}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => look(false)}>{t('calendar.guide.copied')}</Button>
            <Button size="sm" variant={end.wrong === 'public' ? 'primary' : 'soft'} onClick={() => setHidden(true)}>{t('calendar.guide.missing')}</Button>
          </div>
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); pasted() }}>
            <Input type="password" autoComplete="off" className="min-w-40 flex-1" aria-label={t('calendar.guide.paste')} placeholder={t('calendar.guide.paste')} value={typed} onChange={(e) => setTyped(e.target.value)} />
            <Button type="submit" disabled={typed.trim().length < 8}>{t('calendar.guide.connect')}</Button>
            {/^\s*http:\/\//i.test(typed) && <p role="note" className="w-full text-[12px] text-ink-2">{t('calendar.link.plain')}</p>}
          </form>
          <p className="text-[12px] text-ink-2">{t(`calendar.guide.${service}.secret`)}{service === 'google' && end.wrong !== 'public' && ` ${t('calendar.guide.google.only')}`}</p>
          <WeakKeys />
        </div>
      )}
      {service === 'microsoft' && step === 3 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setHidden(true)}>{t('calendar.guide.missing')}</Button>}
      {last && end.at === 'found' && (
        <div className="mt-4 flex flex-col items-start gap-3 rounded-xl border border-line bg-bg px-4 py-4">
          <p role="status" className="flex items-center gap-2 text-[14px] font-medium"><Check size={18} className="shrink-0 text-success" aria-hidden />{t('calendar.guide.found')}</p>
          {/^\s*http:\/\//i.test(end.url) && <p role="note" className="text-[12px] text-ink-2">{t('calendar.link.plain')}</p>}
          <Button variant="primary" autoFocus onClick={() => void connect(end.url)}>{t('calendar.guide.connect')}</Button>
        </div>
      )}
      {last && end.at === 'testing' && <p role="status" className="mt-4 flex items-center gap-2 text-[13px]"><Spinner size={14} />{t('calendar.guide.testing')}</p>}
      {last && end.at === 'done' && (
        <div role="status" className="mt-4 rounded-xl border border-line bg-bg px-4 py-4">
          <p className="flex items-start gap-2 text-[14px] font-medium"><Check size={18} className="mt-px shrink-0 text-success" aria-hidden /><span className="min-w-0 break-words">{t('calendar.signedIn', { name: end.name })}</span></p>
          <p className="mt-2 break-words text-[13px] text-ink-2">{!end.next.read ? t('calendar.guide.unread') : end.next.event
            ? t('calendar.guide.nextEvent', { title: end.next.event.title, when: when(end.next.event) })
            : t('calendar.guide.noEvent')}</p>
        </div>
      )}
      {last && end.at === 'failed' && (
        <div className="mt-4 flex flex-col items-start gap-3">
          <p role="alert" className="text-[13px]">{t(`calendar.guide.fail.${end.why}`)}</p>
          <Button onClick={() => setEnd({ at: 'waiting' })}>{t('calendar.guide.again')}</Button>
        </div>
      )}
        </>
      )}
    </Dialog>
  )
}
