import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { ArrowRight, Building2, FileText, Search, User } from 'lucide-react'
import { create } from 'zustand'
import { libraryContract, MOST_QUERY, type SearchHit } from '@shared/contracts/library'
import { peopleContract, type CompanyItem, type PersonItem } from '@shared/contracts/people'
import { shortcutsContract } from '@shared/contracts/shortcuts'
import { matches } from '@shared/text'
import type { NoteSummary } from '@shared/types'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { commands, navItems, settingsPages } from '../../core/registry'
import { useQuery } from '../../core/query'
import type { Command } from '../../core/module'
import { keyLabel } from '../../core/platform'
import { go, useRouter } from '../../core/router'
import { dialogOpen, toastError } from '../../ui'
import { Picker, type PickerItem } from '../../ui/picker'
import { noteAt, preview, searchFor } from './addresses'
import { dayLabel } from './days'
import { folderIcon, Dot } from './icons'
import { Marked } from './marked'
import { chosenKeys, PALETTE, started } from './shortcuts'
import { notes, tree, useLibrary } from './state'

const library = client(libraryContract), people = client(peopleContract), keys = client(shortcutsContract)
export const usePalette = create<{ open: boolean }>(() => ({ open: false }))
export const openPalette = (): void => usePalette.setState({ open: true })

/** Opens the palette and starts every command that has a shortcut, whichever feature it belongs to. */
export function Shortcuts() {
  const open = usePalette((s) => s.open)
  const chosen = useQuery('library.keys', () => keys.list())
  useEvent(shortcutsContract, 'changed', chosen.reload)
  const all = useMemo(() => chosenKeys(commands, chosen.data ?? []), [chosen.data])
  // with the drawing, not after it: a page that shows the new keys must not still answer to the old ones
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const palette = usePalette.getState().open
      let command = started(all, e, useRouter.getState().path, palette ? 'palette' : dialogOpen() ? 'dialog' : null)
      if (command === undefined) return
      // a popover or a menu is no modal, and still keeps a key that would change the page under it
      if (!palette && command?.overPalette && document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) command = null
      // a key handled here does not reach the app's menu, which has some of the same ones; holding it down runs it once
      e.preventDefault()
      if (e.repeat || !command) return
      if (command.id === PALETTE) { usePalette.setState({ open: !palette }); return }
      if (palette) usePalette.setState({ open: false })
      command.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [all])
  return open ? <Palette commands={all} /> : null
}

interface Found { query: string; hits: SearchHit[]; people: PersonItem[]; companies: CompanyItem[] }
const NOTHING: Found = { query: '', hits: [], people: [], companies: [] }
type Entry = PickerItem & { run: () => void }

/** Commands, places, people and notes in one list. What is known at once comes first, so results arriving later never move it. */
function Palette({ commands }: { commands: Command[] }) {
  const { t, lang } = useT()
  const path = useRouter((s) => s.path)
  const { folders, tags } = useLibrary()
  const [query, setQuery] = useState('')
  const [recent, setRecent] = useState<NoteSummary[]>([])
  const [found, setFound] = useState(NOTHING)
  const q = query.trim()
  useEffect(() => { notes.list({ limit: 7 }).then(setRecent, toastError) }, [])
  useEffect(() => {
    if (!q) return
    let current = true
    const wait = setTimeout(() => {
      Promise.all([library.search({ query: q.slice(0, MOST_QUERY), limit: 8 }), people.list({ query: q.slice(0, 200), limit: 4 }), people.companies({ query: q.slice(0, 200), limit: 3 })])
        .then(([hits, p, c]) => { if (current) setFound({ query: q, hits, people: p.items, companies: c.items }) }, toastError)
    }, 80)
    return () => { current = false; clearTimeout(wait) }
  }, [q])

  const entries = useMemo<Entry[]>(() => {
    const note = (n: NoteSummary, { snippet, path }: { snippet?: string; path: string } = { path: noteAt(n.id) }): Entry => ({
      id: `n:${n.id}`, icon: FileText, group: t(q ? 'library.notes' : 'library.recent'), hint: dayLabel(n.createdAt, lang), run: () => go(path),
      label: <>{n.title || t('common.untitled')}{snippet && <span className="ml-2 text-ink-3"><Marked text={snippet} /></span>}</>,
    })
    const usable = commands.filter((c) => c.id !== PALETTE && (c.when?.(path) ?? true))
    const asEntry = (c: Command): Entry => ({ id: `c:${c.id}`, label: t(c.label), icon: c.icon ?? ArrowRight, group: t('library.commands'), run: c.run, ...(c.shortcut ? { hint: <kbd className="font-sans">{keyLabel(c.shortcut)}</kbd> } : {}) })
    if (!q) return [...recent.filter((n) => path.split('?')[0] !== `/note/${n.id}`).slice(0, 6).map((n) => note(n)), ...usable.map(asEntry)]
    const labels = new Set(usable.map((c) => t(c.label)))
    const places: Entry[] = [
      ...navItems.map((n) => ({ id: `p:${n.path}`, label: t(n.label), icon: n.icon, path: n.path })), ...settingsPages.map((s) => ({ id: `p:settings/${s.id}`, label: `${t('nav.settings')} › ${t(s.label)}`, icon: s.icon, path: `/settings/${s.id}` })),
    ].filter((p) => !labels.has(p.label) && matches(p.label, q)).map(({ path, ...p }) => ({ ...p, group: t('library.places'), run: () => go(path) }))
    const kept = [
      ...usable.filter((c) => matches(`${t(c.label)} ${c.keywords ?? ''}`, q)).slice(0, 5).map(asEntry), ...places.slice(0, 4),
      ...tree(folders).filter(({ folder }) => matches(folder.name, q)).slice(0, 4).map(({ folder: f }): Entry => ({ id: `f:${f.id}`, label: f.name, icon: folderIcon(f.icon), group: t('library.folders'), run: () => go(`/folder/${f.id}`) })),
      ...tags.filter((x) => matches(x.name, q)).slice(0, 3).map((x): Entry => ({ id: `t:${x.id}`, label: <span className="flex items-center gap-2.5"><span className="flex w-[15px] justify-center"><Dot tag={x} /></span>{x.name}</span>, group: t('library.tags'), run: () => go(`/tag/${x.id}`) })),
    ]
    const late = found.query === q ? found : NOTHING
    return [
      ...kept,
      ...late.people.map((p): Entry => ({ id: `u:${p.id}`, label: p.name, icon: User, group: t('library.people'), ...(p.companyName ? { hint: p.companyName } : {}), run: () => go(`/person/${p.id}`) })),
      ...late.companies.map((c): Entry => ({ id: `o:${c.id}`, label: c.name, icon: Building2, group: t('library.people'), run: () => go(`/company/${c.id}`) })),
      ...late.hits.map((h) => note(h.note, preview(h, q))),
      { id: 'all', label: t('library.searchAll', { query: q }), icon: Search, group: t('library.search'), run: () => go(searchFor(q)) },
    ]
  }, [q, recent, found, folders, tags, path, lang, commands]) // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => usePalette.setState({ open: false })
  return <Picker title={t('library.palette')} placeholder={t('library.palette.hint')} filter={false} query={query} onQuery={setQuery} width={640} items={entries} onClose={close}
    onPick={(id) => { close(); entries.find((e) => e.id === id)?.run() }} />
}
