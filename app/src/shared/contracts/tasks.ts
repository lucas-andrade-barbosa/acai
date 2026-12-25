import { z } from 'zod'
import { defineContract, method } from '../contract'
import type { Id } from '../types'

export const TASK_STATES = ['open', 'done'] as const
export const TASK_ORDERS = ['due', 'person', 'meeting'] as const
export type TaskState = (typeof TASK_STATES)[number]
export type TaskOrder = (typeof TASK_ORDERS)[number]

export interface TaskItem {
  id: Id; title: string; done: boolean; dueAt: number | null
  owner: { id: Id; name: string; isMe: boolean } | null
  noteId: Id; noteTitle: string; noteAt: number
  /** taken from what was said by the AI, and not confirmed or chosen by the person */
  proposed: { owner: boolean; due: boolean }
  /** written by the person in their own notes, rather than in the AI notes */
  own: boolean
  /** the line of the conversation it came from, while that line can be shown */
  line: { id: Id; startMs: number } | null
}

export const tasksContract = defineContract('tasks', {
  /** in the order asked for, so that each group of it is together; notes in the trash and the invented one are left out */
  list: method(z.object({
    state: z.enum(TASK_STATES).default('open'), by: z.enum(TASK_ORDERS).default('due'),
    /** of the person, or written by them for nobody in particular */
    mine: z.boolean().default(false), query: z.string().max(200).default(''),
    limit: z.number().int().min(1).max(20_000).default(100),
  })).returns<{ items: TaskItem[]; total: number; /** in the whole library, whatever was asked for */ any: boolean }>(),
  /** changes only the fields given, in the task and in the checkboxes of its note */
  update: method(z.object({
    id: z.string(), done: z.boolean().optional(), title: z.string().trim().min(1).max(2000).optional(), ownerId: z.string().nullable().optional(), dueAt: z.number().int().nullable().optional(),
  })).returns<void>(),
  /** also takes its checkboxes out of the note */
  remove: method(z.object({ id: z.string() })).returns<void>(),
}, {} as { changed: null })
