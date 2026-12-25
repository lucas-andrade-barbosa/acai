import { useRef, useState } from 'react'
import { Check, RotateCcw, Trash2 } from 'lucide-react'
import type { Discussion, Subject } from '@shared/contracts/shared-folders'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Avatar, Button, confirm, IconButton, Spinner, Textarea, toastError } from '../../ui'
import { sharedFolders } from './state'

const key = (s: Subject): string => ('noteId' in s ? `note:${s.noteId}` : `share:${s.shareId}`)

/** The comments on one note, and the box to add one. */
export function Comments({ to }: { to: Subject }) {
  const { t, lang } = useT()
  const q = useQuery(`comments:${key(to)}`, () => sharedFolders.comments(to))
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  /** what the last change answered, shown until the next load */
  const [latest, setLatest] = useState<Discussion | null>(null)
  const discussion = latest ?? q.data
  /** the id goes with the text: sending the same text again after a lost answer is the same comment */
  const draft = useRef({ body: '', id: '' })

  const run = async (work: () => Promise<Discussion>): Promise<boolean> => {
    setBusy(true)
    try { setLatest(await work()); return true } catch (e) {
      toastError(e)
      // it may have been done all the same: ask again what there is
      setLatest(null)
      q.reload()
      return false
    } finally { setBusy(false) }
  }
  const send = async (): Promise<void> => {
    if (!body.trim()) return
    if (draft.current.body !== body) draft.current = { body, id: crypto.randomUUID() }
    if (await run(() => sharedFolders.addComment({ to, body, id: draft.current.id }))) { setBody(''); draft.current = { body: '', id: '' } }
  }
  const remove = async (id: string): Promise<void> => {
    if (await confirm({ title: t('sharedFolders.comments.delete.title'), confirm: t('sharedFolders.comments.delete'), danger: true })) await run(() => sharedFolders.deleteComment({ to, id }))
  }

  if (q.error && !discussion) return <div className="space-y-2"><p role="alert" className="text-[13px] text-ink-2">{t('sharedFolders.comments.failed')}</p><Button size="sm" onClick={q.reload}>{t('common.retry')}</Button></div>
  if (!discussion) return <Spinner />
  if (!discussion.shared) return <p className="text-[13px] text-ink-2">{t('sharedFolders.comments.notShared')}</p>
  return (
    <div className="space-y-3">
      {discussion.comments.length ? (
        <ul className="space-y-2">
          {discussion.comments.map((c) => (
            <li key={c.id} className={c.resolved ? 'rounded-xl border border-line px-3 py-2 opacity-65' : 'rounded-xl border border-line px-3 py-2'}>
              <div className="flex items-center gap-2">
                <Avatar name={c.author} size={20} />
                <span className="truncate text-[13px] font-medium">{c.author}</span>
                <time className="shrink-0 text-[12px] text-ink-3">{new Date(c.createdAt).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })}</time>
                {c.resolved && <span className="shrink-0 text-[12px] text-ink-3">{t('sharedFolders.comments.resolved')}</span>}
                <span className="ml-auto flex shrink-0">
                  <IconButton icon={c.resolved ? RotateCcw : Check} label={t(c.resolved ? 'sharedFolders.comments.reopen' : 'sharedFolders.comments.resolve')} disabled={busy} onClick={() => void run(() => sharedFolders.resolveComment({ to, id: c.id, resolved: !c.resolved }))} />
                  {c.canDelete && <IconButton icon={Trash2} label={t('sharedFolders.comments.delete')} disabled={busy} onClick={() => void remove(c.id)} />}
                </span>
              </div>
              <p className="selectable mt-1 text-[13px]/5 break-words whitespace-pre-wrap">{c.body}</p>
            </li>
          ))}
        </ul>
      ) : <p className="text-[13px] text-ink-3">{t('sharedFolders.comments.none')}</p>}
      <Textarea aria-label={t('sharedFolders.comments.new')} placeholder={t('sharedFolders.comments.new')} value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send() }} />
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12px] text-ink-3">{t('sharedFolders.comments.hint')}</p>
        <Button variant="primary" disabled={busy || !body.trim()} onClick={() => void send()}>{t('sharedFolders.comments.send')}</Button>
      </div>
    </div>
  )
}
