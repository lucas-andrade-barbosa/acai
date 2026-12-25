import type { Citation } from '@shared/types'

const VOICE = { 'Me: ': 'common.me', 'Other: ': 'transcript.them' } as const

/**
 * The words a source shows. A line of the transcript is kept with its voice in English, the way the model reads it,
 * and is shown with the names the transcript itself uses.
 */
export function said(c: Citation, t: (key: 'common.me' | 'transcript.them') => string): string {
  const voice = c.segmentId === null ? undefined : (Object.keys(VOICE) as (keyof typeof VOICE)[]).find((v) => c.quote.startsWith(v))
  return voice ? `${t(VOICE[voice])}: ${c.quote.slice(voice.length)}` : c.quote
}
