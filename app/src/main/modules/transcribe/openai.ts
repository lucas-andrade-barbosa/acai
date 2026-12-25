import { AppError } from '@shared/contract'
import { isGptTranscribe } from '@shared/contracts/transcribe'
import { fitWords, WORD_TOKENS } from '@shared/words'
import { clean } from './clean'
import { codeOf, wav, type Reader, type ReadOptions, type Reading } from './reader'

export interface Endpoint { url: string; model: string; key: string | null; /** aborted when the person forgets the key */ forgotten?: AbortSignal }

/** Turns an HTTP failure into something a person can act on. The service's own words stay out: some repeat the key, and this is logged. */
function refusal(status: number): AppError {
  if (status === 401 || status === 403) return new AppError('speech_key', 'The key was not accepted.')
  if (status === 402 || status === 429) return new AppError('speech_limit', 'The account has no credit left or is being used too fast.')
  if (status === 404) return new AppError('speech_address', 'There is no transcription service at this address, or it does not have this model.')
  // too slow or too early passes; the rest of these say that this very sound is not wanted
  const refused = status >= 400 && status < 500 && status !== 408 && status !== 425
  return new AppError(refused ? 'speech_refused' : 'speech_failed', `The service answered ${status}.`)
}
/** Sends sound and reads the answer. Every failure is told in our own words, for the same reason. */
export async function ask<T>(url: string, init: { body: BodyInit; headers: Record<string, string>; ms: number; signals: (AbortSignal | undefined)[] }): Promise<T> {
  const { body, headers, ms } = init
  const signal = AbortSignal.any([AbortSignal.timeout(ms), ...init.signals.filter((s) => s !== undefined)])
  try {
    // never on to another address: it would get the voices, and perhaps the key
    const r = await fetch(url, { method: 'POST', body, headers, redirect: 'error', signal })
    if (!r.ok) throw refusal(r.status)
    return await r.json() as T
  } catch (e) {
    if (e instanceof AppError) throw e
    if (signal.aborted) throw signal.reason
    if (e instanceof SyntaxError) throw new AppError('speech_failed', 'The service did not answer in the expected form.')
    if (/redirect/.test(String((e as { cause?: unknown }).cause))) throw new AppError('speech_address', 'The address sends to another one.')
    throw new AppError('speech_offline', 'No connection to the service.')
  }
}
/** Keys and voices only travel encrypted, except to a program on this computer. */
export function safeUrl(url: string): URL {
  let u: URL
  try { u = new URL(url) } catch { throw new AppError('speech_address', 'This is not a valid address.') }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) throw new AppError('speech_address', 'The address must start with https://.')
  return u
}

/** a stretch has up to 25 s of speech, so its first word is without an answer for less than a minute */
const ANSWER_MS = 30_000
/** Any service with OpenAI's `audio/transcriptions` request: OpenAI, Groq, a server of one's own. */
export class OpenAiReader implements Reader {
  // each guess would be paid for
  readonly drafts = false
  readonly answerMs?: number
  /** `near`: a program on this computer, which may be slow */
  constructor(private endpoint: () => Endpoint, near = false) { if (!near) this.answerMs = ANSWER_MS }

  async read(pcm: Int16Array, o: ReadOptions): Promise<Reading> {
    const { url, model, key, forgotten } = this.endpoint()
    const at = safeUrl(url), hint = fitWords(o.words, WORD_TOKENS.openai).join(', ')
    // only the whisper models give times
    const timed = /whisper/i.test(model)
    const form = new FormData()
    form.set('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'speech.wav')
    form.set('model', model)
    form.set('response_format', timed ? 'verbose_json' : 'json')
    // this one is told in a list, and refuses the other field
    if (isGptTranscribe(model)) for (const l of o.expected?.length ? o.expected : o.language ? [o.language] : []) form.append('languages[]', l)
    else if (o.language) form.set('language', o.language)
    if (hint) form.set('prompt', hint)
    const a = await ask<{ text?: string; language?: string; languages?: { code: string }[]; segments?: { start: number; end: number; text: string; avg_logprob?: number; no_speech_prob?: number }[] }>(`${at.href.replace(/\/+$/, '')}/audio/transcriptions`, {
      body: form, headers: key ? { Authorization: `Bearer ${key}` } : {}, ms: 60_000, signals: [o.signal, forgotten],
    })
    const length = pcm.length / 16
    const found = a.segments?.length ? a.segments.map((s) => ({ startMs: s.start * 1000, endMs: Math.min(s.end * 1000, length), text: s.text, silent: s.no_speech_prob ?? 0, sure: s.avg_logprob ?? 0 })) : [{ startMs: 0, endMs: length, text: a.text ?? '' }]
    // it names languages in English, but asks for codes
    return { language: codeOf(a.language ?? (a.languages?.length === 1 ? a.languages[0]!.code : undefined)), pieces: clean(found, hint) }
  }
}
