import { AppError } from '@shared/contract'
import type { Logger } from '../../core/log'
import { safeError } from '../../core/uncaught'
import type { SpeechParts } from '../../services'
import type { Heard, Recogniser, RecogniserStream, Side } from '../recording/ports'
import { Chunker, type Chunk } from './chunker'
import { codeOf, Trouble, type Reader } from './reader'

const WAITS = [1000, 3000, 8000, 20_000, 30_000]
/** after this many failures a stretch lets the others go first */
const TRIES = 3
/** how much speech waits for an engine that is slow or away: an hour, about 115 MB */
const KEEP_MS = 60 * 60_000
const lengthOf = (list: Chunk[]): number => list.reduce((n, c) => n + c.pcm.length / 16, 0)

/** The language each side speaks, learnt from what was understood. A few words alone are too little to tell. */
class Tongues {
  private heard = new Map<string, number>()
  /** `expected`: when not empty, no other language is learnt, so that one wrong guess does not lead the next short answers astray */
  constructor(private expected: string[] = []) {}
  add(language: string | null, letters: number): void { if (language && (!this.expected.length || this.expected.includes(codeOf(language) ?? ''))) this.heard.set(language, (this.heard.get(language) ?? 0) + letters) }
  main(): string | undefined {
    const [first, second] = [...this.heard].sort((a, b) => b[1] - a[1])
    return first && first[1] >= 60 && first[1] > 3 * (second?.[1] ?? 0) ? first[0] : undefined
  }
}

/**
 * Writes down a conversation with an engine that reads finished stretches. One request at a time: finished speech first, in
 * order, then a guess of what is being said now. What could not be read is tried again for as long as it takes. Only a stretch that
 * the engine refuses for what it is, and refuses again after others were read, is given up, and the person is told.
 */
export class ChunkedRecogniser implements Recogniser {
  constructor(private d: { reader: Reader; language(): string | undefined; expected?(): string[]; words(): string[]; log: Logger; waits?: number[]; keepMs?: number }) {}

  async open(on: { heard(h: Heard): void; problem(code: string | null): void }): Promise<RecogniserStream> {
    const { reader, log } = this.d, waits = this.d.waits ?? WAITS
    const line: Chunk[] = []
    /** how often a stretch failed, and was refused; `reads` is how many others had been read by then */
    const failed = new WeakMap<Chunk, { times: number; refused: number; reads: number }>()
    const fresh = (c: Chunk): boolean => (failed.get(c)?.times ?? 0) < TRIES
    const trouble = new Trouble(on.problem)
    const drafts = new Map<Side, Chunk>()
    const expected = this.d.expected?.() ?? []
    const tongues = { mic: new Tongues(expected), system: new Tongues(expected) }
    const stop = new AbortController()
    const idle: (() => void)[] = []
    let busy = false, fails = 0, reads = 0, lost = 0
    /** for an engine on this computer: since when a finished stretch waits, and whether the person was told that the text is late */
    const since = new WeakMap<Chunk, number>(), timers = new Set<NodeJS.Timeout>()
    let behind = false, calm: NodeJS.Timeout | undefined
    /** guesses are slow too, and would keep the finished ones waiting */
    let sluggish = false
    const isLate = (c: Chunk): boolean => Date.now() - since.get(c)! >= Math.max(reader.answerMs!, c.pcm.length / 16)
    const tellLate = (): void => {
      if (behind || fails || !line.some(isLate)) return
      behind = sluggish = true
      log.warn('speech is answered late', { waiting: line.length })
      trouble.is(reader.late!)
    }
    const caughtUp = (): void => { clearTimeout(calm); if (behind) { behind = false; if (!fails) trouble.is(null) } }

    const take = (c: Chunk) => {
      if (c.final) { drafts.delete(c.side); line.push(c) } else drafts.set(c.side, c)
      if (c.final && reader.late && reader.answerMs) {
        clearTimeout(calm)
        since.set(c, Date.now())
        const t = setTimeout(() => { timers.delete(t); tellLate() }, Math.max(reader.answerMs, c.pcm.length / 16) + 1).unref()
        timers.add(t)
      }
      // the first in line is being read
      while (line.length > 1 && lengthOf(line) > (this.d.keepMs ?? KEEP_MS)) { line.splice(1, 1); lost++; trouble.lost(true) }
      void work()
    }
    const cut = { mic: new Chunker('mic', take, reader.drafts), system: new Chunker('system', take, reader.drafts) }

    const read = async (c: Chunk) => {
      const chosen = this.d.language(), short = c.pcm.length < 16_000 * 4
      const language = chosen ?? (short ? tongues[c.side].main() : undefined)
      const { pieces, language: found } = await reader.read(c.pcm, { words: this.d.words(), draft: !c.final, signal: stop.signal, ...(language ? { language } : {}), ...(expected.length ? { expected } : {}) })
      const key = `${c.side}${c.id}`
      if (!c.final) {
        // a guess that arrives after its chunk was finished is old news
        if (line.some((l) => l.side === c.side && l.id === c.id)) return
        const text = pieces.map((p) => p.text).join(' ')
        if (text) on.heard({ key, side: c.side, startMs: c.startMs, endMs: c.startMs + c.pcm.length / 16, text, final: false })
        return
      }
      if (!language) tongues[c.side].add(found, pieces.reduce((n, p) => n + p.text.length, 0))
      if (!pieces.length) on.heard({ key, side: c.side, startMs: c.startMs, endMs: c.startMs, text: '', final: true })
      pieces.forEach((p, i) => on.heard({ key: i ? `${key}.${i}` : key, side: c.side, startMs: c.startMs + p.startMs, endMs: c.startMs + p.endMs, text: p.text, final: true, speaker: p.speaker ?? null }))
    }
    const work = async (): Promise<void> => {
      if (busy) return
      busy = true
      while (!stop.signal.aborted) {
        const first = line.findIndex(fresh)
        if (first > 0) line.unshift(...line.splice(first, 1))
        const next = line[0]
        // a guess would only keep what was really said waiting
        const draft = next || sluggish ? undefined : [...drafts.values()].sort((a, b) => a.startMs - b.startMs)[0]
        const c = next ?? draft
        if (!c) break
        if (draft) drafts.delete(draft.side)
        let slow = false
        // what failed before is told already
        const overdue = next && !reader.late && reader.answerMs && !fails ? setTimeout(() => { slow = true; log.warn('speech is answered late', { waiting: line.length }); trouble.is('speech_slow') }, reader.answerMs) : undefined
        const from = Date.now()
        try {
          await read(c).finally(() => clearTimeout(overdue))
          if (next) { line.shift(); reads++ }
          if (fails || slow) { fails = 0; behind = false; trouble.is(null) }
          if (reader.late && reader.answerMs) {
            const quick = Date.now() - from < reader.answerMs
            if (!quick) sluggish = true; else if (next) sluggish = false
            tellLate()
            if (next && behind && !line.some(isLate)) {
              // a slow one that was the last says nothing about the next: the message stays a moment, and does not come and go with each
              if (quick) caughtUp(); else if (!line.length) { clearTimeout(calm); calm = setTimeout(caughtUp, reader.answerMs).unref() }
            }
          }
        } catch (e) {
          if (stop.signal.aborted) break
          // each guess that fails costs the time that the finished ones need
          if (!next) { sluggish ||= !!reader.late; continue }
          const code = e instanceof AppError && e.code.startsWith('speech_') ? e.code : 'speech_failed'
          const f = failed.get(next) ?? { times: 0, refused: 0, reads: -1 }
          failed.set(next, f)
          f.times++
          log.warn('speech was not read', { code, why: safeError(e), waiting: line.length })
          if (code === 'speech_refused') {
            f.times = Math.max(f.times, TRIES)
            if (reads > f.reads) { f.refused++; f.reads = reads }
            if (f.refused > 1) { line.shift(); lost++; trouble.lost(); continue }
          }
          if (!fresh(next)) line.push(line.shift()!)
          trouble.is(code === 'speech_refused' ? 'speech_failed' : code)
          await new Promise<void>((done) => { const t = setTimeout(done, waits[Math.min(fails++, waits.length - 1)]); stop.signal.addEventListener('abort', () => { clearTimeout(t); done() }, { once: true }) })
        }
      }
      busy = false
      for (const f of idle.splice(0)) f()
    }

    reader.warm?.()
    return {
      push: (side, pcm, startMs) => cut[side].push(pcm, startMs),
      flush: async () => {
        cut.mic.flush()
        cut.system.flush()
        drafts.clear()
        const before = lost
        await new Promise<void>((done) => { idle.push(done); void work() })
        caughtUp()
        if (lost > before) throw new AppError('speech_skipped', 'Some words could not be written down.')
      },
      close: async () => {
        if (line.length) log.warn('speech left unread', { chunks: line.length })
        stop.abort()
        clearTimeout(calm)
        for (const t of timers) clearTimeout(t)
        reader.rest?.()
      },
    }
  }
}

/** Reads a finished recording from start to end, in the same cuts as a live one or in long parts that end at such a cut. */
export async function readAll(reader: Reader, pcm: Int16Array, o: { language?: string; expected?: string[]; words: string[]; signal?: AbortSignal; onProgress?(done: number): void; parts?: SpeechParts; waits?: number[] }) {
  const chunks: Pick<Chunk, 'startMs' | 'pcm'>[] = []
  const cut = new Chunker('mic', (c) => {
    const last = chunks.at(-1), end = Math.round(c.startMs * 16) + c.pcm.length
    if (last && reader.partMs && end - last.startMs * 16 <= reader.partMs * 16) last.pcm = pcm.subarray(Math.round(last.startMs * 16), end)
    else chunks.push(c)
  }, false)
  for (let i = 0; i < pcm.length; i += 16_000) {
    cut.push(pcm.subarray(i, i + 16_000), i / 16)
    // hours of sound take seconds to cut, and the app has other things to do
    if (i % (16_000 * 60) === 0) { await new Promise((done) => setImmediate(done)); o.signal?.throwIfAborted() }
  }
  cut.flush()
  const tongues = new Tongues(o.expected), segments: { startMs: number; endMs: number; text: string; speaker?: string }[] = []
  // the numbers start again in each request, and nothing says who is who between two of them
  let voices = 0, refused = 0
  reader.warm?.()
  try {
    for (const [i, c] of chunks.entries()) {
      o.signal?.throwIfAborted()
      const language = o.language ?? (c.pcm.length < 16_000 * 4 ? tongues.main() : undefined)
      const endMs = Math.round(c.startMs + c.pcm.length / 16)
      const r = await patient(() => reader.read(c.pcm, { words: o.words, ...(language ? { language } : {}), ...(o.expected?.length ? { expected: o.expected } : {}), ...(o.signal ? { signal: o.signal } : {}) }), o)
      if (!r) {
        o.parts?.refused({ startMs: Math.round(c.startMs), endMs })
        // it is not about the sound then
        if (++refused === REFUSED) throw new AppError('speech_failed', 'The service takes no sound at all.')
        continue
      }
      refused = 0
      if (!language) tongues.add(r.language, r.pieces.reduce((n, p) => n + p.text.length, 0))
      const before = voices, part: typeof segments = []
      for (const p of r.pieces) {
        const n = p.speaker === undefined ? null : before + Number(p.speaker)
        if (n !== null) voices = Math.max(voices, n + 1)
        part.push({ ...p, startMs: Math.round(c.startMs + p.startMs), endMs: Math.round(c.startMs + p.endMs), ...(n === null ? {} : { speaker: String(n) }) })
      }
      segments.push(...part)
      o.parts?.read({ endMs, segments: part })
      o.onProgress?.((i + 1) / chunks.length)
    }
  } finally { reader.rest?.() }
  return { language: o.language ?? tongues.main() ?? null, segments }
}
/** so many stretches in a row that a service refuses say that it takes none */
const REFUSED = 3
/** what no waiting puts right */
const SETTLED = new Set(['speech_key', 'speech_address'])
/** Null for a stretch that is refused, when whoever asked can do without it. They also wait as long as the connection is away. */
async function patient<T>(run: () => Promise<T>, o: { signal?: AbortSignal; parts?: SpeechParts; waits?: number[] }): Promise<T | null> {
  const { signal, parts, waits = WAITS } = o
  let waiting = false
  for (let i = 0, fails = 0, refusals = 0; ; i++) {
    try {
      const r = await run()
      if (waiting) parts!.waiting(null)
      return r
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'speech_failed'
      if (signal?.aborted || SETTLED.has(code)) throw e
      if (parts && code === 'speech_refused') { if (++refusals > 1) { if (waiting) parts.waiting(null); return null } }
      else if (!(parts && code === 'speech_offline') && ++fails > (parts ? waits.length : 3)) throw e
      if (parts && code !== 'speech_refused') { waiting = true; parts.waiting(code) }
      await new Promise<void>((done) => {
        const end = (): void => { clearTimeout(t); signal?.removeEventListener('abort', end); done() }
        const t = setTimeout(end, waits[Math.min(i, waits.length - 1)])
        signal?.addEventListener('abort', end, { once: true })
      })
      signal?.throwIfAborted()
    }
  }
}
