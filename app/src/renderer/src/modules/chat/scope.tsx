import { useState } from 'react'
import { Check, ChevronRight, FileText, Folder, Library, User } from 'lucide-react'
import type { ChatScope } from '@shared/types'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { cx, Input, Popover } from '../../ui'
import { chat, useNames, useReach } from './live'

const ICON = { all: Library, folder: Folder, person: User, company: User, note: FileText, notes: FileText } as const
export function useScopeName(scope: ChatScope): string {
  const { t } = useT()
  const names = useNames(scope, []), reach = useReach(scope)
  if (scope.kind === 'all') return t('chat.scope.all')
  // a note in the trash still has its name
  if (reach?.gone && scope.kind !== 'note') return t('chat.scope.gone')
  if (scope.kind === 'notes') return reach ? t('chat.scope.some', { n: reach.total }) : '…'
  return !names ? '…' : names.scope === null ? t('chat.scope.gone') : names.scope || t('common.untitled')
}

/** What the conversation is about: everything, a folder, a person or one note. */
export function ScopePicker({ scope, onChange }: { scope: ChatScope; onChange: (s: ChatScope) => void }) {
  const { t, lang } = useT()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const name = useScopeName(scope)
  const q = useQuery(open ? `scopes:${text}` : null, () => chat.scopes({ query: text }))
  const Icon = ICON[scope.kind]
  const pick = (s: ChatScope) => { setOpen(false); setText(''); onChange(s) }
  const same = (s: ChatScope) => JSON.stringify(s) === JSON.stringify(scope)
  const item = (s: ChatScope, label: string, detail: string) => { const I = ICON[s.kind]; return <button key={JSON.stringify(s)} type="button" aria-pressed={same(s)} onClick={() => pick(s)} className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-fill"><I size={14} className="shrink-0 text-ink-2" aria-hidden /><span className="min-w-0 flex-1 truncate">{label}</span>{same(s) ? <Check size={14} aria-hidden /> : <span className="text-[11px] text-ink-3">{detail}</span>}</button> }
  return (
    <Popover open={open} onOpenChange={setOpen} className="w-80" trigger={<button type="button" aria-label={`${t('chat.scope')}: ${name}`} className="inline-flex h-7 max-w-52 min-w-0 items-center gap-1.5 rounded-full px-2 text-[12px] text-ink-2 hover:bg-fill hover:text-ink"><Icon size={13} className="shrink-0" aria-hidden /><span className="truncate">{name}</span></button>}>
      <Input autoFocus aria-label={t('chat.scope.find')} placeholder={t('chat.scope.find')} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="mt-2 max-h-80 overflow-y-auto">
        {!text && item({ kind: 'all' }, t('chat.scope.all'), '')}
        {(['folder', 'person', 'note'] as const).map((kind) => {
          const found = (q.data ?? []).filter((c) => c.scope.kind === kind)
          return found.length > 0 && <div key={kind}><p className="px-2 pt-2 pb-1 text-[11px] font-medium text-ink-3">{t(`chat.scope.${kind}`)}</p>{found.map((c) => item(c.scope, c.name || t('common.untitled'), kind === 'note' ? new Date(Number(c.detail)).toLocaleDateString(lang, { day: 'numeric', month: 'short' }) : c.detail))}</div>
        })}
        {text && q.data?.length === 0 && <p className="p-2 text-[12px] text-ink-2">{t('chat.scope.none')}</p>}
      </div>
    </Popover>
  )
}

/** Which notes the next question looks at, always in view over the box: how many, the newest by name, and all of them when opened. */
export function Reached({ scope }: { scope: ChatScope }) {
  const { t, lang } = useT()
  const [open, setOpen] = useState(false)
  const reach = useReach(scope)
  const title = (n: { title: string }) => n.title || t('common.untitled')
  const { gone, total, notes } = reach ?? { gone: false, total: 0, notes: [] }
  const names = notes.slice(0, 2).map(title).join(', ') + (total > 2 ? ` ${t('chat.reach.more', { n: total - 2 })}` : '')
  const nothing = gone ? t(scope.kind === 'note' ? 'error.chat_note_trashed' : 'chat.reach.gone') : t('chat.reach.none')
  return (
    <div className="mb-1.5">
      {/* always there, so a change of what it says is read out */}
      <div role="status" className="min-h-5 text-left text-[12px]/5 text-ink-2">{total ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1 rounded-lg px-1 text-left hover:text-ink">
        <ChevronRight size={13} className={cx('shrink-0 transition-transform', open && 'rotate-90')} aria-hidden /><span className="shrink-0 font-medium">{t(scope.kind === 'all' ? 'chat.reach.all' : 'chat.reach', { n: total })}:</span> <span className="min-w-0 truncate">{names}</span>
      </button> : reach && <p className="px-2">{nothing}</p>}</div>
      {open && total > 0 && <div tabIndex={0} role="region" aria-label={t('chat.reach.list')} className="mt-1 max-h-48 overflow-y-auto rounded-xl border border-line px-3 py-2 text-left text-[12px]/5">
        <ul>{notes.map((n) => <li key={n.id} className="flex gap-3"><span className="min-w-0 flex-1 truncate">{title(n)}</span><time className="shrink-0 text-ink-3">{new Date(n.at).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' })}</time></li>)}</ul>
        {total > notes.length && <p className="mt-1 text-ink-3">{t('chat.reach.older', { n: total - notes.length })}</p>}
      </div>}
    </div>
  )
}
