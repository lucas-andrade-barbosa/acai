import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { NoteDetail } from '@shared/contracts/notes'
import { useT } from '../../../core/i18n'
import { modules } from '../../../core/registry'
import { cx } from '../../../ui'
import { matchSlash, slashItems, type SlashItem, type SlashView } from './slash'

export interface SlashMenuHandle { key(e: KeyboardEvent): boolean }
const ROW = 32, MAX = 320

/** The menu opened by typing "/". The caret stays in the text; arrows, Enter and Escape reach the menu through `ref`. */
export function SlashMenu({ view, note, text, onImage, onClose, ref }: { view: SlashView; note: NoteDetail; /** where the caret is, so a screen reader hears the option */ text: HTMLElement; onImage: () => void; onClose: () => void; ref: Ref<SlashMenuHandle> }) {
  const { t } = useT()
  const own = useMemo(() => slashItems({ image: onImage }), [onImage])
  // the list of features does not change while the app runs, so their hooks are always called in the same order
  const added = modules.flatMap((m) => m.useSlashEntries?.(note) ?? [])
  const name = (i: SlashItem): string => i.label ?? t(`editor.${i.id}`)
  const items = matchSlash([...own, ...added.map((e): SlashItem => ({ ...e, run: () => e.run() }))], view.query, name)
  const [picked, setPicked] = useState({ query: view.query, at: 0 })
  const at = picked.query === view.query ? Math.min(picked.at, items.length - 1) : 0
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const active = view.rect && items.length ? `${id}${items[at]!.id}` : null
  useEffect(() => {
    if (!active) return
    text.setAttribute('aria-controls', id)
    text.setAttribute('aria-activedescendant', active)
    return () => { text.removeAttribute('aria-controls'); text.removeAttribute('aria-activedescendant') }
  }, [text, id, active])
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: 'nearest' }) }, [at])
  useImperativeHandle(ref, () => ({
    key(e) {
      if (e.key === 'Escape') { onClose(); return true }
      if (!items.length) return false
      const move = (by: number) => { setPicked({ query: view.query, at: (at + by + items.length) % items.length }); return true }
      if (e.key === 'ArrowDown') return move(1)
      if (e.key === 'ArrowUp') return move(-1)
      if (e.key === 'Enter' || e.key === 'Tab') { view.pick(items[at]!); return true }
      return false
    },
  }))
  if (!view.rect || !items.length) return null
  const height = Math.min(MAX, items.length * ROW + 8)
  const above = view.rect.bottom + 6 + height > window.innerHeight && view.rect.top - 6 - height > 0
  return createPortal(
    <div ref={list} id={id} role="listbox" data-menu aria-label={t('editor.insert')} style={{ left: Math.min(view.rect.left, window.innerWidth - 250), top: above ? view.rect.top - 6 - height : view.rect.bottom + 6, maxHeight: MAX }}
      className="fixed z-50 w-60 overflow-y-auto rounded-xl border border-line bg-elevated p-1 shadow-pop">
      {items.map((i, k) => (
        <div key={i.id} id={`${id}${i.id}`} role="option" aria-selected={k === at} onMouseDown={(e) => { e.preventDefault(); view.pick(i) }} onMouseMove={() => { if (k !== at) setPicked({ query: view.query, at: k }) }}
          className={cx('flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px]', k === at && 'bg-fill')}><i.icon size={15} className="shrink-0 text-ink-2" aria-hidden /><span className="truncate">{name(i)}</span></div>
      ))}
    </div>, document.body)
}
