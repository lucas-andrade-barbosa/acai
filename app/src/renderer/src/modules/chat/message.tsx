import { useMemo, useState } from 'react'
import { Ban, BookmarkPlus, ChevronRight, Copy, FileText, NotebookPen, RotateCcw, TriangleAlert } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { clock } from '@shared/clock'
import type { ChatMessage, Citation, Id } from '@shared/types'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { go, useRouter } from '../../core/router'
import { cx, IconButton, Spinner, toast, toastError, Tooltip } from '../../ui'
import { Markdown, type LinkRenderer } from '../../ui/Markdown'
import { Changes } from './changes'
import { Ask, Outside } from './outside'
import { PreparedCards } from './prepared'
import { chat, metaOf, saveEditors, sourcePath, useNames } from './live'
import { RecipeEditor } from './recipes/editor'
import { draftOf } from './recipes/live'
import { said } from './said'

const CITE = /^acai:\/cite\/(\d+)$/
const openSource = (c: Citation) => go(sourcePath(c))

export function Question({ m }: { m: ChatMessage }) {
  const { t } = useT()
  const { files, prompt } = metaOf(m)
  const [saving, setSaving] = useState(false)
  const line = m.content.split('\n')[0]!
  return (
    <article aria-label={t('chat.you')} className="group mb-4 flex flex-col items-end gap-1">
      {files?.map((f, i) => <span key={i} className="flex h-6 max-w-[85%] items-center gap-1.5 rounded-lg bg-fill px-2 text-[12px] text-ink-2"><FileText size={12} aria-hidden /><span className="truncate">{f.name}</span></span>)}
      <p className="selectable max-w-[85%] rounded-2xl rounded-br-md bg-tint px-3.5 py-2 text-[14px]/5 break-words whitespace-pre-wrap">{m.content}</p>
      {prompt ? <details className="max-w-[85%] text-[12px] text-ink-2"><summary className="cursor-pointer text-right hover:text-ink">{t('recipe.whole')}</summary><p className="selectable mt-1 rounded-xl border border-line p-3 whitespace-pre-wrap">{prompt}</p></details>
        : <IconButton icon={BookmarkPlus} label={t('recipe.fromQuestion')} size={14} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setSaving(true)} />}
      {saving && <RecipeEditor start={draftOf({ name: line.length > 40 ? line.slice(0, 40).replace(/\s+\S*$/, '') : line.replace(/[?!.]+$/, ''), prompt: m.content.slice(0, 8000) })} onClose={() => setSaving(false)} />}
    </article>
  )
}

export function Reply({ m, last, noteId, onRetry }: { m: ChatMessage; last: boolean; noteId: Id | null; onRetry: () => void }) {
  const { t } = useT()
  const meta = metaOf(m)
  const writing = meta.state === 'writing'
  const names = useNames(undefined, m.citations.flatMap((c) => c.noteId || []))
  const title = (c: Citation) => names?.notes[c.noteId] || (names && !(c.noteId in names.notes) ? t('chat.source.gone') : t('common.untitled'))
  const link = useMemo((): LinkRenderer => (href) => {
    const n = Number(CITE.exec(href)?.[1])
    const c = m.citations[n - 1]
    if (!CITE.test(href)) return undefined
    const words = c ? said(c, t) : ''
    return c ? <Tooltip text={words.length > 160 ? `${words.slice(0, 160)}…` : words || t('chat.source.empty')}><button type="button" aria-label={t('chat.source', { n, title: title(c) })} onClick={() => openSource(c)} className="mx-px inline-flex h-4 min-w-4 items-center justify-center rounded bg-accent-soft px-1 align-[1px] text-[10px] font-semibold text-accent hover:bg-accent hover:text-ink-inv">{n}</button></Tooltip> : ''
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.citations, names, t])
  const plain = m.content.replace(/ ?\[\d+\]\(acai:\/cite\/\d+\)/g, '')
  const copy = () => { client(appContract).copy({ text: plain }).then(() => toast(t('common.copied')), toastError) }
  const insert = async () => {
    const id = noteId!
    try {
      // text still being typed is stored first, or its save would take the place of what is added here
      await saveEditors()
      await chat.insert({ messageId: m.id, noteId: id })
      if (useRouter.getState().path.startsWith(`/note/${id}`)) go(`/note/${id}?panel=chat&view=mine`, { replace: true })
      const undo = async () => { try { await saveEditors(); await chat.undoInsert({ messageId: m.id }) } catch (e) { toastError(e) } }
      toast(t('chat.inserted'), { ms: 10_000, action: { label: t('chat.undo'), run: () => void undo() } })
    } catch (e) { toastError(e) }
  }
  const step = meta.steps?.at(-1)
  const stepText = step && (step.tool === 'list_notes' && !step.text ? t('chat.step.list_notes.all') : step.tool === 'free_times' ? t('chat.step.free_times') : t(['search_notes', 'read_note', 'list_notes', 'propose_change', 'prepare_message', 'prepare_event', 'outside'].includes(step.tool) ? `chat.step.${step.tool}` : 'chat.step.other', { text: step.text || t('common.untitled') }))
  return (
    <article aria-label={t('chat.answer')} aria-busy={writing} className="group/reply mb-6">
      {writing && !m.content && !meta.asks && <p role="status" className="flex items-center gap-2 text-[13px] text-ink-2"><Spinner size={13} /><span className="min-w-0 truncate">{stepText ?? t('chat.answering')}</span></p>}
      {m.content && <Markdown text={m.content} link={link} className="!text-[14px] !leading-[22px]" />}
      {meta.error && <p role="alert" className="mt-1 flex items-start gap-2 text-[13px] text-ink-2"><TriangleAlert size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden />{t(`error.${meta.error}`)}</p>}
      {meta.state === 'stopped' && <p className="mt-1 text-[12px] text-ink-3">{t('chat.stopped')}</p>}
      {meta.cut && <p className="mt-1 text-[12px] text-ink-3">{t('chat.cut')}</p>}
      {!writing && m.content && meta.withoutEffort && <p className="mt-1 text-[12px] text-ink-3">{t(`chat.withoutEffort.${meta.withoutEffort}`)}</p>}
      {meta.removed && <p className="mt-1 text-[12px] text-ink-3">{t('chat.removed')}</p>}
      {meta.asks?.map((a) => <Ask key={a.id} a={a} />)}
      {!!meta.outside?.length && <Outside used={meta.outside} />}
      {!writing && meta.changes && <Changes messageId={m.id} />}
      {!writing && meta.prepared && <PreparedCards all={meta.prepared} />}
      {!writing && meta.refused?.map((r, i) => <p key={i} className="mt-2 flex items-start gap-2 text-[13px] text-ink-2"><Ban size={14} className="mt-0.5 shrink-0" aria-hidden />{t(`chat.refused.${r.why}`, { tool: r.tool, text: r.text ?? '' })}</p>)}
      {!writing && m.content && !meta.changes && !meta.prepared && (m.citations.some((c) => c.noteId) ? <SourceList citations={m.citations} title={title} /> : !meta.removed && !meta.outside?.some((u) => u.outcome === 'done') && <p className="mt-2 text-[12px] text-ink-3">{t('chat.noSources')}</p>)}
      {!writing && m.content && meta.read && meta.read.full < meta.read.total && <p className="mt-1 text-[12px] text-ink-3">{t('chat.read', { n: meta.read.full, total: meta.read.total })}</p>}
      {!writing && m.content && meta.shortened && <p className="mt-1 text-[12px] break-words text-ink-3">{t('chat.shortened', { n: meta.shortened.length, names: meta.shortened.join(', ') })}</p>}
      {!writing && (
        <div className={cx('mt-1 -ml-1.5 flex', !last && 'opacity-0 group-hover/reply:opacity-100 focus-within:opacity-100')}>
          {m.content && <IconButton size={14} icon={Copy} label={t('common.copy')} onClick={copy} />}
          {m.content && noteId && <IconButton size={14} icon={NotebookPen} label={t('chat.insert')} onClick={() => void insert()} />}
          {last && <IconButton size={14} icon={RotateCcw} label={t('chat.retry')} onClick={onRetry} />}
        </div>
      )}
    </article>
  )
}

function SourceList({ citations, title }: { citations: Citation[]; title: (c: Citation) => string }) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-1 text-[12px] font-medium text-ink-2 hover:text-ink"><ChevronRight size={13} className={cx('transition-transform', open && 'rotate-90')} aria-hidden />{t('chat.sources', { n: citations.filter((c) => c.noteId).length })}</button>
      {open && <ol className="mt-1.5 space-y-1">{citations.map((c, i) => c.noteId && (
        <li key={i}><button type="button" onClick={() => openSource(c)} className="flex w-full gap-2 rounded-lg px-2 py-1.5 text-left text-[12px]/4 hover:bg-fill">
          <span className="font-semibold text-accent">{i + 1}</span><span className="min-w-0 flex-1"><span className="block truncate font-medium">{title(c)}{c.startMs !== null && <span className="ml-1.5 font-normal text-ink-3 tabular-nums">{clock(c.startMs)}</span>}</span><span className="mt-0.5 line-clamp-2 text-ink-2">{said(c, t) || t('chat.source.empty')}</span></span>
        </button></li>))}</ol>}
    </div>
  )
}
