/** "Sign in with Google" and "Sign in with Microsoft": the buttons, and in plain words what is happening. */
import { AlertTriangle, Bell, CalendarCheck, ExternalLink } from 'lucide-react'
import { accessEnded, calendarContract, COMING_DAYS, type CalendarAccount } from '@shared/contracts/calendar'
import { oauthContract, type SignInStatus } from '@shared/contracts/oauth'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, Spinner, toastError } from '../../ui'
import { ServiceButton } from './service-button'
import { cancelSignIn, isService, NAME, openAgain, SERVICES, signIn, useSignIn, type Attempt, type Service } from './sign-in-state'
import { dayLabel } from './when'

const calendar = client(calendarContract)
const oauth = client(oauthContract)

export const useSignInStatus = () => useQuery('calendar.clients', () => oauth.status())

/** What went wrong, for a person: the codes that a sign-in can end with have words of their own. */
const SAID = new Set(['oauth_denied', 'oauth_timeout', 'oauth_no_browser', 'oauth_unreachable', 'oauth_no_client', 'calendar_read_denied', 'calendar_write_denied'])

function Waiting({ attempt }: { attempt: Attempt }) {
  const { t } = useT()
  return (
    <div className="space-y-2.5">
      <p role="status" className="flex items-center gap-2 text-[13px] font-medium"><Spinner size={14} />{t('calendar.waiting', { name: NAME[attempt.service], of: t(`calendar.of.${attempt.service}`) })}</p>
      <p className="text-[12px] text-ink-2">{t('calendar.waiting.hint')}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={ExternalLink} onClick={() => void openAgain().catch(toastError)}>{t('calendar.waiting.again')}</Button>
        <Button size="sm" variant="ghost" onClick={cancelSignIn}>{t('common.cancel')}</Button>
      </div>
    </div>
  )
}
function Failed({ attempt, onSignedIn }: { attempt: Attempt & { code: string }; onSignedIn?: () => void }) {
  const { t } = useT()
  return (
    <div className="space-y-2.5">
      <p role="alert" className="flex items-start gap-2 text-[13px]"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden />{t(SAID.has(attempt.code) ? `calendar.failed.${attempt.code}` : 'calendar.failed.other', { name: NAME[attempt.service], of: t(`calendar.of.${attempt.service}`) })}</p>
      {attempt.code !== 'oauth_no_client' && <Button size="sm" onClick={() => void signIn(attempt.service, attempt).then((account) => { if (account) onSignedIn?.() })}>{t('calendar.again')}</Button>}
    </div>
  )
}
/** How the sign-in of `account` stands, or of a new one when there is none; nothing when none is under way. With `service`, what went wrong with the other one is not told. */
export function Progress({ account, write, service, onSignedIn }: { account: string | null; write?: boolean; service?: Service; onSignedIn?: () => void }) {
  const { waiting, failed } = useSignIn()
  const here = (a: Attempt | null): boolean => !!a && (a.account?.id ?? null) === account && (write === undefined || a.write === write)
  return here(waiting) ? <Waiting attempt={waiting!} /> : here(failed) && (!service || failed!.service === service) ? <Failed attempt={failed!} onSignedIn={onSignedIn} /> : null
}

/** The one line about Google's warning, only while this build has not been verified. */
export function Warning({ status }: { status: SignInStatus }) {
  const { t } = useT()
  return status.google.warns ? <p className="text-[12px] text-ink-2">{t('calendar.warns')}</p> : null
}

/** The two big buttons. A service that this build cannot sign in to has none; `write` asks also for creating events. */
export function SignInButtons({ status, write = false }: { status: SignInStatus; write?: boolean }) {
  const { t } = useT()
  const waiting = useSignIn((s) => s.waiting)
  const ready = SERVICES.filter((s) => status[s].ready)
  if (!ready.length) return null
  return (
    <div className="space-y-3">
      {waiting && !waiting.account ? null : (
        <div className="flex flex-wrap gap-2.5">
          {ready.map((s) => <ServiceButton key={s} service={s} className="min-w-52 flex-1" disabled={!!waiting} onClick={() => void signIn(s, { write })}>{t('calendar.signIn', { name: NAME[s] })}</ServiceButton>)}
        </div>
      )}
      <Progress account={null} />
      {!waiting && <p className="text-[12px] text-ink-2">{t(write ? 'calendar.signin.write' : 'calendar.signin.hint')}</p>}
      {waiting?.service !== 'microsoft' && <Warning status={status} />}
    </div>
  )
}

/** An account whose access ended: one click signs in to that same account again. */
export function Expired({ account }: { account: CalendarAccount }) {
  const { t } = useT()
  const waiting = useSignIn((s) => s.waiting)
  const progress = useSignIn((s) => s.waiting?.account?.id === account.id || s.failed?.account?.id === account.id)
  if (!accessEnded(account.error) || !isService(account.kind)) return null
  const service: Service = account.kind
  return (
    <div role="group" aria-label={t('calendar.expired.named', { name: account.name })} className="px-4 py-3">
      {progress ? <Progress account={account.id} /> : (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <p className="min-w-40 flex-1 text-[13px] break-words">{t('calendar.expired', { name: account.name })}</p>
          <ServiceButton service={service} disabled={!!waiting} onClick={() => void signIn(service, { account, write: account.canWrite })}>{t('calendar.signIn', { name: NAME[service] })}</ServiceButton>
        </div>
      )}
    </div>
  )
}

/** Shows at once that the calendar works: the next meeting, and that the app will remind of it. */
export function NextMeeting() {
  const { t, lang } = useT()
  const next = useQuery('calendar.next', async () => (await calendar.upcoming({ days: COMING_DAYS, limit: 1 }))[0] ?? null)
  useEvent(calendarContract, 'changed', next.reload)
  const [remind, setRemind] = useSetting<boolean>('notifications.meetingStart')
  const [minutes] = useSetting<number>('notifications.minutesBefore')
  if (next.data === undefined) return null
  const event = next.data
  const at = event && (event.allDay ? t('calendar.allDay') : new Date(event.startsAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }))
  return (
    <div role="group" aria-label={t('calendar.next.label')} className="space-y-1.5 px-4 py-3">
      <p className="flex items-start gap-2 text-[13px]"><CalendarCheck size={15} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 break-words">{event ? t('calendar.next', { title: event.title || t('common.untitled'), when: `${dayLabel(Math.max(event.startsAt, Date.now()), lang, t)}, ${at}` }) : t('calendar.next.none')}</span></p>
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-2"><Bell size={13} className="ml-px shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">{remind === false ? t('calendar.remind.off') : minutes === 0 ? t('calendar.remind.start') : t('calendar.remind', { n: minutes ?? 1 })}</span>
        {remind === false && <Button size="sm" onClick={() => setRemind(true)}>{t('calendar.remind.turnOn')}</Button>}
      </div>
    </div>
  )
}
