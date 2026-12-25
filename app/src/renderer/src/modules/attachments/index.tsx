import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Download, ExternalLink, Paperclip, Trash2 } from 'lucide-react'
import { attachmentsContract } from '@shared/contracts/attachments'
import type { NoteDetail } from '@shared/contracts/notes'
import type { Attachment } from '@shared/types'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { matchPath, useRouter } from '../../core/router'
import { Chip, Menu, Spinner, toast, toastError } from '../../ui'
import { rowAfter } from '../library/lists'
import { formatBytes } from '../privacy/shared'
import { attach, files, open, passFocus, remove, taken, useAdding } from './actions'
import { strings } from './strings'

const openNote = (): string | undefined => matchPath('/note/:id', useRouter.getState().path)?.id
const choose = (noteId: string): void => { useAdding.setState({ pickFor: noteId }); document.getElementById('attach-file')?.click() }

/** The files of a note, under its title. Files dropped or pasted on the note come here, except images that go into the text. */
function Files({ note }: { note: NoteDetail }) {
  const { t, lang } = useT()
  const id = note.id, trashed = note.trashedAt !== null
  const q = useQuery(`attachments:${id}`, () => files.list({ noteId: id }))
  useEvent(attachmentsContract, 'changed', ({ noteId }) => { if (noteId === id) q.reload() })
  const busy = useAdding((s) => s.count[id] ?? 0)
  const mark = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (trashed) return
    const take = (e: Event, data: DataTransfer | null) => {
      const at = e.target instanceof Element ? e.target : null
      // the side panel, dialogs and other screens are not the note
      if (!data?.files.length || (at !== document.body && !mark.current?.closest('.overflow-y-auto')?.contains(at))) return
      const { list, folders } = taken(data, { paste: e.type === 'paste', inText: !!at?.closest('.prose-note'), used: e.defaultPrevented })
      if (!list.length) return
      e.preventDefault()
      void attach(id, list, folders)
    }
    const drop = (e: DragEvent) => take(e, e.dataTransfer), paste = (e: ClipboardEvent) => take(e, e.clipboardData)
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }
    window.addEventListener('drop', drop); window.addEventListener('paste', paste); window.addEventListener('dragover', over)
    return () => { window.removeEventListener('drop', drop); window.removeEventListener('paste', paste); window.removeEventListener('dragover', over) }
  }, [id, trashed])
  const list = (q.data ?? []).filter((f) => f.kind === 'file')
  // a file that was deleted, and the one that takes the focus once it has left the list; after the last one it is the chip beside them
  const [after, setAfter] = useState<{ gone: string; next: string | undefined } | null>(null)
  useLayoutEffect(() => {
    if (!after || list.some((f) => f.id === after.gone)) return
    const row = mark.current?.parentElement
    passFocus(() => row?.querySelector<HTMLElement>(`[data-file="${after.next}"] button`) ?? [...row?.querySelectorAll('button') ?? []].at(-1))
    setAfter(null)
  }, [after, list])
  const discard = (f: Attachment) => {
    const next = rowAfter(list.map((x) => x.id), new Set([f.id]), f.id)
    void remove(f).then((done) => { if (done) setAfter({ gone: f.id, next }) })
  }
  return (
    <>
      <span ref={mark} hidden />
      {list.length > 0 && (
        <ul aria-label={t('attachments.list')} className="contents">
          {list.map((f) => (
            <li key={f.id} data-file={f.id} className="min-w-0">
              <Menu trigger={<Chip icon={Paperclip} title={`${f.name} (${formatBytes(f.bytes, lang)})`} aria-label={t('attachments.file', { name: f.name, size: formatBytes(f.bytes, lang) })}>{f.name}</Chip>} items={[
                { label: t('attachments.open'), icon: ExternalLink, run: () => void open(f) },
                { label: t('attachments.save'), icon: Download, run: () => void files.saveCopy({ id: f.id }).then((done) => { if (done) toast(t('attachments.saved')) }, toastError) },
                ...(trashed ? [] : ['-' as const, { label: t('attachments.remove'), icon: Trash2, danger: true, run: () => discard(f) }]),
              ]} />
            </li>
          ))}
        </ul>
      )}
      {busy > 0 && <span role="status" className="inline-flex h-7 items-center gap-1.5 text-[12px] text-ink-2"><Spinner size={12} />{t('attachments.adding')}</span>}
    </>
  )
}
/** The system's file window, for the menu and the command. */
function Picker() {
  return <input id="attach-file" type="file" multiple hidden onChange={(e) => { const to = useAdding.getState().pickFor; if (to) void attach(to, [...e.target.files ?? []]); e.target.value = '' }} />
}

export default defineUi({
  id: 'attachments',
  strings,
  noteActions: [{ id: 'attachments.add', label: 'attachments.add', icon: Paperclip, order: 24, when: (n) => n.trashedAt === null, run: (n) => choose(n.id) }],
  commands: [{ id: 'attachments.add', label: 'attachments.add', icon: Paperclip, when: (path) => !!matchPath('/note/:id', path), run: () => { const id = openNote(); if (id) choose(id) } }],
  slots: { noteHeader: { order: 90, component: Files }, overlay: { order: 25, component: Picker } },
})
