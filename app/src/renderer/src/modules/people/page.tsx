import { useEffect, useId, useRef, useState } from 'react'
import { Building2, Plus, Users } from 'lucide-react'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract, type CompanyItem, type PersonItem } from '@shared/contracts/people'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go, queryOf, useRouter } from '../../core/router'
import { Avatar, Button, cx, Dialog, Empty, Input, Page, Select, Spinner, toastError } from '../../ui'
import { Tabs } from '../../ui/tabs'
import { firstRows } from './rows'
import { CompanyForm, day, people, PersonForm } from './shared'

const STEP = 60
const TABS = ['people', 'companies'] as const

export function PeoplePage() {
  const { t } = useT()
  const tab = queryOf(useRouter((s) => s.path)).get('tab') === 'companies' ? 'companies' : 'people'
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'recent' | 'name'>('recent')
  const [adding, setAdding] = useState(false)
  const show = (next: (typeof TABS)[number]) => go(next === 'people' ? '/people' : '/people?tab=companies', { replace: true })
  return (
    <Page title={t('people.title')} actions={<Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>{t(tab === 'people' ? 'people.addPerson' : 'people.addCompany')}</Button>}>
      <Tabs id="people-tab" label={t('people.views')} value={tab} onChange={show} className="mb-3 w-fit" options={TABS.map((v) => ({ value: v, label: t(`people.tab.${v}`) }))} />
      <div className="mb-3 flex gap-2">
        <Input type="search" aria-label={t('common.search')} placeholder={t(`people.search.${tab}`)} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} />
        <Select label={t('people.sort')} value={sort} onChange={setSort} className="shrink-0" options={(['recent', 'name'] as const).map((v) => ({ value: v, label: t(`people.sort.${v}`) }))} />
      </div>
      <div role="tabpanel" aria-labelledby={`people-tab-${tab}`}>
        {tab === 'people' ? <><Duplicates /><People query={query} sort={sort} /></> : <Companies query={query} sort={sort} />}
      </div>
      {adding && (tab === 'people'
        ? <PersonForm onClose={() => setAdding(false)} onSaved={(p) => { setAdding(false); go(`/person/${p.id}`) }} />
        : <CompanyForm onClose={() => setAdding(false)} onSaved={(c) => { setAdding(false); go(`/company/${c.id}`) }} />)}
    </Page>
  )
}

/** Keeps the rows already loaded while searching, sorting or loading more, so the page never jumps. */
function useRows<T>(key: string, query: string, sort: 'recent' | 'name', load: (input: { query: string; sort: 'recent' | 'name'; offset: number; limit: number }) => Promise<{ items: T[]; total: number }>) {
  const [wanted, setWanted] = useState({ query, sort, limit: STEP })
  if (wanted.query !== query || wanted.sort !== sort) setWanted({ query, sort, limit: STEP })
  const q = useQuery(key, () => firstRows(wanted.limit, (page) => load({ query: wanted.query, sort: wanted.sort, ...page })))
  useEffect(() => q.reload(), [wanted]) // eslint-disable-line react-hooks/exhaustive-deps
  useEvent(peopleContract, 'changed', q.reload)
  useEvent(notesContract, 'changed', q.reload)
  const more = !!q.data && q.data.items.length < q.data.total
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more || !end.current) return
    const seen = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { seen.disconnect(); setWanted((w) => ({ ...w, limit: w.limit + STEP })) } }, { rootMargin: '200px' })
    seen.observe(end.current)
    return () => seen.disconnect()
  }, [more, q.data])
  return { data: q.data, loading: q.loading, sentinel: more ? <div ref={end} className="flex justify-center py-3"><Spinner /></div> : null }
}

function People({ query, sort }: { query: string; sort: 'recent' | 'name' }) {
  const { t } = useT()
  const q = useRows<PersonItem>('people', query, sort, (i) => people.list(i))
  if (!q.data) return q.loading ? <Spinner /> : null
  if (!q.data.items.length) return <Empty icon={Users} title={t(query ? 'people.nothing' : 'people.empty')} body={query ? undefined : t('people.empty.body')} />
  return (
    <>
      <ul aria-label={t('people.tab.people')}>{q.data.items.map((p) => (
        <ItemRow key={p.id} path={`/person/${p.id}`} name={p.name} me={p.isMe} detail={[p.companyName, p.jobTitle].filter(Boolean).join(' · ') || p.email} notes={p.notes} last={p.lastMeeting} />
      ))}</ul>
      {q.sentinel}
    </>
  )
}

function Companies({ query, sort }: { query: string; sort: 'recent' | 'name' }) {
  const { t } = useT()
  const q = useRows<CompanyItem>('companies', query, sort, (i) => people.companies(i))
  if (!q.data) return q.loading ? <Spinner /> : null
  if (!q.data.items.length) return <Empty icon={Building2} title={t(query ? 'people.nothing' : 'people.noCompanies')} body={query ? undefined : t('people.noCompanies.body')} />
  return (
    <>
      <ul aria-label={t('people.tab.companies')}>{q.data.items.map((c) => (
        <ItemRow key={c.id} path={`/company/${c.id}`} name={c.name} detail={[c.domain, t('people.count', { n: c.people })].filter(Boolean).join(' · ')} notes={c.notes} last={c.lastMeeting} />
      ))}</ul>
      {q.sentinel}
    </>
  )
}

function ItemRow({ path, name, me, detail, notes, last }: { path: string; name: string; me?: boolean; detail: string | null; notes: number; last: number | null }) {
  const { t, lang } = useT()
  return (
    <li>
      <button type="button" onClick={() => go(path)} className="flex min-h-13 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-fill">
        <Avatar name={name} size={30} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}{me && <span className="ml-1.5 text-[12px] font-normal text-ink-3">{t('common.me')}</span>}</span>
          {detail && <span className="block truncate text-[12px] text-ink-2">{detail}</span>}
        </span>
        <span className="shrink-0 text-right text-[12px] text-ink-3">
          <span className="block">{t('people.notes', { n: notes })}</span>
          {last !== null && <time className="block" dateTime={new Date(last).toISOString()}>{day(last, lang)}</time>}
        </span>
      </button>
    </li>
  )
}

function Duplicates() {
  const { t } = useT()
  const q = useQuery('duplicates', () => people.duplicates())
  useEvent(peopleContract, 'changed', q.reload)
  useEvent(notesContract, 'changed', q.reload)
  const [review, setReview] = useState(false)
  const groups = q.data ?? []
  if (review && !groups.length) setReview(false)
  if (!groups.length) return null
  return (
    <div role="status" className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-tint px-4 py-2 text-[13px]">
      <span>{t('people.duplicates', { n: groups.length })}</span>
      <Button size="sm" onClick={() => setReview(true)}>{t('people.review')}</Button>
      {review && (
        <Dialog open onClose={() => setReview(false)} title={t('people.review.title')} description={t('people.review.body')} width={560}>
          <div className="space-y-3">{groups.slice(0, 20).map((g) => <Group key={g.map((p) => p.id).join()} group={g} />)}</div>
        </Dialog>
      )}
    </div>
  )
}

function Group({ group }: { group: PersonItem[] }) {
  const { t } = useT()
  const warning = useId()
  const [chosen, setChosen] = useState(group[0]!.id)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const act = (run: () => Promise<unknown>) => { setBusy(true); run().catch(toastError).finally(() => setBusy(false)) }
  const name = group[0]!.name
  return (
    <fieldset className="rounded-xl border border-line p-3">
      <legend className="px-1 text-[13px] font-medium">{name}</legend>
      {group.map((p) => (
        <label key={p.id} className="flex items-center gap-2.5 py-1 text-[13px]">
          <input type="radio" name={`keep-${group[0]!.id}`} checked={chosen === p.id} onChange={() => setChosen(p.id)} className="accent-accent" />
          <span className="min-w-0 flex-1 truncate">{p.email ?? t('people.noEmail')}{p.companyName && <span className="text-ink-3"> · {p.companyName}</span>}</span>
          <span className="shrink-0 text-[12px] text-ink-3">{t('people.notes', { n: p.notes })}</span>
        </label>
      ))}
      {asking ? (
        <div role="group" aria-label={t('people.merge.named', { name })} className="mt-2">
          <p id={warning} className="text-[13px] text-ink-2">{t('people.merge.confirm.person')}</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy} autoFocus aria-describedby={warning} onClick={() => setAsking(false)}>{t('common.cancel')}</Button>
            <Button size="sm" variant="primary" disabled={busy} aria-describedby={warning} onClick={() => act(() => people.merge({ keep: chosen, remove: group.map((p) => p.id).filter((id) => id !== chosen) }))}>{t('people.merge')}</Button>
          </div>
        </div>
      ) : <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} aria-label={t('people.keepSeparate.named', { name })} onClick={() => act(() => people.keepSeparate({ ids: group.map((p) => p.id) }))}>{t('people.keepSeparate')}</Button>
        <Button size="sm" variant="primary" disabled={busy} aria-label={t('people.merge.named', { name })} onClick={() => setAsking(true)}>{t('people.merge')}…</Button>
      </div>}
    </fieldset>
  )
}
