import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CalendarDays, FolderClosed, Search as SearchIcon, Tag as TagIcon, User, X, type LucideIcon } from 'lucide-react'
import { libraryContract, MOST_QUERY, type SearchHit } from '@shared/contracts/library'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract, type CompanyItem, type PersonItem } from '@shared/contracts/people'
import { clock } from '@shared/text'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go, queryOf, useRouter } from '../../core/router'
import { Button, cx, Empty, Input, Page, Select, Spinner, toastError } from '../../ui'
import { Picker } from '../../ui/picker'
import { noteAt } from './addresses'
import { dayLabel } from './days'
import { folderIcon } from './icons'
import { Marked } from './marked'
import { periodRange, PERIODS, type Period } from './period'
import { tree, useLibrary } from './state'

const library = client(libraryContract), people = client(peopleContract)
type Param = 'q' | 'folder' | 'tag' | 'person' | 'company' | 'when' | 'from' | 'to'
const FILTERS: Param[] = ['folder', 'tag', 'person', 'company', 'when', 'from', 'to']
const FIRST = 30, MOST = 100

/** The search lives in the address, so going back from a note finds it as it was. */
export function SearchPage() {
  const { t } = useT()
  const params = queryOf(useRouter((s) => s.path))
  const { folders, tags, asked } = useLibrary()
  const [picking, setPicking] = useState<'folder' | 'tag' | 'person' | null>(null)
  const input = useRef<HTMLInputElement>(null), results = useRef<HTMLDivElement>(null)
  const get = (p: Param) => params.get(p) ?? ''
  const change = (next: Partial<Record<Param, string | null>>) => {
    const q = queryOf(useRouter.getState().path)
    for (const [k, v] of Object.entries(next)) if (v) q.set(k, v); else q.delete(k)
    go(`/search${q.size ? `?${q}` : ''}`, { replace: true })
  }
  const person = useQuery(get('person') || null, () => people.get({ id: get('person') }))
  const company = useQuery(get('company') || null, () => people.company({ id: get('company') }))
  const folder = folders.find((f) => f.id === get('folder')), tag = tags.find((x) => x.id === get('tag'))
  const when = (get('when') || 'any') as Period
  const filtered = FILTERS.some((f) => get(f))
  useEffect(() => { input.current?.focus() }, [asked])

  const steps = () => [input.current, ...results.current?.querySelectorAll<HTMLElement>('[data-result]') ?? []].filter((e) => e !== null)
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const all = steps(), at = all.indexOf(e.target as HTMLElement)
    const next = all[at + (e.key === 'ArrowDown' ? 1 : -1)]
    if (at < 0 || !next) return
    e.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' })
  }
  return (
    <Page title={t('library.search')}>
      <div onKeyDown={onKey}>
        <div className="relative"><SearchIcon size={15} className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input ref={input} type="search" aria-label={t('library.search')} placeholder={t('library.search.hint')} value={get('q')} maxLength={MOST_QUERY} onChange={(e) => change({ q: e.target.value })} className="!h-10 !rounded-xl !pl-9" /></div>
        <div role="group" aria-label={t('library.filters')} className="mt-3 mb-5 flex flex-wrap items-center gap-2">
          <Select label={t('library.when')} value={when} onChange={(v) => change({ when: v === 'any' ? null : v, from: null, to: null })} options={PERIODS.map((p) => ({ value: p, label: t(`library.when.${p}`) }))} className="!h-7 !rounded-full !text-[12px]" />
          {when === 'custom' && <span className="flex items-center gap-1.5 text-[12px] text-ink-2"><CalendarDays size={13} aria-hidden />
            <Input type="date" aria-label={t('library.from')} value={get('from')} max={get('to') || undefined} onChange={(e) => change({ from: e.target.value })} className="!h-7 !w-34 !text-[12px]" />-
            <Input type="date" aria-label={t('library.to')} value={get('to')} min={get('from') || undefined} onChange={(e) => change({ to: e.target.value })} className="!h-7 !w-34 !text-[12px]" /></span>}
          <Filter icon={User} label={t('library.person')} value={person.data?.name ?? company.data?.name} on={!!get('person') || !!get('company')} onOpen={() => setPicking('person')} onClear={() => change({ person: null, company: null })} />
          <Filter icon={folder ? folderIcon(folder.icon) : FolderClosed} label={t('library.folder')} value={folder?.name} on={!!get('folder')} onOpen={() => setPicking('folder')} onClear={() => change({ folder: null })} />
          <Filter icon={TagIcon} label={t('library.tag')} value={tag?.name} on={!!get('tag')} onOpen={() => setPicking('tag')} onClear={() => change({ tag: null })} />
          {filtered && <Button size="sm" variant="ghost" onClick={() => change(Object.fromEntries(FILTERS.map((f) => [f, null])))}>{t('library.clearFilters')}</Button>}
        </div>
        <div ref={results}><Results params={params} filtered={filtered} /></div>
      </div>
      {picking === 'folder' && <Picker title={t('library.findFolder')} empty={t('library.noneToChoose')} onClose={() => setPicking(null)} onPick={(id) => { setPicking(null); change({ folder: id }) }}
        items={tree(folders).map(({ folder: f, depth }) => ({ id: f.id, label: f.name, icon: folderIcon(f.icon), depth, checked: f.id === get('folder') }))} />}
      {picking === 'tag' && <Picker title={t('library.pickTag')} empty={t('library.noneToChoose')} onClose={() => setPicking(null)} onPick={(id) => { setPicking(null); change({ tag: id }) }}
        items={tags.map((x) => ({ id: x.id, label: x.name, icon: TagIcon, checked: x.id === get('tag') }))} />}
      {picking === 'person' && <PersonPicker onClose={() => setPicking(null)} onPick={(kind, id) => { setPicking(null); change({ person: null, company: null, [kind]: id }) }} />}
    </Page>
  )
}

function Filter({ icon: Icon, label, value, on, onOpen, onClear }: { icon: LucideIcon; label: string; value: string | undefined; on: boolean; onOpen: () => void; onClear: () => void }) {
  const { t } = useT()
  return (
    <span className={cx('inline-flex h-7 max-w-60 items-center rounded-full border text-[12px]', on ? 'border-transparent bg-tint text-ink' : 'border-line text-ink-2')}>
      <button type="button" aria-haspopup="dialog" aria-label={on ? `${label}: ${value ?? '…'}` : label} onClick={onOpen} className="flex h-full min-w-0 items-center gap-1.5 rounded-full px-2.5 hover:text-ink"><Icon size={13} aria-hidden /><span className="truncate">{on ? value ?? '…' : label}</span></button>
      {on && <button type="button" aria-label={t('library.clearFilter', { name: label })} onClick={onClear} className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-fill-hover"><X size={12} aria-hidden /></button>}
    </span>
  )
}

function PersonPicker({ onPick, onClose }: { onPick: (kind: 'person' | 'company', id: string) => void; onClose: () => void }) {
  const { t } = useT()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ people: PersonItem[]; companies: CompanyItem[] }>({ people: [], companies: [] })
  useEffect(() => {
    let current = true
    const query200 = query.slice(0, 200)
    Promise.all([people.list({ query: query200, limit: 30 }), people.companies({ query: query200, limit: 10 })]).then(([p, c]) => { if (current) setFound({ people: p.items, companies: c.items }) }, toastError)
    return () => { current = false }
  }, [query])
  return <Picker title={t('library.pickPerson')} empty={t('library.noneToChoose')} filter={false} query={query} onQuery={setQuery} onClose={onClose}
    items={[...found.people.map((p) => ({ id: `person:${p.id}`, label: p.name, group: t('library.people'), ...(p.companyName ? { hint: p.companyName } : {}) })), ...found.companies.map((c) => ({ id: `company:${c.id}`, label: c.name, group: t('library.companies') }))]}
    onPick={(key) => { const [kind, id] = key.split(':') as ['person' | 'company', string]; onPick(kind, id) }} />
}

function Results({ params, filtered }: { params: URLSearchParams; filtered: boolean }): ReactNode {
  const { t, lang } = useT()
  const text = (params.get('q') ?? '').trim().slice(0, MOST_QUERY)
  const key = new URLSearchParams([...params].map(([k, v]) => [k, v.trim()])).toString()
  const [limit, setLimit] = useState({ key, n: FIRST })
  const n = limit.key === key ? limit.n : FIRST
  const [state, setState] = useState<{ key: string; hits: SearchHit[]; limit: number } | null>(null)
  const [again, setAgain] = useState(0)
  useEvent(notesContract, 'changed', () => setAgain((x) => x + 1))
  useEffect(() => {
    if (!text && !filtered) return
    let current = true
    const p = new URLSearchParams(key), id = (name: string, as: string) => (p.get(name) ? { [as]: p.get(name)! } : {})
    const wait = setTimeout(() => {
      library.search({ query: text, limit: n, ...id('folder', 'folderId'), ...id('tag', 'tagId'), ...id('person', 'personId'), ...id('company', 'companyId'), ...periodRange((p.get('when') ?? 'any') as Period, p.get('from'), p.get('to')) })
        .then((hits) => { if (current) setState({ key, hits, limit: n }) }, (e) => { if (current) { setState({ key, hits: [], limit: n }); toastError(e) } })
    }, 100)
    return () => { current = false; clearTimeout(wait) }
  }, [key, text, filtered, n, again])
  if (!text && !filtered) return <Empty icon={SearchIcon} title={t('library.search.start')} body={t('library.search.startBody')} />
  if (!state) return <Spinner />
  const { hits } = state
  if (!hits.length) return state.key === key ? <Empty icon={SearchIcon} title={t('library.search.none')} body={t(filtered ? 'library.search.noneFiltered' : 'library.search.noneBody')} /> : <Spinner />
  return (
    <>
      <p role="status" className="mb-1 px-2.5 text-[12px] text-ink-3">{t(hits.length >= state.limit ? 'library.search.first' : 'library.search.count', { n: hits.length })}</p>
      <ul aria-label={t('library.search.results')} className={cx('transition-opacity', state.key !== key && 'opacity-60')}>
        {hits.map(({ note, snippet, passages }) => (
          <li key={note.id} className="mb-1.5">
            <button type="button" data-result onClick={() => go(noteAt(note.id))} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-fill">
              <span className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate font-medium">{note.title || t('common.untitled')}</span><time dateTime={new Date(note.createdAt).toISOString()} className="shrink-0 text-[12px] text-ink-3">{dayLabel(note.createdAt, lang)}</time></span>
              {snippet && <span className="mt-0.5 line-clamp-2 text-[13px] text-ink-2"><Marked text={snippet} /></span>}
              {!snippet && !passages.length && note.people.length > 0 && <span className="block truncate text-[12px] text-ink-2">{note.people.map((p) => p.name).join(', ')}</span>}
            </button>
            {passages.map((p) => (
              <button key={p.segmentId} type="button" data-result onClick={() => go(noteAt(note.id, p))} className="ml-2.5 flex w-[calc(100%-10px)] gap-2.5 rounded-lg border-l border-line-strong px-2.5 py-1 text-left text-[13px] text-ink-2 hover:bg-fill">
                <span className="shrink-0 text-[12px]/5 text-ink-3 tabular-nums">{clock(p.startMs)}</span><span className="line-clamp-2 min-w-0">{p.speaker && <span className="text-ink-3">{p.speaker}: </span>}<Marked text={p.snippet} /></span>
              </button>
            ))}
          </li>
        ))}
      </ul>
      {hits.length >= state.limit && state.limit < MOST && <div className="flex justify-center py-3"><Button onClick={() => setLimit({ key, n: MOST })}>{t('library.search.more')}</Button></div>}
    </>
  )
}
