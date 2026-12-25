import { useState } from 'react'
import { Download, FolderOpen, Trash2 } from 'lucide-react'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Section, Spinner, toastError } from '../../ui'
import { EraseForm } from './erase'
import { Line } from './line'
import { formatBytes, privacy } from './shared'

export function DataPage() {
  const { t, lang } = useT()
  const storage = useQuery('privacy.storage', () => privacy.storage())
  const [exporting, setExporting] = useState(false)
  const [exported, setExported] = useState<{ path: string; notes: number } | null>(null)
  const [erasing, setErasing] = useState(false)
  const run = async () => {
    setExporting(true)
    try { setExported((await privacy.exportAll({ lang })) ?? exported) } catch (e) { toastError(e) } finally { setExporting(false) }
  }
  return (
    <>
      <Section title={t('privacy.where')} description={t('privacy.where.hint')}>
        {!storage.data ? <div className="px-4 py-3"><Spinner /></div> : storage.data.entries.map((e) => (
          <div key={e.id} className="flex items-center justify-between gap-6 px-4 py-2.5">
            <div className="min-w-0"><p className="text-[13px] font-medium">{t(`privacy.store.${e.id}`)}</p><p className="selectable mt-0.5 text-[12px] break-all text-ink-2">{e.path}</p></div>
            <span className="shrink-0 text-[13px] text-ink-2 tabular-nums">{formatBytes(e.bytes, lang)}</span>
          </div>
        ))}
        <Line label={t('privacy.folder')}><Button icon={FolderOpen} onClick={() => void privacy.openDataFolder().catch(toastError)}>{t('privacy.openFolder')}</Button></Line>
      </Section>

      <Section title={t('privacy.export')}>
        <Line label={t('privacy.export.label')} hint={t('privacy.export.hint')}><Button icon={Download} disabled={exporting} onClick={() => void run()}>{t(exporting ? 'privacy.export.running' : 'privacy.export.button')}</Button></Line>
        {exported && <div role="status" className="px-4 py-2.5 text-[12px] text-ink-2"><p>{t('privacy.export.done', { n: exported.notes })}</p><p className="selectable break-all text-ink">{exported.path}</p></div>}
      </Section>

      <Section title={t('privacy.erase')}>
        <Line label={t('privacy.erase.label')} hint={t('privacy.erase.hint')}><Button variant="danger" icon={Trash2} onClick={() => setErasing(true)}>{t('privacy.erase.confirm')}</Button></Line>
      </Section>
      <Dialog open={erasing} onClose={() => setErasing(false)} title={t('privacy.erase.title')} description={t('privacy.erase.body')}>
        <EraseForm onCancel={() => setErasing(false)} cancelLabel={t('common.cancel')} />
      </Dialog>
    </>
  )
}
