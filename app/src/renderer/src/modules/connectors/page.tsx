/** The Connect page: what can be connected, what already is, and what was sent. */
import { Fragment, useState } from 'react'
import { AlertTriangle, Check, ExternalLink, History, Plug, Trash2 } from 'lucide-react'
import type { AppError } from '@shared/contract'
import { connectorsContract, type Delivery, type ProviderInfo } from '@shared/contracts/connectors'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import type { Connectable } from '../../core/module'
import { connectionGroups } from '../../core/registry'
import { go, queryOf, useRouter } from '../../core/router'
import { Button, confirm, cx, Empty, IconButton, Input, Page, Spinner, Tag, toast, toastError } from '../../ui'
import { AutomationsTab } from '../automations/tab'
import { ConnectDialog } from './connect'
import { UpdateDialog } from './update'
import { connectors, open, useCatalog, useReason, useText, shareNote } from './common'

const TABS = ['all', 'connected', 'automations', 'history'] as const
const CATEGORIES = ['chat', 'docs', 'files', 'mail', 'crm', 'tasks', 'automation'] as const

const plain = (s: string): string => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

function Card({ provider, onConnect }: { provider: ProviderInfo; onConnect: () => void }) {
  const { t } = useT()
  const text = useText()
  const reason = useReason()
  const [testing, setTesting] = useState<string | null>(null)

  const test = async (connectionId: string) => {
    setTesting(connectionId)
    try { await connectors.test({ connectionId }); toast(t('connectors.works')) } catch (e) { toastError(e) } finally { setTesting(null) }
  }
  const disconnect = async (connectionId: string, account: string) => {
    if (!(await confirm({ title: t('connectors.disconnectAsk', { name: provider.name }), body: t('connectors.disconnectBody', { account }), confirm: t('connectors.disconnect'), danger: true }))) return
    connectors.disconnect({ connectionId }).catch(toastError)
  }

  return (
    <li className="rounded-xl border border-line bg-raised px-4 py-3" aria-label={provider.name}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-48 flex-1">
          <h3 className="text-[13px] font-semibold">{provider.name}</h3>
          <p className="mt-0.5 text-[12px] text-ink-2">{text(provider.description)}</p>
        </div>
        <Button size="sm" onClick={onConnect}>{provider.connections.length ? t('connectors.another') : t('connectors.connect')}</Button>
      </div>
      {provider.connections.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {provider.connections.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 pt-2 pb-1 first:pt-2.5">
              <div className="min-w-40 flex-1">
                <p className="truncate text-[13px]">{c.account}</p>
                {c.error && <p className="text-[12px] text-danger">{reason(c.error, c.error)}</p>}
              </div>
              <Button size="sm" variant="ghost" disabled={testing === c.id} onClick={() => void test(c.id)}>{testing === c.id ? t('connectors.testing') : t('connectors.test')}</Button>
              <IconButton icon={Trash2} label={`${t('connectors.disconnect')} ${c.account}`} onClick={() => void disconnect(c.id, c.account)} />
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function Entry({ item }: { item: Connectable }) {
  return (
    <li className="rounded-xl border border-line bg-raised px-4 py-3" aria-label={item.name}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-48 flex-1">
          <h3 className="text-[13px] font-semibold">{item.name}{item.tag && <Tag>{item.tag}</Tag>}</h3>
          <p className="mt-0.5 text-[12px] text-ink-2">{item.description}</p>
          {item.connected && <p className="mt-1 flex items-start gap-1.5 text-[12px]">{item.problem ? <AlertTriangle size={14} className="mt-px shrink-0 text-warning" aria-hidden /> : <Check size={14} className="mt-px shrink-0 text-success" aria-hidden />}<span className="min-w-0 break-words">{item.connected}</span></p>}
        </div>
        <Button size="sm" aria-label={`${item.button} ${item.name}`} onClick={item.open}>{item.button}</Button>
      </div>
    </li>
  )
}

function Heading({ children }: { children: string }) {
  return <h2 className="mb-2 px-1 text-[12px] font-medium text-ink-2">{children}</h2>
}

function Providers({ onlyConnected }: { onlyConnected: boolean }) {
  const { t } = useT()
  const text = useText()
  const catalog = useCatalog()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<string>('any')
  const [connecting, setConnecting] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string[]>([])
  // the same groups in the same order for as long as the app is open, so their hooks may be called in a loop
  const groups = connectionGroups.map((group) => ({ group, ...group.useConnections() }))
  // each part comes on its own: one that is slow or fails does not hold back the others
  if (!catalog.data && !catalog.error && groups.every((g) => !g.items && !g.failed)) return <Spinner />
  const mine = (catalog.data ?? []).filter((p) => !onlyConnected || p.connections.length)
  const theirs = groups.map((g) => ({ ...g, items: (g.items ?? []).filter((i) => !onlyConnected || i.connected) })).filter((g) => g.items.length)
  const present = CATEGORIES.filter((c) => mine.some((p) => p.category === c))
  const filters = [{ id: 'any', label: 'connectors.category.any' }, ...theirs.map((g) => ({ id: g.group.id, label: g.group.chip })), ...present.map((c) => ({ id: c, label: `connectors.category.${c}` }))]
  const chosen = filters.some((f) => f.id === category) ? category : 'any'
  const typed = plain(search.trim())
  const matches = (words: string) => plain(words).includes(typed)
  const sections = theirs.filter((g) => chosen === 'any' || chosen === g.group.id).map((g) => ({
    ...g,
    shown: g.items.filter((i) => (typed ? matches(`${i.name} ${i.description} ${i.words}`) : !i.other || expanded.includes(g.group.id))),
    more: !typed && g.items.some((i) => i.other) ? g.group.more : undefined,
  })).filter((g) => g.shown.length)
  const shown = mine.filter((p) => (chosen === 'any' || p.category === chosen) && matches(`${p.name} ${text(p.description)}`))
  const pending = [
    ...groups.filter((g) => !g.items && (chosen === 'any' || chosen === g.group.id)).map((g) => ({ id: g.group.id, label: g.group.label, failed: !!g.failed })),
    ...(!catalog.data && chosen === 'any' ? [{ id: 'services', label: 'connectors.services', failed: !!catalog.error }] : []),
  ]
  const provider = catalog.data?.find((p) => p.id === connecting)
  const dialogs = groups.map((g) => <Fragment key={g.group.id}>{g.dialog}</Fragment>)

  if (onlyConnected && !mine.length && !theirs.length && !pending.length) {
    return <>{dialogs}<Empty icon={Plug} title={t('connectors.none')} body={t('connectors.none.body')}><Button variant="primary" onClick={() => go('/connect', { replace: true })}>{t('connectors.seeAll')}</Button></Empty></>
  }
  return (
    <>
      <Input type="search" aria-label={t('common.search')} placeholder={t('common.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <div role="group" aria-label={t('connectors.categories')} className="mt-2 mb-4 flex flex-wrap gap-1.5">
        {filters.map((f) => (
          <button key={f.id} type="button" aria-pressed={chosen === f.id} onClick={() => setCategory(f.id)} className={cx('h-7 rounded-full border px-3 text-[12px] hover:bg-fill hover:text-ink', chosen === f.id ? 'border-transparent bg-fill text-ink' : 'border-line text-ink-2')}>{t(f.label)}</button>
        ))}
      </div>
      {!shown.length && !sections.length && !pending.length && <p className="py-8 text-center text-[13px] text-ink-2">{t('connectors.noMatch')}</p>}
      {sections.map((g) => (
        <section key={g.group.id} aria-label={t(g.group.label)} className="mb-6">
          <Heading>{t(g.group.label)}</Heading>
          <ul className="space-y-2">{g.shown.map((i) => <Entry key={i.id} item={i} />)}</ul>
          {g.more && <Button size="sm" variant="ghost" className="mt-2" aria-expanded={expanded.includes(g.group.id)} onClick={() => setExpanded(expanded.includes(g.group.id) ? expanded.filter((x) => x !== g.group.id) : [...expanded, g.group.id])}>{t(g.more[expanded.includes(g.group.id) ? 1 : 0])}</Button>}
        </section>
      ))}
      {shown.length > 0 && (
        <section aria-label={t('connectors.services')}>
          {sections.length > 0 && <Heading>{t('connectors.services')}</Heading>}
          <ul className="space-y-2">{shown.map((p) => <Card key={p.id} provider={p} onConnect={() => setConnecting(p.id)} />)}</ul>
        </section>
      )}
      {pending.map((p) => (
        <section key={p.id} aria-label={t(p.label)} className="mt-6 mb-6">
          <Heading>{t(p.label)}</Heading>
          {p.failed ? <p role="alert" className="px-1 text-[13px] text-ink-2">{t('connectors.partFailed')}</p> : <Spinner />}
        </section>
      ))}
      {dialogs}
      {provider && <ConnectDialog key={provider.id} provider={provider} onClose={() => setConnecting(null)} />}
    </>
  )
}

export function DeliveryRow({ delivery, withNote = true }: { delivery: Delivery; withNote?: boolean }) {
  const { t, lang } = useT()
  const reason = useReason()
  const failed = delivery.status === 'failed'
  const why = reason(delivery.errorCode, delivery.errorMessage, delivery.cause)
  /** the send whose update dialog is open: this one, or the one a failed update was rewriting */
  const [updating, setUpdating] = useState<string | null>(null)
  // when the note no longer gives what was sent, the person sees the new preview first
  const retry = (): void => {
    connectors.retry({ id: delivery.id }).catch((e: unknown) => {
      // an update is asked for again as an update: the share dialog would make a second record
      if ((e as AppError).code === 'preview_changed') {
        if (delivery.updates) setUpdating(delivery.updates)
        else shareNote(delivery.noteId, delivery.destination)
      }
      toastError(e)
    })
  }
  // one item of what was sent, asked for again: the person sees the preview before anything goes
  const ask = (item: string, how: 'update' | 'again'): void => {
    const { update: _, again: __, of: ___, fields: ____, seen: _____, ...options } = delivery.destination.options
    shareNote(delivery.noteId, { ...delivery.destination, options: { ...options, items: item, [how]: item } })
  }
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
      <div className="min-w-52 flex-1">
        {withNote && <button type="button" onClick={() => go(`/note/${delivery.noteId}`)} className="block max-w-full truncate text-left text-[13px] font-medium hover:underline">{delivery.noteTitle || t('common.untitled')}</button>}
        <p className="text-[12px] text-ink-2">{delivery.providerName} · {delivery.account}{delivery.isUpdate && ` · ${t('connectors.update.tag')}`} · <time>{new Date(delivery.createdAt).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })}</time></p>
        {delivery.waiting && <p className="text-[12px] text-ink-2">{t(`connectors.waiting.${delivery.waiting}`)}</p>}
        {why && !delivery.waiting && delivery.status !== 'done' && <p className={cx('text-[12px]', failed ? 'text-danger' : 'text-ink-3')}>{why}</p>}
        {delivery.left.length > 0 && <p className="text-[12px] break-words text-warning">{t('connectors.update.left', { names: delivery.left.map((name) => name || delivery.account).join(', ') })}</p>}
        {delivery.unclear.length > 0 && <p className="text-[12px] break-words text-warning">{t('connectors.update.unclear', { names: delivery.unclear.map((name) => name || delivery.account).join(', ') })}</p>}
      </div>
      <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-medium', failed ? 'bg-danger-soft text-danger' : 'bg-fill text-ink-2')}>{t(`connectors.status.${delivery.status}`)}</span>
      {delivery.url && <IconButton icon={ExternalLink} label={t('connectors.openThere')} onClick={() => open(delivery.url!)} />}
      {delivery.updatable && <Button size="sm" variant="ghost" onClick={() => setUpdating(delivery.id)}>{t('connectors.update')}</Button>}
      {updating && <UpdateDialog delivery={{ ...delivery, id: updating }} onClose={() => setUpdating(null)} />}
      {(failed || delivery.status === 'cancelled') && <Button size="sm" variant="ghost" onClick={retry}>{t('common.retry')}</Button>}
      {delivery.status === 'queued' && <Button size="sm" variant="ghost" onClick={() => connectors.cancel({ id: delivery.id }).catch(toastError)}>{t('common.cancel')}</Button>}
      {delivery.items.length > 0 && (
        <ul className="w-full space-y-1">
          {delivery.items.map((i) => (
            <li key={i.item} className="flex flex-wrap items-center gap-x-2 text-[12px] text-ink-2">
              <span className="min-w-0 break-words">
                <span className="text-ink">{i.title ?? t('connectors.item.gone')}</span>: {t(`connectors.item.${i.result}`, { where: i.where ?? '' })}
                {i.result === 'failed' && ` ${reason(i.code, i.code)}`}
                {(i.result === 'existed' || i.result === 'updated') && i.differs.length > 0 && ` ${t('connectors.item.differs', { what: i.differs.map((d) => t(`connectors.field.${d}`)).join(', ') })}`}
                {i.unassigned && ` ${t('connectors.item.unassigned')}`}
              </span>
              {i.url && <button type="button" onClick={() => open(i.url!)} className="inline-flex items-center gap-1 underline hover:text-ink"><ExternalLink size={11} />{t('connectors.item.open')}</button>}
              {i.title !== null && (i.result === 'stale' || ((i.result === 'existed' || i.result === 'updated') && i.differs.length > 0)) && <Button size="sm" variant="ghost" onClick={() => ask(i.item, 'update')}>{t('connectors.item.update')}</Button>}
              {i.title !== null && (i.result === 'elsewhere' || i.result === 'unknown') && <Button size="sm" variant="ghost" onClick={() => ask(i.item, 'again')}>{t('connectors.item.again')}</Button>}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function Deliveries() {
  const { t } = useT()
  const history = useQuery('connectors.history', () => connectors.history({ limit: 200 }))
  useEvent(connectorsContract, 'changed', history.reload)
  if (!history.data) return <Spinner />
  if (!history.data.length) return <Empty icon={History} title={t('connectors.noHistory')} body={t('connectors.noHistory.body')} />
  return <ul className="divide-y divide-line rounded-xl border border-line bg-raised">{history.data.map((d) => <DeliveryRow key={d.id} delivery={d} />)}</ul>
}

export function ConnectPage() {
  const { t } = useT()
  const path = useRouter((s) => s.path)
  const asked = queryOf(path).get('tab')
  const tab = TABS.find((x) => x === asked) ?? 'all'
  return (
    <Page title={t('connectors.nav')}>
      <div role="tablist" aria-label={t('connectors.nav')} className="mb-4 flex gap-4 border-b border-line">
        {TABS.map((x) => (
          <button key={x} type="button" role="tab" aria-selected={tab === x} onClick={() => go(x === 'all' ? '/connect' : `/connect?tab=${x}`, { replace: true })}
            className={cx('-mb-px border-b-2 pb-2 text-[13px] hover:text-ink', tab === x ? 'border-ink font-medium text-ink' : 'border-transparent text-ink-2')}>{t(`connectors.tab.${x}`)}</button>
        ))}
      </div>
      {tab === 'history' ? <Deliveries /> : tab === 'automations' ? <AutomationsTab /> : <Providers key={tab} onlyConnected={tab === 'connected'} />}
    </Page>
  )
}
