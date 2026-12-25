import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { appContract } from '@shared/contracts/app'
import { peopleContract, type CompanyItem, type PersonDetail } from '@shared/contracts/people'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { Button, cx, Dialog, Field, Input, toastError } from '../../ui'

export const people = client(peopleContract)
export const open = (url: string): void => { client(appContract).openExternal({ url }).catch(toastError) }
export const day = (at: number, lang: string): string => new Date(at).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' })

export interface Option { id: string; label: string; hint?: string }
/** A search box with its results under it: type, choose with the arrows, Enter. */
export function Picker<O extends Option>({ label, search, onPick }: { label: string; search: (query: string) => Promise<O[]>; onPick: (option: O) => void }) {
  const list = useId()
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<O[]>([])
  const [at, setAt] = useState(0)
  const run = useRef(0)
  // results belong to the text they were searched for; Enter pressed before they arrive waits for them
  const answered = useRef<string | null>(null), entered = useRef(false)
  const find = useRef(search)
  useEffect(() => { find.current = search })
  const pick = (o: O) => { setQuery(''); onPick(o) }
  useEffect(() => {
    const mine = ++run.current
    find.current(query.trim()).then((found) => {
      if (mine !== run.current) return
      answered.current = query
      setOptions(found); setAt(0)
      if (entered.current && found[0]) pick(found[0])
      entered.current = false
    }, toastError)
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <Input role="combobox" aria-label={label} placeholder={label} aria-expanded={options.length > 0} aria-controls={list} aria-autocomplete="list"
        aria-activedescendant={options[at] ? `${list}-${at}` : undefined} value={query} onChange={(e) => { entered.current = false; setQuery(e.target.value) }} autoFocus
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => (a + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % Math.max(options.length, 1)) }
          if (e.key === 'Enter') { e.preventDefault(); if (answered.current !== e.currentTarget.value) entered.current = true; else if (options[at]) pick(options[at]) }
        }} />
      <ul id={list} role="listbox" aria-label={label} className="mt-1 max-h-56 overflow-y-auto">
        {options.map((o, i) => (
          <li key={o.id} id={`${list}-${i}`} role="option" aria-selected={i === at} onMouseMove={() => { if (i !== at) setAt(i) }} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}
            className={cx('flex h-8 items-center gap-2 rounded-lg px-2 text-[13px]', i === at && 'bg-fill')}>
            <span className="truncate">{o.label}</span>{o.hint && <span className="ml-auto truncate pl-2 text-[12px] text-ink-3">{o.hint}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Form({ title, onClose, onSubmit, children }: { title: string; onClose: () => void; onSubmit: () => Promise<void>; children: React.ReactNode }) {
  const { t } = useT()
  const id = useId()
  const [busy, setBusy] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    onSubmit().catch(toastError).finally(() => setBusy(false))
  }
  return (
    <Dialog open onClose={onClose} title={title} footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" form={id} variant="primary" disabled={busy}>{t('common.save')}</Button></>}>
      <form id={id} onSubmit={submit} className="space-y-3">{children}</form>
    </Dialog>
  )
}

/** Without `person` it creates one. */
export function PersonForm({ person, onClose, onSaved }: { person?: PersonDetail; onClose: () => void; onSaved: (p: PersonDetail) => void }) {
  const { t } = useT()
  const listId = useId()
  const [v, set] = useState({ name: person?.name ?? '', email: person?.email ?? '', jobTitle: person?.jobTitle ?? '', company: person?.companyName ?? '', linkedin: person?.linkedin ?? '' })
  const [companies, setCompanies] = useState<CompanyItem[]>([])
  useEffect(() => { people.companies({ sort: 'name', limit: 500 }).then((r) => setCompanies(r.items), toastError) }, [])
  const field = (key: keyof typeof v, props: React.ComponentProps<typeof Input> = {}) => (
    <Field label={t(`people.field.${key}`)}><Input value={v[key]} onChange={(e) => set({ ...v, [key]: e.target.value })} {...props} /></Field>
  )
  return (
    <Form title={t(person ? 'people.editPerson' : 'people.newPerson')} onClose={onClose} onSubmit={async () => {
      const input = { name: v.name.trim(), email: v.email.trim() || null, jobTitle: v.jobTitle.trim() || null, company: v.company.trim() || null, linkedin: v.linkedin.trim() || null }
      onSaved(person ? await people.save({ id: person.id, ...input }) : await people.create(input))
    }}>
      {field('name', { required: true, pattern: '.*\\S.*', maxLength: 200 })}
      {field('email', { type: 'email' })}
      {field('jobTitle', { maxLength: 200 })}
      {field('company', { list: listId, maxLength: 200 })}
      <datalist id={listId}>{companies.map((c) => <option key={c.id} value={c.name} />)}</datalist>
      {field('linkedin', { maxLength: 500 })}
    </Form>
  )
}

export function CompanyForm({ company, onClose, onSaved }: { company?: CompanyItem; onClose: () => void; onSaved: (c: CompanyItem) => void }) {
  const { t } = useT()
  const [name, setName] = useState(company?.name ?? '')
  const [domain, setDomain] = useState(company?.domain ?? '')
  return (
    <Form title={t(company ? 'people.editCompany' : 'people.newCompany')} onClose={onClose} onSubmit={async () => {
      const input = { name: name.trim(), domain: domain.trim() || null }
      onSaved(company ? await people.saveCompany({ id: company.id, ...input }) : await people.createCompany(input))
    }}>
      <Field label={t('people.field.name')}><Input value={name} onChange={(e) => setName(e.target.value)} required pattern=".*\S.*" maxLength={200} /></Field>
      <Field label={t('people.field.domain')}><Input value={domain} onChange={(e) => setDomain(e.target.value)} maxLength={253} /></Field>
    </Form>
  )
}
