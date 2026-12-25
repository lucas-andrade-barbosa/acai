/**
 * Sending action items as tasks: what every task service shares. The person picks the items and the destination, and
 * reads each task as it will be created. Each task carries a short reference made from the note and the item, which is
 * looked for before creating, so a lost answer or a second send does not make the same task twice. A task that is
 * there already is left as it is and said so; one found in another place, or that cannot be looked for, waits for the
 * person. Changing one sends only the fields the person ticked after seeing what is there now, and only while that is
 * still what is there.
 */
import { createHash } from 'node:crypto'
import type { Comparison, TaskField, TaskOutcome } from '@shared/contracts/connectors'
import type { Id } from '@shared/types'
import type { NoteExport } from './note'
import { action, DeliveryError, type Action, type Job, type Option } from './provider'

export interface TaskItem { mark: string; title: string; owner: string | null; ownerEmail: string | null; dueAt: number | null }
export interface TaskDraft {
  mark: string
  title: string
  text: string
  /** YYYY-MM-DD */
  due: string | null
  owner: string | null
  /** the address to find the person by; only when the person asked for that */
  assign: string | null
  /** the person asked for these fields of the task that is there to be replaced, having seen it as `seen` */
  update?: { fields: TaskField[]; seen: string }
  /** the item this one was before it was reworded, whose task it takes over */
  from?: string
  /** the person was told it may exist and asked for it to be created */
  again?: boolean
}
export interface TaskPayload { lang: NoteExport['lang']; tasks: TaskDraft[] }

/** A task as the service has it now, with Markdown escapes taken off. */
export interface Found {
  id: string; url: string; title: string; text: string; due: string | null; assignees: { id: string; name: string }[]
  /** set when the text there has what `text` cannot show, such as mentions or pictures: the whole of it, so that a change is noticed. It is not replaced */
  rich?: string
}
export interface Search {
  /** in the list or project that was chosen */
  here: Map<string, Found>
  /** in another one, where the service can tell */
  elsewhere: Map<string, { url: string; where: string }>
  /** the service gave only part of the list, so not finding a task says nothing */
  partial?: boolean
}

/** Where to look: reading needs no delivery. */
export type Spot = Pick<Job, 'connection' | 'api' | 'options'>

export interface TaskService {
  /** which of these references are already there */
  existing(spot: Spot, marks: string[]): Promise<Search>
  /** who has this address there, or null; left out when the service cannot tell */
  assignee?(spot: Spot, email: string): Promise<string | null>
  create(job: Job<TaskPayload>, draft: TaskDraft, assignee: string | null): Promise<string>
  /** replaces only what `change` has */
  update(spot: Spot, found: Found, change: Change): Promise<void>
  /** the service refuses a second task for the same request, so asking again after a lost answer is safe */
  refusesTwice?: boolean
  /** a new owner joins the ones who are there */
  adds?: boolean
}
/** The fields to replace, and nothing about the others. */
export interface Change { title?: string; text?: string; due?: string | null; assignee?: string }

/**
 * Text as a Markdown field shows it, character for character: no links, headings, lists, emphasis or code, and an
 * invisible joiner after `@` so that nobody is called. Web addresses are left as they are, and show as themselves.
 */
export function markdown(text: string): string {
  return text.split('\n').map((line) => line.trimStart()
    .split(/(https?:\/\/[^\s<>[\]()"'`\\]+)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[\\`*_~[\]<>|]/g, '\\$&').replace(/&(?=#?\w+;)/g, '\\&').replace(/(^|[^\w.])@(?=[\p{L}\p{N}_])/gu, '$1@\u2060')))
    .join('')
    .replace(/^([#+=-])/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')).join('\n')
}
/** What a Markdown field holds, as it reads. */
export const unmarkdown = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\u2060/g, '')

const TITLE_LIMIT = 250

export const markOf = (noteId: Id, title: string): string => createHash('sha256').update(`${noteId}\n${title.trim().toLowerCase()}`).digest('hex').slice(0, 12)

/** The reference as it is written in a task, and as it is looked for. */
export const reference = (mark: string): string => `Ref. Açaí: ${mark}`
export const marksIn = (text: string | null | undefined): string[] => [...(text ?? '').matchAll(/Ref\. Açaí: ([0-9a-f]{12})/g)].map((m) => m[1]!)

const FIELDS: TaskField[] = ['title', 'text', 'due', 'owner']

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The open action items of a note; the same words twice are one item. */
export function itemsOf(note: Pick<NoteExport, 'id' | 'tasks'>): TaskItem[] {
  const out = new Map<string, TaskItem>()
  for (const task of note.tasks) {
    const title = oneLine(task.title)
    const mark = markOf(note.id, title)
    if (title && !out.has(mark)) out.set(mark, { mark, title, owner: task.owner, ownerEmail: task.ownerEmail, dueAt: task.dueAt })
  }
  return [...out.values()]
}

export const day = (at: number): string => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function composeTasks(note: NoteExport, options: Record<string, string>): TaskPayload {
  const marks = (id: string) => new Set((options[id] ?? '').split(','))
  const picked = marks('items')
  const fields = marks('fields')
  const again = marks('again')
  const pt = note.lang === 'pt-BR'
  return {
    lang: note.lang,
    tasks: itemsOf(note).filter((item) => picked.has(item.mark)).map((item) => {
      const letters = Array.from(item.title)
      const long = letters.length > TITLE_LIMIT
      const owner = item.owner === null ? null : oneLine(item.owner)
      const text = [
        long ? item.title : '',
        pt ? `Da reunião “${oneLine(note.title)}”, ${note.date}.` : `From the meeting “${oneLine(note.title)}”, ${note.date}.`,
        owner ? `${pt ? 'Responsável' : 'Owner'}: ${owner}.` : '',
        reference(item.mark),
      ].filter(Boolean).join('\n')
      return {
        mark: item.mark, title: long ? `${letters.slice(0, TITLE_LIMIT - 1).join('')}…` : item.title, text,
        due: item.dueAt === null ? null : day(item.dueAt), owner,
        assign: options.assign === '1' ? item.ownerEmail : null,
        ...(options.update === item.mark ? { update: { fields: FIELDS.filter((f) => fields.has(f)), seen: options.seen ?? '' }, ...(options.of ? { from: options.of } : {}) } : {}),
        ...(again.has(item.mark) ? { again: true } : {}),
      }
    }),
  }
}

export function showTasks({ lang, tasks }: TaskPayload): string {
  const pt = lang === 'pt-BR'
  return tasks.map((task, i) => {
    const owner = task.assign
      ? (pt ? `${task.owner || task.assign}, procurado pelo e-mail ${task.assign}` : `${task.owner || task.assign}, looked up by the e-mail ${task.assign}`)
      : (pt ? 'ninguém é atribuído' : 'nobody is assigned')
    const due = task.due ? new Date(`${task.due}T12:00:00`).toLocaleDateString(lang, { dateStyle: 'long' }) : pt ? 'sem data' : 'no date'
    if (task.update) {
      const has = (f: TaskField) => task.update!.fields.includes(f)
      return [
        `${i + 1}. ${task.title}`,
        pt ? 'Já existe: só o que está abaixo é substituído nessa tarefa.' : 'It exists: only what is below is replaced in that task.',
        ...(has('title') ? [`${pt ? 'Título' : 'Title'}: ${task.title}`] : []),
        ...(has('due') ? [`${pt ? 'Data' : 'Due'}: ${due}`] : []),
        ...(has('owner') ? [`${pt ? 'Responsável' : 'Assignee'}: ${owner}`] : []),
        ...(has('text') ? [`${pt ? 'Texto' : 'Text'}:\n${task.text}`] : []),
      ].join('\n')
    }
    return [
      `${i + 1}. ${task.title}`,
      ...(task.again ? [pt ? 'Será criada mesmo que já exista em outro lugar ou que não dê para saber se existe.' : 'It will be created even if it exists elsewhere, or there is no telling whether it does.'] : []),
      `${pt ? 'Data' : 'Due'}: ${due}`,
      `${pt ? 'Responsável' : 'Assignee'}: ${owner}`,
      `${pt ? 'Texto' : 'Text'}:\n${task.text}`,
    ].join('\n')
  }).join('\n\n')
}

/** A person who cannot be found leaves the task unassigned; any other failure stops the send. */
async function find(service: TaskService, spot: Spot, email: string): Promise<string | null> {
  try { return (await service.assignee?.(spot, email)) ?? null } catch (e) {
    if (e instanceof DeliveryError && (e.code === 'not_found' || e.code === 'forbidden')) return null
    throw e
  }
}

/** What differs between the task that is there and what the note says now. */
function differences(found: Found, draft: TaskDraft, who: string | null): TaskField[] {
  // a reworded item may leave its first reference in the task: that alone is no difference
  const said = (text: string) => oneLine(text.replace(/Ref\. Açaí: [0-9a-f]{12}/g, ''))
  return [
    ...(oneLine(found.title) !== oneLine(draft.title) ? ['title' as const] : []),
    ...(said(found.text) !== said(draft.text) ? ['text' as const] : []),
    ...(found.due !== draft.due ? ['due' as const] : []),
    ...(who && !found.assignees.some((a) => a.id === who) ? ['owner' as const] : []),
  ]
}

/** The task exactly as it was shown to the person. */
const seenAs = (f: Found): string => createHash('sha256').update(JSON.stringify([f.id, f.title, f.rich ?? f.text, f.due, f.assignees.map((a) => a.id).sort()])).digest('hex').slice(0, 32)

/** The references an item can be found by, the one that was asked for first. */
const marksOf = (draft: TaskDraft, aliases: string[]): string[] => [...new Set([...(draft.from ? [draft.from] : []), draft.mark, ...aliases])]
const pick = <T>(from: Map<string, T>, marks: string[]): T | undefined => { for (const m of marks) if (from.has(m)) return from.get(m); return undefined }

type Outcome = Omit<TaskOutcome, 'title'>

/** One action item: finds it, and creates, updates or leaves it. */
async function one(service: TaskService, job: Job<TaskPayload>, listed: Search, draft: TaskDraft): Promise<Outcome> {
  const out = { item: draft.mark, where: null, differs: [] as TaskField[], unassigned: false, code: null }
  const tried = job.tried(draft.mark)
  const marks = marksOf(draft, job.aliases(draft.mark))
  // read again right before it is changed: other items of this send may have taken a while
  const search = draft.update?.fields.length ? await service.existing(job, marks) : listed
  const here = pick(search.here, marks)
  if (here) {
    const who = draft.assign ? await find(service, job, draft.assign) : null
    const differs = differences(here, draft, who)
    const asked = differs.filter((f) => draft.update?.fields.includes(f))
    // someone changed it there after the person looked: what they did not see is not replaced
    if (asked.length && seenAs(here) !== draft.update!.seen) return { ...out, result: 'stale', url: here.url, differs }
    const change = asked.filter((f) => !(f === 'text' && here.rich))
    if (change.length) {
      await service.update(job, here, {
        ...(change.includes('title') ? { title: draft.title } : {}), ...(change.includes('text') ? { text: draft.text } : {}),
        ...(change.includes('due') ? { due: draft.due } : {}), ...(change.includes('owner') ? { assignee: who! } : {}),
      })
    }
    const unassigned = !!draft.assign && !here.assignees.length && !change.includes('owner')
    job.created(draft.mark, here.url, unassigned)
    // the reference in its text is still the one of the item before it was reworded
    if (draft.from) job.created(draft.from, here.url, unassigned)
    // one this delivery made, whose answer was lost, is not one that was there before
    return { ...out, result: draft.update?.fields.length ? 'updated' : tried?.mine ? 'created' : 'existed', url: here.url, differs: differs.filter((f) => !change.includes(f)), unassigned }
  }
  const ask = (result: 'elsewhere' | 'unknown', url: string | null, where: string | null = null): Outcome => ({ ...out, result, url, where })
  // one that is somewhere else counts before anything else, and above all when it may be the one this delivery made
  const known = pick(search.elsewhere, marks)
  if (known && (!draft.again || tried?.mine)) {
    if (tried?.mine && !draft.again) job.created(draft.mark, known.url, false)
    return ask('elsewhere', known.url, known.where)
  }
  const made = job.made(draft.mark)
  if (draft.update) return ask('unknown', made.here)
  // Asked for before, and not listed: it may have been finished, moved, archived or deleted since, or still be on its
  // way. Only the person can say, unless the service itself refuses a second one and this was asked moments ago.
  if (tried && !(tried.mine ? tried.recent && service.refusesTwice && !search.partial : draft.again)) return ask('unknown', null)
  if (!draft.again && !tried) {
    if (made.here !== null) return ask('unknown', made.here)
    if (made.elsewhere) return ask('elsewhere', made.elsewhere.url, made.elsewhere.where)
    if (made.unconfirmed || search.partial) return ask('unknown', null)
  }
  const who = draft.assign ? await find(service, job, draft.assign) : null
  job.trying(draft.mark)
  let url: string
  try { url = await service.create(job, draft, who) } catch (e) {
    // an answer that was lost leaves it unknown whether the task exists, and a later refusal says nothing about that one
    if (e instanceof DeliveryError && e.retry !== 'maybe') {
      if (!tried) job.settled(draft.mark)
      else if (tried.mine && e.retry === 'no' && !STOPS.has(e.code)) return ask('unknown', null)
    }
    throw e
  }
  const unassigned = !!draft.assign && !who
  job.created(draft.mark, url, unassigned)
  return { ...out, result: 'created', url, unassigned }
}

/** What the person sees before changing a task that is there: each field that differs, as it is and as it would be. */
async function compare(service: TaskService, spot: Spot, draft: TaskDraft, aliases: string[]): Promise<Comparison | null> {
  const marks = marksOf(draft, aliases)
  const here = pick((await service.existing(spot, marks)).here, marks)
  if (!here) return null
  const who = draft.assign ? await find(service, spot, draft.assign) : null
  const names = here.assignees.map((a) => a.name).filter(Boolean)
  const owner = draft.owner || draft.assign
  const rows: Record<TaskField, Omit<Comparison['fields'][number], 'id'>> = {
    // the same item with another title was renamed there, not here
    title: { now: here.title, next: draft.title, tick: !!draft.from },
    // never ticked beforehand: it may hold what others wrote
    text: { now: here.text, next: draft.text, tick: false },
    due: { now: here.due, next: draft.due, tick: draft.due !== null },
    owner: { now: here.assignees.length ? names.join(', ') : null, next: service.adds ? [...names, owner].join(', ') : owner, tick: true },
  }
  return { url: here.url, title: here.title, seen: seenAs(here), rich: !!here.rich, fields: differences(here, draft, who).map((id) => ({ id, ...rows[id] })) }
}

/** failures that are about the connection or the note, so the other items would meet them too */
const STOPS = new Set(['auth_expired', 'note_changed', 'not_connected'])

export function taskAction(place: Option, service: TaskService): Action {
  const options: Option[] = [
    { ...place, perNote: true, requiredIfListed: true },
    { id: 'items', type: 'items', perNote: true, label: { pt: 'Itens de ação', en: 'Action items' } },
  ]
  if (service.assignee) options.push({ id: 'assign', type: 'switch', optional: true, perNote: true, label: { pt: 'Atribuir ao responsável, procurando pelo e-mail', en: 'Assign to the owner, looked up by e-mail' } })
  return action<TaskPayload>({
    id: 'tasks', label: { pt: 'Criar tarefas', en: 'Create tasks' }, options,
    compose: composeTasks,
    show: showTasks,
    tasks: {
      compare: (spot, payload, item, aliases) => {
        const draft = (payload as TaskPayload).tasks.find((t) => t.mark === item)
        return draft ? compare(service, spot, draft, aliases) : Promise.resolve(null)
      },
      titles: async (spot, marks) => {
        const { here } = await service.existing(spot, marks)
        return marks.flatMap((item) => { const f = here.get(item); return f ? [{ item, title: f.title, url: f.url }] : [] })
      },
    },
    async run(job) {
      const drafts = job.payload.tasks
      if (!drafts.length) throw new DeliveryError('no_items', 'None of the chosen action items is in the note any more.')
      const search = await service.existing(job, [...new Set(drafts.flatMap((d) => marksOf(d, job.aliases(d.mark))))])
      let first: string | undefined
      let failure: DeliveryError | undefined
      for (const draft of drafts) {
        try {
          const done = await job.step(`task:${draft.mark}`, () => one(service, job, search, draft))
          job.report(done)
          first ??= done.url ?? undefined
        } catch (e) {
          // one item failing does not stop the rest, unless they would fail the same way
          if (!(e instanceof DeliveryError) || e.retry === 'yes' || STOPS.has(e.code)) throw e
          job.report({ item: draft.mark, result: 'failed', url: null, where: null, differs: [], unassigned: false, code: e.retry === 'maybe' ? 'uncertain' : e.code })
          if (!failure || (e.retry === 'maybe' && failure.retry !== 'maybe')) failure = e
        }
      }
      if (failure) throw failure
      return first ? { url: first } : {}
    },
  })
}
