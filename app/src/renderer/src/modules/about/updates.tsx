import { useEffect, useState } from 'react'
import { Download, ExternalLink, RefreshCw, RotateCw } from 'lucide-react'
import { updatesContract, type UpdateState } from '@shared/contracts/updates'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { setSetting, useSetting } from '../../core/settings'
import { Button, confirm, Row, Section, Switch, toastError } from '../../ui'

export const updates = client(updatesContract)

export function useUpdates(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null)
  useEvent(updatesContract, 'changed', setState)
  // an event that arrived first is newer than this answer
  useEffect(() => { updates.state().then((s) => setState((now) => now ?? s), toastError) }, [])
  return state
}

/** Starts the download, or opens the release page where the app cannot install; asks first only for a test version. */
export async function getUpdate(state: UpdateState, t: (key: string, values?: Record<string, string | number>) => string): Promise<void> {
  const version = state.latest ?? ''
  // only a beta has a suffix after its number
  if (state.canInstall && version.includes('-') && !await confirm({ title: t('about.updates.confirm.beta', { version }), body: t('about.updates.confirm.body'), confirm: t('about.updates.install') })) return
  // the person wants it: the notice shows how it goes, also if it had been put off
  await setSetting('updates.laterUntil', 0)
  await updates.download()
}

/** The switch, on its own for the introduction. */
export function AutoUpdate() {
  const { t } = useT()
  const [auto, setAuto] = useSetting<boolean>('updates.checkAutomatically')
  return <Row label={t('about.updates.auto')} hint={t('about.updates.auto.hint')}><Switch label={t('about.updates.auto')} checked={!!auto} onChange={setAuto} /></Row>
}

export function Updates() {
  const { t, lang } = useT()
  const [beta, setBeta] = useSetting<boolean>('updates.beta')
  const state = useUpdates()
  const version = state?.latest ?? ''
  const busy = state?.status === 'checking' || state?.status === 'downloading' || state?.status === 'installing'
  const openPage = () => void updates.openRelease().catch(toastError)
  const hint = !state ? '' : state.problem ? t(`about.updates.problem.${state.problem}`)
    : state.checkedAt ? t('about.updates.checkedAt', { when: new Date(state.checkedAt).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) }) : ''
  return (
    <Section title={t('about.updates')}>
      <AutoUpdate />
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
            <Button size="sm" variant="primary" icon={Download} onClick={() => void getUpdate(state, t).catch(toastError)}>{t('about.updates.install')}</Button>
          </>
        ) : <Button size="sm" variant="primary" icon={ExternalLink} onClick={openPage}>{t('about.updates.page')}</Button>)}
        {state?.status === 'ready' && <Button size="sm" variant="primary" icon={RotateCw} onClick={() => void updates.install().catch(toastError)}>{t('about.updates.restart')}</Button>}
      </div>
    </Section>
  )
}
