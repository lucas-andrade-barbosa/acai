/** Beside the recording's buttons: the link by which someone asks to stop. */
import { useState } from 'react'
import { noticeWith } from '@shared/told'
import { Link2 } from 'lucide-react'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { Button, Dialog, IconButton, Switch, toast, toastError } from '../../ui'
import { copyText } from '../recording/live'
import { stopLink, useStopLink } from './state'

export function StopLinkButton({ noteId }: { noteId: string }) {
  const { t } = useT()
  const link = useStopLink()
  const [open, setOpen] = useState(false)
  const [inNotice, setInNotice] = useSetting<boolean>('stoplink.inNotice')
  if (!link?.able) return null
  const url = link.noteId === noteId ? link.url : null
  return (
    <>
      <IconButton icon={Link2} label={t('stoplink.button')} active={!!url} onClick={() => setOpen(true)} />
      <Dialog open={open} onClose={() => setOpen(false)} title={t('stoplink.button')} description={t('stoplink.hint')} footer={<Button variant="ghost" onClick={() => setOpen(false)}>{t('common.close')}</Button>}>
        <div className="space-y-3">
          {url ? (
            <>
              <p className="selectable rounded-lg border border-line bg-fill px-3 py-2 text-[12px] break-all">{url}</p>
              <Button size="sm" variant="primary" onClick={() => void copyText(url)}>{t('stoplink.copy')}</Button>
              {link.unheard && <p role="alert" className="text-[12px] text-danger">{t(`stoplink.deaf.${link.unheard}`)}</p>}
              <Button size="sm" variant="ghost" onClick={() => { stopLink.remove().catch(toastError) }}>{t('stoplink.remove')}</Button>
            </>
          ) : <Button size="sm" variant="primary" onClick={() => { stopLink.make().catch(toastError) }}>{t('stoplink.make')}</Button>}
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px]">{t('stoplink.inNotice')}</span>
            <Switch label={t('stoplink.inNotice')} checked={!!inNotice} onChange={(v) => void setInNotice(v)} />
          </div>
        </div>
      </Dialog>
    </>
  )
}

/** Said under the recording's bar, where it is seen: a request would not arrive. */
export function StopLinkDeaf({ noteId }: { noteId: string }) {
  const { t } = useT()
  const link = useStopLink()
  if (!link?.url || link.noteId !== noteId || !link.unheard) return null
  return <p role="alert" className="max-w-md rounded-xl border border-line bg-elevated px-3 py-2 text-[12px] shadow-pop">{t(`stoplink.deaf.${link.unheard}`)}</p>
}

/** Copies the notice with the link, when the person turned that on, and says so when it had to go without. */
export function useCopyNotice(noteId: string, notice: string): () => Promise<void> {
  const { t, lang } = useT()
  return async () => {
    const { url, missing } = await stopLink.forNotice({ noteId }).catch(() => ({ url: null, missing: true }))
    await copyText(noticeWith(notice, url, lang === 'en' ? 'en' : 'pt-BR'))
    if (missing) toast(t('stoplink.missing'), { ms: 10_000 })
  }
}
