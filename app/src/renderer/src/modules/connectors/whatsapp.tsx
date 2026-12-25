/** A note's summary taken to WhatsApp: the exact text first, then a link the person opens. Nothing is sent from here. */
import { useState } from 'react'
import { create } from 'zustand'
import type { AppError } from '@shared/contract'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Spinner, toast, toastError } from '../../ui'
import { app, connectors, saveTyped, useReason } from './common'
import { whatsappLink } from './wa'

const useWhatsApp = create<{ noteId: string | null }>(() => ({ noteId: null }))
export const sendByWhatsApp = (noteId: string): void => useWhatsApp.setState({ noteId })
const close = (): void => useWhatsApp.setState({ noteId: null })

/** What the dialog says about the link, by how much of the text it carries. */
const NOTICE = { all: 'connectors.whatsapp.address', title: 'connectors.whatsapp.long', nothing: 'connectors.whatsapp.whole' } as const

function WhatsApp({ noteId }: { noteId: string }) {
  const { t } = useT()
  const reason = useReason()
  const [busy, setBusy] = useState(false)
  // what was just typed is saved first, so that it is in the text
  const found = useQuery(`connectors.whatsapp:${noteId}`, async () => { await saveTyped(); return connectors.whatsappText({ noteId }) })
  const data = found.data
  // what is on screen is what goes: the link and the copy are made from it
  const ready = data?.from ? whatsappLink(data) : null

  async function open(): Promise<void> {
    setBusy(true)
    try {
      if (ready!.copy !== null) {
        await app.copy({ text: ready!.copy })
        toast(t(ready!.carries === 'title' ? 'connectors.whatsapp.copied' : 'connectors.whatsapp.copiedWhole'))
      }
      await app.openExternal({ url: ready!.url })
      close()
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={close} title={t('connectors.whatsapp.title')} description={t('connectors.whatsapp.body')} width={520} footer={
      <>
        <Button variant="ghost" onClick={close}>{t(ready ? 'common.cancel' : 'common.close')}</Button>
        {ready && <Button variant="primary" disabled={busy} onClick={() => void open()}>{t(ready.copy === null ? 'connectors.whatsapp.open' : 'connectors.whatsapp.copyOpen')}</Button>}
      </>
    }>
      {found.error ? <p role="alert" className="text-[12px] text-danger">{reason((found.error as AppError).code, found.error.message)}</p> : !data ? <Spinner /> : !ready ? (
        <p role="status" className="text-[12px] text-ink-2">{t('connectors.whatsapp.nothing')}</p>
      ) : (
        <div className="space-y-2">
          {data.from === 'notes' && <p className="text-[12px] text-ink-2">{t('connectors.whatsapp.notes')}</p>}
          <pre role="region" aria-label={t('connectors.whatsapp.text')} tabIndex={0} className="selectable max-h-[40vh] overflow-y-auto rounded-lg border border-line bg-fill px-3 py-2 font-sans text-[12px]/5 break-words whitespace-pre-wrap">{ready.text}</pre>
          <p className={ready.copy === null ? 'text-[12px] text-ink-2' : 'text-[12px] text-warning'}>{t(NOTICE[ready.carries])}</p>
        </div>
      )}
    </Dialog>
  )
}

export function WhatsAppHost() {
  const noteId = useWhatsApp((s) => s.noteId)
  return noteId ? <WhatsApp key={noteId} noteId={noteId} /> : null
}
