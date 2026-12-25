import type { Id } from '@shared/types'

/** What the recorder needs from the outside: something that hears and something that writes down. Both are replaceable. */
export type Side = 'mic' | 'system'
export const RATE = 16_000

/** 16 kHz mono 16-bit sound of one side. `atMs` counts from the moment the source was opened. */
export interface Frame { side: Side; pcm: Int16Array; atMs: number }

export interface Hearing { frame(f: Frame): void; problem(side: Side, code: string | null): void; ended(code: string): void }
export interface AudioSource {
  /**
   * Resolves once sound is arriving. A side that is lost for now is reported with `problem`, and with null when it is back;
   * `ended` says that nothing more will come. A failed open leaves nothing open,
   * and aborting `signal` ends an open in progress at once.
   */
  open(on: Hearing, signal?: AbortSignal): Promise<{ close(): Promise<void> }>
}

export interface Heard {
  /** the same for every version of one utterance: later words replace earlier ones until it is final */
  key: string
  side: Side; startMs: number; endMs: number; text: string; final: boolean; speakerId?: Id | null; speaker?: string | null
  /** only repeats what the other side said */
  hidden?: boolean
  /** not final yet, but all its words are known: the last version only says whether it is hidden */
  whole?: boolean
}
export interface Recogniser {
  open(on: { heard(h: Heard): void; problem(code: string | null): void }): Promise<RecogniserStream>
}
export interface RecogniserStream {
  /** `startMs` is the position in the note's recording */
  push(side: Side, pcm: Int16Array, startMs: number): void
  /** finishes everything heard so far; called on pause and on stop */
  flush(): Promise<void>
  close(): Promise<void>
}
