import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id } from '../types'

export const SAMPLE_RATE = 16_000
export const MAX_DICTATION_MS = 5 * 60_000
export const MAX_TERMS = 300
export const MAX_REPLACEMENTS = 200

/** `hold`: speak while the keys are held. `toggle`: press to start, press again to stop. */
export type DictationMode = 'hold' | 'toggle'
export type DictationStyle = 'natural' | 'formal' | 'casual'
/** `paste` types into the program in front; `test` only shows the text on the settings page. */
export type DictationTarget = 'paste' | 'test'
export interface Replacement { from: string; to: string }

/** Why a dictation ended without a text, or without typing it. Translated as `dictation.say.<code>`. */
export type DictationMessage =
  | 'pasted' | 'copied' | 'copied_elevated' | 'copied_keys_held' | 'copied_moved' | 'clipboard_changed' | 'password_field' | 'pasted_unchecked' | 'locked_history' | 'locked_last' | 'meeting_recording' | 'getting_ready' | 'tested'
  | 'locked' | 'no_transcription' | 'transcription_not_ready' | 'no_microphone' | 'microphone_denied'
  // macOS
  | 'copied_not_allowed' | 'copied_no_automation' | 'copied_asking' | 'pasted_unsure' | 'microphone_asking'
  | 'recorder_failed' | 'nothing_heard' | 'transcription_failed' | 'paste_failed' | 'nothing_to_paste'

export interface OverlayView {
  /** changes with every dictation */
  session: number
  phase: 'idle' | 'listening' | 'transcribing' | 'done' | 'error'
  mode: DictationMode
  target: DictationTarget
  message: DictationMessage | null
  startedAt: number | null
  keys: string | null
  /** the microphone chosen for recording, as a device id or `default` */
  microphone: string
  /** demo and test runs record a generated sound: the microphone is never opened */
  fake: boolean
}

/** What macOS lets the app do for dictation. */
export interface MacAccess {
  mic: 'granted' | 'denied' | 'unasked'
  /** typing into other programs: all of them, or on newer systems at least one */
  control: boolean
  /** the page of System Settings for that has another name with almost every version */
  controlPage: 'accessibility' | 'other' | 'override'
  /** sending keys through System Events, which macOS asks about at the first paste: known only once it was refused */
  automationDenied: boolean
}

export interface DictationStatus {
  platform: string
  enabled: boolean
  holdSupported: boolean
  /** `keys`: the text is typed into the program in front; `clipboard`: it is only copied */
  pasting: 'keys' | 'clipboard'
  transcription: 'ready' | 'not_ready' | 'missing'
  cleanup: 'ready' | 'not_ready' | 'missing'
  /** what the person chose on the shortcuts page; null when off or dictation is disabled */
  keys: string | null
  mac?: MacAccess
}

export interface DictationEntry { id: Id; createdAt: number; text: string; durationMs: number }

export const dictationContract = defineContract('dictation', {
  status: method(noInput).returns<DictationStatus>(),
  /** what the small window shows now */
  view: method(noInput).returns<OverlayView>(),
  start: method(z.object({ target: z.enum(['paste', 'test']) })).returns<void>(),
  stop: method(noInput).returns<void>(),
  cancel: method(noInput).returns<void>(),
  /** the recording of a dictation: 16 kHz mono 16-bit */
  submit: method(z.object({ session: z.number().int(), pcm: z.custom<Int16Array>((v) => v instanceof Int16Array) })).returns<void>(),
  /** the small window could not record */
  failed: method(z.object({ session: z.number().int(), reason: z.enum(['no_microphone', 'microphone_denied', 'recorder_failed']) })).returns<void>(),
  /** leads to where macOS lets the app do it, asking first where it can be asked */
  allow: method(z.object({ what: z.enum(['mic', 'control', 'automation']) })).returns<void>(),
  history: method(noInput).returns<DictationEntry[]>(),
  copy: method(z.object({ id: z.string() })).returns<void>(),
  remove: method(z.object({ id: z.string() })).returns<void>(),
  clear: method(noInput).returns<void>(),
}, {} as { view: OverlayView; history: null; tested: { text: string } })
