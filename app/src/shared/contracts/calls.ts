import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** The programs whose calls are noticed, as people know them. */
export const CALL_APPS = ['Zoom', 'Microsoft Teams', 'Slack', 'Discord', 'Webex', 'WhatsApp', 'Telegram', 'Skype', 'Signal', 'GoTo', 'RingCentral', 'Chrome', 'Edge', 'Firefox', 'Brave', 'Opera', 'Vivaldi', 'Arc'] as const
/** and those that only a Mac has */
export const MAC_CALL_APPS = [...CALL_APPS, 'Safari', 'FaceTime'] as const
export type CallApp = (typeof MAC_CALL_APPS)[number]
/** A call in one of these may be on any site. */
export const BROWSERS: readonly string[] = ['Chrome', 'Edge', 'Firefox', 'Brave', 'Opera', 'Vivaldi', 'Arc', 'Safari'] satisfies CallApp[]
/** The meeting of the calendar that a call is of, as far as the time and the link in the event tell. */
export interface CallMeeting { service: 'Google Meet' | 'Microsoft Teams' | 'Zoom'; /** empty while the app is locked */ title: string }

/**
 * What the app wants to know about a call in another program:
 * `record`: a call began and nothing is being recorded; record it?
 * `mine`: a recording was started by hand; is it of this call, and should it end with it?
 * `over`: the call seems to be over, but there is still sound; stop recording?
 * `silent`: nobody has spoken for a while, in any recording; stop? It has no `app`, and without an answer the recording stops
 * `still`: the same, while a call goes on or something is wrong with the sound; without an answer it only comes back later
 */
export interface CallQuestion {
  kind: 'record' | 'mine' | 'over' | 'silent' | 'still'; app: string
  /** only with `record`, and only when it is known */
  meeting?: CallMeeting
  /** only with `record`: recording is still turned off, so a yes leads to where the person turns it on */
  setup?: true
}

/**
 * What the small window over the other programs shows: the question about a call that began, with `copies` when it also offers to
 * copy the notice for the others; or, for a moment, that a program was silenced, to undo it.
 */
export type CallCardView = { kind: 'record'; app: string; meeting?: CallMeeting; setup?: true; copies: boolean } | { kind: 'silenced'; app: string }
export const CARD_BUTTONS = ['yes', 'copy', 'no', 'never', 'undo', 'settings', 'close'] as const
export type CardButton = (typeof CARD_BUTTONS)[number]

/** Calls in other programs, noticed because they use the microphone. */
export const callsContract = defineContract('calls', {
  /** `blind`: the system does not say which programs use the microphone, so calls are not noticed; `never`: this one cannot, as it is too old */
  state: method(noInput).returns<{ question: CallQuestion | null; blind: boolean; never?: true }>(),
  /** an answer to a question that is no longer open does nothing */
  answer: method(z.object({ kind: z.enum(['record', 'mine', 'over', 'silent', 'still']), app: z.string(), yes: z.boolean() })).returns<void>(),
  /** no more questions about calls in this program, until it is taken out of the setting `calls.silenced` */
  silence: method(z.object({ app: z.enum(MAC_CALL_APPS) })).returns<void>(),
  /** what the small window shows; null when it is about to close */
  card: method(noInput).returns<CallCardView | null>(),
  /** the small window is drawn and this tall; it is shown only now */
  cardFits: method(z.object({ height: z.number().int().min(1).max(1000) })).returns<void>(),
  cardPressed: method(z.object({ button: z.enum(CARD_BUTTONS) })).returns<void>(),
}, {} as {
  /** the question that is open now, if any */
  question: CallQuestion | null
  blind: boolean
  card: CallCardView | null
  /** a call should be recorded, but recording is turned off: the window explains it and lets the person turn it on */
  setup: { app: string }
  /** recording was asked for outside the window and did not start; the text is under `error.<code>` */
  failed: { code: string; message: string }
})
