/** Before a meeting, a brief from the person's own notes; after it, a message they check and take away themselves. */
import { useEffect, useState } from 'react'
import { Copy, ListChecks, MailPlus, Plus, RotateCcw, Sparkles, X } from 'lucide-react'
import { aroundContract, type AutoKind, type BriefItem, type BriefNote, type Coming, type FollowUp } from '@shared/contracts/around'
import { appContract } from '@shared/contracts/app'
import type { NoteDetail } from '@shared/contracts/notes'
import { client, useEvent } from '../../core/api'
import { defineUi } from '../../core/module'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, confirm, Empty, IconButton, Input, Page, Row, Section, Spinner, Switch, Textarea, toast, toastError } from '../../ui'
import { shareNote } from '../connectors/common'
import strings from './strings'

const around = client(aroundContract)
const app = client(appContract)

function useStatus() {
  const status = useQuery('around.status', () => around.status())
  useEvent(aroundContract, 'changed', status.reload)
  return status
}

/** A switch that sends nothing until the person has read what goes and to whom. */
function AutoRow({ kind }: { kind: AutoKind }) {
  const { t } = useT()
  const status = useStatus()
  const key = kind === 'briefs' ? 'around.autoBriefs' : 'around.autoFollowUps'
  const change = async (on: boolean) => {
    const server = status.data?.server ?? '', consent = status.data?.consent ?? ''
    if (on && !(await confirm({ title: t('around.consent.title'), body: t(`around.consent.${kind}`, { provider: server }), confirm: t('around.consent.ok') }))) return
    await around.setAuto({ kind, on, consent }).catch(toastError)
    status.reload()
  }
  return (
    <Row label={t(key)} hint={status.data && !status.data.server ? t('around.noAi') : t(`${key}.hint`)}>
      <Switch label={t(key)} disabled={!status.data?.server} checked={!!status.data?.auto[kind]} onChange={(on) => void change(on)} />
    </Row>
  )
}

const FEW = 8
/** Who was invited and what is already known here about each, with where each thing is from. */
function People({ coming }: { coming: Coming[] }) {
  const { t, lang } = useT()
  const [all, setAll] = useState(false)
  if (!coming.length) return null
  const link = 'text-accent hover:underline'
  const from = (label: string) => <span className="text-ink-3">{label}: </span>
  return (
    <section aria-label={t('around.coming')} className="mb-6">
      <h2 className="mb-1 text-[13px] font-semibold text-ink-2">{t('around.coming')}</h2>
      <p className="mb-2 text-[12px] text-ink-3">{t('around.coming.hint')}</p>
      <ul className="space-y-3">
        {(all ? coming : coming.slice(0, FEW)).map((c) => {
          const known = c.person && [c.person.jobTitle, c.person.company].filter(Boolean).join(', ')
          return (
            <li key={c.email} className="selectable text-[12px]/5">
              <p className="text-[14px]/5 font-medium break-words">{c.name}</p>
              <p className="break-words">{from(t('around.from.invitation'))}{[c.name === c.email ? '' : c.email, c.organizer && t('around.organizes'), c.response && t(`around.answer.${c.response}`)].filter(Boolean).join(' · ')}</p>
              {c.person && (known || c.person.about) && <p className="break-words">{from(t('around.from.people'))}{[known, c.person.about].filter(Boolean).join(' · ')} <button type="button" className={link} onClick={() => go(`/person/${c.person!.id}`)}>{t('around.person.open', { name: c.person.name })}</button></p>}
              {c.notes > 0 ? (
                <p className="break-words">{from(t('around.from.notes', { n: c.notes }))}{c.latest.map((n, i) => <span key={n.noteId}>{i > 0 && ' · '}<button type="button" className={link} onClick={() => go(`/note/${n.noteId}`)}>{n.title || t('common.untitled')}, {new Date(n.at).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' })}</button></span>)}{c.notes > c.latest.length && ` ${t('around.from.more', { n: c.notes - c.latest.length })}`}</p>
              ) : <p className="text-ink-3">{t('around.from.noNotes')}</p>}
            </li>
          )
        })}
      </ul>
      {coming.length > FEW && <Button size="sm" variant="ghost" className="mt-2" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('around.coming.fewer') : t('around.coming.all', { n: coming.length })}</Button>}
    </section>
  )
}

function Items({ title, items }: { title: string; items: BriefItem[] }) {
  const { t, lang } = useT()
  return (
    <section aria-label={title} className="mb-5">
      <h2 className="mb-1.5 text-[13px] font-semibold text-ink-2">{title}</h2>
      {!items.length ? <p className="text-[13px] text-ink-3">{t('around.empty')}</p> : (
        <ul className="space-y-2">
          {items.map((item, i) => (
            <li key={i} className="selectable text-[14px]/5">
              {item.text}
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-[12px]">
                {item.sources.map((s) => <button key={s.href} type="button" className="text-accent hover:underline" onClick={() => go(s.href.replace(/^acai:/, ''))}>{s.title || t('common.untitled')}, {new Date(s.at).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</button>)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Which notes the brief is made from: each can be taken out, and others added by hand. */
function Notes({ eventId, used, changed }: { eventId: string; used: BriefNote[]; changed: () => void }) {
  const { t, lang } = useT()
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const found = useQuery(adding ? `around.candidates:${eventId}:${query}:${used.length}` : null, () => around.candidates({ eventId, query }))
  const set = (noteId: string, use: boolean) => around.setNote({ eventId, noteId, use }).then(changed).catch(toastError)
  const name = (n: BriefNote) => `${n.title || t('common.untitled')}, ${new Date(n.at).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}`
  return (
    <section aria-label={t('around.notes')} className="mb-6">
      <h2 className="mb-1 text-[13px] font-semibold text-ink-2">{t('around.notes')}</h2>
      <ul>
        {used.map((n) => (
          <li key={n.noteId} className="flex items-center gap-2">
            <button type="button" className="min-w-0 flex-1 truncate py-1 text-left text-[13px] hover:underline" onClick={() => go(`/note/${n.noteId}`)}>{name(n)}{n.byHand && ` · ${t('around.byHand')}`}</button>
            <IconButton icon={X} label={t('around.remove', { title: n.title || t('common.untitled') })} onClick={() => void set(n.noteId, false)} />
          </li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" icon={Plus} aria-expanded={adding} onClick={() => setAdding(!adding)}>{t('around.add')}</Button>
      {adding && (
        <div className="mt-1 space-y-1">
          <Input className="w-full" aria-label={t('around.search')} placeholder={t('around.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
          {found.data && !found.data.length && <p role="status" className="text-[12px] text-ink-3">{t('around.noneFound')}</p>}
          <ul className="max-h-48 overflow-y-auto">
            {found.data?.map((n) => <li key={n.noteId}><button type="button" className="block w-full truncate rounded-lg px-2 py-1 text-left text-[13px] hover:bg-fill" onClick={() => void set(n.noteId, true)}>{name(n)}</button></li>)}
          </ul>
        </div>
      )}
    </section>
  )
}

function Prepare({ params }: { params: Record<string, string> }) {
  const { t, lang } = useT()
  const eventId = decodeURIComponent(params.id ?? '')
  const state = useQuery(`around.brief:${eventId}`, () => around.brief({ eventId }))
  const status = useStatus()
  useEvent(aroundContract, 'changed', state.reload)
  if (!state.data) return <div className="p-8">{state.error ? <p role="alert" className="text-danger">{state.error.message}</p> : <Spinner />}</div>
  const { event, coming, brief, used, writing } = state.data
  if (!event) return <Empty icon={ListChecks} title={t('around.gone')} />
  const prepare = () => around.prepare({ eventId }).then(state.reload).catch(toastError)
  return (
    <Page>
      <h1 className="font-serif text-[25px]/8 font-medium">{event.title || t('common.untitled')}</h1>
      <p className="mt-1 mb-5 text-[12px] text-ink-2">{new Date(event.startsAt).toLocaleString(lang, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</p>
      <People coming={coming} />
      {!used.length ? <p role="status" className="mb-3 text-[13px] text-ink-2">{t('around.none')}</p> : (
        <div className="mb-6">
          {brief && (
            <>
              {brief.partial && <p role="status" className="mb-3 text-[12px] text-ink-2">{t('around.partial')}</p>}
              <Items title={t('around.agreed')} items={brief.agreed} />
              <Items title={t('around.open')} items={brief.open} />
              <Items title={t('around.unanswered')} items={brief.unanswered} />
            </>
          )}
          {writing ? <p role="status" className="flex items-center gap-2 text-[13px] text-ink-2"><Spinner size={13} />{t('around.writing')}</p> : (
            <>
              <Button variant={brief ? 'soft' : 'primary'} icon={brief ? RotateCcw : Sparkles} disabled={!status.data?.server} onClick={() => void prepare()}>{t(brief ? 'around.again' : 'around.prepare')}</Button>
              <p className="mt-2 text-[12px] text-ink-3">{status.data?.server ? t('around.sends', { provider: status.data.server }) : t('around.noAi')}</p>
            </>
          )}
        </div>
      )}
      <Notes eventId={eventId} used={used} changed={state.reload} />
      <Section title={t('around.settings')}><AutoRow kind="briefs" /></Section>
    </Page>
  )
}

function Message({ noteId, initial }: { noteId: string; initial: FollowUp }) {
  const { t } = useT()
  const [subject, setSubject] = useState(initial.subject)
  const [body, setBody] = useState(initial.body)
  const [saving, setSaving] = useState<Promise<void>>(Promise.resolve())
  const change = (next: { subject: string; body: string }) => {
    setSubject(next.subject)
    setBody(next.body)
    setSaving(around.saveFollowUp({ noteId, ...next }).catch(toastError))
  }
  const copy = () => app.copy({ text: subject ? `${subject}\n\n${body}` : body }).then(() => toast(t('common.copied'))).catch(toastError)
  return (
    <div className="space-y-2">
      <Input className="w-full" aria-label={t('around.subject')} maxLength={300} value={subject} onChange={(e) => change({ subject: e.target.value, body })} />
      <Textarea className="min-h-40 w-full" aria-label={t('around.body')} maxLength={20_000} value={body} onChange={(e) => change({ subject, body: e.target.value })} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={Copy} onClick={() => void copy()}>{t('common.copy')}</Button>
        {/* the dialog shows the message as it will be written there, before anything leaves */}
        <Button size="sm" icon={MailPlus} onClick={() => void saving.then(() => shareNote(noteId, null, { followUp: true }))}>{t('around.draft')}</Button>
        <span className="text-[12px] text-ink-3">{t('around.notSent')}</span>
      </div>
    </div>
  )
}

function FollowUpBlock({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const noteId = note.id
  const state = useQuery(`around.followUp:${noteId}`, () => around.followUp({ noteId }))
  const status = useStatus()
  useEvent(aroundContract, 'changed', state.reload)
  // the note changing can make it eligible, or the message outdated; the screen being typed on stays
  const reload = state.reload
  useEffect(() => reload(), [note.updatedAt, reload])
  const data = state.data
  if (!data || (!data.eligible && !data.followUp)) return null
  const write = async () => {
    if (data.followUp?.edited && !(await confirm({ title: t('around.rewrite.title'), body: t('around.rewrite.body'), confirm: t('around.rewrite') }))) return
    await around.writeFollowUp({ noteId }).then(state.reload).catch(toastError)
  }
  return (
    <section aria-label={t('around.followUp')} className="mt-10 mb-16 border-t border-line pt-4">
      <h2 className="mb-2 text-[13px] font-semibold text-ink-2">{t('around.followUp')}</h2>
      {data.followUp?.outdated && <p role="status" className="mb-2 text-[12px] text-ink-2">{t('around.outdated')}</p>}
      {data.followUp?.partial && <p role="status" className="mb-2 text-[12px] text-ink-2">{t('around.partial')}</p>}
      {data.followUp && <Message key={data.followUp.writtenAt} noteId={noteId} initial={data.followUp} />}
      <div className="mt-2">
        {data.writing ? <p role="status" className="flex items-center gap-2 text-[13px] text-ink-2"><Spinner size={13} />{t('around.writing')}</p>
          : data.eligible && <Button size="sm" variant={data.followUp ? 'ghost' : 'soft'} icon={data.followUp ? RotateCcw : Sparkles} disabled={!status.data?.server} onClick={() => void write()}>{t(data.followUp ? 'around.rewrite' : 'around.suggest')}</Button>}
      </div>
    </section>
  )
}

function AroundSettings() {
  const { t } = useT()
  return <Section title={t('around.settings')}><AutoRow kind="briefs" /><AutoRow kind="followUps" /></Section>
}

export default defineUi({
  id: 'around',
  routes: [{ path: '/prepare/:id', component: Prepare }],
  settings: [{ id: 'around', label: 'around.settings', icon: ListChecks, order: 26, group: 'personal', component: AroundSettings, keywords: 'preparar acompanhamento follow-up brief' }],
  slots: { noteBelow: { order: 10, component: FollowUpBlock } },
  strings,
})
