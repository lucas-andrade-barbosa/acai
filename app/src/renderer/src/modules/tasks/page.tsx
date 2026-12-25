import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { CalendarDays, ListChecks, MessageSquareText, MoreHorizontal, Pencil, Trash2, UserRound, UserX } from 'lucide-react'
import { clock } from '@shared/clock'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { TASK_ORDERS, TASK_STATES, tasksContract, type TaskItem, type TaskOrder, type TaskState } from '@shared/contracts/tasks'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go, queryOf, useRouter } from '../../core/router'
import { Button, confirm, cx, Empty, IconButton, Input, Menu, Page, Popover, Select, Spinner, toast, toastError } from '../../ui'
import { Tabs } from '../../ui/tabs'
import { Picker } from '../../ui/picker'
import { dateField, fromDateField, groupsOf, isLate } from './groups'

const tasks = client(tasksContract), people = client(peopleContract)
const STEP = 60
const quiet = 'inline-flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] hover:bg-fill-hover'
const known = 'text-ink-2 hover:text-ink', unknown = 'text-ink-3 hover:text-ink'

export function TasksPage() {
  const { t } = useT()
  // what is shown is in the address, so coming back from a note finds it as it was
  const asked = queryOf(useRouter((s) => s.path))
  const state: TaskState = asked.get('state') === 'done' ? 'done' : 'open'
  const by = TASK_ORDERS.find((o) => o === asked.get('by')) ?? 'due', mine = asked.get('mine') === '1'
  const [query, setQuery] = useState('')
  const show = (next: { state?: TaskState; by?: TaskOrder; mine?: boolean }) => {
    const v = { state, by, mine, ...next }
    go(`/tasks?state=${v.state}&by=${v.by}${v.mine ? '&mine=1' : ''}`, { replace: true })
  }
  return (
    <Page title={t('tasks.title')} width={760}>
      <Tabs id="tasks-tab" label={t('tasks.views')} value={state} onChange={(v) => show({ state: v })} className="mb-3 w-fit" options={TASK_STATES.map((v) => ({ value: v, label: t(`tasks.state.${v}`) }))} />
      <div className="mb-4 flex gap-2">
        <Input type="search" aria-label={t('common.search')} placeholder={t('tasks.search')} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} />
        <Button aria-pressed={mine} variant={mine ? 'primary' : 'soft'} icon={UserRound} onClick={() => show({ mine: !mine })}>{t('tasks.mine')}</Button>
        <Select label={t('tasks.by')} value={by} onChange={(v) => show({ by: v })} className="shrink-0" options={TASK_ORDERS.map((v) => ({ value: v, label: t(`tasks.by.${v}`) }))} />
      </div>
      <div role="tabpanel" aria-labelledby={`tasks-tab-${state}`}><List state={state} by={by} mine={mine} query={query} /></div>
    </Page>
  )
}

function List({ state, by, mine, query }: { state: TaskState; by: TaskOrder; mine: boolean; query: string }) {
  const { t } = useT()
  const [wanted, setWanted] = useState({ state, by, mine, query, limit: STEP })
  if (wanted.state !== state || wanted.by !== by || wanted.mine !== mine || wanted.query !== query) setWanted({ state, by, mine, query, limit: STEP })
  // the rows already there stay until the new ones arrive, and are drawn as what they were asked for
  const q = useQuery('tasks', () => tasks.list(wanted).then((r) => ({ ...r, asked: wanted })))
  useEffect(() => q.reload(), [wanted]) // eslint-disable-line react-hooks/exhaustive-deps
  useEvent(tasksContract, 'changed', q.reload)
  useEvent(notesContract, 'changed', q.reload)
  useEvent(peopleContract, 'changed', q.reload)
  const more = !!q.data && q.data.items.length < q.data.total
  const end = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more || !end.current) return
    const seen = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { seen.disconnect(); setWanted((w) => ({ ...w, limit: w.limit + STEP })) } }, { rootMargin: '200px' })
    seen.observe(end.current)
    return () => seen.disconnect()
  }, [more, q.data])

  const boxes = () => [...list.current?.querySelectorAll<HTMLInputElement>('input[data-task]') ?? []]
  // a task that was ticked or deleted leaves the list: the keyboard goes on from the one that took its place
  const left = useRef<number | null>(null)
  useEffect(() => {
    if (left.current === null || (document.activeElement && document.activeElement !== document.body)) return
    const all = boxes()
    all[Math.min(left.current, all.length - 1)]?.focus()
    left.current = null
  }, [q.data])
  const leaving = (id: string) => { left.current = boxes().findIndex((b) => b.dataset.task === id) }
  const onKey = (e: KeyboardEvent) => {
    const row = (e.target as HTMLElement).dataset.task
    if (!row || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    e.preventDefault()
    const all = boxes()
    all[all.findIndex((b) => b.dataset.task === row) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
  }

  const groups = useMemo(() => (q.data ? groupsOf(q.data.items, q.data.asked.by, q.data.asked.state, Date.now()) : []), [q.data])
  if (!q.data) return q.loading ? <Spinner /> : q.error ? <Empty icon={ListChecks} title={q.error.message}><Button onClick={q.reload}>{t('common.retry')}</Button></Empty> : null
  if (!q.data.any) return <Empty icon={ListChecks} title={t('tasks.empty')} body={t('tasks.empty.body')} />
  if (!q.data.items.length) return <Empty icon={ListChecks} title={t(q.data.asked.query || q.data.asked.mine ? 'tasks.nothing' : `tasks.empty.${q.data.asked.state}`)} />
  return (
    <div ref={list} onKeyDown={onKey}>
      {groups.map((g) => {
        const label = 'key' in g.label ? t(g.label.key) : g.label.text
        return (
          <section key={g.key} aria-label={label} className="mb-5">
            <h2 className="mb-1 truncate px-2 text-[12px] font-semibold text-ink-2">{label}</h2>
            <ul>{g.items.map((task) => <Row key={task.id} task={task} meeting={q.data!.asked.by !== 'meeting'} onLeave={() => leaving(task.id)} />)}</ul>
          </section>
        )
      })}
      {more && <div ref={end} className="flex justify-center py-3"><Spinner /></div>}
    </div>
  )
}

function Row({ task, meeting, onLeave }: { task: TaskItem; meeting: boolean; onLeave: () => void }) {
  const { t, lang } = useT()
  const [editing, setEditing] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const title = useRef<HTMLButtonElement>(null)
  const change = (patch: Omit<Parameters<typeof tasks.update>[0], 'id'>) => tasks.update({ id: task.id, ...patch })
  const tick = () => {
    onLeave()
    change({ done: !task.done }).then(() => toast(t(task.done ? 'tasks.reopened' : 'tasks.completed'), { action: { label: t('common.undo'), run: () => { change({ done: task.done }).catch(toastError) } } }), toastError)
  }
  const remove = async () => {
    if (!await confirm({ title: t('tasks.delete.confirm'), body: t('tasks.delete.body'), confirm: t('common.delete'), danger: true })) return
    onLeave()
    tasks.remove({ id: task.id }).catch(toastError)
  }
  const stop = () => { setEditing(false); requestAnimationFrame(() => title.current?.focus()) }
  const late = isLate(task, Date.now()), owner = task.owner && (task.owner.isMe ? t('common.me') : task.owner.name)
  const noteTitle = task.noteTitle || t('common.untitled')
  return (
    <li className="group flex gap-2.5 rounded-lg px-2 py-1.5 hover:bg-fill">
      <input type="checkbox" data-task={task.id} aria-label={t('tasks.check', { title: task.title })} checked={task.done} onChange={tick} className="mt-1 size-4 shrink-0 accent-accent" />
      <div className="min-w-0 flex-1">
        {editing ? <Text value={task.title} onDone={(text) => { stop(); if (text && text !== task.title) change({ title: text }).catch(toastError) }} />
          : <button ref={title} type="button" aria-label={t('tasks.edit', { title: task.title })} onClick={() => setEditing(true)} className={cx('block w-full rounded text-left [overflow-wrap:anywhere]', task.done && 'text-ink-3 line-through')}>{task.title}</button>}
        <div className="-ml-1.5 mt-0.5 flex flex-wrap items-center gap-x-1">
          <Due task={task} late={late} lang={lang} onChange={(dueAt) => change({ dueAt }).catch(toastError)} />
          <button type="button" className={cx(quiet, owner ? known : unknown)} aria-label={owner ? t(task.proposed.owner ? 'tasks.owner.proposed' : 'tasks.owner.of', { name: owner }) : t('tasks.owner')} onClick={() => setChoosing(true)}><UserRound size={12} aria-hidden /><span className="max-w-40 truncate">{owner ?? t('tasks.owner')}</span>{task.proposed.owner && <Proposed />}</button>
          {meeting && <button type="button" className={cx(quiet, known)} aria-label={t('tasks.note', { title: noteTitle })} onClick={() => go(`/note/${task.noteId}${task.own ? '?view=mine' : ''}`)}><span className="max-w-60 truncate">{noteTitle}</span></button>}
          {task.line && <button type="button" className={cx(quiet, known, 'tabular-nums')} aria-label={t('tasks.line.at', { time: clock(task.line.startMs) })} onClick={() => go(`/note/${task.noteId}?panel=transcript&line=${task.line!.id}`)}><MessageSquareText size={12} aria-hidden />{clock(task.line.startMs)}</button>}
        </div>
      </div>
      <Menu align="end" trigger={<IconButton icon={MoreHorizontal} label={t('tasks.options', { title: task.title })} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100" />} items={[
        { label: t('tasks.reword'), icon: Pencil, run: () => setEditing(true) },
        ...(meeting ? [] : [{ label: t('tasks.note', { title: noteTitle }), icon: ListChecks, run: () => go(`/note/${task.noteId}${task.own ? '?view=mine' : ''}`) }]),
        '-', { label: t('common.delete'), icon: Trash2, danger: true, run: () => { void remove() } },
      ]} />
      {choosing && <Owner task={task} onClose={() => setChoosing(false)} onPick={(ownerId) => { setChoosing(false); change({ ownerId }).catch(toastError) }} />}
    </li>
  )
}

/** The AI understood it from the conversation. Choosing a person or saving a date, the same one too, makes it the person's own. */
const Proposed = () => { const { t } = useT(); return <span className="text-ink-3">· {t('tasks.proposed')}</span> }

/** Enter or leaving the field keeps what was typed, Escape does not. */
function Text({ value, onDone }: { value: string; onDone: (text: string | null) => void }) {
  const { t } = useT()
  const over = useRef(false)
  const end = (text: string | null) => { if (!over.current) { over.current = true; onDone(text) } }
  return <Input autoFocus defaultValue={value} maxLength={2000} aria-label={t('tasks.text')} onBlur={(e) => end(e.target.value.trim())} onKeyDown={(e) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') end(e.currentTarget.value.trim())
    if (e.key === 'Escape') { e.stopPropagation(); end(null) }
  }} />
}

function Due({ task, late, lang, onChange }: { task: TaskItem; late: boolean; lang: string; onChange: (at: number | null) => void }) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const now = new Date(), at = task.dueAt === null ? null : new Date(task.dueAt)
  const date = at?.toLocaleDateString(lang, { day: 'numeric', month: 'short', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setOpen(false)
    onChange(fromDateField(String(new FormData(e.currentTarget).get('due'))))
  }
  return (
    <Popover open={open} onOpenChange={setOpen} trigger={<button type="button" className={cx(quiet, late ? 'text-danger' : date ? known : unknown)} aria-label={date ? t(`tasks.due.${late ? 'late' : 'of'}${task.proposed.due ? '.proposed' : ''}`, { date }) : t('tasks.due')}><CalendarDays size={12} aria-hidden />{date ?? t('tasks.due')}{task.proposed.due && <Proposed />}</button>}>
      <form onSubmit={save} className="flex flex-col gap-2">
        <Input type="date" name="due" aria-label={t('tasks.due')} defaultValue={dateField(task.dueAt)} min="2000-01-01" max="2099-12-31" autoFocus />
        <div className="flex justify-end gap-2">
          {date && <Button size="sm" variant="ghost" onClick={() => { setOpen(false); onChange(null) }}>{t('tasks.due.clear')}</Button>}
          <Button size="sm" variant="primary" type="submit">{t('common.save')}</Button>
        </div>
      </form>
    </Popover>
  )
}

function Owner({ task, onPick, onClose }: { task: TaskItem; onPick: (id: string | null) => void; onClose: () => void }) {
  const { t } = useT()
  const [query, setQuery] = useState('')
  const q = useQuery(`owners ${query.trim()}`, () => people.list({ query: query.trim(), sort: 'recent', limit: 50 }))
  return (
    <Picker title={t('tasks.owner')} placeholder={t('tasks.owner.search')} width={440} filter={false} query={query} onQuery={setQuery} onClose={onClose} onPick={(id) => onPick(id || null)} empty={q.loading ? t('common.loading') : t('common.noResults')}
      items={[
        ...(q.data?.items ?? []).map((p) => ({ id: p.id, label: p.isMe ? `${p.name} (${t('common.me')})` : p.name, checked: p.id === task.owner?.id, ...(p.companyName || p.email ? { hint: p.companyName ?? p.email } : {}) })),
        // last, so that Enter on a list just opened does not take the owner away
        ...(query.trim() || !task.owner ? [] : [{ id: '', label: t('tasks.group.nobody'), icon: UserX }]),
      ]} />
  )
}
