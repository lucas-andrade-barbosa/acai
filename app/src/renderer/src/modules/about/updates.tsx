import { useEffect, useState } from 'react'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import { updatesContract, type UpdateState } from '@shared/contracts/updates'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { Button, confirm, Row, Section, Switch, toastError } from '../../ui'

const updates = client(updatesContract)

function useUpdates(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null)
  useEvent(updatesContract, 'changed', setState)
  // an event that arrived first is newer than this answer
  useEffect(() => { updates.state().then((s) => setState((now) => now ?? s), toastError) }, [])
  return state
}

export function Updates() {
  const { t, lang } = useT()
  const [auto, setAuto] = useSetting<boolean>('updates.checkAutomatically')
  const [beta, setBeta] = useSetting<boolean>('updates.beta')
  const state = useUpdates()
  const version = state?.latest ?? ''
  const busy = state?.status === 'checking' || state?.status === 'downloading' || state?.status === 'installing'
  const install = async () => {
    // only a beta has a suffix after its number
    if (await confirm({ title: t(version.includes('-') ? 'about.updates.confirm.beta' : 'about.updates.confirm', { version }), body: t('about.updates.confirm.body'), confirm: t('about.updates.install') })) await updates.install().catch(toastError)
  }
  const openPage = () => void updates.openRelease().catch(toastError)
  const hint = !state ? '' : state.problem ? t(`about.updates.problem.${state.problem}`)
    : state.checkedAt ? t('about.updates.checkedAt', { when: new Date(state.checkedAt).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) }) : ''
  return (
    <Section title={t('about.updates')}>
      <Row label={t('about.updates.auto')} hint={t('about.updates.auto.hint')}><Switch label={t('about.updates.auto')} checked={!!auto} onChange={setAuto} /></Row>
      <Row label={t('about.updates.beta')} hint={t('about.updates.beta.hint')}><Switch label={t('about.updates.beta')} checked={!!beta} onChange={setBeta} disabled={state?.status === 'downloading' || state?.status === 'installing'} /></Row>
      {state && (
        <div role="status"><Row label={t(`about.updates.${state.status}`, { version, progress: state.progress, current: state.current })} {...(hint ? { hint } : {})} /></div>
      )}
      {/* below the text, so a narrow window wraps the buttons and not the words */}
      <div className="flex flex-wrap justify-end gap-2 px-4 py-2.5">
        <Button size="sm" icon={RefreshCw} disabled={busy} onClick={() => void updates.check().catch(toastError)}>{t('about.updates.check')}</Button>
        {state?.status === 'available' && (state.canInstall ? (
          <>
            <Button size="sm" variant="ghost" icon={ExternalLink} onClick={openPage}>{t('about.updates.notes')}</Button>
            <Button size="sm" variant="primary" icon={Download} onClick={() => void install()}>{t('about.updates.install')}</Button>
          </>
        ) : <Button size="sm" variant="primary" icon={ExternalLink} onClick={openPage}>{t('about.updates.page')}</Button>)}
      </div>
    </Section>
  )
}
