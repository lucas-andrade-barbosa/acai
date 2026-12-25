import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { CheckCheck, ExternalLink, FileText, FolderMinus, FolderPlus, RotateCcw, Sparkles, Star, StarOff, Tag as TagIcon, Trash2, X } from 'lucide-react'
import type { Folder, NoteSummary } from '@shared/types'
import { useT, type Lang } from '../../core/i18n'
import { isMac, keyLabel, mainKey } from '../../core/platform'
import { bulkActions } from '../../core/registry'
import { go } from '../../core/router'
import { Button, cx, Empty, IconButton, MenuItems, Spinner, type MenuEntry } from '../../ui'
import { useRecording } from '../recording/live'
import { byDay, dayLabel } from './days'
import { rowAfter } from './lists'
import { keepScroll, keptScroll, usePagedNotes, type NoteFilter } from './paged'
import { addToFolder, destroyNotes, openDialog, removeFromFolder, restoreNotes, setFavorite, trashNotes, useLibrary } from './state'

export const DRAG_NOTES = 'application/x-acai-notes'

/**
 * Notes grouped by day. Click or Enter opens; the box, Ctrl+Space or Ctrl+click selects; Shift+click and Shift+arrows select a run;
 * Ctrl+A selects what is loaded, Delete moves to the trash and Escape clears. On a Mac Ctrl is Cmd, but for Control+Space, as Cmd+Space
 * is Spotlight, and Cmd+Delete moves to the trash, as in Finder.
 */
export function NoteList({ filter, folder, empty }: { filter: NoteFilter; folder?: Folder; empty: { title: string; body?: string } }) {
  const { t, lang } = useT()
  const { key, rows, done, error, more } = usePagedNotes(filter)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [menuFor, setMenuFor] = useState<string[]>([])
  const favorites = useLibrary((s) => s.favorites)
  const anchor = useRef<string | null>(null), root = useRef<HTMLDivElement>(null), end = useRef<HTMLDivElement>(null)
  const list = useMemo(() => rows ?? [], [rows])
  const at = useMemo(() => new Map(list.map((n, i) => [n.id, i])), [list])
  // a note that left the list is no longer selected
  const selected = useMemo(() => (chosen.size && [...chosen].some((id) => !at.has(id)) ? new Set([...chosen].filter((id) => at.has(id))) : chosen), [chosen, at])
  const latest = useRef({ list, at, selected })
  useLayoutEffect(() => { latest.current = { list, at, selected } })
  /** the rows are on screen: a list that was empty, or not read yet, has nothing to scroll */
  const shown = !!rows?.length

  useLayoutEffect(() => {
    const box = root.current?.closest('.overflow-y-auto')
    if (!box || !shown) return
    box.scrollTop = keptScroll(key)
    const save = () => keepScroll(key, box.scrollTop)
    box.addEventListener('scroll', save, { passive: true })
    return () => box.removeEventListener('scroll', save)
  }, [key, shown])
  useEffect(() => {
    const mark = end.current
    if (!mark || done) return
    const seen = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) more() }, { rootMargin: '1200px' })
    seen.observe(mark)
    return () => seen.disconnect()
  }, [done, more, list.length])

  // the rows that went with a delete, and the one that takes the focus once they have left the list. When all went it is the first of the
  // rows that come next, or the message of the empty list
  const none = useRef<HTMLDivElement>(null)
  const [after, setAfter] = useState<{ gone: string[]; next: string | undefined } | null>(null)
  useLayoutEffect(() => {
    if (!after || after.gone.some((id) => at.has(id))) return
    const now = document.activeElement
    // not when the person has gone to type or click somewhere else meanwhile
    if (now === document.body || root.current?.contains(now)) (root.current?.querySelector<HTMLElement>(after.next ? `[data-note="${after.next}"]` : '[data-note]') ?? none.current)?.focus()
    setAfter(null)
  }, [after, at])

  const toggle = useCallback((id: string) => { anchor.current = id; setChosen((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next }) }, [])
  const extend = useCallback((to: string) => {
    const { list, at } = latest.current
    const a = at.get(anchor.current ?? to) ?? 0, b = at.get(to) ?? 0
    anchor.current ??= to
    setChosen(new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((n) => n.id)))
  }, [])
  const open = useCallback((e: MouseEvent, id: string) => {
    if (e.shiftKey) extend(id)
    else if (mainKey(e) || latest.current.selected.size) toggle(id)
    else go(`/note/${id}`)
  }, [extend, toggle])
  const focus = (i: number) => {
    const n = list[i]
    if (!n) return null
    const row = root.current?.querySelector<HTMLElement>(`[data-note="${n.id}"]`)
    row?.focus(); row?.scrollIntoView({ block: 'nearest' })
    return n.id
  }
  /** Moves to the trash, or deletes for good what is already there. */
  const remove = (ids: string[]) => {
    const from = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-row]')?.dataset.row
    const next = rowAfter(list.map((n) => n.id), new Set(ids), from)
    void (filter.trashed ? destroyNotes(ids) : trashNotes(ids)).then((gone) => { if (gone.length) setAfter({ gone, next }) })
  }
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input:not([type=checkbox])')) return
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row
    const i = id === undefined ? -1 : at.get(id) ?? -1
    const k = e.key.toLowerCase()
    const down = e.key === 'ArrowDown', up = e.key === 'ArrowUp'
    if ((down || up) && !mainKey(e) && !e.altKey) {
      e.preventDefault()
      if (e.shiftKey && id) anchor.current ??= id
      const next = focus(i < 0 ? 0 : i + (down ? 1 : -1))
      if (next && e.shiftKey) extend(next); else if (next && !selected.size) anchor.current = null
    } else if (e.key === ' ' && e.ctrlKey && id) { e.preventDefault(); toggle(id) }
    else if (k === 'a' && mainKey(e)) { e.preventDefault(); setChosen(new Set(list.map((n) => n.id))) }
    else if (e.key === 'Escape' && selected.size) { e.preventDefault(); setChosen(new Set()); anchor.current = null }
    else if ((e.key === 'Delete' || (isMac() && e.metaKey && e.key === 'Backspace')) && (selected.size || id)) { e.preventDefault(); remove(selected.size ? [...selected] : [id!]) }
    else if (e.key === 'Home' && id) { e.preventDefault(); focus(0) } else if (e.key === 'End' && id) { e.preventDefault(); focus(list.length - 1) }
  }

  /** Only a note in the folder itself can be taken out of it, not one listed because it is in a subfolder. */
  const inFolder = (ids: string[]): boolean => ids.some((id) => list[at.get(id) ?? -1]?.folderIds.includes(folder!.id))
  const entries = (ids: string[]): (MenuEntry | '-')[] => {
    if (filter.trashed) return [{ label: t('library.restore'), icon: RotateCcw, run: () => void restoreNotes(ids) }, { label: t('library.destroy'), icon: Trash2, danger: true, run: () => remove(ids) }]
    const starred = ids.length > 0 && ids.every((id) => favorites.some((f) => f.id === id))
    const own = bulkActions.filter((a) => a.when?.(ids) ?? true)
    return [
      ...(ids.length === 1 ? [{ label: t('library.open'), icon: ExternalLink, run: () => go(`/note/${ids[0]}`) }] : []),
      { label: t('library.addToFolder'), icon: FolderPlus, run: () => openDialog({ kind: 'add-to-folder', ids }) },
      { label: t('library.editTags'), icon: TagIcon, run: () => openDialog({ kind: 'tags', ids }) },
      starred ? { label: t('library.unfavorite'), icon: StarOff, run: () => void setFavorite(ids, false) } : { label: t('library.favorite'), icon: Star, run: () => void setFavorite(ids, true) },
      ...(folder && inFolder(ids) ? [{ label: t('library.removeFrom', { folder: folder.name }), icon: FolderMinus, run: () => void removeFromFolder(ids, folder) }] : []),
      ...(own.length ? ['-' as const, ...own.map((a) => ({ label: t(a.label), icon: a.icon, ...(a.danger ? { danger: true } : {}), run: () => a.run(ids) }))] : []),
      '-', { label: t('library.trash'), icon: Trash2, danger: true, shortcut: isMac() ? 'Ctrl+Delete' : 'Del', run: () => remove(ids) },
    ]
  }

  if (error) return <Empty icon={FileText} title={t('error.internal')} />
  if (!rows) return <Spinner />
  if (!rows.length) return <div ref={none} tabIndex={-1} className="outline-none"><Empty icon={filter.trashed ? Trash2 : FileText} title={empty.title} {...(empty.body ? { body: empty.body } : {})} /></div>
  const single = list.length > 0 && !filter.trashed
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={<div ref={root} onKeyDown={onKey} />} onContextMenu={(e) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row
        if (!id) { e.preventDefault(); (e as unknown as { preventBaseUIHandler?(): void }).preventBaseUIHandler?.(); return }
        setMenuFor(selected.has(id) ? [...selected] : [id])
      }}>
        {byDay(list).map(({ day, rows: some }) => (
          <section key={day} aria-label={dayLabel(day, lang)} className="mb-5 [content-visibility:auto]" style={{ containIntrinsicSize: `auto ${some.length * 52 + 28}px` }}>
            <h2 className="px-2 pb-1 text-[12px] font-medium text-ink-3">{dayLabel(day, lang)}</h2>
            <ul>{some.map((n) => <NoteRow key={n.id} note={n} lang={lang} on={selected.has(n.id)} busy={selected.size > 0} first={n.id === list[0]!.id} draggable={single} untitled={t('common.untitled')} choose={t('library.choose')} onOpen={open} onToggle={toggle} selection={latest} />)}</ul>
          </section>
        ))}
        <div ref={end} aria-hidden className="h-px" />
        {!done && <div className="flex justify-center py-3"><Spinner /></div>}
      </ContextMenu.Trigger>
      <ContextMenu.Portal><ContextMenu.Positioner className="z-50"><ContextMenu.Popup data-menu className="min-w-52 rounded-xl border border-line bg-elevated p-1 text-ink shadow-pop outline-none"><MenuItems items={entries(menuFor)} /></ContextMenu.Popup></ContextMenu.Positioner></ContextMenu.Portal>
      {selected.size > 0 && (
        <div role="toolbar" aria-label={t('library.selection')} className="fixed bottom-[calc(1.25rem+var(--toasts,0px))] left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-elevated py-1.5 pr-1.5 pl-4 shadow-pop">
          <span role="status" className="pr-2 text-[13px] whitespace-nowrap">{t('library.selected', { n: selected.size })}</span>
          <IconButton icon={CheckCheck} label={`${t('library.selectAll')} (${keyLabel('Ctrl+A')})`} onClick={() => setChosen(new Set(list.map((n) => n.id)))} />
          {filter.trashed ? <><Button size="sm" icon={RotateCcw} onClick={() => void restoreNotes([...selected])}>{t('library.restore')}</Button><Button size="sm" variant="danger" icon={Trash2} onClick={() => remove([...selected])}>{t('library.destroy')}</Button></> : <>
            <IconButton icon={FolderPlus} label={t('library.addToFolder')} onClick={() => openDialog({ kind: 'add-to-folder', ids: [...selected] })} />
            <IconButton icon={TagIcon} label={t('library.editTags')} onClick={() => openDialog({ kind: 'tags', ids: [...selected] })} />
            <IconButton icon={Star} label={t('library.favorite')} onClick={() => void setFavorite([...selected], true)} />
            {folder && inFolder([...selected]) && <IconButton icon={FolderMinus} label={t('library.removeFrom', { folder: folder.name })} onClick={() => void removeFromFolder([...selected], folder)} />}
            {bulkActions.filter((a) => a.when?.([...selected]) ?? true).map((a) => <IconButton key={a.id} icon={a.icon} label={t(a.label)} onClick={() => a.run([...selected])} />)}
            <IconButton icon={Trash2} label={t('library.trash')} onClick={() => remove([...selected])} />
          </>}
          <IconButton icon={X} label={t('library.clearSelection')} onClick={() => setChosen(new Set())} />
        </div>
      )}
    </ContextMenu.Root>
  )
}

const NoteRow = memo(function NoteRow({ note: n, lang, on, busy, first, draggable, untitled, choose, onOpen, onToggle, selection }: {
  note: NoteSummary; lang: Lang; on: boolean; busy: boolean; first: boolean; draggable: boolean; untitled: string; choose: string
  onOpen: (e: MouseEvent, id: string) => void; onToggle: (id: string) => void; selection: { current: { selected: ReadonlySet<string> } }
}) {
  const title = n.title || untitled
  /** red only for the note being recorded now: one cut short by a crash keeps its state until the person decides */
  const live = useRecording((s) => s.noteId === n.id)
  const people = n.people.filter((p) => !p.isMe)
  const names = people.slice(0, 3).map((p) => p.name).join(', ') + (people.length > 3 ? ` +${people.length - 3}` : '')
  return (
    <li data-row={n.id} draggable={draggable} onDragStart={(e) => { const s = selection.current.selected; e.dataTransfer.setData(DRAG_NOTES, JSON.stringify(s.has(n.id) ? [...s] : [n.id])); e.dataTransfer.effectAllowed = 'copy' }}
      className={cx('group relative flex items-center rounded-lg hover:bg-fill', on && 'bg-accent-soft hover:bg-accent-soft')}>
      <span className="relative ml-2 flex size-5 shrink-0 items-center justify-center text-ink-3">
        {n.status === 'recording' || n.status === 'paused' ? <span className={cx('size-2 rounded-full', live ? 'bg-rec' : 'bg-ink-3', 'group-hover:opacity-0', (on || busy) && 'opacity-0')} /> : <FileText size={16} aria-hidden className={cx('group-focus-within:opacity-0 group-hover:opacity-0', (on || busy) && 'opacity-0')} />}
        <input type="checkbox" tabIndex={-1} aria-label={`${choose}: ${title}`} checked={on} onChange={() => {}} onClick={(e) => { e.stopPropagation(); if (e.shiftKey) onOpen(e, n.id); else onToggle(n.id) }} className={cx('absolute size-4 accent-(--accent) opacity-0 group-focus-within:opacity-100 group-hover:opacity-100', (on || busy) && 'opacity-100')} />
      </span>
      <button type="button" data-note={n.id} tabIndex={first ? 0 : -1} onClick={(e) => onOpen(e, n.id)} className="flex min-h-12 min-w-0 flex-1 focus-visible:-outline-offset-2 items-center gap-3 rounded-lg px-2.5 py-1.5 text-left">
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{title}</span>{names && <span className="block truncate text-[12px] text-ink-2">{names}</span>}</span>
        {n.hasAi && <Sparkles size={13} className="shrink-0 text-ink-3" aria-hidden />}
        <time dateTime={new Date(n.createdAt).toISOString()} className="shrink-0 text-[12px] text-ink-3 tabular-nums">{new Date(n.createdAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}</time>
      </button>
    </li>
  )
})
