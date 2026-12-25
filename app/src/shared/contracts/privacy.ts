import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

export const RETENTION = ['never', '1d', '1w', '1m', '3m', '6m', '1y'] as const
export type Retention = (typeof RETENTION)[number]
export type RetentionKind = 'transcripts' | 'audio'
export const RETENTION_DAYS: Record<Retention, number> = { never: Infinity, '1d': 1, '1w': 7, '1m': 30, '3m': 90, '6m': 180, '1y': 365 }

/** What the person types to confirm that everything is to be deleted. */
export const ERASE_WORD = { 'pt-BR': 'APAGAR', en: 'DELETE' } as const
export const MIN_PASSWORD = 4

/** `count` is transcript lines or audio files; `notes` is how many notes lose their transcript. */
export interface RetentionImpact { count: number; notes: number; bytes: number }
export interface StorageEntry { id: 'database' | 'audio' | 'attachments' | 'logs'; path: string; bytes: number }
/** Links the server has not confirmed as stopped. The list is empty while the app is locked. */
export interface LeftOpen { count: number; links: { title: string; /** empty when the server never answered */ url: string; account: string; server: string }[] }
/** `waitMs` is how long until another password is accepted. */
export interface LockState { enabled: boolean; locked: boolean; waitMs: number }

const retention = z.object({ kind: z.enum(['transcripts', 'audio']), period: z.enum(RETENTION) })
const password = z.string().max(200)

export interface RedactPreview {
  /** each value found, with the lines it is in as each would read without it */
  values: { id: string; kind: 'CPF' | 'CARD' | 'PHONE' | 'EMAIL'; text: string; lines: { id: string; startMs: number; before: string; after: string }[]; /** its lines that are kept out of sight */ hidden: number }[]
  /** how many lines change when all are removed, those out of sight included */
  total: number
  /** other places that hold the same words: notes, versions, chats */
  elsewhere: number
  /** a shared page of the note that follows by itself, one that waited because a program changed the note and gets its text now, one the person has to look at, or none */
  shared: 'updates' | 'program' | 'check' | null
  sound: boolean
}

export const privacyContract = defineContract('privacy', {
  storage: method(noInput).returns<{ folder: string; entries: StorageEntry[] }>(),
  openDataFolder: method(noInput).returns<void>(),

  /** what a rule would delete right now */
  retentionImpact: method(retention).returns<RetentionImpact>(),
  /** saves the rule and applies it at once */
  setRetention: method(retention).returns<RetentionImpact>(),

  /** asks for a folder and writes a new export inside it; null when the person gives up */
  exportAll: method(z.object({ lang: z.enum(['pt-BR', 'en']) })).returns<{ path: string; notes: number } | null>(),
  /**
   * Stops every shared link, deletes every record and file, then starts the app again. When a link may still open it
   * deletes nothing and says which; `anyway` goes on without them.
   */
  eraseAll: method(z.object({ confirmation: z.string().max(20), anyway: z.boolean().default(false) })).returns<LeftOpen | null>(),

  /** what taking the personal data out of a note's transcript would change */
  redactPreview: method(z.object({ noteId: z.string(), lang: z.enum(['pt-BR', 'en']) })).returns<RedactPreview>(),
  /** does it; `undo` takes it back for about a minute */
  redactApply: method(z.object({ noteId: z.string(), lang: z.enum(['pt-BR', 'en']), /** ids of the values to remove */ values: z.array(z.string()).max(2000) })).returns<{ lines: number; undo: string | null }>(),
  redactUndo: method(z.object({ undo: z.string() })).returns<void>(),
  /** when the note's latest recording started, null without one */
  latestRecording: method(z.object({ noteId: z.string() })).returns<number | null>(),
  /**
   * The person notes that those in the latest recording were told (`told`, again gives the new time and takes the agreement back), that
   * they agreed (`agreed`, only after that), or takes a mark back (`remove`).
   */
  setTold: method(z.discriminatedUnion('what', [
    z.object({ noteId: z.string(), what: z.literal('told') }),
    z.object({ noteId: z.string(), what: z.enum(['agreed', 'remove']), recording: z.number().nullable() }),
  ])).returns<void>(),

  lockState: method(noInput).returns<LockState>(),
  lock: method(noInput).returns<void>(),
  unlock: method(z.object({ password })).returns<{ ok: boolean; waitMs: number }>(),
  setPassword: method(z.object({ password, current: password.optional() })).returns<void>(),
  removePassword: method(z.object({ password })).returns<void>(),
}, {} as { lockChanged: LockState })
