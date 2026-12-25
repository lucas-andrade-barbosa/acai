/** What the server may answer. A server is outside the app: its answers are checked before anything uses them. */
import { z } from 'zod'

const text = z.string()
const time = z.number()
// a newer server may know more than these: a role is then read as the least it can be, an access as the most open
const role = z.enum(['owner', 'admin', 'member', 'viewer']).catch('viewer')
export const guests = z.array(z.object({ id: z.string().min(1).max(128), email: z.string().max(254), paused: z.boolean().catch(false) }))
const visibility = z.enum(['private', 'workspace', 'public']).catch('public')
/** A link the app will show and open: nothing but a web address. */
const webAddress = z.string().refine((value) => URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol))

const user = z.object({ id: text, email: text, name: text })
const workspace = z.object({ id: text, name: text, role })
export const serverInfo = z.object({ app: z.literal('acai'), version: text, email: z.boolean() })
export const me = z.object({ user, workspaces: z.array(workspace) })
export const signedIn = me.extend({ token: z.string().min(1).max(500) })
export const members = z.array(user.extend({ role, joinedAt: time }))

export const share = z.object({
  id: z.string().min(1).max(128), workspaceId: text, noteId: text, title: text, visibility, url: webAddress,
  hasTranscript: z.boolean(), expiresAt: time.nullable(), createdAt: time, updatedAt: time, people: z.array(text),
  // servers before 0.2 do not say
  revision: z.number().int().min(0).default(0), hash: z.string().max(200).default(''),
})
export const shares = z.array(share)

// an answer this app does not know is read as the most open one
const askers = z.enum(['none', 'readers', 'anyone'])
export const linkQuestions = z.object({
  who: askers.catch('anyone'), choices: z.array(z.string()).transform((all) => askers.options.filter((a) => all.includes(a))), service: z.string().min(1).max(300), agreed: z.string().max(600),
  changed: z.boolean(), off: z.boolean(), workspace: text, transcript: z.boolean(), limits: z.object({ person: z.number(), link: z.number() }),
}).nullable()

const item = z.object({ id: text, workspaceId: text, title: text, owner: text, updatedAt: time, url: webAddress })
export const sharedItems = z.array(item)
export const sharedNote = item.extend({
  doc: z.looseObject({ type: z.literal('doc'), content: z.array(z.looseObject({ type: text })).optional() }),
  transcript: z.array(z.object({ speaker: text.nullable(), startMs: time, text })).nullable(),
  meetingAt: time.nullable(), timeZone: text.nullable(),
})
