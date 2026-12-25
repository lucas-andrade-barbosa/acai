import { useEffect } from 'react'
import { create } from 'zustand'
import { privacyContract, type LockState } from '@shared/contracts/privacy'
import { client, subscribe } from '../../core/api'
import { t, type Lang } from '../../core/i18n'

export const privacy = client(privacyContract)

const useStore = create<{ state: LockState | null }>(() => ({ state: null }))
let watching = false
/** null until main has answered */
export function useLockState(): LockState | null {
  useEffect(() => {
    if (watching) return
    watching = true
    subscribe(privacyContract, 'lockChanged', (state) => useStore.setState({ state }))
    privacy.lockState().then((state) => useStore.setState((s) => (s.state ? s : { state })), () => { watching = false })
  }, [])
  return useStore((s) => s.state)
}

export function errorText(e: unknown): string {
  const key = `error.${(e as { code?: string }).code}`
  const text = t(key)
  return text === key ? t('error.internal') : text
}

export function formatBytes(bytes: number, lang: Lang): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte']
  const power = bytes < 1 ? 0 : Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return new Intl.NumberFormat(lang, { style: 'unit', unit: units[power], unitDisplay: power ? 'short' : 'long', maximumFractionDigits: 1 }).format(bytes / 1024 ** power)
}
