import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

export const MODEL_IDS = ['light', 'balanced', 'precise'] as const
export type ModelId = (typeof MODEL_IDS)[number]
export type Engine = 'local' | 'openai' | 'deepgram'
export interface ModelState { id: ModelId; bytes: number; state: 'absent' | 'downloading' | 'ready'; /** bytes fetched so far */ done: number }
/** The languages one can say are spoken. Every engine knows them, and Deepgram refuses a hint it does not know. */
export const LANGUAGES = ['pt', 'en', 'es', 'fr', 'de', 'it', 'nl', 'ja', 'zh', 'ko', 'ru', 'ar', 'hi', 'pl', 'tr', 'uk'] as const
/** OpenAI's model that is told several languages; its others take one */
export const isGptTranscribe = (model: string): boolean => /(^|\/)gpt-transcribe(-|$)/i.test(model)
/** Whether the engine can be told several languages at once, by its public documentation. */
export const takesSeveral = (engine: Engine, model: string): boolean => engine === 'deepgram' || (engine === 'openai' && isGptTranscribe(model))
/** `speech.language` holds `auto`, one code, or several with commas in between. */
export const languagesOf = (setting: string): string[] => setting === 'auto' ? [] : setting.split(',')

/** Why speech cannot be written down yet; `error.<code>` says it in words. */
export type SpeechGap = 'speech_missing' | 'speech_no_model' | 'speech_key' | 'speech_address'
export interface SpeechStatus {
  engine: Engine
  /** the service that gets the sound, null when it stays on this computer */
  sendsTo: string | null
  gap: SpeechGap | null
  models: ModelState[]
  /** the one this computer uses, or will once it is there */
  model: ModelId
  /** what the app chose for someone who chose nothing. `state`: it is being fetched, waits for the network, waits for room on the disk, or there is nothing more to do */
  auto: { model: ModelId; /** a smaller one that is fetched to take its place, because it is too slow here */ next: ModelId | null; state: 'getting' | 'waiting' | 'full' | 'over' } | null
  /** the model that is missing is on its way: a recording can begin, and its words are written down when it arrives */
  coming: boolean
  /** the model the person chose fell behind in a recording: a smaller one to tell them about, until they answer */
  suggested: ModelId | null
  keys: { openai: boolean; deepgram: boolean }
}

const id = z.enum(MODEL_IDS)
export const transcribeContract = defineContract('transcribe', {
  status: method(noInput).returns<SpeechStatus>(),
  /** answers when the model is on disk, or was cancelled */
  download: method(z.object({ id })).returns<void>(),
  cancelDownload: method(z.object({ id })).returns<void>(),
  removeModel: method(z.object({ id })).returns<void>(),
  /** null forgets the key; keys are never sent back */
  setKey: method(z.object({ engine: z.enum(['openai', 'deepgram']), key: z.string().trim().min(1).max(500).nullable() })).returns<void>(),
  /** listens and writes down without saving anything, to try the choices out */
  test: method(z.object({ on: z.boolean() })).returns<void>(),
}, {} as {
  changed: SpeechStatus
  testHeard: { key: string; side: 'mic' | 'system'; text: string; final: boolean }
  testProblem: { code: string } | null
  testEnded: null
})
