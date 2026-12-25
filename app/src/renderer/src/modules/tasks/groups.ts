import type { TaskItem, TaskOrder, TaskState } from '@shared/contracts/tasks'

export interface Group { key: string; /** a string of the app, or the name of someone or of a meeting */ label: { key: string } | { text: string }; items: TaskItem[] }

/** The start of a day, counted from today. Not a fixed number of hours: a day can have 23 or 25. */
export const dayStart = (now: number, days = 0): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime() }
export const isLate = (task: Pick<TaskItem, 'done' | 'dueAt'>, now: number): boolean => !task.done && task.dueAt !== null && task.dueAt < dayStart(now)

function dueGroup(at: number | null, state: TaskState, now: number): string {
  if (at === null) return 'none'
  if (state === 'done') return 'dated'
  if (at < dayStart(now)) return 'late'
  if (at < dayStart(now, 1)) return 'today'
  if (at < dayStart(now, 2)) return 'tomorrow'
  return at < dayStart(now, 8) ? 'week' : 'later'
}

/** Cuts a list that is already in order into groups with a title each. */
export function groupsOf(items: TaskItem[], by: TaskOrder, state: TaskState, now: number): Group[] {
  const out: Group[] = []
  for (const item of items) {
    const due = dueGroup(item.dueAt, state, now)
    const key = by === 'due' ? due : by === 'person' ? item.owner?.id ?? '' : item.noteId
    const last = out.at(-1)
    if (last?.key === key) { last.items.push(item); continue }
    const named = (text: string, other: string) => (text ? { text } : { key: other })
    out.push({ key, items: [item], label: by === 'due' ? { key: `tasks.group.${due}` }
      : by === 'person' ? (item.owner?.isMe ? { key: 'common.me' } : named(item.owner?.name ?? '', 'tasks.group.nobody')) : named(item.noteTitle, 'common.untitled') })
  }
  return out
}

/** `2031-02-28` for a date field, on this computer's clock, and back to noon of that day. */
export function dateField(at: number | null): string {
  if (at === null) return ''
  const d = new Date(at), two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
export const fromDateField = (value: string): number | null => { const at = new Date(`${value}T12:00:00`).getTime(); return Number.isFinite(at) ? at : null }
