import { z } from 'zod'
import type { NoteStatus } from '../types'
import { defineContract, method, noInput } from '../contract'

/** A label in both languages; providers carry their own words. */
export interface Text { pt: string; en: string }

/** What a service does with the addresses of the meeting's people: finds them as contacts, addresses the draft to them, or gets them in the content. */
export type PeopleUse = 'lookup' | 'to' | 'sent'
/** What goes to a service whichever parts are chosen, besides the title and the date. */
export type Extra = 'event' | 'folders' | 'tags' | 'tasks'

export type TakesText = 'draft' | 'post'
export interface ProviderInfo {
  id: string; name: string; category: 'chat' | 'docs' | 'mail' | 'crm' | 'tasks' | 'automation' | 'files'; description: Text
  auth: { kind: 'fields' | 'oauth'; client: 'google' | 'microsoft' | 'own' | null; fields: { id: string; label: Text; type: 'secret' | 'url' | 'text' | 'folder'; optional: boolean; placeholder: string | null; generate: boolean }[] }
  helpUrl: string | null
  actions: { id: string; label: Text; /** tells of something that happened to a note: only for automations */ events: boolean; /** also takes a text in place of the note's: as a draft, or posted at once */ takesText: TakesText | null; /** what it created can be brought up to date */ updates: boolean; people: PeopleUse | null; also: Extra[]; options: { id: string; label: Text; type: 'choice' | 'text' | 'items' | 'switch'; optional: boolean; requiredIfListed: boolean; perNote: boolean; search: 'people' | 'typed' | null; placeholder: string | null }[] }[]
  connections: { id: string; account: string; createdAt: number; error: string | null; /** what goes there could be signed, and has no key to sign with */ unsigned: boolean }[]
}

export const includeSchema = z.object({
  summary: z.boolean().default(true), notes: z.boolean().default(true), transcript: z.boolean().default(false), people: z.boolean().default(true),
})
export type Include = z.output<typeof includeSchema>

export const destinationSchema = z.object({
  connectionId: z.string(), action: z.string(),
  options: z.record(z.string(), z.string().max(2000)).default({}),
  include: includeSchema.default({ summary: true, notes: true, transcript: false, people: true }),
})
export type Destination = z.output<typeof destinationSchema>

/**
 * A text to send instead of the note's: a message of its own, such as one prepared in the chat, which the person sees and can
 * change whole, or the note's follow-up message, which is read where it is kept each time.
 */
export const writtenSchema = z.union([z.object({ followUp: z.literal(true) }), z.object({
  title: z.string().max(300), text: z.string().trim().min(1).max(20_000),
  /** the transcript lines it was written from: once one of them is redacted or deleted, it is not sent and not kept */
  lines: z.array(z.string()).max(500).default([]),
})])
export type Written = z.output<typeof writtenSchema>
const sending = destinationSchema.extend({ noteId: z.string(), written: writtenSchema.optional() })

export type DeliveryStatus = 'queued' | 'sending' | 'done' | 'failed' | 'cancelled'
/** What an automation's delivery waits for before it goes: its summary, any content, the note being recorded or written, or the person's word. */
export type Waiting = 'summary' | 'content' | 'note' | 'ask'
/** A note being recorded or written: what an automation sends of it waits, since nobody looks at it first. */
export const BUSY: readonly NoteStatus[] = ['recording', 'paused', 'processing']
/** What is written with a delivery; that the note is busy is seen from the note. */
export type Held = Exclude<Waiting, 'note'>
/** Why a send ended, as a code and the service's words. */
export interface Cause { code: string; message: string | null }
export interface Delivery {
  id: string; noteId: string; noteTitle: string; provider: string; providerName: string; action: string; account: string
  status: DeliveryStatus; attempts: number; nextAttemptAt: number | null
  /** what is at the destination, or may be, comes first; then `cause` is why it failed */
  errorCode: string | null; errorMessage: string | null; cause: Cause | null; url: string | null; createdAt: number; updatedAt: number
  destination: Destination
  /** what became of each action item, when tasks were sent */
  items: TaskOutcome[]
  waiting: Waiting | null
  /** done, as far as the service says: it took it, and does not tell whether it was posted */
  onlyTaken: boolean
  /** it rewrote what an earlier send had created */
  isUpdate: boolean
  /** the note changed since, and what this send created can be brought up to date */
  updatable: boolean
  /** the send an update rewrites */
  updates: string | null
  /** records an update left with older text, by name; '' for one without a name */
  left: string[]
  /** records that have the new words and may have been changed there all the same, which are not written to again */
  unclear: string[]
}
/** What rewriting a record may not keep, with the names it has there when the service gives them. */
export interface Loss { what: 'pictures' | 'metrics' | 'type' | 'fields'; names: string[] }
export interface UpdatePreview {
  /** what each record will hold, as words */
  next: string
  /** `will`: still as this app left it. The others are never written to. */
  records: { id: string; label: string | null; state: 'will' | 'same' | 'changed' | 'gone' | 'unknown'; current: string | null; loses: Loss[] }[]
  /** given back to `update`, which refuses if the note would no longer give the same */
  hash: string
}
export type TaskField = 'title' | 'text' | 'due' | 'owner'
export interface TaskOutcome {
  item: string
  /** as the note has it now; null once the item was reworded or taken out */
  title: string | null
  /** `existed` was left as it is, and `stale` too: it changed there after the person looked; `elsewhere` and `unknown` created nothing and wait for the person */
  result: 'created' | 'existed' | 'updated' | 'stale' | 'elsewhere' | 'unknown' | 'failed'
  url: string | null
  /** the list or project it was found in */
  where: string | null
  differs: TaskField[]
  unassigned: boolean
  code: string | null
}
/** A task that is there and the item it would follow: only the fields that differ. Dates are YYYY-MM-DD. */
export interface Comparison {
  url: string
  title: string
  /** what was shown, so that a later change there is not overwritten */
  seen: string
  /** the text there has mentions, pictures or formatting that are not shown here, so it is not replaced */
  rich: boolean
  fields: { id: TaskField; now: string | null; next: string | null; /** whether it starts ticked */ tick: boolean }[]
}
/** A task made from an item that is not in the note any more, with the title it has in the service. */
export interface FormerTask { item: string; title: string; url: string }
/** An open action item of a note, and the tasks already made from it. */
export interface NoteTask {
  /** what goes into the `items` option */
  id: string
  title: string
  owner: string | null
  ownerEmail: string | null
  dueAt: number | null
  sent: { provider: string; providerName: string; url: string; unassigned: boolean }[]
}

export interface SharePreview {
  /** what the chosen destination will get, as it will get it */
  text: string
  /** given back to `send`, which refuses if it would no longer send the same */
  hash: string
}

export const connectorsContract = defineContract('connectors', {
  catalog: method(noInput).returns<ProviderInfo[]>(),
  connect: method(z.object({ provider: z.string(), fields: z.record(z.string(), z.string().max(4000)) })).returns<{ connectionId: string; account: string }>(),
  cancelConnect: method(noInput).returns<void>(),
  /** asks the person for a folder; null when they give up */
  pickFolder: method(noInput).returns<string | null>(),
  test: method(z.object({ connectionId: z.string() })).returns<{ account: string }>(),
  disconnect: method(z.object({ connectionId: z.string() })).returns<void>(),
  /** for an option that is searched, `noteId` is whose people to look up there, or `query` what the person typed */
  choices: method(z.object({ connectionId: z.string(), action: z.string(), option: z.string(), noteId: z.string().optional(), query: z.string().max(200).optional() })).returns<{ value: string; label: string }[]>(),
  tasks: method(z.object({ noteId: z.string() })).returns<NoteTask[]>(),
  former: method(destinationSchema.extend({ noteId: z.string() })).returns<FormerTask[]>(),
  compare: method(destinationSchema.extend({ noteId: z.string() })).returns<Comparison | null>(),
  preview: method(sending).returns<SharePreview>(),
  send: method(sending.extend({ previewHash: z.string() })).returns<{ deliveryId: string }>(),
  /** where the person sent last, to offer it first */
  lastDestination: method(noInput).returns<Destination | null>(),
  /** what goes to WhatsApp: the summary as bare text, or the person's notes while there is none; `from` null when the note has neither */
  whatsappText: method(z.object({ noteId: z.string() })).returns<{ title: string; date: string; body: string; from: 'summary' | 'notes' | null }>(),
  /** the same text for a message in the person's own mail, with the addresses of the others in the meeting */
  mailText: method(z.object({ noteId: z.string() })).returns<{ title: string; date: string; body: string; from: 'summary' | 'notes' | null; to: string[] }>(),
  history: method(z.object({ noteId: z.string().optional(), limit: z.number().int().min(1).max(500).default(100) })).returns<Delivery[]>(),
  delivery: method(z.object({ id: z.string() })).returns<Delivery | null>(),
  retry: method(z.object({ id: z.string() })).returns<void>(),
  /** reads the records a send created, to show what rewriting them would change */
  updatePreview: method(z.object({ id: z.string() })).returns<UpdatePreview>(),
  /** rewrites the records named, each only if nobody touched it there; only ever asked for by the person */
  update: method(z.object({ id: z.string(), previewHash: z.string(), records: z.array(z.string()).min(1).max(100) })).returns<{ deliveryId: string }>(),
  cancel: method(z.object({ id: z.string() })).returns<void>(),
}, {} as { changed: null; delivered: { id: string; status: DeliveryStatus } })
