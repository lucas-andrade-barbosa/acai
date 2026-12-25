import { useRef, useState, type ReactNode } from 'react'
import { ArrowUp, BookMarked, FileText, Paperclip, Square, X } from 'lucide-react'
import { DOCUMENT_MIMES, filesTooBig, IMAGE_MIMES, MAX_FILES, type ChatFile } from '@shared/contracts/chat'
import { cutEffort } from '@shared/ai-models'
import type { Run } from '@shared/recipes'
import type { ChatScope } from '@shared/types'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { cx, IconButton, Spinner, toast, toastError } from '../../ui'
import { ModelPicker, serviceAndModel, useAiStatus } from '../../ui/ModelPicker'
import { looksLikeTranscript } from '@shared/looks-like-transcript'
import { attached, isDocument, LONG_PASTE, readDocument, readFile, MODEL, type Attached } from './live'
import { TranscriptOffer } from './offer'
import { useSlash } from './recipes/slash'

/** Where a question is written. Enter sends, Shift+Enter starts a line, `/` lists the recipes; files can be picked, pasted or dropped. */
export function Composer({ placeholder, scope, busy, onSend, onStop, extra, autoFocus }: { placeholder: string; scope: ChatScope; busy: boolean; onSend: (text: string, files: ChatFile[], recipe?: Run) => Promise<boolean>; onStop: () => void; extra?: ReactNode; autoFocus?: boolean }) {
  const { t } = useT()
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Attached[]>([])
  /** documents being read, by name */
  const [reading, setReading] = useState<{ id: string; name: string }[]>([])
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const [model = '', setModel] = useSetting<string>(MODEL)
  const { status } = useAiStatus()
  const usual = !status ? '…' : status.fake ? t('chat.model.demo') : status.smart ? serviceAndModel(status.smart, status, t) : t('chat.model.none')
  // what is in the box now: a document takes a while, and other files may come or go meanwhile
  const held = useRef({ files, reading })
  held.current = { files, reading }
  const change = (next: Partial<typeof held.current>) => { held.current = { ...held.current, ...next }; setFiles(held.current.files); setReading(held.current.reading) }
  const add = async (list: File[], pasted = false) => {
    for (const f of list) {
      if (held.current.files.length + held.current.reading.length >= MAX_FILES) { toast(t('chat.file.many'), { tone: 'error' }); break }
      const id = crypto.randomUUID()
      change({ reading: [...held.current.reading, { id, name: f.name }] })
      const read: Awaited<ReturnType<typeof readDocument>> = isDocument(f) ? await readDocument(f) : await readFile(f).then((r) => (typeof r === 'string' ? r : { file: r }), () => 'type')
      // taken out while it was being read
      if (!held.current.reading.some((r) => r.id === id)) continue
      change({ reading: held.current.reading.filter((r) => r.id !== id) })
      if (typeof read === 'string') toast(t(`chat.file.${read}`, { name: f.name }), { tone: 'error' })
      else if (filesTooBig([...held.current.files, read.file])) toast(t('error.chat_files_big'), { tone: 'error' })
      else change({ files: [...held.current.files, attached(read.file, { ...(pasted ? { pasted } : { at: f.lastModified }), ...(read.left ? { left: read.left } : {}) })] })
    }
  }
  const missing = (name: string, { pages, read, blank, cut }: NonNullable<Attached['left']>): string => [
    pages !== null && read !== null && read < pages ? t('chat.file.pages', { name, n: read, total: pages }) : cut ? t('chat.file.cut', { name }) : '',
    blank ? t('chat.file.blank', { name, n: blank }) : '',
  ].filter(Boolean).join(' ')
  /** nothing is sent while an answer is being written, and Enter says so */
  const wait = () => toast(t(busy ? 'error.chat_busy' : 'chat.file.wait'))
  const slash = useSlash({ text, setText, scope, usual: cutEffort(model).ref ? serviceAndModel(model, status, t) : usual, onRun: async (r) => {
    if (busy || reading.length) { wait(); return false }
    const ok = await onSend(r.text, files, r)
    if (ok) setFiles([])
    return ok
  } })
  const send = async () => {
    const value = text.trim()
    if (!value || slash.asking.current) return
    if (busy || reading.length) return wait()
    if (value.startsWith('/') && await slash.sent(value)) return
    const kept = files
    setText(''); setFiles([])
    // a question that could not be sent goes back where it was
    if (!await onSend(value, kept.map(({ name, mime, data }) => ({ name, mime, data })))) { setText((now) => now || value); setFiles((now) => (now.length ? now : kept)) }
    box.current?.focus()
  }
  return (
    <div className="rounded-2xl border border-line-strong bg-raised p-2 focus-within:border-accent" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void add([...e.dataTransfer.files]) } }}>
      {files.length + reading.length > 0 && <ul className="mb-1.5 flex flex-wrap gap-1.5 px-1">{files.map((f, i) => (
        <li key={f.id} className="flex h-7 max-w-48 items-center gap-1.5 rounded-lg bg-fill pr-1 pl-2 text-[12px]">
          {IMAGE_MIMES.includes(f.mime) ? <img alt="" src={`data:${f.mime};base64,${f.data}`} className="size-4 rounded object-cover" /> : <FileText size={13} aria-hidden />}<span className="truncate">{f.name}</span>
          <button type="button" aria-label={t('chat.detach', { name: f.name })} onClick={() => setFiles(files.filter((_, k) => k !== i))} className="rounded p-0.5 hover:bg-fill-hover"><X size={12} aria-hidden /></button>
        </li>))}{reading.map((f) => (
        <li key={f.id} className="flex h-7 max-w-56 items-center gap-1.5 rounded-lg bg-fill pr-1 pl-2 text-[12px] text-ink-2">
          <Spinner size={12} /><span className="truncate">{t('chat.file.reading', { name: f.name })}</span>
          <button type="button" aria-label={t('chat.detach', { name: f.name })} onClick={() => change({ reading: held.current.reading.filter((r) => r.id !== f.id) })} className="rounded p-0.5 hover:bg-fill-hover"><X size={12} aria-hidden /></button>
        </li>))}</ul>}
      {files.filter((f) => f.left).map((f) => <p key={f.id} role="status" className="mb-1.5 px-2 text-[12px]/4 text-ink-2">{missing(f.name, f.left!)}</p>)}
      {files.filter((f) => f.transcript).map((f) => <TranscriptOffer key={f.id} file={f} />)}
      {slash.menu}{slash.note}{slash.form}
      <textarea ref={box} {...slash.aria} rows={1} autoFocus={autoFocus} aria-label={t('chat.ask')} placeholder={placeholder} value={text} maxLength={50_000} onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const f = [...e.clipboardData.files], words = e.clipboardData.getData('text/plain')
          if (f.length && !words) { e.preventDefault(); void add(f) }
          else if (words.length >= LONG_PASTE && files.length < MAX_FILES && looksLikeTranscript(words)) { e.preventDefault(); void add([new File([words], t('chat.transcript.pasted'), { type: 'text/plain' })], true) }
        }}
        onKeyDown={(e) => { if (!slash.onKey(e) && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }}
        className="field-sizing-content max-h-44 min-h-9 w-full resize-none bg-transparent px-2 py-1.5 text-[14px]/5 outline-none placeholder:text-ink-3" />
      <div className="flex items-center gap-1">
        <IconButton icon={Paperclip} label={t('chat.attach')} onClick={() => picker.current?.click()} />
        <IconButton icon={BookMarked} label={t('recipe.open')} disabled={!!text.trim() && !slash.menu} onClick={() => { setText(slash.menu ? '' : '/'); box.current?.focus() }} />
        <input ref={picker} type="file" multiple hidden accept={`${IMAGE_MIMES.join()},${DOCUMENT_MIMES.join()},.pdf,.docx,text/*,.md,.csv,.json,.srt,.vtt,.eml,.log`} onChange={(e) => { void add([...e.target.files ?? []]); e.target.value = '' }} />
        <div className="flex min-w-0 flex-auto items-center gap-1">{extra}</div>
        <ModelPicker compact label={t('chat.model')} auto={t('chat.model.auto', { name: usual })} autoShown={usual} usual={status?.fake ? undefined : status?.smart} value={model} onChange={(v) => { setModel(v).catch(toastError) }} />
        {busy ? <button type="button" aria-label={t('chat.stop')} onClick={onStop} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-ink-inv hover:bg-primary-hover"><Square size={12} fill="currentColor" aria-hidden /></button>
          : <button type="button" aria-label={t('chat.send')} disabled={!text.trim() || reading.length > 0} onClick={() => void send()} className={cx('flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-ink-inv hover:bg-primary-hover disabled:opacity-40')}><ArrowUp size={16} aria-hidden /></button>}
      </div>
    </div>
  )
}
