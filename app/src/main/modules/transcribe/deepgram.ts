import { AppError } from '@shared/contract'
import { fitWords, WORD_TOKENS } from '@shared/words'
import type { Logger } from '../../core/log'
import { loudness } from '../recording/level'
import type { Heard, Recogniser, RecogniserStream, Side } from '../recording/ports'
import { Chunker } from './chunker'
import { ask } from './openai'
import { Trouble, wav, type Reader, type ReadOptions, type Reading } from './reader'

interface Options {
  key(): string | null
  /** aborted when the person forgets the key; a new one each time */
  forgotten?(): AbortSignal
  language(): string | undefined; expected?(): string[]; words(): string[]; log: Logger; url?: string
  /** several people share the microphone; what is said when a recording begins holds for all of it */
  room?(): boolean
  /** how long the service must be silent for its last words to have come */
  quietMs?: number
  /** how long speech may go without any answer */
  answerMs?: number
}
interface Result {
  type: string; is_final?: boolean; speech_final?: boolean; from_finalize?: boolean; start?: number; duration?: number
  channel?: { alternatives: { transcript: string; words?: SaidWord[] }[] }
}
interface SaidWord { word: string; punctuated_word?: string; speaker?: number; start: number; end: number }
/** what one voice said without another in between */
interface Run { voice: number | null; text: string; startMs: number; endMs: number }
/** words that are shown but that the service may still change; `to` is how far it had listened */
interface Guess { runs: Run[]; words: Run[]; to: number }
/** A line that ended with a guess when people went on. The words up to `past` are its own. */
interface Old { n: number; shown: number; runs: Run[]; guess: Guess; past: number; touched: boolean }
export const MODEL = 'nova-3'
/** how much sound waits for a lost connection */
const KEEP_MS = 10 * 60_000
/** a connection that lives this long works, also when nobody has said anything yet */
const PROVEN_MS = 5000
const QUIET_MS = 3000
/** a silence of the service is only taken for the end when no more sound than this is without an answer */
const LITTLE_MS = 3000
/**
 * A working service says about every second what it hears, if only that it is nothing. After this long without a word about speech the
 * person is told, and another connection is tried: each time after twice as long, since all that waits is sent again.
 */
const ANSWER_MS = 25_000
const ANSWER_MOST_MS = 5 * 60_000
/** so much speech has to be without an answer: a cough proves nothing */
const SPOKEN_MS = 1000
/** two times of the service this close are the same moment */
const ABOUT_MS = 20
/** as loud as quiet speech (-40 dB): a room without anybody talking stays below it */
const VOICE = 0.4
/** so much, about 2 s, is handed to the connection at once: what is there cannot be taken back */
const AT_ONCE = 64_000
/** without a key nothing is sent; a new one is noticed after this */
const NO_KEY_MS = 2000
const URL_ = 'https://api.deepgram.com'
const question = (o: { language: string | undefined; expected?: string[] | undefined; words: string[] }, more: Record<string, string>): string => {
  const several = o.expected?.length ? o.expected : null
  const q = new URLSearchParams({ model: MODEL, smart_format: 'true', language: several ? 'multi' : o.language ?? 'multi', ...more })
  // it leans towards these, and still writes down another that it hears
  for (const l of several ?? []) q.append('language_hint', l)
  for (const w of fitWords(o.words, WORD_TOKENS.deepgram)) q.append('keyterm', w)
  return q.toString()
}

/** Deepgram's streaming recognition: words arrive while people are still talking. One line for each side. */
export class DeepgramRecogniser implements Recogniser {
  constructor(private o: Options) {}
  async open(on: { heard(h: Heard): void; problem(code: string | null): void }): Promise<RecogniserStream> {
    if (!this.o.key()) throw new AppError('speech_key', 'No key was given for Deepgram.')
    const bad = new Map<Side, string>()
    const state = (side: Side) => (code: string | null) => {
      if (code) bad.set(side, code); else bad.delete(side)
      on.problem(code ?? [...bad.values()][0] ?? null)
    }
    const room = !!this.o.room?.(), o = { ...this.o, room: () => room }
    const line = { mic: new Line('mic', o, on.heard, state('mic')), system: new Line('system', o, on.heard, state('system')) }
    return {
      push: (side, pcm, startMs) => line[side].push(pcm, startMs),
      flush: async () => { await Promise.all([line.mic.flush(), line.system.flush()]) },
      close: async () => { line.mic.close(); line.system.close() },
    }
  }
}

/** The key goes in the handshake, never in the address. Null when it has signs that cannot be sent there. */
function dial(url: string, key: string): WebSocket | null { try { return new WebSocket(url, ['token', key]) } catch { return null } }

/** One connection. Sound that was not confirmed as understood is kept, and sent again after the connection drops. */
class Line {
  private ws: WebSocket | null = null
  private kept: { pcm: Int16Array; startMs: number }[] = []
  private keptMs = 0
  private sent = 0
  /** what the service's clock means in the recording: sound sent so far, and where it belongs */
  private marks: { sentMs: number; startMs: number }[] = []
  private sentMs = 0
  private runs: Run[] = []
  shown = 0
  /** voices are counted from zero on every connection, and nobody knows who is who afterwards: they get new numbers */
  private voices = 0
  private known = 0
  n = 1
  private closed = false
  private fails = 0
  private retry: NodeJS.Timeout | undefined
  private alive: NodeJS.Timeout | undefined
  private quiet: NodeJS.Timeout | undefined
  private more: NodeJS.Timeout | undefined
  private flushed: { done(): void; fail(e: Error): void }[] = []
  /** the service was asked for the last words */
  private asked = false
  private guess: Guess | null = null
  /** up to here the service said what it hears, if only that it is nothing yet */
  private listened = 0
  /** the last words were asked for, and no sound has come since */
  private waited = false
  /** where people went on after that */
  private resumed = Infinity
  /** the recorder took the open line for finished as it was shown: an answer that still comes puts it right */
  private left = false
  /** the line changed after the last words were asked for, so the recorder may have it as it was before */
  private touched = false
  private olds: Old[] = []
  /** up to here the recording is written down, whatever the service still says about it */
  private past = 0
  private trouble: Trouble
  /** finds speech, as other engines get it: silence and a steady noise may go without an answer */
  private ear: Chunker
  /** where speech that got no answer yet was; its sound is in `kept`, which has a limit */
  private spoken: { id: number; startMs: number; endMs: number }[] = []
  private patience: number
  private overdue: NodeJS.Timeout | undefined
  /** nothing was answered for too long: only an answer says that it is over, not that the connection stays open */
  private mute = false
  private dialled = 0

  constructor(private side: Side, private o: Options, private heard: (h: Heard) => void, state: (code: string | null) => void) {
    this.trouble = new Trouble(state)
    this.patience = this.answerMs
    this.ear = new Chunker(side, ({ id, startMs, pcm }) => { if (this.spoken.at(-1)?.id === id) this.spoken.pop(); this.spoken.push({ id, startMs, endMs: startMs + pcm.length / 16 }); this.expect() }, true)
  }

  push(pcm: Int16Array, startMs: number): void {
    if (this.waited) {
      this.waited = false
      this.resumed = startMs
      // the recorder did not wait for the last words any longer
      if (this.flushed.length && this.shown) this.left = true
    }
    this.kept.push({ pcm, startMs })
    this.keptMs += pcm.length / 16
    if (this.keptMs > KEEP_MS) {
      const lost = this.kept.shift()!
      this.keptMs -= lost.pcm.length / 16
      this.sent = Math.max(0, this.sent - 1)
      this.trouble.lost(true)
    }
    this.ear.push(pcm, startMs)
    if (!this.ws) this.connect()
    else this.send()
  }
  private get answerMs(): number { return this.o.answerMs ?? ANSWER_MS }
  /** Someone spoke: an answer has to come. */
  private expect(): void {
    if (this.overdue || this.closed) return
    const unanswered = this.spoken.reduce((ms, c) => ms + Math.max(0, c.endMs - Math.max(c.startMs, this.listened)), 0)
    if (unanswered >= SPOKEN_MS) this.overdue = setTimeout(() => this.noAnswer(false), this.patience)
  }
  private noAnswer(waited: boolean): void {
    this.overdue = undefined
    // no connection, no key, or one connection after the other that ends: that is told where it happens
    if (this.fails > 1 || !this.ws) return this.expect()
    // a new connection gets a moment to answer, but only once
    const young = this.answerMs * 0.4 - (performance.now() - this.dialled)
    if (!waited && young > 0) { this.overdue = setTimeout(() => this.noAnswer(true), young); return }
    this.o.log.warn('speech got no answer', { side: this.side, waitingMs: Math.round(this.keptMs) })
    this.mute = true
    this.trouble.is('speech_failed')
    this.patience = Math.min(ANSWER_MOST_MS, this.patience * 2)
    const { ws } = this
    this.drop()
    ws.close()
    this.again(500)
    this.expect()
  }
  private answeredAtLast(): void {
    clearTimeout(this.overdue)
    this.overdue = undefined
    this.mute = false
    this.patience = this.answerMs
    this.spoken = this.spoken.filter((c) => c.endMs > this.listened)
    this.expect()
  }
  /** Asks for the last words of what was sent. */
  flush(): Promise<void> {
    this.waited = true
    this.resumed = Infinity
    if (!this.kept.length && !this.runs.length) return Promise.resolve()
    return new Promise((done, fail) => { this.flushed.push({ done, fail }); this.asked = false; this.send() })
  }
  /**
   * The service does not promise to say which words were the last, so a silence after its latest answer counts too, a longer one when
   * someone was still speaking. With much sound unanswered it is only slow, and the recorder decides how long to wait.
   */
  private waitQuiet(): void {
    clearTimeout(this.quiet)
    if (!this.flushed.length || !this.asked) return
    this.quiet = setTimeout(() => { if (this.keptMs > LITTLE_MS || this.ws?.bufferedAmount) this.waitQuiet(); else this.settle(this.unheard()) }, (this.o.quietMs ?? QUIET_MS) * (this.unheard() ? 3 : 1))
  }
  /** Whether sound with a voice in it got no answer at all, not even a guess. */
  private unheard(): boolean { return this.kept.reduce((ms, k) => ms + (k.startMs >= this.listened && loudness(k.pcm) > VOICE ? k.pcm.length / 16 : 0), 0) > 300 }
  private settle(lost = false): void {
    clearTimeout(this.quiet)
    // a guess without an answer stays as it is shown: the recorder takes the open line for finished
    if (!this.guess) this.finish(); else if (this.waited) this.left = true
    for (const f of this.flushed.splice(0)) if (lost) f.fail(new AppError('speech_skipped', 'Some words got no answer.')); else f.done()
  }
  close(): void {
    this.closed = true
    clearTimeout(this.retry)
    clearTimeout(this.quiet)
    clearTimeout(this.more)
    clearTimeout(this.overdue)
    clearInterval(this.alive)
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('{"type":"CloseStream"}')
    this.ws?.close()
    const lost = this.keptMs > LITTLE_MS || this.unheard()
    // told only now: a line that is told as finished cannot be put right again
    for (const o of this.olds) if (o.touched) this.tell(o)
    // nothing more comes, so what is only a guess is all there will be; a line that was left as it is now is written down already
    if (this.guess && (!this.left || this.touched)) this.accept()
    this.settle(lost)
  }

  private connect(): void {
    if (this.closed || this.retry) return
    const key = this.o.key(), forgotten = this.o.forgotten?.()
    const base = (this.o.url ?? URL_).replace(/^http/, 'ws')
    const q = question({ language: this.o.language(), expected: this.o.expected?.(), words: this.o.words() }, { encoding: 'linear16', sample_rate: '16000', channels: '1', interim_results: 'true', endpointing: '300', utterance_end_ms: '1000', ...(this.side === 'system' || this.o.room?.() ? { diarize: 'true' } : {}) })
    const ws = this.ws = key ? dial(`${base}/v1/listen?${q}`, key) : null
    if (!ws) return this.keyless()
    this.dialled = performance.now()
    const forget = () => { if (this.ws !== ws || this.closed) return; this.drop(); ws.close(); this.keyless() }
    forgotten?.addEventListener('abort', forget, { once: true })
    this.sent = 0
    this.sentMs = 0
    this.marks = []
    this.known = this.voices
    let opened = false
    ws.addEventListener('open', () => {
      opened = true
      this.asked = false
      this.send()
      // silence would end the connection
      this.alive = setInterval(() => { if (ws.readyState === WebSocket.OPEN) { ws.send('{"type":"KeepAlive"}'); this.works() } }, PROVEN_MS)
    })
    ws.addEventListener('message', (e) => {
      if (this.ws !== ws || typeof e.data !== 'string') return
      let r: Result
      try { r = JSON.parse(e.data) as Result } catch { return }
      this.result(r)
    })
    ws.addEventListener('close', () => {
      forgotten?.removeEventListener('abort', forget)
      if (this.ws !== ws || this.closed) return
      this.drop()
      this.again(Math.min(15_000, 500 * 2 ** this.fails++))
      if (opened && this.fails === 1) return
      // the handshake hides why it was refused, so ask in a way that tells
      void this.why().then((code) => { if (this.fails && !this.closed) this.trouble.is(code) })
    })
    ws.addEventListener('error', () => undefined)
  }
  private drop(): void { clearInterval(this.alive); clearTimeout(this.quiet); clearTimeout(this.more); this.ws = null }
  private keyless(): void { this.trouble.is('speech_key'); this.again(NO_KEY_MS) }
  private again(wait: number): void { this.retry = setTimeout(() => { this.retry = undefined; this.connect() }, wait) }
  /** A service may accept a connection only to close it, so being let in proves nothing yet. */
  private works(): void { this.fails = 0; if (!this.mute) this.trouble.is(null) }
  private async why(): Promise<string> {
    const key = this.o.key()
    if (!key) return 'speech_key'
    try {
      const r = await fetch(`${this.o.url ?? URL_}/v1/auth/token`, { headers: { Authorization: `Token ${key}` }, redirect: 'error', signal: AbortSignal.timeout(8000) })
      return r.status === 401 || r.status === 403 ? 'speech_key' : 'speech_failed'
    } catch { return 'speech_offline' }
  }
  private send(): void {
    const ws = this.ws
    if (ws?.readyState !== WebSocket.OPEN) return
    clearTimeout(this.more)
    for (; this.sent < this.kept.length; this.sent++) {
      if (ws.bufferedAmount > AT_ONCE) { this.more = setTimeout(() => this.send(), 20); return }
      const { pcm, startMs } = this.kept[this.sent]!
      const last = this.marks.at(-1)
      if (!last || Math.abs(last.startMs + this.sentMs - last.sentMs - startMs) > 250) this.marks.push({ sentMs: this.sentMs, startMs })
      ws.send(pcm.slice())
      this.sentMs += pcm.length / 16
    }
    if (this.flushed.length && !this.asked) { this.asked = true; ws.send('{"type":"Finalize"}'); this.waitQuiet() }
  }
  /** Where a moment of the service's clock is in the recording. An end belongs to the sound before it, also where a gap follows. */
  private place(seconds: number, end = false): number {
    const ms = seconds * 1000, m = this.marks.findLast((x) => x.sentMs <= ms + (end ? -1 : 1)) ?? this.marks[0]
    return m ? m.startMs + ms - m.sentMs : ms
  }
  private result(r: Result): void {
    // while the last words are waited for, the line is not cut in front of its guess: the rest would be a new line that nobody finishes
    const whole = (): boolean => !!this.guess && (this.left || !!this.flushed.length)
    if (r.type === 'UtteranceEnd') { if (!this.left && !whole()) this.finish(); return }
    if (r.type !== 'Results') return
    const best = r.channel?.alternatives[0], heard = best?.words ?? [], said = best?.transcript.trim() ?? ''
    const start = this.place(r.start ?? 0), until = this.place((r.start ?? 0) + (r.duration ?? 0), true)
    this.listened = Math.max(this.listened, until)
    this.answeredAtLast()
    this.works()
    const text = (words: SaidWord[]): Run[] => said && (words.length || !heard.length) ? this.split(words, words.length === heard.length ? said : words.map(textOf).join(' '), start, until) : []
    // the service is past the guess, so nothing more will come for it
    if (this.guess && start > this.guess.to - ABOUT_MS) this.accept()
    // people speak again: the line that was left keeps its words, and the new ones get their own
    if (this.left && said && (r.is_final || !this.guess ? heard.some((w) => this.later(w, this.resumed)) : heard.some((w) => this.later(w, endOf(this.guess!))))) this.putAside()
    const n = this.n, before = textsOf(this.now())
    if (r.is_final) this.answered(text(this.answeredOld(heard, start, until, text)), until)
    else {
      const past = this.olds.at(-1)?.past ?? this.past, words = heard.filter((w) => this.later(w, past))
      if (!this.left) this.guessed(text(words), words, until)
    }
    if (n === this.n && (this.left || this.flushed.length) && textsOf(this.now()) !== before) this.touched = true
    if (r.is_final) {
      // understood up to here: this much need not be sent again
      let n = 0
      while (n < this.sent && this.kept[n]!.startMs + this.kept[n]!.pcm.length / 16 <= until + 1) n++
      for (const k of this.kept.splice(0, n)) this.keptMs -= k.pcm.length / 16
      this.sent -= n
    }
    if (!whole() && (r.speech_final || r.from_finalize || this.left)) this.finish()
    // told so, or everything sent was understood
    if (r.from_finalize || (r.is_final && this.flushed.length && !this.kept.length)) this.settle(); else this.waitQuiet()
  }
  /** The service made up its mind up to `until`. What it had guessed of the sound behind that is still open. */
  private answered(runs: Run[], until: number): void {
    const before = this.guess
    this.guess = behind(before, until)
    this.runs = joined(this.runs, runs)
    if (!runs.length && before === this.guess) return
    // it guessed words where it now hears none
    if (this.runs.length || this.guess) this.show(this.now(), false); else this.finish()
  }
  /** The same for the lines that were put aside. Gives back the words that are not theirs. */
  private answeredOld(words: SaidWord[], start: number, until: number, text: (words: SaidWord[]) => Run[]): SaidWord[] {
    words = words.filter((w) => this.later(w, this.past))
    for (const o of [...this.olds]) {
      const own = words.filter((w) => !this.later(w, o.past)), passed = start > o.guess.to - ABOUT_MS, guess = passed ? null : behind(o.guess, until)
      words = words.filter((w) => this.later(w, o.past))
      if (passed) { if (o.touched) this.tell(o) } else if (own.length || guess !== o.guess) {
        Object.assign(o, { runs: joined(o.runs, text(own)), guess: guess ?? { ...o.guess, runs: [] }, touched: true })
        if (!guess) this.tell(o)
      }
      if (guess) break
      this.olds.shift()
      this.past = o.past
    }
    return words
  }
  private guessed(runs: Run[], words: SaidWord[], until: number): void {
    // sound that is sent again is guessed anew from its beginning, and until that has come as far, more is known already
    if (!runs.length || (this.guess && until < this.guess.to - ABOUT_MS)) return
    this.guess = { runs, words: words.map((w) => this.one(w)), to: until }
    this.show(this.now(), false)
  }
  /** Takes the guess for what was said. */
  private accept(): void {
    this.runs = this.now()
    this.guess = null
    this.finish()
  }
  private putAside(): void {
    if (!this.guess) return this.finish()
    // not told as finished: after that the recorder takes no other version of the line
    this.olds.push({ n: this.n, shown: this.shown, runs: this.runs, guess: this.guess, past: endOf(this.guess), touched: this.touched })
    this.guess = null
    this.next()
  }
  private tell(o: Old): void { this.show(joined(o.runs, o.guess.runs), true, o) }
  /** Whether a word was said after that moment. Its times move a little from one answer to the next, so its middle counts. */
  private later(w: SaidWord, ms: number): boolean { return middle(this.one(w)) > ms }
  private now(): Run[] { return joined(this.runs, this.guess?.runs ?? []) }
  private one(w: SaidWord): Run { return { voice: w.speaker === undefined ? null : this.known + w.speaker, text: textOf(w), startMs: this.place(w.start), endMs: this.place(w.end, true) } }
  private split(words: SaidWord[], said: string, start: number, until: number): Run[] {
    const each = words.map((w) => this.one(w)), startMs = each[0]?.startMs ?? start, endMs = each.at(-1)?.endMs ?? until, voice = each[0]?.voice ?? null
    for (const w of each) this.voices = Math.max(this.voices, (w.voice ?? -1) + 1)
    return each.every((w) => w.voice === voice) ? [{ voice, text: said, startMs, endMs }] : joined([], each)
  }
  private show(runs: Run[], final: boolean, line: { n: number; shown: number } = this): void {
    // guesses about who spoke change: what is no longer there is taken back
    for (let i = 0; i < Math.max(runs.length, line.shown); i++) {
      const r = runs[i]
      this.heard({ key: i ? `${this.side}${line.n}.${i}` : `${this.side}${line.n}`, side: this.side, startMs: r?.startMs ?? 0, endMs: r?.endMs ?? 0, text: r?.text ?? '', final, ...(r && r.voice !== null ? { speaker: String(r.voice) } : {}) })
    }
    line.shown = final ? runs.length : Math.max(line.shown, runs.length)
  }
  /** The line ends with what the service is sure of. A guess goes on in the next one. */
  private finish(): void {
    if (!this.runs.length && (this.guess || !this.shown)) return
    const { guess } = this
    this.show(this.runs, true)
    this.next()
    if (guess) this.show(guess.runs, false)
  }
  private next(): void {
    this.n++
    this.runs = []
    this.shown = 0
    this.left = this.touched = false
  }
}
function middle(w: Run): number { return (w.startMs + w.endMs) / 2 }
function endOf(g: Guess): number { return g.words.length ? Math.max(...g.words.map((w) => w.endMs)) : g.to }
/** what is left of a guess when the service answered up to `until` */
function behind(g: Guess | null, until: number): Guess | null {
  const words = g?.words.filter((w) => middle(w) >= until) ?? []
  return g && words.length ? words.length < g.words.length ? { ...g, words, runs: joined([], words) } : g : null
}
function textsOf(runs: Run[]): string { return runs.map((r) => r.text).join('\n') }
function textOf(w: SaidWord): string { return w.punctuated_word ?? w.word }
function joined(before: Run[], more: Run[]): Run[] {
  const out = [...before]
  for (const r of more) {
    const last = out.at(-1)
    if (last && last.voice === r.voice) out[out.length - 1] = { ...last, text: `${last.text} ${r.text}`, endMs: r.endMs }
    else out.push(r)
  }
  return out
}

/** The same service for finished sound. */
export class DeepgramReader implements Reader {
  readonly drafts = false
  readonly partMs = 600_000
  constructor(private o: Omit<Options, 'words' | 'language' | 'expected'>) {}
  async read(pcm: Int16Array, o: ReadOptions): Promise<Reading> {
    const key = this.o.key()
    if (!key) throw new AppError('speech_key', 'No key was given for Deepgram.')
    const a = await ask<{ results?: { utterances?: { start: number; end: number; transcript: string; speaker?: number }[] } }>(`${this.o.url ?? URL_}/v1/listen?${question({ language: o.language, expected: o.expected, words: o.words }, { utterances: 'true', diarize: 'true' })}`, {
      body: wav(pcm), headers: { Authorization: `Token ${key}`, 'Content-Type': 'audio/wav' }, ms: Math.max(120_000, pcm.length / 16), signals: [o.signal, this.o.forgotten?.()],
    })
    return { language: o.expected?.length ? null : o.language ?? null, pieces: (a.results?.utterances ?? []).filter((u) => u.transcript.trim()).map((u) => ({ startMs: u.start * 1000, endMs: u.end * 1000, text: u.transcript.trim(), ...(u.speaker === undefined ? {} : { speaker: String(u.speaker) }) })) }
  }
}
