import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** Why a side is not being heard. `rec.problem.mic_<code>` and `rec.problem.system_<code>` say it in words. */
export const CAPTURE_FAULTS = ['denied', 'missing', 'busy', 'lost', /** on, but muted */ 'silent', /** no more attempts */ 'stopped', /** macOS is asking the person whether it may */ 'asking', /** the system is too old to hand it over */ 'old'] as const
export type CaptureFault = (typeof CAPTURE_FAULTS)[number]
export interface CaptureOrder { /** a device id, or `default` */ microphone: string; /** what it was called; ids do not outlive the app */ name: string; system: boolean; echo: boolean; /** only on macOS */ mac?: MacOrder }
/** What is known about the permissions of macOS before anything is opened. */
export interface MacOrder {
  /** the person has already let this version hear the computer, so opening it asks nothing */
  sure: boolean
  /** sides that are not to be opened, and why */
  mic: CaptureFault | null; system: CaptureFault | null
}
export interface CaptureResult { mic: CaptureFault | null; system: CaptureFault | null; /** true when echo removal was asked for and the system does not do it */ echoes?: boolean }
export interface Microphone { id: string; label: string }

const side = z.enum(['mic', 'system'])
const pcm = z.custom<Int16Array>((v) => v instanceof Int16Array && v.length <= 16_000)

export const captureContract = defineContract('capture', {
  /** microphones to choose from; the first one is the system's default */
  microphones: method(noInput).returns<Microphone[]>(),
  /** listens without recording, to check the devices; levels arrive as events */
  test: method(z.object({ on: z.boolean() })).returns<CaptureResult>(),
  /** opens the system's privacy page for the microphone */
  openPrivacySettings: method(noInput).returns<void>(),
  /** opens the page of macOS where hearing the computer's sound is allowed */
  openSoundSettings: method(noInput).returns<void>(),

  // called only by the app's hidden sound window
  frames: method(z.object({ mic: pcm.nullable(), system: pcm.nullable(), atMs: z.number().min(0) })).returns<void>(),
  fault: method(z.object({ side, fault: z.enum(CAPTURE_FAULTS).nullable() })).returns<void>(),
  /** no side is heard and no more attempts will be made */
  gaveUp: method(noInput).returns<void>(),
  /** a side has to be opened again; false when that was done often enough in this recording */
  reopen: method(z.object({ side })).returns<boolean>(),
  /** the system did not answer a request for a device */
  stuck: method(noInput).returns<void>(),
}, {} as { testLevels: { mic: number; system: number }; /** a side stopped or came back during the test */ testFaults: CaptureResult; /** with the reason when it ended by itself */ testEnded: { code: string | null } })
