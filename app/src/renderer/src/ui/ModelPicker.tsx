import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { cutEffort, readableModel, withEffort, type Effort } from '@shared/ai-models'
import { aiContract, type AiModel, type AiStatus, type ProviderId, type ProviderInfo } from '@shared/contracts/ai'
import { client, useEvent } from '../core/api'
import { useT } from '../core/i18n'
import { useQuery } from '../core/query'
import { Button, cx, Input, Popover, Spinner } from './index'

const ai = client(aiContract)
export function useAiStatus(): { status: AiStatus | undefined; error: Error | null; reload: () => void } {
  const q = useQuery('ai:status', () => ai.status())
  useEvent(aiContract, 'changed', q.reload)
  return { status: q.data, error: q.error, reload: q.reload }
}
/** The name of the model alone, as a person would say it. One on a server of their own is called what they call it. */
export const modelName = (chosen: string, status: AiStatus | undefined): string => {
  const { ref } = cutEffort(chosen), id = ref.split('/').slice(1).join('/')
  const p = status?.providers.find((x) => ref.startsWith(`${x.id}/`))
  return p?.program?.latest[id] ?? (p?.url ? id : readableModel(id))
}
const effortOf = (chosen: string, t: (k: string) => string): string => { const { effort } = cutEffort(chosen); return effort ? t(`ai.effort.${effort}`) : '' }
/** The service first, unless the model carries its name: it is what says where a text goes. Then the effort, when one was chosen. */
export const serviceAndModel = (chosen: string, status: AiStatus | undefined, t: (k: string) => string): string => {
  const p = status?.providers.find((x) => chosen.startsWith(`${x.id}/`)), model = modelName(chosen, status)
  const service = p && (p.url || !model.startsWith(p.name.split(' ')[0]!)) && providerName(p.id, t, p.name)
  return [service, model, effortOf(chosen, t)].filter(Boolean).join(' · ')
}
export const providerName = (id: ProviderId, t: (k: string) => string, name: string): string => (id === 'custom' ? t('ai.custom') : name)

/**
 * Chooses among the models of every connected provider, and how long the chosen one thinks. Values are `<provider>/<model>`, with
 * `#<effort>` when one was chosen, or that alone for the usual model; any typed name is accepted.
 */
export function ModelPicker({ value, onChange, label, auto, autoShown = auto, usual, compact }: { value: string; onChange: (ref: string) => void; label: string; /** text of an extra first choice, returned as '' */ auto?: string; /** what the button says while that one is chosen */ autoShown?: string | undefined; /** the model that one stands for, so that its effort can be chosen too */ usual?: string | undefined; /** a small button that also names the service */ compact?: boolean }) {
  const { t } = useT()
  const { status } = useAiStatus()
  const [open, setOpen] = useState(false)
  const [times, setTimes] = useState(0)
  // opened again while it was still closing, it would keep the last search
  const turn = (now: boolean) => { if (now) setTimes((n) => n + 1); setOpen(now) }
  const own = !!cutEffort(value).ref
  const shown = !value ? autoShown ?? t('ai.choose') : compact || !own ? serviceAndModel(own ? value : withEffort(usual ?? '', cutEffort(value).effort), status, t) : [modelName(value, status), effortOf(value, t)].filter(Boolean).join(' · ')
  return (
    <Popover open={open} onOpenChange={turn} align="end" className="w-80" trigger={
      <button type="button" aria-label={`${label}: ${shown}`} title={compact ? shown : undefined} className={cx('inline-flex max-w-64 items-center gap-1.5 text-[13px]', compact ? 'h-7 min-w-9 shrink-4 rounded-full px-2 text-[12px] text-ink-2 hover:bg-fill hover:text-ink' : 'h-8 rounded-lg border border-line bg-fill px-3 hover:bg-fill-hover')}>
        <span className="truncate">{shown}</span><ChevronDown size={14} className="shrink-0 text-ink-3" aria-hidden />
      </button>}>
      <Choices key={times} value={value} auto={auto} usual={usual} onPick={(v) => { setOpen(false); onChange(v) }} onEffort={onChange} />
    </Popover>
  )
}

/** What thinking for longer takes from the person: more of a plan, more money, or only time on a server of their own. */
const costOf = (p: ProviderInfo): 'plan' | 'paid' | 'free' => (p.url !== null ? 'free' : p.program?.on ? (p.program.accepted.length ? 'paid' : 'plan') : p.key === 'account' ? 'plan' : 'paid')

function Choices({ value, auto, usual, onPick, onEffort }: { value: string; auto: string | undefined; usual: string | undefined; onPick: (ref: string) => void; onEffort: (ref: string) => void }) {
  const { t } = useT()
  const [text, setText] = useState('')
  const [at, setAt] = useState<string | null>(null)
  const [trying, setTrying] = useState(false)
  const search = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null)
  const { status } = useAiStatus()
  const ready = status?.providers.filter((p) => p.configured) ?? []
  const q = useQuery(status ? `ai:models:${ready.map((p) => p.id).join()}` : null, () => Promise.all(ready.map(async (p) => ({ p, all: await ai.models({ provider: p.id }).catch(() => null) }))).finally(() => setTrying(false)))
  const groups = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean)
    return (q.data ?? []).map(({ p, all }) => {
      const found = (all ?? []).filter((m) => !m.outdated && words.every((w) => `${m.id} ${m.name}`.toLowerCase().includes(w)))
      return { p, failed: !all, models: [...found.filter((m) => m.latest), ...found.filter((m) => !m.latest)], outdated: text ? [] : (all ?? []).filter((m) => m.outdated) }
    }).filter((g) => g.failed || g.models.length || !text)
  }, [q.data, text])
  const { ref: chosen, effort } = cutEffort(value)
  const answering = chosen || cutEffort(usual ?? '').ref
  // a list that did not load, or a name typed by hand, leaves what is known of the model without it
  const known = useQuery(answering ? `ai:efforts:${answering}` : null, () => ai.efforts({ model: answering }))
  const listed = q.data?.flatMap(({ p, all }) => (all ?? []).filter((m) => `${p.id}/${m.id}` === answering))[0]
  const efforts = listed?.efforts ?? known.data ?? (effort && !q.loading && !known.loading ? [effort] : [])
  const service = status?.providers.find((p) => answering.startsWith(`${p.id}/`))

  // the list is one stop for Tab, and the arrow keys move in it
  const typed = text.trim()
  const keys = [...(auto && !text ? [''] : []), ...groups.flatMap((g) => (g.failed ? [`again:${g.p.id}`] : g.models.map((m) => `${g.p.id}/${m.id}`))), ...(typed ? ready.map((p) => `typed:${p.id}`) : [])]
  const stop = at !== null && keys.includes(at) ? at : keys.includes(chosen) ? chosen : keys[0]
  const stopAt = (key: string) => ({ tabIndex: key === stop ? 0 : -1, onFocus: () => setAt(key) })
  const move = (e: KeyboardEvent) => {
    const all = [...list.current!.querySelectorAll('button')], from = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    if (to < 0) search.current?.focus(); else all[to]?.focus()
  }
  // the button that was pressed goes away with a list that did load, and the keyboard would be left nowhere
  const retried = useRef(false)
  useEffect(() => {
    if (!retried.current) return
    retried.current = false
    if (!document.activeElement?.matches('input, button')) (list.current?.querySelector<HTMLElement>('button[tabindex="0"]') ?? search.current)?.focus()
  }, [q.data])
  const enter = (e: KeyboardEvent) => { if (e.key === 'ArrowDown') { e.preventDefault(); list.current?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus() } }

  const outdatedLine = (id: ProviderId, models: AiModel[]) => {
    // a program installed in another way is updated in another way, and says that there is nothing new when asked to do it itself
    const command = status?.providers.find((p) => p.id === id)?.program?.update
    return t(command ? 'ai.outdated' : 'ai.outdated.either', { names: models.map((m) => m.name.replace(/^Claude /, '')).join(', '), command: command ?? '' })
  }
  const item = (ref: string, title: string, model?: AiModel) => (
    // an effort is kept for the next model when that one takes it
    <button key={ref} type="button" {...stopAt(ref)} aria-pressed={ref === chosen} onClick={() => onPick(withEffort(ref, effort && model?.efforts?.includes(effort) ? effort : null))} className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-fill">
      <span className="min-w-0 flex-1 truncate">{title}</span>{model?.latest && model.latest !== 'unsure' && <span className="shrink-0 text-[11px] text-ink-3">{t(`ai.latest.${model.latest}`)}</span>}{ref === chosen && <Check size={14} className="shrink-0" aria-hidden />}
    </button>
  )
  return (
    <div>
      <Input ref={search} autoFocus aria-label={t('ai.findModel')} placeholder={t('ai.findModel')} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={enter} />
      <div ref={list} role="group" aria-label={t('ai.models')} onKeyDown={move} className={cx('mt-2 overflow-y-auto', efforts.length ? 'max-h-[min(17rem,35vh)]' : 'max-h-72')}>
        {auto && !text && item('', auto)}
        {(q.loading || !status) && <div className="p-3"><Spinner /></div>}
        {groups.map(({ p, failed, models, outdated }) => (
          <div key={p.id}>
            <p className="px-2 pt-2 pb-1 text-[11px] font-medium text-ink-3">{providerName(p.id, t, p.name)}</p>
            {failed && <div className="px-2 pb-1"><p role="status" className="text-[12px]/4 text-ink-2">{t('ai.listFailed')}</p><Button size="sm" variant="ghost" className="mt-1" {...stopAt(`again:${p.id}`)} onClick={() => { if (!trying) { setTrying(true); retried.current = true; q.reload() } }}>{t(trying ? 'ai.listAgain.now' : 'ai.listAgain')}</Button></div>}
            {!failed && !models.length && <p className="px-2 pb-1 text-[12px]/4 text-ink-2">{t('ai.listEmpty')}</p>}
            {models.filter((m) => m.latest).map((m) => item(`${p.id}/${m.id}`, m.name, m))}
            {costOf(p) === 'plan' && models.some((m) => m.extra) && <p className="px-2 py-1 text-[12px]/4 text-ink-2">{t('ai.extra')}</p>}
            {outdated.length > 0 && <p className="px-2 py-1 text-[12px]/4 text-ink-2">{outdatedLine(p.id, outdated)}</p>}
            {models.filter((m) => !m.latest).map((m) => item(`${p.id}/${m.id}`, m.name, m))}
          </div>
        ))}
        {!q.loading && status && !ready.length && <p className="p-2 text-[12px] text-ink-2">{t('ai.noModels')}</p>}
        {typed && ready.map((p) => <Button key={p.id} size="sm" variant="ghost" className="mt-1 max-w-full" {...stopAt(`typed:${p.id}`)} onClick={() => onPick(`${p.id}/${typed}`)}><span className="truncate">{t('ai.useName', { name: typed, provider: providerName(p.id, t, p.name) })}</span></Button>)}
      </div>
      {efforts.length > 0 && <EffortChoice efforts={efforts} value={effort} cost={service ? costOf(service) : 'paid'} onChange={(e) => onEffort(withEffort(chosen, e))} />}
    </div>
  )
}

/** The arrow keys move among the choices, as in any group of radio buttons. */
function EffortChoice({ efforts, value, cost, onChange }: { efforts: Effort[]; value: Effort | null; cost: ReturnType<typeof costOf>; onChange: (effort: Effort | null) => void }) {
  const { t } = useT()
  const id = useId()
  return (
    <div className="mt-2 border-t border-line px-2 pt-2">
      <p id={`${id}t`} className="text-[12px] font-medium">{t('ai.effort')}</p>
      <p id={`${id}h`} className="mt-0.5 mb-1.5 text-[12px]/4 text-ink-2">{t(`ai.effort.hint.${cost}`)}</p>
      <div role="radiogroup" aria-labelledby={`${id}t`} aria-describedby={`${id}h`} className="flex flex-wrap gap-1">
        {[null, ...efforts].map((e) => (
          <label key={e ?? ''} className={cx('relative inline-flex h-7 items-center rounded-full border px-2.5 text-[12px] has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent', e === value ? 'border-accent bg-fill text-ink' : 'border-line text-ink-2 hover:bg-fill hover:text-ink')}>
            <input type="radio" name={id} checked={e === value} onChange={() => onChange(e)} className="absolute inset-0 cursor-pointer opacity-0" />{t(`ai.effort.${e ?? 'auto'}`)}
          </label>
        ))}
      </div>
    </div>
  )
}
