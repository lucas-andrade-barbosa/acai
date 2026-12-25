import { useState, type FormEvent } from 'react'
import { KeyRound, RotateCcw, TriangleAlert } from 'lucide-react'
import { toolServersContract, type ServerTool, type ToolServer } from '@shared/contracts/tool-servers'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, confirm, Field, Input, Section, Switch, toast, toastError } from '../../ui'
import { WeakKeys } from '../privacy/weak-keys'

const servers = client(toolServersContract)

export function ToolServersPage() {
  const { t } = useT()
  const { data, reload } = useQuery('tool-servers', () => servers.list())
  useEvent(toolServersContract, 'changed', reload)
  return <>
    <Section title={t('toolServers.title')} description={t('toolServers.about')}>
      <p className="px-4 py-2.5 text-[12px] text-ink-2">{t('toolServers.away')}</p>
      <Add />
    </Section>
    {data?.map((s) => <Server key={s.id} s={s} />)}
  </>
}

function Add() {
  const { t } = useT()
  const none = { name: '', address: '', key: '', header: '' }
  const [typed, setTyped] = useState(none)
  const [busy, setBusy] = useState(false)
  const field = (id: keyof typeof none, type = 'text') => (
    <Field label={t(`toolServers.${id}`)} hint={t(`toolServers.${id}.hint`)}><Input type={type} autoComplete="off" spellCheck={false} maxLength={id === 'name' ? 60 : id === 'address' ? 500 : id === 'key' ? 5000 : 100} value={typed[id]} onChange={(e) => setTyped({ ...typed, [id]: e.target.value })} /></Field>
  )
  const add = (e: FormEvent) => {
    e.preventDefault()
    if (busy || !typed.name.trim() || !typed.address.trim()) return
    setBusy(true)
    servers.add(typed).then(() => { setTyped(none); toast(t('toolServers.added')) }, toastError).finally(() => setBusy(false))
  }
  return (
    <form onSubmit={add} className="space-y-3 px-4 py-3">
      <div className="grid grid-cols-2 gap-3 max-[760px]:grid-cols-1">{field('name')}{field('address')}{field('key', 'password')}</div>
      <details className="text-[12px]"><summary className="cursor-pointer text-ink-2">{t('toolServers.header.show')}</summary><div className="mt-2">{field('header')}</div></details>
      <p className="text-[12px] text-ink-2">{t('toolServers.login')}</p>
      <WeakKeys />
      <Button type="submit" disabled={busy || !typed.name.trim() || !typed.address.trim()}>{t(busy ? 'toolServers.adding' : 'toolServers.add')}</Button>
    </form>
  )
}

function Server({ s }: { s: ToolServer }) {
  const { t } = useT()
  const [key, setKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = (work: Promise<void>, said: string, then?: () => void) => { setBusy(true); work.then(() => { toast(t(said)); then?.() }, toastError).finally(() => setBusy(false)) }
  const remove = async () => {
    if (await confirm({ title: t('toolServers.remove.ask', { name: s.name }), body: t('toolServers.remove.body'), confirm: t('toolServers.remove'), danger: true })) await servers.remove({ id: s.id }).catch(toastError)
  }
  const asked = key !== null || s.problem === 'no_key'
  return (
    <section aria-label={s.name} className="mb-7">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-40 flex-1"><h2 className="text-[14px] font-semibold wrap-anywhere">{s.name}</h2><p className="selectable mt-0.5 text-[12px] text-ink-2 wrap-anywhere">{s.address} · {t(s.keyed ? 'toolServers.keyed' : 'toolServers.keyless')}{s.header && ` (${s.header})`}</p></div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" icon={RotateCcw} disabled={busy} aria-label={t('toolServers.look.of', { name: s.name })} onClick={() => run(servers.look({ id: s.id }), 'toolServers.looked')}>{t('toolServers.look')}</Button>
          {s.keyed && !asked && <Button size="sm" icon={KeyRound} aria-label={t('toolServers.key.of', { name: s.name })} onClick={() => setKey('')}>{t('toolServers.key.new')}</Button>}
          <Button size="sm" variant="danger" aria-label={t('toolServers.remove.of', { name: s.name })} onClick={() => void remove()}>{t('toolServers.remove')}</Button>
        </div>
      </div>
      {s.problem && <p role="status" className="mt-2 flex items-start gap-2 text-[12px] text-ink-2"><TriangleAlert size={14} className="shrink-0 text-warning" aria-hidden />{t(`toolServers.problem.${s.problem}`)}</p>}
      {asked && <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (key?.trim()) run(servers.setKey({ id: s.id, key }), 'toolServers.key.saved', () => setKey(null)) }}>
        <Input autoFocus={key !== null} type="password" autoComplete="off" aria-label={t('toolServers.key.of', { name: s.name })} value={key ?? ''} onChange={(e) => setKey(e.target.value)} className="min-w-40 flex-1" />
        <Button type="submit" disabled={busy || !key?.trim()}>{t('toolServers.key.save')}</Button>
        {key !== null && s.problem !== 'no_key' && <Button variant="ghost" onClick={() => setKey(null)}>{t('common.cancel')}</Button>}
      </form>}
      {s.keyed && <WeakKeys className="mt-2" />}
      <ul aria-label={t('toolServers.tools', { name: s.name })} className="mt-3 divide-y divide-line rounded-xl border border-line bg-raised">
        {s.tools.map((x) => <Tool key={x.name} server={s} x={x} />)}
        {!s.tools.length && <li className="px-4 py-3 text-[13px] text-ink-2">{t('toolServers.none')}</li>}
      </ul>
      {s.leftOut > 0 && <p className="mt-2 text-[12px] text-ink-2">{t('toolServers.leftOut', { n: s.leftOut })}</p>}
    </section>
  )
}

function Tool({ server, x }: { server: ToolServer; x: ServerTool }) {
  const { t } = useT()
  const set = (now: { allowed?: boolean; asks?: boolean }) => { servers.setTool({ id: server.id, tool: x.name, print: x.print, allowed: x.allowed, asks: x.asks, ...now }).catch(toastError) }
  return (
    <li className="px-4 py-3 text-[13px]">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <p className="font-medium">{x.title}{x.title !== x.name && <span className="ml-1.5 text-[12px] font-normal text-ink-2">{x.name}</span>}</p>
          <p className="selectable mt-0.5 text-[12px] whitespace-pre-wrap text-ink-2">{x.description || t('toolServers.noDescription')}</p>
        </div>
        <Switch label={t('toolServers.use', { name: x.title })} checked={x.allowed} onChange={(allowed) => set({ allowed })} />
      </div>
      {x.changed && <p className="mt-1.5 flex items-start gap-2 text-[12px]"><TriangleAlert size={14} className="shrink-0 text-warning" aria-hidden />{t('toolServers.changed')}</p>}
      <p className="mt-1.5 text-[12px] text-ink-2">{t(x.reads ? 'toolServers.reads' : 'toolServers.writes')}</p>
      {x.allowed && (x.reads
        ? <div className="mt-1.5 flex items-center gap-2 text-[12px]"><Switch label={t('toolServers.asks.of', { name: x.title })} checked={x.asks} onChange={(asks) => set({ asks })} /><span aria-hidden>{t('toolServers.asks')}</span></div>
        : <p className="mt-0.5 text-[12px] text-ink-2">{t('toolServers.asks.always')}</p>)}
      <details className="mt-1.5 text-[12px]"><summary className="cursor-pointer text-ink-2">{t('toolServers.schema')}</summary><pre tabIndex={0} className="selectable mt-1.5 max-h-60 overflow-auto rounded-lg bg-sunken p-3 wrap-anywhere whitespace-pre-wrap">{x.schema}</pre></details>
    </li>
  )
}
