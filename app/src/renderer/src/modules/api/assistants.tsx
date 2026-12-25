import { useEffect, useState, type FormEvent } from 'react'
import { Copy } from 'lucide-react'
import { mcpContract, type McpCall, type McpChange, type McpProgram, type McpStatus, type Setup } from '@shared/contracts/mcp'
import { shareContract } from '@shared/contracts/share'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, confirm, Input, Menu, Section, Switch, toast, toastError } from '../../ui'
import { WeakKeys } from '../privacy/weak-keys'
import { Line, ReadProfile } from './page'

const mcp = client(mcpContract), share = client(shareContract)
const FEW = 15
/** of the things that came in one request, those shown at once */
const TOGETHER = 3
/** the ones that are not about one note */
const WIDE = ['find_notes', 'list_folders', 'list_tasks', 'read_profile', 'create_folder', 'create_note']

export function AssistantsPage() {
  const { t } = useT()
  const [enabled, setEnabled] = useSetting<boolean>('api.assistants')
  const status = useQuery('mcp:status', () => mcp.status())
  useEvent(mcpContract, 'status', status.reload)
  // the switch is saved before main has finished starting the server
  useEffect(() => { status.reload() }, [enabled, status.reload])
  const now = status.data

  return <>
    <Section title={t('mcp.connection')} description={t('mcp.about')}>
      <Line label={t('mcp.enabled')} hint={t('mcp.enabled.hint')}><Switch label={t('mcp.enabled')} checked={enabled} onChange={setEnabled} /></Line>
      <ReadProfile disabled={!enabled} />
      <p className="px-4 py-2.5 text-[12px] text-ink-2">{t('mcp.away')}</p>
      <p role="status" className={now?.error && enabled ? 'px-4 py-2.5 text-[12px] text-danger' : 'selectable px-4 py-2.5 text-[12px] text-ink-2'}>
        {!enabled ? t('api.off') : now?.running ? t('api.running', { url: now.url }) : now?.error ? t(now.error === 'no_keystore' ? 'api.error.no_keystore' : `mcp.error.${now.error}`) : t('api.starting')}
      </p>
    </Section>
    {enabled && <Programs setups={now?.setups ?? []} />}
    <Requests />
    <Changed />
  </>
}

const useWhen = (): ((at: number) => string) => {
  const { lang } = useT()
  const when = new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' })
  return (at) => when.format(at)
}
const NoteLink = ({ id, title }: { id: string; title: string }) => {
  const { t } = useT()
  return <button type="button" className="text-left font-medium wrap-anywhere hover:underline" onClick={() => go(`/note/${id}`)}>{title || t('mcp.untitled')}</button>
}

/** Who may come in. Each one has its own key, so one can go without the others noticing. */
function Programs({ setups }: { setups: McpStatus['setups'] }) {
  const { t } = useT()
  const when = useWhen()
  const { data, reload } = useQuery('mcp:programs', () => mcp.programs())
  useEvent(mcpContract, 'programs', reload)
  useEvent(mcpContract, 'requests', reload)
  const [name, setName] = useState('')
  const add = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim()) void mcp.add({ name }).then(() => { setName(''); toast(t('mcp.added')) }, toastError)
  }
  const remove = async (p: McpProgram) => {
    if (await confirm({ title: t('mcp.remove.ask', { name: p.name }), body: t('mcp.remove.body'), confirm: t('mcp.remove'), danger: true })) await mcp.remove({ id: p.id }).catch(toastError)
  }
  const copy = (p: McpProgram, what: Setup | 'key') => void mcp.copy({ id: p.id, what }).then(() => toast(t(what === 'key' ? 'mcp.copied.key' : what === 'command' ? 'mcp.copied.command' : 'mcp.copied')), toastError)
  return (
    <Section title={t('mcp.programs')} description={t('mcp.programs.about')}>
      {data?.map((p) => (
        <div key={p.id} role="group" aria-label={p.name}>
          <Line label={p.name} hint={p.lastAt ? t('mcp.last', { when: when(p.lastAt) }) : t('mcp.never')}>
            <Menu align="end" trigger={<Button icon={Copy}>{t('mcp.copy')}</Button>} items={[...setups.map(({ id }) => id), 'key' as const].map((id) => ({ label: t(`mcp.setup.${id}`), run: () => copy(p, id) }))} />
            <Button variant="danger" aria-label={t('mcp.remove.of', { name: p.name })} onClick={() => void remove(p)}>{t('mcp.remove')}</Button>
          </Line>
          <Line label={t('mcp.writes')} hint={t('mcp.writes.hint')}><Switch label={t('mcp.writes.of', { name: p.name })} checked={p.writes} onChange={(writes) => void mcp.allowWrites({ id: p.id, writes }).catch(toastError)} /></Line>
        </div>
      ))}
      <form onSubmit={add} className="flex flex-wrap gap-2 px-4 py-3">
        <Input aria-label={t('mcp.name')} placeholder={t('mcp.name.hint')} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className="min-w-40 flex-1" />
        <Button type="submit" disabled={!name.trim()}>{t('mcp.add')}</Button>
      </form>
      <WeakKeys className="px-4 py-3" />
      {setups.length > 0 && <details className="px-4 py-3 text-[12px]"><summary className="cursor-pointer text-ink-2">{t('mcp.setup.show')}</summary>
        {setups.map(({ id, text }) => (
          <div key={id} className="mt-3">
            <p className="font-medium">{t(`mcp.setup.${id}`)}</p><p className="text-ink-2">{t(`mcp.setup.${id}.hint`)}</p>
            <pre className="selectable mt-1.5 rounded-lg bg-sunken p-3 wrap-anywhere whitespace-pre-wrap"><code>{text}</code></pre>
          </div>
        ))}
      </details>}
    </Section>
  )
}

function Requests() {
  const { t, lang } = useT()
  const when = useWhen()
  const { data, reload } = useQuery('mcp:requests', () => mcp.requests())
  useEvent(mcpContract, 'requests', reload)
  const [all, setAll] = useState(false)
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeZone: 'UTC' })
  const date = (s: string) => { const d = new Date(`${s}T00:00Z`); return Number.isNaN(d.getTime()) ? s : day.format(d) }
  const limits = ({ person, from, to, folder }: McpCall['filters']) => [
    person && t('mcp.by.person', { name: person }), from && t('mcp.by.from', { day: date(from) }), to && t('mcp.by.to', { day: date(to) }), folder !== undefined && (folder ? t('mcp.by.folder', { name: folder }) : t('mcp.by.folder.gone')),
  ].filter(Boolean).join(', ')
  const line = (c: McpCall, i: number) => {
    const what = c.words ? t('mcp.did.with', { what: t(`mcp.did.${c.tool}`), words: c.words }) : t(`mcp.did.${c.tool}`), by = limits(c.filters)
    return <p key={i}><span>{what}</span>{c.note ? <>: <NoteLink {...c.note} /></> : !WIDE.includes(c.tool) && `: ${t('mcp.did.gone')}`}{by && ` · ${by}`}{c.outcome !== 'done' && <span className="text-ink-2">{` · ${t(`mcp.${c.outcome}`)}`}</span>}</p>
  }
  return (
    <Section title={t('mcp.requests')} description={t('mcp.requests.about')}>
      {data?.length ? <ul aria-label={t('mcp.requests')} className="divide-y divide-line">
        {(all ? data : data.slice(0, FEW)).map((r) => (
          <li key={r.id} className="px-4 py-2.5 text-[13px] wrap-anywhere">
            {r.calls.slice(0, TOGETHER).map(line)}
            {r.calls.length > TOGETHER && <details><summary className="cursor-pointer text-ink-2">{t('mcp.requests.together', { n: r.calls.length - TOGETHER })}</summary>{r.calls.slice(TOGETHER).map(line)}</details>}
            <p className="text-[12px] text-ink-2">{`${r.program} · ${when(r.at)}`}</p>
          </li>
        ))}
      </ul> : <p className="px-4 py-3 text-[13px] text-ink-2">{t('mcp.requests.none')}</p>}
      {!!data?.length && <div className="flex flex-wrap gap-2 p-3">
        {!all && data.length > FEW && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>{t('mcp.requests.all', { n: data.length })}</Button>}
        <Button size="sm" variant="ghost" onClick={() => void mcp.forgetRequests().catch(toastError)}>{t('mcp.requests.clear')}</Button>
      </div>}
    </Section>
  )
}

const swap = (id: string) => void mcp.swap({ id }).catch(toastError)

function Changed() {
  const { t } = useT()
  const when = useWhen()
  const { data, reload } = useQuery('mcp:changes', () => mcp.changes())
  useEvent(mcpContract, 'changed', reload)
  const [all, setAll] = useState(false)
  const detail = (c: McpChange) => [t(`mcp.what.${c.what}`), c.program, when(c.at), c.undone ? t('mcp.undone') : c.yours ? t('mcp.yours') : ''].filter(Boolean).join(' · ')
  return (
    <Section title={t('mcp.changes')} description={t('mcp.changes.about')}>
      {data?.length ? (all ? data : data.slice(0, FEW)).map((c) => (
        <div key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-[13px]">
          <div className="min-w-40 flex-1 wrap-anywhere">{c.noteId ? <NoteLink id={c.noteId} title={c.title} /> : <p className="font-medium">{c.title}</p>}<p className="text-[12px] text-ink-2">{detail(c)}</p></div>
          <Button size="sm" aria-label={t(c.undone ? 'mcp.redo.of' : 'mcp.undo.of', { name: `${c.title || t('mcp.untitled')}, ${t(`mcp.what.${c.what}`)}` })} onClick={() => swap(c.id)}>{t(c.undone ? 'mcp.redo' : 'mcp.undo')}</Button>
        </div>
      )) : <p className="px-4 py-3 text-[13px] text-ink-2">{t('mcp.changes.none')}</p>}
      {!all && !!data && data.length > FEW && <div className="p-3"><Button size="sm" variant="ghost" onClick={() => setAll(true)}>{t('mcp.requests.all', { n: data.length })}</Button></div>}
    </Section>
  )
}

/** Says that an assistant changed a note, wherever the person is, with the way back at hand. */
export function AssistantNews() {
  const { t } = useT()
  useEvent(mcpContract, 'changed', (c) => {
    if (!c) return
    const say = (key: 'mcp.news' | 'mcp.news.page' | 'mcp.news.folder' | 'mcp.news.note') => toast(t(key, { who: c.program, name: c.title || t('mcp.untitled') }), { ms: 10_000, action: { label: t('mcp.undo'), run: () => swap(c.id) } })
    if (!c.noteId) return say('mcp.news.folder')
    if (c.what === 'note') return say('mcp.news.note')
    // whether the page of a link waits is no reason not to say the rest
    void share.get({ noteId: c.noteId }).then((link) => say(link?.byProgram ? 'mcp.news.page' : 'mcp.news'), () => say('mcp.news'))
  })
  return null
}
