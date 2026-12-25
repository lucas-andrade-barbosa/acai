/** Ways to connect a calendar: the service's own sign-in when this build has it, an address, a file. */
import { useRef, useState } from 'react'
import { Check, FileUp, Link2 } from 'lucide-react'
import { accessEnded, calendarContract, type CalendarAccount } from '@shared/contracts/calendar'
import { oauthContract, type SignInStatus } from '@shared/contracts/oauth'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, confirm, Input, Section, Spinner, toast, toastError } from '../../ui'
import { WeakKeys } from '../privacy/weak-keys'
import { CalendarGuide } from './guide'
import { Expired, NextMeeting, SignInButtons, useSignInStatus } from './sign-in'
import { isService, NAME, SERVICES, type Service } from './sign-in-state'

const calendar = client(calendarContract)
const oauth = client(oauthContract)

/** A settings row whose controls move under the text when the window is narrow. */
function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5"><div className="min-w-40 flex-1"><p className="text-[13px] font-medium">{label}</p>{hint && <p className="mt-0.5 text-[12px] text-ink-2">{hint}</p>}</div><div className="flex items-center gap-2">{children}</div></div>
}

/** For someone who registered an app of their own with the service: it is used instead of the one that came with this build. */
function ClientForm({ provider, current, onSaved }: { provider: Service; current: SignInStatus[Service]; onSaved: () => void }) {
  const { t } = useT()
  const [clientId, setClientId] = useState(current.clientId)
  const [secret, setSecret] = useState('')
  const [tenant, setTenant] = useState('tenant' in current && current.tenant !== 'common' ? current.tenant : '')
  const save = async (id: string) => {
    try {
      await oauth.save({ provider, clientId: id, ...(id && secret ? { clientSecret: secret } : {}), ...(provider === 'microsoft' ? { tenant: id ? tenant : '' } : {}) })
      onSaved()
      toast(t(id ? 'calendar.client.saved' : 'calendar.client.removed'))
    } catch (e) { toastError(e) }
  }
  const forget = async () => {
    if (await confirm({ title: t('calendar.client.remove.title'), body: t('calendar.client.remove.body', { name: NAME[provider] }), confirm: t('calendar.client.remove'), danger: true })) await save('')
  }
  return (
    <form aria-label={NAME[provider]} onSubmit={(e) => { e.preventDefault(); void save(clientId) }} className="space-y-2">
      <p className="text-[12px] text-ink-2"><strong className="font-medium text-ink">{NAME[provider]}.</strong> {t(`calendar.client.${provider}`)}</p>
      <Input aria-label={t('calendar.clientId')} placeholder={t('calendar.clientId')} value={clientId} onChange={(e) => setClientId(e.target.value)} />
      {provider === 'google' && <Input type="password" aria-label={t('calendar.clientSecret')} placeholder={t('calendar.clientSecret')} value={secret} onChange={(e) => setSecret(e.target.value)} />}
      {provider === 'microsoft' && <Input aria-label={t('calendar.tenant')} placeholder={t('calendar.tenant')} value={tenant} onChange={(e) => setTenant(e.target.value)} />}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={!clientId.trim()}>{t('calendar.saveClient')}</Button>
        {current.clientId && <Button size="sm" variant="ghost" type="button" onClick={() => void forget()}>{t('calendar.client.remove')}</Button>}
      </div>
    </form>
  )
}

/** By the calendar's private address or a file: needs no sign-in, and only reads. `onGuide` takes over the step-by-step guide. */
export function ByAddress({ status, only, onGuide }: { status: SignInStatus; /** just this service's guide; null for none */ only?: Service | null; onGuide?: (service: Service) => void }) {
  const { t } = useT()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<'link' | 'file' | null>(null)
  const [guide, setGuide] = useState<Service | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<CalendarAccount>) => {
    setBusy(kind)
    try { toast(t('calendar.signedIn', { name: (await work()).name })) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  return (
    <Section title={t('calendar.byLink')} description={t('calendar.byLink.hint')}>
      {SERVICES.filter((s) => only === undefined || s === only).map((s) => (
        <Line key={s} label={t(`calendar.conn.${s}`)} hint={t('calendar.guide.hint')}>
          <Button variant={status[s].ready ? 'soft' : 'primary'} aria-label={t('calendar.guide.start', { name: t(`calendar.conn.${s}`) })} onClick={() => (onGuide ?? setGuide)(s)}>{t('calendar.conn.connect')}</Button>
        </Line>
      ))}
      {guide && <CalendarGuide service={guide} onClose={() => setGuide(null)} />}
      <form className="flex flex-wrap items-center gap-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); void run('link', async () => { const added = await calendar.addLink({ url }); setUrl(''); return added }) }}>
        <Link2 size={15} className="shrink-0 text-ink-3" aria-hidden />
        <Input className="min-w-40 flex-1" aria-label={t('calendar.link')} placeholder={t('calendar.link.placeholder')} value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button type="submit" disabled={url.trim().length < 8 || busy !== null}>{busy === 'link' ? <Spinner size={13} /> : null}{t('calendar.addLink')}</Button>
        {/^\s*http:\/\//i.test(url) && <p role="status" className="w-full text-[12px] text-ink-2">{t('calendar.link.plain')}</p>}
      </form>
      <Line label={t('calendar.file')} hint={t('calendar.file.hint')}>
        <input ref={file} type="file" accept=".ics,text/calendar" className="hidden" aria-label={t('calendar.file')} onChange={(e) => {
          const chosen = e.target.files?.[0]
          e.target.value = ''
          if (chosen) void run('file', async () => calendar.addFile({ name: chosen.name, content: await chosen.text() }))
        }} />
        <Button icon={FileUp} disabled={busy !== null} onClick={() => file.current?.click()}>{t('calendar.chooseFile')}</Button>
      </Line>
      <WeakKeys className="px-4 py-3" />
    </Section>
  )
}

/** The sign-in buttons this build has. */
export function SignInSection({ status, first }: { status: SignInStatus; first: boolean }) {
  const { t } = useT()
  // without a button there is nothing to say: the guide below is the way
  if (!status.google.ready && !status.microsoft.ready) return null
  return (
    <Section title={t(first ? 'calendar.add.first' : 'calendar.add')} description={t('calendar.add.hint')}>
      <div className="px-4 py-4"><SignInButtons status={status} quiet={!first} /></div>
    </Section>
  )
}

/** For who registered an app of their own. The rest of the page never speaks of it. */
export function Advanced({ status, onSaved }: { status: SignInStatus; onSaved: () => void }) {
  const { t } = useT()
  return (
    <details className="mb-7 rounded-xl border border-line px-4 py-3">
      <summary className="cursor-pointer text-[13px] text-ink-2">{t('calendar.advanced')}</summary>
      <div className="mt-3 space-y-5">
        <p className="text-[12px] text-ink-2">{t('calendar.advanced.hint')}</p>
        <WeakKeys />
        {SERVICES.map((s) => <ClientForm key={`${s}:${status[s].clientId}`} provider={s} current={status[s]} onSaved={onSaved} />)}
      </div>
    </details>
  )
}

/** The calendar in the first steps: the buttons, what they led to, and the other way folded below. Everything else waits in the settings. */
export function CalendarStart() {
  const { t } = useT()
  const status = useSignInStatus()
  const accounts = useQuery('calendar.start.accounts', () => calendar.accounts())
  useEvent(calendarContract, 'changed', accounts.reload)
  if (!status.data || !accounts.data) return <Spinner />
  const none = !status.data.google.ready && !status.data.microsoft.ready
  return (
    <>
      {accounts.data.length > 0 && (
        <Section title={t('calendar.accounts')}>
          {accounts.data.map((a) => accessEnded(a.error) && isService(a.kind) ? <Expired key={a.id} account={a} /> : <p key={a.id} className="flex items-center gap-2 px-4 py-3 text-[13px]"><Check size={15} className="shrink-0 text-accent" aria-hidden /><span className="min-w-0 break-words">{a.name}</span></p>)}
          <NextMeeting />
        </Section>
      )}
      <SignInSection status={status.data} first={!accounts.data.length} />
      {none ? <ByAddress status={status.data} /> : (
        <details>
          <summary className="mb-4 cursor-pointer text-[13px] text-ink-2">{t('calendar.otherWay')}</summary>
          <ByAddress status={status.data} />
        </details>
      )}
    </>
  )
}
