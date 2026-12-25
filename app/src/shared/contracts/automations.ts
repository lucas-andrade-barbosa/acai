import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import { destinationSchema, type Cause, type DeliveryStatus, type Destination, type Waiting } from './connectors'

export const triggerSchema = z.discriminatedUnion('kind', [
  /** the notes of a meeting were written */
  z.object({ kind: z.literal('ready') }),
  z.object({ kind: z.literal('folder'), targetId: z.string().min(1) }),
  z.object({ kind: z.literal('tag'), targetId: z.string().min(1) }),
  /** the recording of a note in this folder began: only the notice for the participants goes, nothing of the note */
  z.object({ kind: z.literal('recording'), targetId: z.string().min(1) }),
  /** only for destinations that take events, such as a webhook */
  z.object({ kind: z.literal('created') }),
  /** the person changed what the note says, and stopped for a while */
  z.object({ kind: z.literal('edited') }),
  /** a link others can open was made */
  z.object({ kind: z.literal('shared') }),
])
export type Trigger = z.output<typeof triggerSchema>

/** The notice a rule posts, word for word as the person saw it. Once the text would be another, it posts nothing until they save it again. */
export const noticeSchema = z.object({ lang: z.enum(['pt-BR', 'en']), text: z.string().trim().min(1).max(3000) })
export type RuleNotice = z.output<typeof noticeSchema>

/** Why the app switched rules off by itself. */
export type PauseReason = 'restored'

export interface Automation {
  id: string; name: string; trigger: Trigger; destination: Destination; enabled: boolean
  /** the names of what was chosen at the destination, such as the channel; empty when there was nothing to choose */
  place: string
  /** why it cannot run as set up: the connection, folder or tag is gone, or a field is missing */
  problem: string | null
  /** set when the app, and not the person, switched it off */
  paused: PauseReason | null
  /** what a rule about recordings posts; null for the others */
  notice: RuleNotice | null
  /** a rule about a folder that brings what it created up to date when the note changes */
  followEdits: boolean
}

/** What became of the notice of one rule for one note. */
export interface NoticePost {
  id: string
  /** the channel, or the connection where there was nothing to choose */
  place: string
  /** the name of the service; empty when nothing was queued */
  service: string
  /** `sent`: the service took it and does not say whether it posted it; `unsure`: its answer was lost, so it may be there */
  status: 'sending' | 'posted' | 'sent' | 'unsure' | 'failed'
  at: number
  /** whether it says that the sound is kept */
  sound: boolean
  errorCode: string | null; errorMessage: string | null
}

export interface AutomationRun {
  id: string; automationName: string; noteId: string; noteTitle: string; at: number
  /** null when nothing was queued; `errorCode` says why */
  deliveryId: string | null
  status: DeliveryStatus; waiting: Waiting | null; errorCode: string | null; errorMessage: string | null; cause: Cause | null; url: string | null
}

/** What a change to a rule stopped: sends that were waiting, and how many were already on their way and could not be. */
export interface Stopped { cancelled: number; sending: number }
/** Many notes filed or tagged at once, held until the person says so. */
export interface Asking { id: string; name: string; count: number; runs: string[] }

export const automationsContract = defineContract('automations', {
  list: method(noInput).returns<Automation[]>(),
  /** a new one is off until `setEnabled`; a change cancels what was waiting */
  save: method(z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(80), trigger: triggerSchema, destination: destinationSchema,
    /** only for a folder, and where what was created can be updated */
    followEdits: z.boolean().optional(),
    /** what the person was shown, for a rule about recordings; refused when it is not what would be posted */
    notice: noticeSchema.optional() })).returns<{ id: string } & Stopped>(),
  setEnabled: method(z.object({ id: z.string(), enabled: z.boolean() })).returns<Stopped>(),
  remove: method(z.object({ id: z.string() })).returns<Stopped>(),
  runs: method(z.object({ limit: z.number().int().min(1).max(500).default(100) })).returns<AutomationRun[]>(),
  /** a run that waits for a summary or for content goes as the note is, without the summary if there is none */
  sendNow: method(z.object({ id: z.string() })).returns<void>(),
  /** where the notice of this note went, or why it did not */
  notices: method(z.object({ noteId: z.string() })).returns<NoticePost[]>(),
  asking: method(noInput).returns<Asking[]>(),
  /** sends the notes the person was asked about, or cancels them: `runs` as `asking` gave them */
  answer: method(z.object({ id: z.string(), send: z.boolean(), runs: z.array(z.string()) })).returns<{ count: number }>(),
}, {} as { changed: null })
