import { useRef, useState, type FormEvent } from 'react'
import { FileDown, Printer } from 'lucide-react'
import { documentsContract, FORMATS, type Format, type Parts } from '@shared/contracts/documents'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, cx, Dialog, Row, Switch, toast, toastError } from '../../ui'
import { documents } from './state'

const PARTS = ['aiNotes', 'userNotes', 'people', 'transcript'] as const

/** Chooses what goes into a file or onto paper. The choice is remembered. */
export function ExportDialog({ ids, print = false, onClose }: { ids: string[]; print?: boolean; onClose: () => void }) {
  const { t } = useT()
  const [parts, setParts] = useSetting<Parts>('documents.parts')
  const [wanted, setFormat] = useSetting<Format>('documents.format')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const stopped = useRef(false)
  useEvent(documentsContract, 'exportProgress', setProgress)
  const info = useQuery(`documents:info:${ids[0]}`, () => documents.info({ id: ids[0]! }))
  const silent = ids.length === 1 && info.data?.transcript === false
  // the format chosen last time may be subtitles, which this note cannot be
  const format: Format = silent && (wanted === 'vtt' || wanted === 'srt') ? 'docx' : wanted
  const subtitles = !print && (format === 'vtt' || format === 'srt')
  const several = !print && ids.length > 1
  // while several notes are being written, leaving the window stops them
  const leave = () => {
    if (!busy || !several) return onClose()
    stopped.current = true
    documents.stopExport().catch(toastError)
  }
  const run = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      if (print) { if (await documents.print({ id: ids[0]!, parts })) onClose(); return }
      const saved = await documents.export({ ids, format, parts })
      if (!saved) return
      onClose()
      const early = saved.failed || (stopped.current && saved.files < saved.total)
      const said = [early || saved.silent ? t('documents.partial', { n: saved.files, total: saved.total }) : t('documents.exported', { n: saved.files }),
        saved.failed ? t(`error.${saved.failed}`) : '', saved.silent ? t('documents.silent', { n: saved.silent }) : ''].filter(Boolean).join('. ')
      toast(said, { ...(saved.failed ? { tone: 'error' as const } : {}), action: { label: t('documents.reveal'), run: () => { documents.reveal({ path: saved.path }).catch(toastError) } }, ms: 8000 })
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={leave} title={print ? t('documents.print.title') : t('documents.export.title', { n: ids.length })} width={420}>
      <form onSubmit={run}>
        {!print && (
          <div role="radiogroup" aria-label={t('documents.format')} className="mb-3 grid grid-cols-3 gap-2">
            {FORMATS.filter((f) => !(silent && (f === 'vtt' || f === 'srt'))).map((f) => (
              <label key={f} className={cx('relative flex h-14 cursor-pointer flex-col items-center justify-center rounded-xl border text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent', f === format ? 'border-accent bg-accent-soft' : 'border-line hover:bg-fill')}>
                <input type="radio" name="format" className="absolute inset-0 cursor-pointer opacity-0" checked={f === format} onChange={() => setFormat(f)} aria-describedby={`format-${f}`} />
                <span className="font-medium">{t(`documents.format.${f}`)}</span><span id={`format-${f}`} className="text-[11px] text-ink-3">.{f}</span>
              </label>
            ))}
          </div>
        )}
        {silent && !print && <p className="mb-3 text-[12px] text-ink-2">{t('documents.subtitles.none')}</p>}
        {subtitles
          ? <p className="text-[13px] text-ink-2">{t('documents.subtitles')}</p>
          : PARTS.map((p) => <Row key={p} label={t(`documents.part.${p}`)}><Switch label={t(`documents.part.${p}`)} checked={parts[p]} onChange={(on) => setParts({ ...parts, [p]: on })} /></Row>)}
        {busy && several && progress && <p role="status" className="mt-3 text-[12px] text-ink-2">{t('documents.progress', progress)}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={leave}>{t(busy && several ? 'documents.stop' : 'common.cancel')}</Button>
          <Button type="submit" variant="primary" icon={print ? Printer : FileDown} disabled={busy}>{t(print ? 'documents.print.do' : 'documents.export.do')}</Button>
        </div>
      </form>
    </Dialog>
  )
}
