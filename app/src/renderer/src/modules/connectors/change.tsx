/** Changing a task that is there: each field that differs, as it is now and as it would be, and only what is ticked goes. */
import { useEffect, useState } from 'react'
import type { Comparison, Destination, FormerTask, NoteTask, TaskField } from '@shared/contracts/connectors'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Spinner } from '../../ui'
import { connectors, open } from './common'

/** What may be sent: the ticked fields, with the mark of what was on screen; null while nothing is. */
export type Approved = { fields: string; seen: string } | null

export function Change({ noteId, destination, onReady }: { noteId: string; destination: Destination; onReady: (approved: Approved) => void }) {
  const { t, lang } = useT()
  const found = useQuery(`connectors.compare:${noteId}:${JSON.stringify(destination)}`, async () => ({ task: await connectors.compare({ noteId, ...destination }) }))
  const task = found.loading ? undefined : found.data?.task
  // ticks belong to what was shown: another answer starts over
  const [ticks, setTicks] = useState<{ of: Comparison; on: TaskField[] } | null>(null)
  const on = !task ? [] : ticks?.of === task ? ticks.on : task.fields.filter((f) => f.tick).map((f) => f.id)
  const approved = task && on.length ? `${on.join(',')}\n${task.seen}` : ''
  useEffect(() => {
    const [fields, seen] = approved.split('\n')
    onReady(fields && seen ? { fields, seen } : null)
    return () => onReady(null)
  }, [approved]) // eslint-disable-line react-hooks/exhaustive-deps
  if (found.error) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="min-w-40 flex-1 text-[12px] text-danger">{found.error.message}</p>
        <Button size="sm" onClick={found.reload}>{t('common.retry')}</Button>
      </div>
    )
  }
  if (task === undefined) return <Spinner />
  if (!task) return <p role="alert" className="text-[12px] text-ink-2">{t('connectors.change.gone')}</p>
  if (!task.fields.length) return <p className="text-[12px] text-ink-2">{t('connectors.change.same')}</p>
  const say = (id: TaskField, value: string | null): string =>
    !value ? t(`connectors.change.no.${id}`) : id === 'due' ? new Date(`${value}T12:00:00`).toLocaleDateString(lang, { dateStyle: 'long' }) : value
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-[12px] font-medium text-ink-2">{t('connectors.change', { title: task.title })}</legend>
      {task.fields.map((f) => (
        <div key={f.id} className="rounded-lg border border-line px-3 py-2 text-[12px]">
          <label className="flex items-center gap-2.5 text-[13px]">
            <input type="checkbox" className="size-4 shrink-0 accent-ink" checked={on.includes(f.id)} disabled={f.id === 'text' && task.rich}
              onChange={(e) => setTicks({ of: task, on: e.target.checked ? [...on, f.id] : on.filter((id) => id !== f.id) })} />
            {t(f.id === 'text' && task.rich ? 'connectors.change.rich' : `connectors.change.${f.id}`)}
          </label>
          <dl className="mt-1.5 space-y-1.5 pl-6.5">
            <dt className="text-ink-3">{t('connectors.change.now')}</dt>
            <dd className="selectable max-h-32 overflow-y-auto break-words whitespace-pre-wrap">{say(f.id, f.now)}</dd>
            <dt className="text-ink-3">{t('connectors.change.next')}</dt>
            <dd className="selectable max-h-32 overflow-y-auto break-words whitespace-pre-wrap">{say(f.id, f.next)}</dd>
          </dl>
        </div>
      ))}
    </fieldset>
  )
}

/** Before a new task is made: the ones made from items that were reworded since, one of which may be this one. */
export function Former({ noteId, destination, picked, onUpdate }: { noteId: string; destination: Destination; picked: string[]; onUpdate: (task: FormerTask, item: NoteTask) => void }) {
  const { t } = useT()
  const place = JSON.stringify([destination.connectionId, destination.action, destination.options])
  const items = useQuery(`connectors.tasks:${noteId}`, () => connectors.tasks({ noteId }))
  const former = useQuery(`connectors.former:${noteId}:${place}`, () => connectors.former({ noteId, ...destination }))
  const chosen = (items.data ?? []).filter((i) => picked.includes(i.id))
  const fresh = chosen.filter((i) => !i.sent.length)
  if (!former.data?.length || !fresh.length) return null
  const only = chosen.length === 1 ? chosen[0] : undefined
  return (
    <section role="status" aria-label={t('connectors.former')} className="space-y-1.5 rounded-lg border border-line bg-fill px-3 py-2 text-[12px]">
      <p>{t('connectors.former.body')} {!only && t('connectors.former.one')}</p>
      <ul className="space-y-1">
        {former.data.map((f) => (
          <li key={f.item} className="flex flex-wrap items-center gap-x-2">
            <button type="button" onClick={() => open(f.url)} className="min-w-0 text-left break-words underline hover:text-ink">{f.title}</button>
            {only && <Button size="sm" variant="ghost" onClick={() => onUpdate(f, only)}>{t('connectors.former.update')}</Button>}
          </li>
        ))}
      </ul>
    </section>
  )
}
