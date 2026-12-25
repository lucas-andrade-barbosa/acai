import { TriangleAlert } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { cx } from '../../ui'

const app = client(appContract)

/** Only Linux can be without a key store; elsewhere nothing is asked. */
export function useWeakKeys(): boolean {
  return useQuery(window.acai?.platform === 'linux' ? 'app.weakKeys' : null, () => app.weakKeys()).data === true
}

/** Shown where a key is typed or said to be kept. */
export function WeakKeys({ className }: { className?: string }) {
  const { t } = useT()
  if (!useWeakKeys()) return null
  return (
    <p role="note" className={cx('flex items-start gap-2 text-[12px] text-ink-2', className)}>
      <TriangleAlert size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden />
      <span><strong className="font-medium text-ink">{t('privacy.keys.weak')}</strong> {t('privacy.keys.weak.body')}</span>
    </p>
  )
}
