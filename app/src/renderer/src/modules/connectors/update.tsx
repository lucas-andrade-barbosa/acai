/** Bringing what was sent up to date: what is there now and what would replace it, before anything is written over. */
import { useState } from 'react'
import type { AppError } from '@shared/contract'
import type { Delivery } from '@shared/contracts/connectors'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Spinner, toast, toastError } from '../../ui'
import { connectors, useReason } from './common'

function Words({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-medium text-ink-3">{label}</p>
      <pre className="selectable max-h-32 overflow-y-auto rounded-lg border border-line bg-fill px-3 py-2 font-sans text-[12px]/5 break-words whitespace-pre-wrap">{text}</pre>
    </div>
  )
}

export function UpdateDialog({ delivery, onClose }: { delivery: Delivery; onClose: () => void }) {
  const { t } = useT()
  const reason = useReason()
  const [read, setRead] = useState(0)
  const [busy, setBusy] = useState(false)
  const preview = useQuery(`connectors.update:${delivery.id}:${delivery.updatedAt}:${read}`, () => connectors.updatePreview({ id: delivery.id }))
  const data = preview.data
  const will = data?.records.filter((r) => r.state === 'will') ?? []
  const close = (): void => { if (!busy) onClose() }

  /** Writes over exactly the records named on screen, with the content shown. */
  async function send(): Promise<void> {
    setBusy(true)
    try {
      await connectors.update({ id: delivery.id, previewHash: data!.hash, records: will.map((r) => r.id) })
      toast(t('connectors.queued'))
      onClose()
    } catch (e) {
      toastError(e)
      setBusy(false)
      if ((e as AppError).code === 'preview_changed') setRead((n) => n + 1)
    }
  }

  return (
    <Dialog open onClose={close} title={t('connectors.update.title', { name: delivery.providerName })} description={t('connectors.update.only')} width={560} footer={
      <>
        <Button variant="ghost" disabled={busy} onClick={close}>{t(will.length ? 'common.cancel' : 'common.close')}</Button>
        {will.length > 0 && <Button variant="primary" disabled={busy} onClick={() => void send()}>{t('connectors.update.do')}</Button>}
      </>
    }>
      {preview.error ? <p role="alert" className="text-[12px] text-danger">{reason((preview.error as AppError).code, preview.error.message)}</p> : !data ? <Spinner /> : (
        <div className="max-h-[55vh] space-y-3 overflow-y-auto">
          <ul className="space-y-3">
            {data.records.map((r) => (
              <li key={r.id} className="space-y-1.5">
                <p className="text-[12px] break-words"><span className="font-medium">{r.label ?? delivery.account}</span> · <span className="text-ink-2">{t(`connectors.update.state.${r.state}`)}</span></p>
                {r.current !== null && r.state !== 'same' && <Words label={t('connectors.update.now')} text={r.current} />}
                {r.loses.map((l) => <p key={l.what} className="text-[12px] break-words text-warning">{t(`connectors.update.loses.${l.what}`, { names: l.names.join(', ') })}</p>)}
              </li>
            ))}
          </ul>
          {will.length > 0 ? <Words label={t('connectors.update.next')} text={data.next} /> : <p role="status" className="text-[12px] text-ink-2">{t('connectors.update.nothing')}</p>}
        </div>
      )}
    </Dialog>
  )
}
