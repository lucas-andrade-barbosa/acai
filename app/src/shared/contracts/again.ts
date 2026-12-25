import { z } from 'zod'
import { defineContract, method } from '../contract'
import type { Id, Segment } from '../types'
import type { Engine, SpeechGap } from './transcribe'

const note = z.object({ noteId: z.string() })
/** as in the setting `speech.language` */
const language = z.string().regex(/^(auto|[a-z]{2}(,[a-z]{2}){0,15})$/)

/** An engine and model the kept sound can be read with. */
export interface AgainOption {
  engine: Engine
  model: string
  /** the service that gets the sound; null when it stays on this computer */
  sendsTo: string | null
  /** why it cannot be used yet */
  gap: SpeechGap | null
  /** what the service's price list asks for a minute, in US dollars; null when nobody here knows */
  perMinute: number | null
  /** minutes of sound read in one minute the last time, on this computer; null when it was never measured */
  speed: number | null
}
export interface AgainChoices {
  options: AgainOption[]
  /** year and month of the prices */
  pricesOf: string
  /** how much sound will be read */
  soundMs: number
  /** lines that stay as they are, because their sound was not kept or is left out */
  stays: number
  /** stretches the person deleted; they are not read */
  leftOut: number
}
export interface AgainState {
  /** what is being read now; `done` goes from 0 to 1 */
  job: { done: number; /** null until it can be told */ leftMs: number | null; /** a recording goes first on this computer */ held: boolean; /** why it waits for the service */ waiting: string | null } | null
  /** a new transcript that waits for a yes or no */
  ready: { engine: Engine; model: string; at: number; /** stretches the service did not take: the present lines stay there */ gaps: number } | null
  /** the transcript that the new one replaced can still come back */
  previous: { at: number } | null
}

/** Transcribing the kept sound of a note again. */
export const againContract = defineContract('again', {
  choices: method(note.extend({ language })).returns<AgainChoices>(),
  state: method(note).returns<AgainState>(),
  /** answers at once; `done` or `failed` comes later */
  start: method(note.extend({ engine: z.enum(['local', 'openai', 'deepgram']), model: z.string().min(1).max(200), language })).returns<void>(),
  cancel: method(note).returns<void>(),
  /** the lines there are and those there would be; `stays` are in both */
  compare: method(note).returns<{ before: Segment[]; after: Segment[]; stays: Id[]; /** new lines left out because something in them was deleted or redacted after it was read; the present lines stay there */ cut: number }>(),
  /** the line that took the words of one that is gone */
  whereIs: method(note.extend({ lineId: z.string() })).returns<Id | null>(),
  accept: method(note).returns<void>(),
  discard: method(note).returns<void>(),
  /** brings back the transcript there was before the first time; the new one waits again */
  undo: method(note).returns<void>(),
  /** deletes the replaced transcript for good */
  forget: method(note).returns<void>(),
}, {} as {
  changed: { noteId: Id }
  /** `used` when there was nothing to replace, so nothing to ask */
  done: { noteId: Id; title: string; used: boolean }
  failed: { noteId: Id; title: string; code: string }
})
