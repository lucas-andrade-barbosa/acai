import type { SpeechStatus } from '@shared/contracts/transcribe'

export interface Missing {
  /** said as `dictation.needs.<say>` */
  say: 'getting' | 'waiting' | 'full' | 'download' | 'key' | 'address' | 'program'
  done: string
  size: string
  /** what the button beside it does; null when there is nothing to do but wait */
  act: 'download' | 'open' | null
}

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`

/** What dictation still needs before it can turn a voice into text, and the way to get it. */
export function missing({ gap, model, models, auto }: SpeechStatus): Missing | null {
  if (!gap) return null
  const file = models.find((m) => m.id === model), sizes = { done: megabytes(file?.done ?? 0), size: megabytes(file?.bytes ?? 0) }
  if (gap === 'speech_key') return { say: 'key', ...sizes, act: 'open' }
  if (gap === 'speech_address') return { say: 'address', ...sizes, act: 'open' }
  if (gap === 'speech_missing') return { say: 'program', ...sizes, act: 'open' }
  // the app fetches the model that it chose by itself
  const own = auto?.model === model ? auto.state : null
  if (file?.state === 'downloading' || own === 'getting') return { say: 'getting', ...sizes, act: null }
  if (own === 'waiting' || own === 'full') return { say: own, ...sizes, act: null }
  return { say: 'download', ...sizes, act: 'download' }
}
