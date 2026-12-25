import { useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { FileText, User } from 'lucide-react'
import { libraryContract } from '@shared/contracts/library'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { mentionName, personHref } from '@shared/mentions'
import { noteHref } from '@shared/sources'
import { fold, matches } from '@shared/text'
import type { NoteSummary, PersonRef } from '@shared/types'
import { client } from '../../../core/api'
import { useT } from '../../../core/i18n'
import { cx, toastError } from '../../../ui'
import type { Linked, LinkListView } from './link-list'

const notes = client(notesContract), library = client(libraryContract), people = client(peopleContract)
const ROW = 32, MOST = 8, WIDTH = 320

/** Words by how they start; signs and emoji by being there. */
const titled = (title: string, q: string): boolean => matches(title, q) || fold(title).includes(fold(q))
/** The latest notes, or those found by what was typed, with the ones found by their title first. */
async function findNotes(query: string, noteId: string): Promise<NoteSummary[]> {
  const q = query.trim()
  if (q && !/[\p{L}\p{N}]/u.test(q)) return (await notes.list({ limit: 200 })).filter((n) => n.id !== noteId && titled(n.title, q)).slice(0, MOST)
  const found = q ? (await library.search({ query: q, limit: 30 })).map((h) => h.note) : await notes.list({ limit: MOST + 1 })
  const others = found.filter((n) => n.id !== noteId)
  return [...others.filter((n) => titled(n.title, q)), ...others.filter((n) => !titled(n.title, q))].slice(0, MOST)
}

type Keys = Ref<{ key(e: KeyboardEvent): boolean }>
interface Shown { view: LinkListView; /** where the caret is, so a screen reader hears the option */ text: HTMLElement; ref: Keys }

/** The list opened by typing "[[". */
export function NoteLinkMenu({ noteId, ...shown }: Shown & { noteId: string }) {
  const { t, lang } = useT()
  const name = (n: NoteSummary) => n.title.trim() || t('common.untitled')
  return (
    // one or two letters say nothing yet: the search takes them as they are
    <LinkMenu<NoteSummary> {...shown} label={t('editor.noteLink')} none={t('editor.noteLink.none')} find={(q) => findNotes(q, noteId)} sure={(n, q) => titled(n.title, q)} whole={/[\p{L}\p{N}]{3}$/u}
      link={(n) => ({ href: noteHref(n.id), text: name(n) })}
      row={(n) => <>
        <FileText size={15} className="shrink-0 text-ink-2" aria-hidden /><span className="min-w-0 flex-1 truncate">{name(n)}</span>
        <span className="shrink-0 text-[12px] text-ink-3">{new Date(n.startedAt ?? n.createdAt).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</span>
      </>} />
  )
}

interface Someone { id: string; name: string; email: string | null; here: boolean }
/** Those in the note first, then the others by how recent their last meeting is. */
async function findPeople(query: string, here: PersonRef[]): Promise<Someone[]> {
  const q = query.trim(), known = (p: { id: string; name: string; email: string | null }, here: boolean): Someone => ({ id: p.id, name: p.name, email: p.email, here })
  const inNote = here.filter((p) => matches(`${p.name} ${p.email ?? ''}`, q)).toSorted((a, b) => Number(a.isMe) - Number(b.isMe))
  if (inNote.length >= MOST) return inNote.slice(0, MOST).map((p) => known(p, true))
  const { items } = await people.list({ query: q, limit: MOST + inNote.length })
  // a company finds people too, also those in the note
  const others = items.filter((p) => !inNote.some((h) => h.id === p.id)).map((p) => known(p, here.some((h) => h.id === p.id)))
  return [...inNote.map((p) => known(p, true)), ...others.filter((p) => p.here), ...others.filter((p) => !p.here)].slice(0, MOST)
}
/** The list opened by typing "@". */
export function MentionMenu({ here, ...shown }: Shown & { here: PersonRef[] }) {
  const { t } = useT()
  return (
    <LinkMenu<Someone> {...shown} label={t('editor.mention')} none={t('editor.mention.none')} find={(q) => findPeople(q, here)} sure={(p, q) => !q || matches(mentionName(p), q)} whole={/\S$/}
      link={(p) => ({ href: personHref(p.id), text: mentionName(p) || t('common.untitled') })}
      row={(p) => <>
        <User size={15} className="shrink-0 text-ink-2" aria-hidden /><span className="max-w-[60%] shrink-0 truncate">{mentionName(p) || p.email}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2">{p.email}</span>
        {p.here && <span className="shrink-0 text-[12px] text-ink-2">{t('editor.mention.here')}</span>}
      </>} />
  )
}

/**
 * The list opened by typing. The caret stays in the text; arrows, Enter and Escape reach the list through `ref`. The person may be
 * writing those signs and nothing else, so Enter and Tab are only taken for one that is `sure` or was reached with the arrows.
 */
function LinkMenu<T extends { id: string }>({ view, text, ref, ...o }: Shown & {
  label: string; none: string; find(query: string): Promise<T[]>
  /** what was typed is clearly this one */
  sure(item: T, query: string): boolean
  /** what was typed so far is enough to say that nothing has it */
  whole: RegExp; link(item: T): Linked; row(item: T): ReactNode
}) {
  interface Found { query: string; items: T[]; at: number }
  const [found, setFound] = useState<Found | null>(null)
  /** the same, but known at once: a key can come after the results and before a busy page has drawn them */
  const newest = useRef<Found | null>(null)
  const show = (next: Found) => { newest.current = next; setFound(next) }
  /** Marks one of those on the screen, in the results that may be about to replace them. */
  const mark = (id: string) => {
    const all = newest.current!
    // one that the newer results no longer have marks nothing, so that Enter never takes another
    show({ ...all, at: all.items.findIndex((x) => x.id === id) })
  }
  const searching = useRef(false)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  /** Enter or Tab pressed before the results of what was typed arrive */
  const held = useRef<'Enter' | 'Tab' | null>(null)
  /** the one reached with the arrows for what is typed now: newer results do not take the choice away */
  const chosen = useRef<{ query: string; id: string } | null>(null)
  const now = useRef(view)
  useEffect(() => { now.current = view })
  const pick = (item: T) => now.current.pick(o.link(item))
  /** Gives the text the key that was held, once it is clear that no link was meant. */
  const release = () => { const key = held.current; held.current = null; if (key) now.current.passOn(key) }
  // words after a whole one that nothing has are just text
  const given = !!found && !found.items.length && o.whole.test(found.query) && view.query.startsWith(`${found.query} `)
  useEffect(() => {
    if (given) { release(); return }
    let old = false
    searching.current = true
    const timer = setTimeout(() => {
      o.find(view.query).then((items) => {
        if (old) return
        searching.current = false
        const first = items[0] && o.sure(items[0], view.query.trim()) ? 0 : -1
        const kept = chosen.current?.query === view.query ? items.findIndex((x) => x.id === chosen.current?.id) : -1
        show({ query: view.query, items, at: kept < 0 ? first : kept })
        if (held.current && first === 0) { held.current = null; pick(items[0]!) } else release()
      }, (e) => { if (!old) { searching.current = false; toastError(e); release() } })
    }, view.query ? 120 : 0)
    return () => { old = true; clearTimeout(timer) }
  }, [view.query, given]) // eslint-disable-line react-hooks/exhaustive-deps
  const items = found?.items ?? [], at = found?.at ?? -1
  const open = !!view.rect && !!found && !given
  const active = open && items[at] ? `${id}${at}` : null
  useEffect(() => {
    if (!open) return
    text.setAttribute('aria-controls', id)
    if (active) text.setAttribute('aria-activedescendant', active)
    return () => { text.removeAttribute('aria-controls'); text.removeAttribute('aria-activedescendant') }
  }, [text, id, open, active])
  useEffect(() => { list.current?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: 'nearest' }) }, [at])
  useImperativeHandle(ref, () => ({
    key(e) {
      if (/^(Shift|Control|Alt|AltGraph|Meta)$/.test(e.key)) return false
      // the person went on writing: what they pressed first comes first
      if (held.current) { release(); return false }
      if (given || e.ctrlKey || e.altKey || e.metaKey) return false
      const move = (by: number) => {
        if (!items.length) return false
        const to = at < 0 ? (by > 0 ? 0 : items.length - 1) : (at + by + items.length) % items.length
        chosen.current = { query: view.query, id: items[to]!.id }
        mark(items[to]!.id)
        return true
      }
      if (e.key === 'ArrowDown') return move(1)
      if (e.key === 'ArrowUp') return move(-1)
      if ((e.key !== 'Enter' && e.key !== 'Tab') || e.shiftKey) return false
      const all = newest.current
      if (all?.query !== view.query && chosen.current?.query !== view.query) {
        // a search that failed has no answer to wait for
        if (searching.current) held.current = e.key
        return searching.current
      }
      const item = all?.items[all.at]
      if (item) pick(item)
      return !!item
    },
  }))
  if (!view.rect || !found || given) return null
  const height = Math.max(1, items.length) * ROW + 8
  const above = view.rect.bottom + 6 + height > window.innerHeight && view.rect.top - 6 - height > 0
  return createPortal(
    <div ref={list} id={id} role="listbox" data-menu aria-label={o.label} style={{ left: Math.max(8, Math.min(view.rect.left, window.innerWidth - WIDTH - 10)), top: above ? view.rect.top - 6 - height : view.rect.bottom + 6, width: WIDTH }}
      className="fixed z-50 rounded-xl border border-line bg-elevated p-1 shadow-pop">
      {!items.length && <p role="status" className="px-2 py-1.5 text-[13px] text-ink-2">{o.none}</p>}
      {items.map((item, k) => (
        <div key={item.id} id={`${id}${k}`} data-at={k} role="option" aria-selected={k === at} onMouseDown={(e) => { e.preventDefault(); pick(item) }} onMouseMove={() => { if (k !== at) mark(item.id) }}
          className={cx('flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px]', k === at && 'bg-fill')}>
          {o.row(item)}
        </div>
      ))}
    </div>, document.body)
}
