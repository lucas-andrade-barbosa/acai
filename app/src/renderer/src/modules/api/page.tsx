import { useEffect, useState } from 'react'
import { apiContract } from '@shared/contracts/api'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { portIn } from '../../core/fits'
import { useSavedOnLeave } from '../notes/saved-on-leave'
import { Button, confirm, Input, Row, Section, Switch, toast, toastError } from '../../ui'

const api = client(apiContract)

/** Rows whose controls drop under the text when the window is narrow. */
export function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="wrap-anywhere [&>div]:flex-wrap [&>div]:gap-y-2 [&>div>div:last-child]:max-w-full [&>div>div:last-child]:shrink [&>div>div:last-child]:flex-wrap"><Row label={label} {...(hint ? { hint } : {})}>{children}</Row></div>
}

/** One switch for both doors, shown on each. */
export function ReadProfile({ disabled }: { disabled: boolean }) {
  const { t } = useT()
  const [on, setOn] = useSetting<boolean>('api.readProfile')
  return <Line label={t('api.profile')} hint={t('api.profile.hint')}><Switch label={t('api.profile')} checked={on} onChange={setOn} disabled={disabled} /></Line>
}

export function ApiPage() {
  const { t } = useT()
  const [enabled, setEnabled] = useSetting<boolean>('api.enabled')
  const [writes, setWrites] = useSetting<boolean>('api.allowWrites')
  const [port, setPort] = useSetting<number>('api.port')
  const status = useQuery('api:status', () => api.status())
  useEvent(apiContract, 'status', status.reload)
  // the switch is saved before main has finished starting the server
  useEffect(() => { status.reload() }, [enabled, port, status.reload])
  const now = status.data

  return <>
    <Section title={t('api.connection')} description={t('api.about')}>
      <Line label={t('api.enabled')} hint={t('api.enabled.hint')}><Switch label={t('api.enabled')} checked={enabled} onChange={setEnabled} /></Line>
      <Line label={t('api.writes')} hint={t('api.writes.hint')}><Switch label={t('api.writes')} checked={writes} onChange={setWrites} disabled={!enabled} /></Line>
      <ReadProfile disabled={!enabled} />
      <Port port={port} onSave={setPort} />
      <p role="status" className={now?.error && enabled ? 'px-4 py-2.5 text-[12px] text-danger' : 'selectable px-4 py-2.5 text-[12px] text-ink-2'}>
        {!enabled ? t('api.off') : now?.running ? t('api.running', { url: now.url }) : now?.error ? t(`api.error.${now.error}`) : t('api.starting')}
      </p>
    </Section>
    {enabled && <>
      <Token />
      <Section title={t('api.example')} description={t('api.example.about')}>
        <div className="px-4 py-3">
          <pre className="selectable rounded-lg bg-sunken p-3 text-[12px] wrap-anywhere whitespace-pre-wrap"><code>{now?.example}</code></pre>
          <Button size="sm" className="mt-2" onClick={() => void api.copy({ what: 'example' }).then(() => toast(t('api.example.copied')), toastError)}>{t('api.example.copy')}</Button>
        </div>
      </Section>
      <p className="selectable text-[12px] text-ink-2">{t('api.docs')}</p>
    </>}
  </>
}

function Port({ port, onSave }: { port: number; onSave: (port: number) => Promise<void> }) {
  const { t } = useT()
  const [text, setText] = useState(String(port))
  const [wrong, setWrong] = useState(false)
  const field = useSavedOnLeave<number>('setting:api.port', onSave)
  const save = () => {
    const value = portIn(text)
    setWrong(value === undefined)
    field.keep(value === port ? undefined : value)
  }
  return (
    <Line label={t('api.port')} hint={wrong ? t('api.port.invalid') : t('api.port.hint')}>
      <Input aria-label={t('api.port')} aria-invalid={wrong} inputMode="numeric" className="!w-24" value={text}
        onChange={(e) => { setText(e.target.value); const value = portIn(e.target.value); field.hold(value === port ? undefined : value) }} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
    </Line>
  )
}

function Token() {
  const { t } = useT()
  const [token, setToken] = useState<string | null>(null)
  const show = async () => {
    try { setToken(token === null ? await api.token() : null) } catch (e) { toastError(e) }
  }
  const renew = async () => {
    if (!(await confirm({ title: t('api.token.new.ask'), body: t('api.token.new.body'), confirm: t('api.token.new'), danger: true }))) return
    try {
      const made = await api.regenerate()
      setToken((shown) => (shown === null ? null : made))
      toast(t('api.token.new.done'))
    } catch (e) { toastError(e) }
  }
  return (
    <Section title={t('api.token')} description={t('api.token.about')}>
      <Line label={t('api.token.value')}>
        <Button onClick={() => void show()}>{token === null ? t('api.token.show') : t('api.token.hide')}</Button>
        <Button onClick={() => void api.copy({ what: 'token' }).then(() => toast(t('api.token.copied')), toastError)}>{t('api.token.copy')}</Button>
        <Button variant="danger" onClick={() => void renew()}>{t('api.token.new')}</Button>
      </Line>
      {token !== null && <p data-testid="api-token" className="selectable px-4 py-3 font-mono text-[12px] break-all">{token}</p>}
    </Section>
  )
}
