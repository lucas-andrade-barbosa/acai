import { HardDrive, Lock, LockKeyhole, ShieldCheck } from 'lucide-react'
import { t, useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { toast, toastError } from '../../ui'
import { DataPage } from './data-page'
import { LockPage } from './lock-page'
import { LockScreen } from './lock-screen'
import { PrivacyPage } from './privacy-page'
import { RedactDialog } from './redact'
import { privacy, useLockState } from './shared'
import { strings } from './strings'
import { ToldChip } from './told'

async function lockNow(): Promise<void> {
  try {
    if ((await privacy.lockState()).enabled) return await privacy.lock()
    go('/settings/app-lock')
    toast(t('privacy.lock.setFirst'))
  } catch (e) { toastError(e) }
}

/** Shown once there is a password. */
function LockButton() {
  const { t } = useT()
  if (!useLockState()?.enabled) return null
  return <button type="button" onClick={() => void lockNow()} className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[13px] text-ink-2 hover:bg-fill hover:text-ink"><Lock size={15} aria-hidden />{t('privacy.lock.button')}</button>
}

const Overlay = () => <><RedactDialog /><LockScreen /></>

export default defineUi({
  id: 'privacy',
  settings: [
    { id: 'your-data', label: 'privacy.nav.data', icon: HardDrive, order: 60, group: 'data', component: DataPage, keywords: 'exportar export apagar delete', search: ['privacy.export', 'privacy.erase', 'privacy.stor', 'privacy.where', 'privacy.folder', 'privacy.open'] },
    { id: 'privacy', label: 'privacy.nav.privacy', icon: ShieldCheck, order: 61, group: 'data', component: PrivacyPage, search: ['privacy.consent', 'privacy.leaves', 'privacy.retention', 'privacy.period', 'privacy.telemetry', 'privacy.audio', 'privacy.transcript'] },
    { id: 'app-lock', label: 'privacy.nav.lock', icon: LockKeyhole, order: 62, group: 'data', component: LockPage, keywords: 'senha password bloqueio lock', search: ['privacy.lock', 'privacy.set', 'privacy.remove'] },
  ],
  commands: [{ id: 'privacy.lock', label: 'privacy.lock.command', icon: Lock, keywords: 'senha password privacidade privacy', run: () => void lockNow() }],
  slots: { noteHeader: { order: 30, component: ToldChip }, sidebarFooter: { order: 90, component: LockButton }, overlay: { order: 1000, component: Overlay } },
  strings,
})
