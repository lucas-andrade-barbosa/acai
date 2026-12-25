import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Dialog as D } from '@base-ui/react/dialog'
import { Check, Plus, type LucideIcon } from 'lucide-react'
import { matches } from '@shared/text'
import { useT } from '../core/i18n'
import { cx, slipped } from './index'

export interface PickerItem { id: string; label: ReactNode; /** what typing is compared with; the label when it is text */ text?: string; icon?: LucideIcon; hint?: ReactNode; group?: string; checked?: boolean; depth?: number; /** shown whatever was typed */ always?: boolean }

/**
 * A search box over a list, for choosing one thing or ticking several. Arrows, Home, End and Enter work from the box.
 * `filter` is off when the caller already searched. With `create`, an unknown name can be made on the spot.
 */
export function Picker({ title, placeholder, items, onPick, onClose, query, onQuery, filter = true, create, empty, footer, width = 560 }: {
  title: string; placeholder?: string; items: PickerItem[]; onPick: (id: string) => void; onClose: () => void
  query?: string; onQuery?: (q: string) => void; filter?: boolean; create?: { label: (name: string) => string; run: (name: string) => void }; empty?: string; footer?: ReactNode; width?: number
}) {
  const { t } = useT()
  const base = useId()
  const [own, setOwn] = useState('')
  const typed = query ?? own
  const shown = useMemo(() => {
    const q = typed.trim()
    const found = filter && q ? items.filter((i) => i.always || matches(i.text ?? String(i.label), q)) : items
    const exact = found.some((i) => (i.text ?? String(i.label)).toLowerCase() === q.toLowerCase())
    return create && q && !exact ? [...found, { id: '+', label: create.label(q), icon: Plus } satisfies PickerItem] : found
  }, [items, typed, filter, create])
  const [picked, setPicked] = useState({ query: typed, at: 0 })
  const at = Math.max(0, Math.min(picked.query === typed ? picked.at : 0, shown.length - 1))
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { list.current?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: 'nearest' }) }, [at])
  const type = (q: string) => { if (query === undefined) setOwn(q); onQuery?.(q) }
  const pick = (i: PickerItem | undefined) => { if (!i) return; if (i.id === '+') { create!.run(typed.trim()); type('') } else onPick(i.id) }
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const move = (to: number) => { e.preventDefault(); if (shown.length) setPicked({ query: typed, at: (to + shown.length) % shown.length }) }
    if (e.key === 'ArrowDown') move(at + 1)
    else if (e.key === 'ArrowUp') move(at - 1)
    else if (e.key === 'PageDown') move(Math.min(at + 8, shown.length - 1))
    else if (e.key === 'PageUp') move(Math.max(at - 8, 0))
    else if (e.key === 'Enter') { e.preventDefault(); pick(shown[at]) }
  }
  return (
    <D.Root open onOpenChange={(o, why) => { if (!o && !slipped(why)) onClose() }}>
      <D.Portal>
        <D.Backdrop className="fixed inset-0 z-40 bg-black/35 transition-opacity duration-150 data-[starting-style]:opacity-0" />
        <D.Popup data-modal style={{ width: `min(92vw, ${width}px)` }} className="fixed top-[12vh] left-1/2 z-50 flex max-h-[min(70vh,calc(88vh-var(--toasts,0px)-0.5rem))] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-elevated shadow-pop outline-none">
          <D.Title className="sr-only">{title}</D.Title>
          <input autoFocus role="combobox" aria-expanded="true" aria-controls={`${base}-list`} aria-activedescendant={shown.length ? `${base}-${at}` : undefined} aria-label={title} placeholder={placeholder ?? title}
            value={typed} onChange={(e) => type(e.target.value)} onKeyDown={onKey} className="h-12 shrink-0 border-b border-line bg-transparent px-4 text-[14px] outline-none placeholder:text-ink-3" />
          <div ref={list} id={`${base}-list`} role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {!shown.length && <p role="status" className="px-3 py-6 text-center text-[13px] text-ink-2">{empty ?? t('common.noResults')}</p>}
            {shown.map((i, k) => (
              <div key={i.id} role="presentation">
                {i.group && i.group !== shown[k - 1]?.group && <p className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-ink-3">{i.group}</p>}
                <div id={`${base}-${k}`} data-at={k} role="option" aria-selected={k === at} aria-checked={i.checked} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)} onMouseMove={() => { if (k !== at) setPicked({ query: typed, at: k }) }}
                  style={{ paddingLeft: 10 + (i.depth ?? 0) * 16 }} className={cx('flex min-h-9 items-center gap-2.5 rounded-lg py-1.5 pr-2.5 text-[13px]', k === at && 'bg-fill')}>
                  {i.icon && <i.icon size={15} className="shrink-0 text-ink-2" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{i.label}</span>
                  {i.hint && <span className="shrink-0 text-[12px] text-ink-3">{i.hint}</span>}
                  {i.checked && <Check size={14} className="shrink-0 text-accent" aria-hidden />}
                </div>
              </div>
            ))}
          </div>
          {footer && <div className="shrink-0 border-t border-line px-4 py-2 text-[12px] text-ink-3">{footer}</div>}
        </D.Popup>
      </D.Portal>
    </D.Root>
  )
}
