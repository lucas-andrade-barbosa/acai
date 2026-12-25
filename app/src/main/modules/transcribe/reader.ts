import type { Recogniser } from '../recording/ports'

/** What was understood in a stretch of sound; times count from its start. */
export interface Piece { startMs: number; endMs: number; text: string; speaker?: string }
export interface Reading { language: string | null; pieces: Piece[] }
export interface ReadOptions {
  /** a language code or name; undefined lets the engine find out */
  language?: string
  /** the languages to expect when there are several, for engines that can be told; it counts more than `language` there */
  expected?: string[]
  /** names and terms worth expecting */
  words: string[]
  /** a fast first guess that will be replaced */
  draft?: boolean
  /** hears how long the engine on this computer worked on it, without the wait for its turn or for the model to be loaded; also when it gave up */
  took?(ms: number): void
  signal?: AbortSignal
}
/** Turns a finished stretch of 16 kHz sound into text. */
export interface Reader {
  /** guesses while someone is still talking cost nothing extra */
  drafts: boolean
  /** numbers the voices within one request: a whole file is sent in parts this long, so that somebody keeps one number for longer */
  partMs?: number
  /** a stretch that takes longer than this is told */
  answerMs?: number
  /** what is told then, for an engine on this computer: said until a finished stretch is read in time again, and no guesses are made meanwhile */
  late?: string
  read(pcm: Int16Array, o: ReadOptions): Promise<Reading>
  /** gets ready ahead of the first request */
  warm?(): void
  /** nothing more to read for now */
  rest?(): void
}
export interface SpeechService {
  live(): Recogniser
  /** the model of this computer is still being fetched: what is said now waits for it */
  coming?(): boolean
  /** what this computer reads kept sound with, null while it cannot */
  here?(): { model: string; language: string } | null
}

/** What the person is told: what is wrong now and, once that is over, that some words are missing. Each thing once. */
export class Trouble {
  private missing = false
  private full = false
  private told: string | null = null
  constructor(private tell: (code: string | null) => void) {}
  is(code: string | null): void {
    if (!code) this.full = false
    this.say(this.full && code !== 'speech_key' ? 'speech_full' : code ?? (this.missing ? 'speech_skipped' : null))
  }
  /** Words are gone for good; `full` when so much was waiting that the oldest had to go. */
  lost(full = false): void {
    this.missing = true
    if (!full) return this.say('speech_skipped')
    this.full = true
    if (this.told !== 'speech_key') this.say('speech_full')
  }
  private say(code: string | null): void { if (code !== this.told) { this.told = code; this.tell(code) } }
}

export function wav(pcm: Int16Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.byteLength), v = new DataView(out.buffer)
  const tag = (at: number, text: string) => { for (let i = 0; i < 4; i++) out[at + i] = text.charCodeAt(i) }
  tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.byteLength, true); tag(8, 'WAVE')
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, 16_000, true); v.setUint32(28, 32_000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  tag(36, 'data'); v.setUint32(40, pcm.byteLength, true)
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44)
  return out
}

const names = new Intl.DisplayNames('en', { type: 'language' })
const CODES = new Map(['pt', 'en', 'es', 'fr', 'de', 'it', 'nl', 'ja', 'zh', 'ko', 'ru', 'ar', 'hi', 'pl', 'tr', 'uk', 'sv', 'da', 'fi', 'he', 'ca', 'cs', 'ro', 'el', 'hu'].map((c) => [names.of(c)!.toLowerCase(), c]))
/** Some engines name a language in English instead of giving its code. */
export const codeOf = (language?: string): string | null => !language ? null : language.length === 2 ? language : CODES.get(language.toLowerCase()) ?? null
