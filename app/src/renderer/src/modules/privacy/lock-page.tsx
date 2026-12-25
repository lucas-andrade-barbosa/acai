import { useState, type FormEvent } from 'react'
import { Lock } from 'lucide-react'
import { MIN_PASSWORD } from '@shared/contracts/privacy'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { Button, Field, Input, Section, Select, Spinner, toast, toastError } from '../../ui'
import { Line } from './line'
import { errorText, privacy, useLockState } from './shared'

const MINUTES = [0, 1, 5, 10, 15, 30, 60]

const Secret = ({ label, value, onChange, hint, error, fresh }: { label: string; value: string; onChange: (v: string) => void; hint?: string; error?: string | null; fresh?: boolean }) => (
  <Field label={label} {...(hint ? { hint } : {})} error={error ?? null}><Input type="password" aria-label={label} value={value} maxLength={200} autoComplete={fresh ? 'new-password' : 'current-password'} onChange={(e) => onChange(e.target.value)} /></Field>
)

function PasswordForm({ changing }: { changing: boolean }) {
  const { t } = useT()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if ([...next].length < MIN_PASSWORD) return setError(t('error.password_short'))
    if (next !== repeat) return setError(t('privacy.lock.mismatch'))
    try {
      await privacy.setPassword({ password: next, ...(changing ? { current } : {}) })
      setCurrent(''); setNext(''); setRepeat(''); setError(null)
      toast(t('privacy.lock.saved'))
    } catch (x) { setError(errorText(x)) }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 p-4">
      {changing && <Secret label={t('privacy.lock.current')} value={current} onChange={setCurrent} />}
      <Secret label={t('privacy.lock.new')} value={next} onChange={setNext} hint={t('privacy.lock.min', { n: MIN_PASSWORD })} fresh />
      <Secret label={t('privacy.lock.repeat')} value={repeat} onChange={setRepeat} error={error} fresh />
      <div className="flex justify-end"><Button type="submit" variant="primary" disabled={!next || !repeat || (changing && !current)}>{t(changing ? 'privacy.lock.change' : 'privacy.lock.enable')}</Button></div>
    </form>
  )
}

function RemoveForm() {
  const { t } = useT()
  const [current, setCurrent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try { await privacy.removePassword({ password: current }); toast(t('privacy.lock.removed')) } catch (x) { setError(errorText(x)) }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 p-4">
      <Secret label={t('privacy.lock.current')} value={current} onChange={setCurrent} error={error} />
      <div className="flex justify-end"><Button type="submit" variant="danger" disabled={!current}>{t('privacy.lock.remove')}</Button></div>
    </form>
  )
}

export function LockPage() {
  const { t } = useT()
  const state = useLockState()
  const [idle, setIdle] = useSetting<number>('privacy.lockIdleMinutes')
  if (!state) return <Spinner />
  const minutes = MINUTES.includes(idle) ? MINUTES : [...MINUTES, idle].sort((a, b) => a - b)
  return (
    <>
      <p className="mb-6 rounded-xl bg-tint px-4 py-3 text-[13px]">{t('privacy.lock.honest')}</p>
      {!state.enabled ? (
        <Section title={t('privacy.lock.create')}><PasswordForm changing={false} /></Section>
      ) : (
        <>
          <Section title={t('privacy.lock.when')}>
            <Line label={t('privacy.lock.idle')} hint={t('privacy.lock.idle.hint')}>
              <Select label={t('privacy.lock.idle')} value={String(idle)} onChange={(v) => setIdle(Number(v))} className="w-44" options={minutes.map((n) => ({ value: String(n), label: n ? t('privacy.lock.idle.minutes', { n }) : t('privacy.lock.idle.never') }))} />
            </Line>
            <Line label={t('privacy.lock.now')} hint={t('privacy.lock.now.hint')}><Button icon={Lock} onClick={() => void privacy.lock().catch(toastError)}>{t('privacy.lock.now')}</Button></Line>
          </Section>
          <Section title={t('privacy.lock.change')}><PasswordForm changing /></Section>
          <Section title={t('privacy.lock.remove')} description={t('privacy.lock.remove.hint')}><RemoveForm /></Section>
        </>
      )}
    </>
  )
}
