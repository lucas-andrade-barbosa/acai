import { useRef, useState } from 'react'
import { CheckCircle2, TriangleAlert } from 'lucide-react'
import { aiContract, type ProviderInfo } from '@shared/contracts/ai'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { Button, Spinner, toast, toastError } from '../../ui'

const ai = client(aiContract)
const PLAN_USAGE = 'https://chatgpt.com/settings/usage'
/** what is said here in words of its own; the rest has the app's usual ones */
const SAID = new Set(['ai_not_released', 'ai_plan', 'oauth_cancelled', 'oauth_denied', 'oauth_timeout', 'oauth_no_browser', 'oauth_failed'])
/** the account itself is what was refused */
const ACCOUNT = new Set(['ai_not_released', 'ai_plan'])
/** the person left, or said no, on a page that may have told them why the account does not do */
const LEFT = new Set(['oauth_cancelled', 'oauth_timeout', 'oauth_denied'])

interface Props {
  provider: ProviderInfo; name: string; busy: boolean
  signing: boolean; onSigning: (on: boolean) => void
  onConnected: () => Promise<void>
  /** the person gives up on this service */
  onOther: () => void
  openPage: (url: string) => void
}

/** Connecting with an account: the way in, which account it is, changing it, and what went wrong for as long as it takes to read. */
export function SignIn({ provider: p, name, busy, signing, onSigning, onConnected, onOther, openPage }: Props) {
  const { t } = useT()
  const [failed, setFailed] = useState<string | null>(null)
  const [another, setAnother] = useState(false)
  const [again, setAgain] = useState(false)
  const refused = useRef(false)
  useEvent(aiContract, 'refusedOnce', () => { refused.current = true; setAgain(true) })
  const plan = p.id === 'chatgpt'

  const signIn = async (other: boolean) => {
    refused.current = false
    setAnother(other); setAgain(false); setFailed(null); onSigning(true)
    try {
      const { stillAllowed } = await ai.signIn({ provider: p.id as 'chatgpt' | 'openrouter', another: other })
      if (stillAllowed) toast(t('ai.disconnect.stillAllowed'), { stays: true })
      await onConnected()
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'internal'
      // given up on at once there is nothing to add; after a refusal there is still something to choose
      if (code !== 'oauth_cancelled' || refused.current) setFailed(code)
    } finally { onSigning(false) }
  }
  const left = again && LEFT.has(failed ?? ''), choose = left || ACCOUNT.has(failed ?? '')
  const key = `error.${failed}`
  const usual = t(key) === key ? t('error.internal') : t(key)

  return <div className="space-y-3">
    {plan && p.configured && <div className="flex items-center gap-2 text-[13px]">
      <CheckCircle2 size={15} className="shrink-0 text-success" aria-hidden />
      <div className="min-w-0 flex-1 break-words"><p>{t('ai.plan.using')}</p>{p.account && <p className="text-ink-2">{t('ai.signIn.as', { who: p.account })}</p>}</div>
      <Button size="sm" variant="ghost" onClick={() => openPage(PLAN_USAGE)}>{t('ai.plan.manage')}</Button>
    </div>}
    {signing ? <div role="status" className="flex items-start gap-2">
      <Spinner />
      <span className="min-w-0 flex-1 text-[13px]">{t(again ? 'ai.signIn.waiting.again' : another ? 'ai.signIn.waiting.another' : 'ai.signIn.waiting', { name })}</span>
      <Button size="sm" variant="ghost" onClick={() => void ai.cancelSignIn().catch(toastError)}>{t('common.cancel')}</Button>
    </div> : failed ? <div role="alert" className="space-y-2 rounded-xl border border-line p-3 text-[13px]">
      <p className="flex items-start gap-2 font-medium"><TriangleAlert size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden />{SAID.has(failed) ? t(`ai.failed.${failed}`, { name }) : usual}</p>
      {choose && <p className="text-ink-2">{t(left ? 'ai.failed.left.why' : `ai.failed.${failed}.why`)}</p>}
      {p.configured && <p className="text-ink-2">{t('ai.signIn.kept')}</p>}
      <div className="flex flex-wrap gap-2 pt-1">
        {choose && <Button size="sm" variant="primary" disabled={busy} onClick={() => void signIn(true)}>{t('ai.signIn.another')}</Button>}
        <Button size="sm" variant={choose ? 'soft' : 'primary'} disabled={busy} onClick={() => void signIn(another)}>{t('common.retry')}</Button>
        {choose && <Button size="sm" variant="ghost" onClick={onOther}>{t('ai.signIn.other')}</Button>}
      </div>
    </div> : p.configured ? <Button variant="soft" disabled={busy} onClick={() => void signIn(true)}>{t('ai.signIn.another')}</Button>
      : <div className="space-y-2">
        <Button variant="primary" disabled={busy} onClick={() => void signIn(false)}>{t(`ai.signIn.${p.id}`)}</Button>
        {plan && <p className="text-[12px] text-ink-2">{t('ai.signIn.chatgpt.plans')}</p>}
      </div>}
  </div>
}
