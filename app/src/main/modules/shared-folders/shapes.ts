/** What the server may answer about folders and comments; checked before anything uses it. */
import { z } from 'zod'

const text = z.string()
const time = z.number()
const doc = z.looseObject({ type: z.literal('doc'), content: z.array(z.looseObject({ type: text })).optional() })

export const folder = z.object({
  id: text, workspaceId: text, name: text, visibility: z.enum(['members', 'workspace']), role: z.enum(['owner', 'editor', 'viewer']), owner: text, rev: z.number().int().min(0),
  people: z.array(z.object({ email: text, role: z.enum(['editor', 'viewer']) })),
})
export const folders = z.array(folder)
export const noteState = z.object({ id: z.string().min(1).max(128), version: z.number().int().min(1), deleted: z.boolean(), mine: z.boolean(), updatedBy: text, updatedAt: time })
export const noteStates = z.array(noteState)
export const note = noteState.extend({ title: text, userDoc: doc.nullable(), aiDoc: doc.nullable(), meetingAt: time.nullable(), timeZone: text.nullable() })
export const comments = z.array(z.object({ id: text, author: text, mine: z.boolean(), body: text, createdAt: time, resolved: z.boolean(), canDelete: z.boolean() }))
export const mentions = z.array(z.object({ commentId: text, author: text, title: text, body: text, createdAt: time, url: text, read: z.boolean() }))
