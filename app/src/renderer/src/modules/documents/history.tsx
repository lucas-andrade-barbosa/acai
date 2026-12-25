import { useCallback, useEffect, useRef, useState } from 'react'
import { History as HistoryIcon, RotateCcw } from 'lucide-react'
import { documentsContract, type VersionInfo } from '@shared/contracts/documents'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { Button, cx, Dialog, Empty, toast, toastError } from '../../ui'
import { documents } from './state'

/** Earlier states of the person's own notes: read one, and bring it back. */
export function HistoryDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, lang } = useT()
  const [versions, setVersions] = useState<VersionInfo[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [shown, setShown] = useState<{ id: string; html: string } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const load = useCallback(() => { documents.versions({ id }).then(setVersions, toastError) }, [id])
  useEffect(load, [load])
  useEvent(documentsContract, 'versionsChanged', (e) => { if (e.noteId === id) load() })
  const at = versions?.find((v) => v.id === picked) ?? versions?.[0]
  const atId = at?.id
  useEffect(() => {
    if (!atId) return
    let current = true
    documents.versionHtml({ id, versionId: atId }).then((html) => { if (current) setShown({ id: atId, html }) }, toastError)
    return () => { current = false }
  }, [id, atId, at?.savedAt])

  const move = (by: number) => {
    const next = versions?.[versions.findIndex((v) => v.id === atId) + by]
    if (!next) return
    setPicked(next.id)
    list.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus()
  }
  const restore = async () => {
    const before = versions![0]!
    try {
      await documents.restoreVersion({ id, versionId: at!.id })
      onClose()
      toast(t('documents.restored'), { action: { label: t('common.undo'), run: () => { documents.restoreVersion({ id, versionId: before.id }).catch(toastError) } }, ms: 8000 })
    } catch (e) { toastError(e) }
  }
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <Dialog open onClose={onClose} title={t('documents.history.title')} description={t('documents.history.body')} width={860}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>{at && <Button variant="primary" icon={RotateCcw} disabled={at.current} onClick={() => void restore()}>{t('documents.restore')}</Button>}</>}>
      {versions && !versions.length && <Empty icon={HistoryIcon} title={t('documents.history.empty')} body={t('documents.history.empty.body')} />}
      {!!versions?.length && (
        <div className="grid h-[56vh] grid-cols-[minmax(150px,210px)_1fr] gap-4">
          <div ref={list} role="listbox" aria-label={t('documents.history.title')} className="overflow-y-auto pr-1" onKeyDown={(e) => {
            const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
            if (by) { e.preventDefault(); move(by) }
          }}>
            {versions.map((v) => (
              <button key={v.id} type="button" role="option" data-id={v.id} aria-selected={v.id === atId} tabIndex={v.id === atId ? 0 : -1} onClick={() => setPicked(v.id)}
                className={cx('mb-0.5 block w-full rounded-lg px-3 py-2 text-left focus-visible:-outline-offset-2', v.id === atId ? 'bg-fill' : 'hover:bg-fill')}>
                <span className="block text-[13px]">{when(v.savedAt)}</span>
                <span className="block truncate text-[12px] text-ink-3">{v.current ? t('documents.current') : t('documents.words', { n: v.words })}</span>
              </button>
            ))}
          </div>
          <div tabIndex={0} role="region" aria-label={t('documents.preview')} className="selectable overflow-y-auto rounded-xl border border-line bg-raised p-5">
            {/* main writes this HTML itself from the stored document, with all text escaped */}
            {shown && <div className="prose-note" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) e.preventDefault() }} dangerouslySetInnerHTML={{ __html: shown.html }} />}
          </div>
        </div>
      )}
    </Dialog>
  )
}
