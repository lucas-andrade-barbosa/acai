import { appContract } from '@shared/contracts/app'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { strings } from './strings'

const app = client(appContract)

/** With `ACAI_FAKE=1` everything heard is invented. Nobody may take that for a real recording, so this never goes away. */
function DemoNotice() {
  const { t } = useT()
  const info = useQuery('app.info', () => app.info())
  if (!info.data?.fake) return null
  return <p role="note" className="pointer-events-none fixed top-2 left-1/2 z-[70] max-w-[52vw] -translate-x-1/2 truncate rounded-full border border-line bg-accent-soft px-3 py-1 text-[12px] font-medium text-ink max-[700px]:top-10 max-[700px]:max-w-[90vw] max-[700px]:px-2 max-[700px]:py-0 max-[700px]:text-[10px]">{t('demo.notice')}</p>
}

export default defineUi({
  id: 'demo',
  strings,
  slots: { overlay: { order: 5, component: DemoNotice } },
})
