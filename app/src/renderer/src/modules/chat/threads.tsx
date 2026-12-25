import { useState } from 'react'
import { MessageCircle, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import type { ChatThread, Id } from '@shared/types'
import { useT } from '../../core/i18n'
import { Button, confirm, cx, Dialog, Field, Input, Menu, toastError } from '../../ui'
import { chat } from './live'

/** Past conversations, each with its menu. */
export function ThreadList({ threads, current, onOpen, onGone }: { threads: ChatThread[]; current?: Id | null; onOpen: (id: Id) => void; onGone?: (id: Id) => void }) {
  const { t, lang } = useT()
  const [naming, setNaming] = useState<{ id: Id; title: string } | null>(null)
  const remove = async (x: ChatThread) => {
    if (!await confirm({ title: t('chat.delete.ask'), body: t('chat.delete.body'), confirm: t('common.delete'), danger: true })) return
    try { await chat.remove({ id: x.id }); onGone?.(x.id) } catch (e) { toastError(e) }
  }
  const rename = async () => { try { await chat.rename(naming!); setNaming(null) } catch (e) { toastError(e) } }
  return (
    <>
      <ul>{threads.map((x) => (
        <li key={x.id} className="group/thread flex items-center rounded-lg hover:bg-fill">
          <button type="button" aria-current={x.id === current || undefined} onClick={() => onOpen(x.id)} className="flex h-9 min-w-0 flex-1 items-center gap-2.5 px-2 text-left text-[13px]">
            {x.pinned ? <Pin size={14} className="shrink-0 text-accent" aria-label={t('chat.pinned')} /> : <MessageCircle size={14} className="shrink-0 text-ink-3" aria-hidden />}<span className={cx('min-w-0 flex-1 truncate', x.id === current && 'font-medium')}>{x.title || t('common.untitled')}</span>
            <time className="shrink-0 text-[11px] text-ink-3">{new Date(x.updatedAt).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</time>
          </button>
          <Menu align="end" trigger={<button type="button" aria-label={t('chat.more', { title: x.title })} className="mr-1 inline-flex size-7 items-center justify-center rounded-lg text-ink-2 opacity-0 group-hover/thread:opacity-100 hover:bg-fill-hover focus-visible:opacity-100"><MoreHorizontal size={15} aria-hidden /></button>} items={[
            { label: t(x.pinned ? 'chat.unpin' : 'chat.pin'), icon: x.pinned ? PinOff : Pin, run: () => { chat.pin({ id: x.id, pinned: !x.pinned }).catch(toastError) } },
            { label: t('chat.rename'), icon: Pencil, run: () => setNaming({ id: x.id, title: x.title }) }, '-',
            { label: t('common.delete'), icon: Trash2, danger: true, run: () => void remove(x) },
          ]} />
        </li>))}</ul>
      {naming && <Dialog open width={400} title={t('chat.rename')} onClose={() => setNaming(null)} footer={<><Button variant="ghost" onClick={() => setNaming(null)}>{t('common.cancel')}</Button><Button variant="primary" disabled={!naming.title.trim()} onClick={() => void rename()}>{t('common.save')}</Button></>}>
        <Field label={t('chat.rename.label')}><Input autoFocus maxLength={200} value={naming.title} onChange={(e) => setNaming({ ...naming, title: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && naming.title.trim()) void rename() }} /></Field></Dialog>}
    </>
  )
}
