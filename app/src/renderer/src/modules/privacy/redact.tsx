import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { RedactPreview } from '@shared/contracts/privacy'
import { clock } from '@shared/transcript'
import { useT } from '../../core/i18n'
import { Button, Dialog, Spinner, toast, toastError } from '../../ui'
import { privacy } from './shared'

const useRedaction = create<{ noteId: string | null }>(() => ({ noteId: null }))
/** Shows what would leave a note's transcript, and asks. */
export const openRedaction = (noteId: string): void => useRedaction.setState({ noteId })
const close = (): void => useRedaction.setState({ noteId: null })

export function RedactDialog() {
  const noteId = useRedaction((s) => s.noteId)
  return noteId ? <Preview noteId={noteId} /> : null
}

function Preview({ noteId }: { noteId: string }) {
  const { t, lang } = useT()
  const [preview, setPreview] = useState<RedactPreview | null>(null)
  const [busy, setBusy] = useState(false)
  /** the values the person unticked: a number that only looks like one of these stays */
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const chosen = preview?.values.filter((v) => !kept.has(v.id)).map((v) => v.id) ?? []
  const keep = (id: string, on: boolean): void => setKept((was) => { const next = new Set(was); if (on) next.delete(id); else next.add(id); return next })
  useEffect(() => { privacy.redactPreview({ noteId, lang }).then(setPreview, (e) => { close(); toastError(e) }) }, [noteId, lang])

  const remove = async (): Promise<void> => {
    setBusy(true)
    try {
      const { lines, undo } = await privacy.redactApply({ noteId, lang, values: chosen })
      close()
      if (undo) toast(t('privacy.redact.done', { n: lines }), { ms: 60_000, action: { label: t('common.undo'), run: () => { privacy.redactUndo({ undo }).catch(toastError) } } })
    } catch (e) { setBusy(false); toastError(e) }
  }
  const found = preview !== null && preview.total > 0

  return (
    <Dialog open onClose={close} width={560} title={t('privacy.redact.title')} footer={
      <>
        <Button onClick={close}>{t(found ? 'common.cancel' : 'common.close')}</Button>
        {found && <Button variant="danger" disabled={busy || !chosen.length} onClick={() => void remove()}>{t('privacy.redact.confirm')}</Button>}
      </>
    }>
      {!preview ? <div className="flex justify-center py-6"><Spinner /></div> : (
        <div className="space-y-3 text-[13px]">
          <p role="status">{found ? t('privacy.redact.found', { n: preview.total }) : t('privacy.redact.none')}{found && preview.elsewhere > 0 ? ` ${t('privacy.redact.elsewhere')}` : ''}</p>
          {preview.values.length > 0 && (
            <ul className="max-h-64 space-y-3 overflow-y-auto rounded-lg border border-line p-2">
              {preview.values.map((v) => (
                <li key={v.id}>
                  <label className="flex items-center gap-2 font-medium">
                    <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={!kept.has(v.id)} onChange={(e) => keep(v.id, e.target.checked)} />
                    {t(`privacy.redact.kind.${v.kind}`)}: <span className="break-all">{v.text}</span>
                  </label>
                  <ul className={`mt-1 space-y-1.5 pl-5.5 ${kept.has(v.id) ? 'opacity-50' : ''}`}>
                    {v.lines.map((l) => (
                      <li key={l.id}>
                        <span className="text-[11px] text-ink-3 tabular-nums">{clock(l.startMs)}</span>
                        <p className="text-ink-2"><span className="text-[11px] text-ink-3">{t('privacy.redact.before')}: </span><del>{l.before}</del></p>
                        <p><span className="text-[11px] text-ink-3">{t('privacy.redact.after')}: </span>{l.after}</p>
                      </li>
                    ))}
                  </ul>
                  {v.hidden > 0 && <p className="mt-1 pl-5.5 text-[12px] text-ink-3">{t('privacy.redact.hidden', { n: v.hidden })}</p>}
                </li>
              ))}
            </ul>
          )}
          <ul className="list-disc space-y-1 pl-4 text-[12px] text-ink-2">
            <li>{t('privacy.redact.misses')}</li>
            {found && <li>{t('privacy.redact.final')}</li>}
            {found && <li>{t('privacy.redact.gone')}</li>}
            {found && preview.sound && <li>{t('privacy.redact.sound')}</li>}
            {found && preview.shared && <li>{t(`privacy.redact.shared.${preview.shared}`)}</li>}
          </ul>
        </div>
      )}
    </Dialog>
  )
}
