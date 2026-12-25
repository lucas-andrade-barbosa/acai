import { useEffect, useRef, useState } from 'react'
import { FileText, NotebookPen } from 'lucide-react'
import { transferContract } from '@shared/contracts/transfer'
import type { Id } from '@shared/types'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { go } from '../../core/router'
import { Button, toastError } from '../../ui'
import type { Attached } from './live'

/** Over the box, for a file that is a transcript: a note can be made of it. The file stays with the question. */
export function TranscriptOffer({ file }: { file: Attached }) {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ noteId: Id; made: boolean } | null>(null)
  const open = useRef<HTMLButtonElement>(null)
  // the button that was used is gone, so the keyboard goes on from the one in its place
  useEffect(() => { if (note) open.current?.focus() }, [note])
  const make = async () => {
    setBusy(true)
    try { setNote(await client(transferContract).importTranscript({ name: file.pasted ? '' : file.name, text: file.data, ...(file.at ? { at: file.at } : {}) })) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section aria-label={t('chat.transcript', { name: file.name })} className="mb-1.5 flex flex-wrap items-center gap-2 rounded-xl bg-fill px-3 py-2">
      <p role="status" className="min-w-40 flex-1 text-[12px]/4 text-ink-2">{note ? t(note.made ? 'chat.transcript.made' : 'chat.transcript.known') : t('chat.transcript.is', { name: file.name })}</p>
      {note ? <Button ref={open} size="sm" icon={FileText} onClick={() => go(`/note/${note.noteId}`)}>{t('chat.transcript.open')}</Button>
        : <Button size="sm" icon={NotebookPen} disabled={busy} onClick={() => void make()}>{t('chat.transcript.make')}</Button>}
    </section>
  )
}
