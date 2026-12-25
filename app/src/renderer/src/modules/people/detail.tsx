import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Building2, FileText, Mail, Merge, MessageCircle, MoreHorizontal, Pencil, Trash2, UserCheck, UserX } from 'lucide-react'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import type { NoteSummary } from '@shared/types'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Avatar, Button, Chip, confirm, Dialog, Empty, Menu, Page, Spinner, Textarea, toastError } from '../../ui'
import { autosaveFor, pendingOf, type Autosave } from '../notes/autosave'
import { CompanyForm, day, open, people, PersonForm, Picker, type Option } from './shared'

const notes = client(notesContract)
const STEP = 30

export function PersonScreen({ params }: { params: Record<string, string> }) {
  const { t } = useT()
  const id = params.id!
  const q = useQuery(`person:${id}`, () => people.get({ id }))
  useEvent(peopleContract, 'changed', q.reload)
  useEvent(notesContract, 'changed', q.reload)
  const [editing, setEditing] = useState(false)
  if (q.error) return <Empty icon={UserX} title={t('error.person_not_found')} />
  const p = q.data
  if (!p) return <div className="p-8"><Spinner /></div>
  return (
    <Page>
      <Header name={p.name} badge={p.isMe ? t('common.me') : null} subtitle={p.jobTitle} onEdit={() => setEditing(true)} kind="person" id={id}
        search={async (query) => (await people.list({ query, limit: 9 })).items.filter((o) => o.id !== id).slice(0, 8).map((o) => ({ id: o.id, label: o.name, ...hint(o.email ?? o.companyName) }))}
        merge={(keep) => people.merge({ keep, remove: [id] })} remove={() => people.delete({ id })}>
        {p.companyId && <Chip icon={Building2} onClick={() => go(`/company/${p.companyId}`)}>{p.companyName}</Chip>}
        {p.email && <Chip icon={Mail} onClick={() => open(`mailto:${p.email}`)}>{p.email}</Chip>}
        {p.linkedin && <Chip onClick={() => open(p.linkedin!)}>LinkedIn</Chip>}
        <Chip icon={UserCheck} aria-pressed={p.isMe} active={p.isMe} onClick={() => people.setMe({ id, me: !p.isMe }).catch(toastError)}>{t('people.thisIsMe')}</Chip>
      </Header>
      {p.otherEmails.length > 0 && <p className="selectable mt-2 text-[12px] text-ink-3">{t('people.otherEmails', { emails: p.otherEmails.join(', ') })}</p>}
      <About key={`person:${id}:about`} name={`person:${id}:about`} value={p.about} save={(about) => people.save({ id, about })} />
      <Notes filter={{ personId: id }} />
      {editing && <PersonForm person={p} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </Page>
  )
}

export function CompanyScreen({ params }: { params: Record<string, string> }) {
  const { t } = useT()
  const id = params.id!
  const q = useQuery(`company:${id}`, () => people.company({ id }))
  const members = useQuery(`company-people:${id}`, () => people.list({ companyId: id, sort: 'name', limit: 500 }))
  const reload = () => { q.reload(); members.reload() }
  useEvent(peopleContract, 'changed', reload)
  useEvent(notesContract, 'changed', reload)
  const [editing, setEditing] = useState(false)
  if (q.error) return <Empty icon={Building2} title={t('error.company_not_found')} />
  const c = q.data
  if (!c) return <div className="p-8"><Spinner /></div>
  return (
    <Page>
      <Header name={c.name} badge={null} subtitle={null} onEdit={() => setEditing(true)} kind="company" id={id}
        search={async (query) => (await people.companies({ query, sort: 'name', limit: 9 })).items.filter((o) => o.id !== id).slice(0, 8).map((o) => ({ id: o.id, label: o.name, ...hint(o.domain) }))}
        merge={(keep) => people.mergeCompanies({ keep, remove: [id] })} remove={() => people.deleteCompany({ id })}>
        {c.domain && <Chip onClick={() => open(`https://${c.domain}`)}>{c.domain}</Chip>}
      </Header>
      <About key={`company:${id}:about`} name={`company:${id}:about`} value={c.about} save={(about) => people.saveCompany({ id, about })} />
      <section className="mt-7">
        <h2 className="text-[14px] font-semibold">{t('people.tab.people')}</h2>
        {!members.data?.items.length ? <p className="mt-2 text-[13px] text-ink-2">{t('people.company.nobody')}</p> : (
          <ul className="mt-2">{members.data.items.map((p) => (
            <li key={p.id}><button type="button" onClick={() => go(`/person/${p.id}`)} className="flex h-10 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-fill">
              <Avatar name={p.name} /><span className="truncate font-medium">{p.name}</span><span className="truncate text-[12px] text-ink-2">{p.jobTitle}</span>
              <span className="ml-auto shrink-0 text-[12px] text-ink-3">{t('people.notes', { n: p.notes })}</span>
            </button></li>
          ))}</ul>
        )}
      </section>
      <Notes filter={{ companyId: id }} />
      {editing && <CompanyForm company={c} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </Page>
  )
}

const hint = (text: string | null): { hint?: string } => (text ? { hint: text } : {})

function Header({ name, badge, subtitle, kind, id, onEdit, search, merge, remove, children }: {
  name: string; badge: string | null; subtitle: string | null; kind: 'person' | 'company'; id: string; children: ReactNode
  onEdit: () => void; search: (query: string) => Promise<Option[]>; merge: (keep: string) => Promise<unknown>; remove: () => Promise<void>
}) {
  const { t } = useT()
  const [merging, setMerging] = useState(false)
  const mergeInto = async (other: Option) => {
    setMerging(false)
    if (!await confirm({ title: t('people.merge.confirm', { from: name, to: other.label }), body: t(`people.merge.confirm.${kind}`), confirm: t('people.merge') })) return
    try { await merge(other.id); go(`/${kind}/${other.id}`, { replace: true }) } catch (e) { toastError(e) }
  }
  const erase = async () => {
    if (!await confirm({ title: t('people.delete.confirm', { name }), body: t(`people.delete.confirm.${kind}`), confirm: t('common.delete'), danger: true })) return
    try { await remove(); go(kind === 'person' ? '/people' : '/people?tab=companies', { replace: true }) } catch (e) { toastError(e) }
  }
  return (
    <header key={id}>
      <div className="flex items-center gap-3">
        <Avatar name={name} size={48} />
        <div className="min-w-0 flex-1">
          <h1 className="selectable truncate font-serif text-[25px]/8 font-medium">{name}{badge && <span className="ml-2 rounded-full bg-tint px-2 py-0.5 align-middle font-sans text-[12px] font-medium">{badge}</span>}</h1>
          {subtitle && <p className="truncate text-[13px] text-ink-2">{subtitle}</p>}
        </div>
        <Button size="sm" icon={Pencil} onClick={onEdit}>{t('common.edit')}</Button>
        <Menu align="end" trigger={<button type="button" aria-label={t('common.more')} className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-2 hover:bg-fill"><MoreHorizontal size={16} aria-hidden /></button>}
          items={[{ label: t(`people.ask.${kind}`), icon: MessageCircle, run: () => go(`/chat?${kind}=${id}`) }, { label: t(`people.merge.into.${kind}`), icon: Merge, run: () => setMerging(true) }, { label: t('common.delete'), icon: Trash2, danger: true, run: () => void erase() }]} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">{children}</div>
      {merging && <Dialog open onClose={() => setMerging(false)} title={t(`people.merge.into.${kind}`)} width={420}><Picker label={t(`people.search.${kind === 'person' ? 'people' : 'companies'}`)} search={search} onPick={(o) => void mergeInto(o)} /></Dialog>}
    </header>
  )
}

/** Saves as the person types and when they leave, the same way notes are saved, so quitting the app waits for it too. */
function About({ name, value, save }: { name: string; value: string; save: (about: string) => Promise<unknown> }) {
  const { t } = useT()
  const saver = useMemo(() => {
    const made: Autosave<string> = autosaveFor<string>(name, async (about) => {
      try { await save(about) } catch (e) {
        // deleted or merged meanwhile: there is nowhere left to put it
        if (/^(person|company)_not_found$/.test((e as { code?: string }).code ?? '')) return
        // said once, not at every new try
        if (!made.failed) toastError(e)
        throw e
      }
    })
    return made
  }, [name]) // eslint-disable-line react-hooks/exhaustive-deps
  const [text, setText] = useState(() => pendingOf<string>(name) ?? value)
  const [stored, setStored] = useState(value)
  // a change made elsewhere (a merge) shows up unless there is text still to be saved
  if (value !== stored) { setStored(value); if (!saver.dirty) setText(value) }
  useEffect(() => () => { void saver.flush() }, [saver])
  return (
    <Textarea aria-label={t('people.about')} placeholder={t('people.about')} value={text} maxLength={500_000} className="mt-5 field-sizing-content" onBlur={() => void saver.flush()}
      onChange={(e) => { setText(e.target.value); saver.change(e.target.value) }} />
  )
}

function Notes({ filter }: { filter: { personId?: string; companyId?: string } }) {
  const { t, lang } = useT()
  const [pages, setPages] = useState(1)
  const q = useQuery(`notes-of:${filter.personId ?? filter.companyId}`, async () => {
    const found: NoteSummary[] = []
    for (let i = 0; i < pages; i++) {
      const last = found.at(-1)
      const page = await notes.list({ ...filter, limit: STEP, ...(last ? { before: last.createdAt, beforeId: last.id } : {}) })
      found.push(...page)
      if (page.length < STEP) return { found, more: false }
    }
    return { found, more: true }
  })
  useEffect(() => q.reload(), [pages]) // eslint-disable-line react-hooks/exhaustive-deps
  useEvent(notesContract, 'changed', q.reload)
  useEvent(peopleContract, 'changed', q.reload)
  return (
    <section className="mt-7">
      <h2 className="text-[14px] font-semibold">{t('people.theirNotes')}</h2>
      {!q.data ? <Spinner /> : !q.data.found.length ? <p className="mt-2 text-[13px] text-ink-2">{t('people.noNotes')}</p> : (
        <ul className="mt-2">{q.data.found.map((n) => (
          <li key={n.id}><button type="button" onClick={() => go(`/note/${n.id}`)} className="flex h-10 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-fill">
            <FileText size={16} className="shrink-0 text-ink-3" aria-hidden /><span className="flex-1 truncate font-medium">{n.title || t('common.untitled')}</span>
            <time className="shrink-0 text-[12px] text-ink-3" dateTime={new Date(n.createdAt).toISOString()}>{day(n.createdAt, lang)}</time>
          </button></li>
        ))}</ul>
      )}
      {q.data?.more && <div className="mt-2 flex justify-center"><Button size="sm" onClick={() => setPages(pages + 1)}>{t('people.loadMore')}</Button></div>}
    </section>
  )
}
