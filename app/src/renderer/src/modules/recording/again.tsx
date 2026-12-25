import { useMemo, useState, type ReactNode } from 'react'
import { againContract, type AgainOption, type AgainState } from '@shared/contracts/again'
import { LANGUAGES, languagesOf, takesSeveral } from '@shared/contracts/transcribe'
import type { Segment } from '@shared/types'
import { clock } from '@shared/transcript'
import { client, useEvent } from '../../core/api'
import { t as text, useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go, queryOf, useRouter } from '../../core/router'
import { getSetting } from '../../core/settings'
import { Button, confirm, cx, Dialog, MultiSelect, Select, Spinner, Switch, toast, toastError } from '../../ui'
import { againRows } from './again-rows'

const again = client(againContract)
export const whereIs = (noteId: string, lineId: string): Promise<string | null> => again.whereIs({ noteId, lineId })
const NOTHING: AgainState = { job: null, ready: null, previous: null }

export function useAgain(noteId: string): AgainState {
  const state = useQuery(`again:${noteId}`, () => again.state({ noteId }))
  useEvent(againContract, 'changed', (e) => { if (e.noteId === noteId) state.reload() })
  return state.data ?? NOTHING
}

/** Mounted once: it takes minutes, and the person is elsewhere when it ends. */
export function useAgainEvents(): void {
  const open = (noteId: string) => () => go(`/note/${noteId}?panel=transcript`)
  useEvent(againContract, 'done', ({ noteId, title, used }) => {
    const { path } = useRouter.getState()
    // the panel says it itself where it is open
    if (path.split('?')[0] === `/note/${noteId}` && queryOf(path).get('panel') === 'transcript') return
    toast(text(used ? 'again.used' : 'again.ready.of', { title }), { action: { label: text('again.show'), run: open(noteId) }, ms: 15_000 })
  })
  useEvent(againContract, 'failed', ({ title, code }) => {
    const why = [`again.why.${code}`, `error.${code}`].map((key) => [key, text(key)]).find(([key, said]) => key !== said)?.[1] ?? text('again.why.other')
    toast(text('again.failed', { title, why }), { tone: 'error', ms: 30_000 })
  })
}

/** What an engine and its model are called. */
function nameOf(o: Pick<AgainOption, 'engine' | 'model'> & { sendsTo?: string | null }): string {
  if (o.engine === 'local') return `${text('again.here')} · ${text(`speech.model.${o.model}`)}`
  const service = o.engine === 'deepgram' ? 'Deepgram' : o.sendsTo === null ? text('again.hereService') : o.sendsTo
  return service ? `${service} · ${o.model}` : o.model
}
const minutes = (ms: number): string => (ms < 60_000 ? text('again.minute') : text('again.minutes', { n: Math.round(ms / 60_000) }))
const keyOf = (o: Pick<AgainOption, 'engine' | 'model'>): string => `${o.engine}:${o.model}`

/** Asks who reads the sound again, and says beforehand where it goes and what that takes. */
export function AgainDialog({ noteId, onClose }: { noteId: string; onClose(): void }) {
  const { t, lang } = useT()
  const [language, setLanguage] = useState(() => getSetting<string>('speech.language'))
  const [chosen, setChosen] = useState<string | null>(null)
  const found = useQuery(`again:choices:${noteId}`, () => again.choices({ noteId, language }))
  const priced = useQuery(`again:prices:${noteId}:${language}`, () => again.choices({ noteId, language }))
  const now = priced.data ?? found.data
  const names = new Intl.DisplayNames(lang, { type: 'language' })
  const option = now && (now.options.find((o) => keyOf(o) === chosen) ?? now.options.findLast((o) => o.engine === 'local' && !o.gap) ?? now.options.find((o) => !o.gap) ?? now.options[0])
  const spoken = languagesOf(language)
  const start = async () => {
    if (!option) return
    try { await again.start({ noteId, engine: option.engine, model: option.model, language }); onClose() } catch (e) { toastError(e) }
  }
  const cost = (): string => {
    if (!now || !option || option.perMinute === null) return t('again.cost.unknown')
    const usd = option.perMinute * now.soundMs / 60_000, month = new Date(`${now.pricesOf}-15`).toLocaleDateString(lang, { month: 'long', year: 'numeric' })
    const money = (n: number) => new Intl.NumberFormat(lang, { style: 'currency', currency: 'USD' }).format(n)
    return usd < 0.01 ? t('again.cost.little', { cost: money(0.01), month }) : t('again.cost', { cost: money(Math.ceil(usd * 100) / 100), month })
  }
  return (
    <Dialog open onClose={onClose} title={t('again.title')} description={t('again.intro')} width={520}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!option || !!option.gap} onClick={() => void start()}>{t('again.start')}</Button></>}>
      {!now || !option ? (found.error ? <p role="alert" className="text-[13px] text-danger">{t('error.again_failed')}</p> : <Spinner />) : (
        <div className="space-y-3 text-[13px]">
          <Choice label={t('again.who')}><Select className="w-full *:truncate" label={t('again.who')} value={keyOf(option)} onChange={setChosen} options={now.options.map((o) => ({ value: keyOf(o), label: nameOf(o) }))} /></Choice>
          <Choice label={t('again.language')}><MultiSelect className="w-full *:truncate" label={t('again.language')} none={t('speech.language.auto')} value={spoken} onChange={(all) => setLanguage(LANGUAGES.filter((l) => all.includes(l)).join(',') || 'auto')} options={LANGUAGES.map((l) => ({ value: l as string, label: names.of(l)!.replace(/^./, (c) => c.toUpperCase()) }))} /></Choice>
          {option.gap ? (
            <div className="flex items-center gap-3 rounded-xl bg-danger-soft px-3 py-2.5"><p role="alert" className="flex-1 text-danger">{t(`error.${option.gap}`)}</p><Button size="sm" onClick={() => { onClose(); go('/settings/speech') }}>{t('speech.setup')}</Button></div>
          ) : (
            <ul aria-label={t('again.title')} className="list-disc space-y-1 rounded-xl bg-fill py-2.5 pr-3 pl-7 text-ink-2 marker:text-ink-3">
              <li className="text-ink">{option.sendsTo ? t(now.soundMs < 60_000 ? 'again.sent.little' : 'again.sent', { length: minutes(now.soundMs), service: option.sendsTo }) : t('again.stays-here')}</li>
              <li className="text-ink">{option.sendsTo ? cost() : option.speed ? t('again.time', { time: minutes(now.soundMs / option.speed) }) : t('again.time.unknown')}</li>
              {spoken.length > 1 && <li>{t(`speech.language.${takesSeveral(option.engine, option.model) ? '' : 'one.'}${option.engine}`)}</li>}
              {option.engine !== 'deepgram' && <li>{t('again.oneVoice')}</li>}
              {now.stays > 0 && <li>{t('again.lines', { n: now.stays })}</li>}
              {now.leftOut > 0 && <li>{t('again.leftOut', { n: now.leftOut })}</li>}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  )
}
const Choice = ({ label, children }: { label: string; children: ReactNode }) => <div className="space-y-1.5"><p className="text-[12px] font-medium text-ink-2" aria-hidden>{label}</p>{children}</div>

/** Under the panel's title while there is something to wait for or to decide. */
export function AgainStrip({ noteId, state, onCompare }: { noteId: string; state: AgainState; onCompare(): void }) {
  const { t } = useT()
  const { job, ready } = state
  if (!job && !ready) return null
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line py-1.5 pr-2 pl-4 text-[12px] text-ink-2">
      {job ? (
        <>
          <div className="min-w-0 flex-1">
            <p>{t('again.running', { n: Math.floor(job.done * 100) })} {job.waiting ? t('again.waiting') : job.held ? t('again.held') : job.leftMs !== null && t('again.left', { time: minutes(job.leftMs) })}</p>
            <div role="progressbar" aria-label={t('again.title')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(job.done * 100)} className="mt-1 h-1 overflow-hidden rounded-full bg-fill"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${job.done * 100}%` }} /></div>
          </div>
          <Button size="sm" onClick={() => { again.cancel({ noteId }).then(() => toast(t('again.cancelled')), toastError) }}>{t('common.cancel')}</Button>
        </>
      ) : <><p role="status" className="flex-1">{t('again.ready')}</p><Button size="sm" variant="primary" onClick={onCompare}>{t('again.compare')}</Button></>}
    </div>
  )
}

export const undoAgain = (noteId: string): void => { again.undo({ noteId }).then(() => toast(text('again.undone')), toastError) }
export async function forgetEarlier(noteId: string): Promise<void> {
  try { if (await confirm({ title: text('again.forget.title'), body: text('again.forget.body'), confirm: text('common.delete'), danger: true })) await again.forget({ noteId }) } catch (e) { toastError(e) }
}

function Side({ lines, of }: { lines: Segment[]; of: string }) {
  const { t } = useT()
  if (!lines.length) return <p className="px-3 py-2 text-ink-3" aria-label={`${of}: ${t('again.nothing')}`}>{t('again.nothing')}</p>
  return (
    <div className="selectable min-w-0 space-y-1 px-3 py-2">
      {lines.map((l, i) => {
        const name = l.speaker ?? t(l.source === 'mic' ? 'common.me' : 'transcript.them'), before = lines[i - 1]
        return <p key={l.id} className="wrap-anywhere">{(!before || before.speaker !== l.speaker || (before.source === 'mic') !== (l.source === 'mic')) && <span className="font-medium text-ink-2">{name}: </span>}{l.text}</p>
      })}
    </div>
  )
}

/** The two transcripts beside each other. Nothing is replaced before the person says so. */
export function CompareDialog({ noteId, ready, earlier, onClose }: { noteId: string; ready: NonNullable<AgainState['ready']>; /** another one was already taken before */ earlier: boolean; onClose(): void }) {
  const { t } = useT()
  const found = useQuery(`again:compare:${noteId}:${ready.at}`, () => again.compare({ noteId }))
  useEvent(againContract, 'changed', (e) => { if (e.noteId === noteId) found.reload() })
  const [only, setOnly] = useState(false)
  const rows = useMemo(() => (found.data ? againRows(found.data.before, found.data.after) : []), [found.data])
  const changed = rows.filter((r) => !r.same), shown = only ? changed : rows
  const answer = async (what: 'accept' | 'discard') => {
    try {
      if (what === 'discard' && !(await confirm({ title: t('again.discard.title'), body: t('again.discard.body'), confirm: t('again.discard'), danger: true }))) return
      await again[what]({ noteId })
      if (what === 'accept') toast(t('again.accepted'), { action: { label: t('common.undo'), run: () => undoAgain(noteId) }, ms: 10_000 })
      onClose()
    } catch (e) { toastError(e) }
  }
  const after = t('again.after', { by: nameOf(ready) })
  return (
    <Dialog open onClose={onClose} title={t('again.compare.title')} description={t('again.compare.hint')} width={1040}
      footer={<><Button variant="danger" className="mr-auto" onClick={() => void answer('discard')}>{t('again.discard')}</Button><Button variant="ghost" onClick={onClose}>{t('again.later')}</Button><Button variant="primary" disabled={!found.data} onClick={() => void answer('accept')}>{t('again.accept')}</Button></>}>
      {!found.data ? (found.error ? <p role="alert" className="text-[13px] text-danger">{t('error.again_gone')}</p> : <Spinner />) : (
        <>
          {ready.gaps > 0 && <p className="mb-2 text-[12px] text-ink-2">{t('again.gaps', { n: ready.gaps })}</p>}
          {found.data.cut > 0 && <p className="mb-2 text-[12px] text-ink-2">{t('again.cut', { n: found.data.cut })}</p>}
          {earlier && <p className="mb-2 text-[12px] text-ink-2">{t('again.first')}</p>}
          <div className="mb-2 flex items-center gap-2 text-[12px] text-ink-2"><p role="status" className="flex-1">{changed.length ? t('again.changed.n', { n: changed.length, all: rows.length }) : t('again.same')}</p><span aria-hidden>{t('again.changed')}</span><Switch label={t('again.changed')} checked={only} onChange={setOnly} /></div>
          <div className="overflow-hidden rounded-xl border border-line text-[13px]/5">
            <div className="grid grid-cols-[52px_1fr_1fr] border-b border-line bg-fill text-[12px] font-medium text-ink-2" aria-hidden><span /><span className="px-3 py-1.5">{t('again.before')}</span><span className="truncate border-l border-line px-3 py-1.5">{after}</span></div>
            <ul tabIndex={0} aria-label={t('again.compare.title')} className="max-h-[50vh] overflow-y-auto outline-offset-[-2px]">
              {shown.map((r) => (
                <li key={`${r.startMs}:${r.before[0]?.id ?? r.after[0]?.id}`} className={cx('grid grid-cols-[52px_1fr_1fr] border-b border-line [contain-intrinsic-size:auto_40px] [content-visibility:auto]', r.same && 'text-ink-3')}>
                  <span className="py-2 pl-3 text-[11px] text-ink-3 tabular-nums">{clock(r.startMs)}</span>
                  <Side lines={r.before} of={t('again.before')} />
                  <div className={cx('border-l border-line', !r.same && 'bg-accent-soft')}><Side lines={r.after} of={after} /></div>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </Dialog>
  )
}
