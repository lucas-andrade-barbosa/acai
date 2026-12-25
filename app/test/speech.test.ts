import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { Writable, type Duplex } from 'node:stream'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/contract'
import { transcribeContract } from '@shared/contracts/transcribe'
import type { Heard, Hearing } from '@main/modules/recording/ports'
import { Recorder, type RecorderDeps } from '@main/modules/recording/recorder'
import { RECORDING_MIGRATIONS, RecordingStore } from '@main/modules/recording/store'
import { notesContract } from '@shared/contracts/notes'
import { recordingContract } from '@shared/contracts/recording'
import { Chunker, join as joined, type Chunk } from '@main/modules/transcribe/chunker'
import { clean } from '@main/modules/transcribe/clean'
import { DeepgramReader, DeepgramRecogniser } from '@main/modules/transcribe/deepgram'
import { EchoGuard } from '@main/modules/transcribe/echo'
import { ChunkedRecogniser, readAll } from '@main/modules/transcribe/live'
import type { SpeechParts } from '@main/services'
import { MODELS, ModelStore, type Model } from '@main/modules/transcribe/models'
import { OpenAiReader, safeUrl } from '@main/modules/transcribe/openai'
import type { Reader, ReadOptions } from '@main/modules/transcribe/reader'
import { openedOnce, WhisperReader } from '@main/modules/transcribe/whisper'
import transcribe from '@main/modules/transcribe'
import recording from '@main/modules/recording'
import notes from '@main/modules/notes'
import { fitWords, WORD_TOKENS } from '@shared/words'
import { testHost } from './helpers'

const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acai-speech-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

/** a hum for speech, a faint one for the room */
const sound = (...parts: [ms: number, loud: boolean][]): Int16Array => {
  const out: number[] = []
  for (const [ms, loud] of parts) for (let i = 0; i < ms * 16; i++) out.push(Math.round((loud ? 6000 : 12) * Math.sin(out.length / 9)))
  return Int16Array.from(out)
}
const feed = (push: (pcm: Int16Array, startMs: number) => void, pcm: Int16Array, from = 0): void => { for (let i = 0; i < pcm.length; i += 1600) push(pcm.subarray(i, i + 1600), from + i / 16) }

describe('cutting sound', () => {
  const cut = (pcm: Int16Array, drafts = false) => {
    const all: Chunk[] = []
    const c = new Chunker('mic', (x) => { all.push(x) }, drafts)
    feed((p, at) => c.push(p, at), pcm)
    return { all, c, finals: () => all.filter((x) => x.final) }
  }
  it('cuts at pauses and keeps the start and end of what was said', () => {
    const { finals } = cut(sound([1000, false], [2000, true], [1000, false], [1500, true], [1000, false]))
    expect(finals()).toHaveLength(2)
    const [a, b] = finals()
    expect(a!.startMs).toBeLessThanOrEqual(1000)
    expect(a!.startMs + a!.pcm.length / 16).toBeGreaterThanOrEqual(3000)
    expect(b!.startMs).toBeLessThanOrEqual(4000)
    expect(b!.startMs + b!.pcm.length / 16).toBeGreaterThanOrEqual(5500)
  })
  it('loses and repeats nothing when nobody pauses for a minute', () => {
    const pcm = sound([60_000, true])
    const { c, finals } = cut(pcm)
    c.flush()
    expect(finals().length).toBeGreaterThan(2)
    let at = finals()[0]!.startMs
    for (const f of finals()) { expect(f.startMs).toBeCloseTo(at, 0); at += f.pcm.length / 16; expect(f.pcm.length / 16).toBeLessThanOrEqual(25_000) }
    expect(at).toBeGreaterThan(59_900)
  })
  it('ignores silence and clicks', () => {
    expect(cut(sound([3000, false], [60, true], [2000, false])).all).toHaveLength(0)
  })
  it('follows a noisy room instead of hearing speech for ever', () => {
    const noise = Int16Array.from({ length: 16 * 60_000 }, (_, i) => Math.round(150 * Math.sin(i / 9)))
    const { finals, all } = cut(noise)
    expect(all.length).toBeLessThan(4)
    expect(finals().at(-1)?.startMs ?? 0).toBeLessThan(45_000)
  })
  it('starts another utterance after a gap in the recording', () => {
    const all: Chunk[] = []
    const c = new Chunker('mic', (x) => { all.push(x) }, false)
    feed((p, at) => c.push(p, at), sound([1000, true]))
    feed((p, at) => c.push(p, at), sound([1000, true]), 9000)
    c.flush()
    expect(all.map((x) => Math.round(x.startMs / 1000))).toEqual([0, 9])
  })
  it('gives guesses while someone talks', () => {
    const { all } = cut(sound([5000, true]), true)
    expect(all.length).toBeGreaterThanOrEqual(3)
    expect(new Set(all.map((x) => x.id)).size).toBe(1)
  })
})

describe('cleaning text', () => {
  const texts = (list: string[], hint = '') => clean(list.map((text) => ({ startMs: 0, endMs: 1, text })), hint).map((p) => p.text)
  it('drops what models invent on silence', () => {
    expect(texts(['[Música]', '♪♪', '...', 'Legendas pela comunidade Amara.org', 'Thank you for watching!', 'Obrigado por assistir.', ' Obrigado, até amanhã. '])).toEqual(['Obrigado, até amanhã.'])
  })
  it('drops the word list when it is read back, but not its words in a sentence', () => {
    expect(texts(['Açaí, Marina Prado, Acme', 'A Marina Prado ligou da Acme.'], 'Açaí, Marina Prado, Acme')).toEqual(['A Marina Prado ligou da Acme.'])
  })
  it('keeps a long name said alone, and talk about captions', () => {
    expect(texts(['Maria da Silva.', 'Acme Maria da Silva'], 'Acme, Maria da Silva')).toEqual(['Maria da Silva.'])
    expect(texts(['Legenda de foto precisa ser curta.', 'Legendas por Fulano'])).toEqual(['Legenda de foto precisa ser curta.'])
  })
  it('collapses a phrase that repeats without end', () => {
    expect(texts([`Vamos ver ${'e então a gente '.repeat(12)}fecha.`])).toEqual(['Vamos ver e então a gente fecha.'])
    expect(texts(['não, não, não, pode deixar assim mesmo que está bom'])).toEqual(['não, não, não, pode deixar assim mesmo que está bom'])
  })
})

describe('writing down as it is said', () => {
  const open = async (reader: Partial<Reader> & Pick<Reader, 'read'>, language?: string, keepMs?: number) => {
    const heard: Heard[] = [], problems: (string | null)[] = []
    const ears = await new ChunkedRecogniser({ reader: { drafts: true, ...reader }, language: () => language, words: () => ['Acme'], log, waits: [5], ...(keepMs ? { keepMs } : {}) }).open({ heard: (h) => heard.push(h), problem: (p) => problems.push(p) })
    return { ears, heard, problems, finals: () => heard.filter((h) => h.final) }
  }
  it('replaces guesses with the finished line, on the recording clock', async () => {
    const t = await open({ read: async (pcm, o) => ({ language: 'pt', pieces: o.draft ? [{ startMs: 0, endMs: 10, text: 'bom' }] : [{ startMs: 0, endMs: 900, text: 'Bom dia.' }, { startMs: 1000, endMs: 1900, text: 'Tudo bem?' }] }) })
    const pcm = sound([4000, true], [1000, false])
    for (let i = 0; i < pcm.length; i += 1600) { t.ears.push('system', pcm.subarray(i, i + 1600), 20_000 + i / 16); await Promise.resolve(); await new Promise((d) => setImmediate(d)) }
    await t.ears.flush()
    expect(t.heard[0]).toMatchObject({ text: 'bom', final: false, side: 'system' })
    expect(t.finals().map((h) => h.text)).toEqual(['Bom dia.', 'Tudo bem?'])
    expect(t.finals()[0]!.key).toBe(t.heard[0]!.key)
    expect(t.finals()[1]!.startMs).toBeGreaterThanOrEqual(21_000)
    await t.ears.close()
  })
  it('keeps speech in line while the engine fails, says so, and catches up in order', async () => {
    let calls = 0
    const t = await open({ drafts: false, read: async (pcm) => { if (++calls < 4) throw new Error('down'); return { language: 'pt', pieces: [{ startMs: 0, endMs: 1, text: `${Math.round(pcm.length / 16000)} s` }] } } })
    feed((p, at) => t.ears.push('mic', p, at), sound([2000, true], [1000, false], [4000, true], [1000, false]))
    await t.ears.flush()
    expect(t.finals().map((h) => h.text)).toEqual(['3 s', '5 s'].map((x) => expect.stringMatching(/[2-5] s/) ?? x))
    expect(t.problems[0]).toBe('speech_failed')
    expect(t.problems.at(-1)).toBeNull()
    await t.ears.close()
  })
  describe('an engine on this computer that is slow', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
    afterEach(() => { vi.useRealTimers() })
    /** takes as long as `ms` says for each stretch */
    const slow = async (ms: (draft: boolean) => number) => {
      const asked: boolean[] = []
      const t = await open({ late: 'speech_behind', answerMs: 12_000, read: async (_pcm, o) => {
        asked.push(!!o.draft)
        await new Promise((done) => setTimeout(done, ms(!!o.draft)))
        return { language: 'pt', pieces: [{ startMs: 0, endMs: 1, text: 'fala' }] }
      } })
      const say = (at: number, ms = 4000) => feed((p, from) => t.ears.push('mic', p, at + from), sound([ms, true], [1000, false]))
      return { ...t, asked, say, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) }
    }
    it('says that the text is late also when a guess holds it up, and makes no more guesses until it is quick again', async () => {
      let takes = 30_000
      const t = await slow(() => takes)
      feed((p, at) => t.ears.push('mic', p, at), sound([2000, true]))
      await t.wait(1)
      expect(t.asked).toEqual([true])
      t.say(10_000)
      await t.wait(11_000)
      expect(t.problems).toEqual([])
      await t.wait(2000)
      expect(t.problems).toEqual(['speech_behind'])
      takes = 1000
      t.say(20_000)
      await t.wait(60_000)
      expect(t.problems).toEqual(['speech_behind', null])
      expect(t.asked.slice(1, 3)).toEqual([false, false])
      expect(t.finals().length).toBeGreaterThanOrEqual(2)
      t.say(90_000)
      await t.wait(10_000)
      expect(t.asked.slice(3)).toContain(true)
      await t.ears.close()
    })
    it('stops saying so when nobody speaks and nothing waits', async () => {
      const t = await slow(() => 20_000)
      t.say(0)
      await t.wait(15_000 + 20_000)
      expect(t.problems).toEqual(['speech_behind'])
      await t.wait(60_000)
      expect(t.problems).toEqual(['speech_behind', null])
      await t.ears.close()
    })
    it('says nothing of a long stretch that takes less than it lasted', async () => {
      const t = await slow((draft) => (draft ? 10 : 15_000))
      t.say(0, 20_000)
      await t.wait(60_000)
      expect(t.finals()).toHaveLength(1)
      expect(t.problems).toEqual([])
      await t.ears.close()
    })
  })
  const lengths = (pcm: Int16Array) => ({ language: 'pt', pieces: [{ startMs: 0, endMs: 1, text: `${Math.floor(pcm.length / 16_000)} s` }] })
  const three = () => sound([2000, true], [1000, false], [4000, true], [1000, false], [6000, true], [1000, false])
  it('gives up a stretch that the engine always refuses, goes on, and says that words are missing', async () => {
    let refused = 0
    const t = await open({ drafts: false, read: async (pcm) => { if (pcm.length < 16_000 * 3) { refused++; throw new AppError('speech_refused', '413') } return lengths(pcm) } })
    feed((p, at) => t.ears.push('mic', p, at), three())
    await expect(t.ears.flush()).rejects.toMatchObject({ code: 'speech_skipped' })
    expect(t.finals().map((h) => h.text)).toEqual(['4 s', '6 s'])
    expect(refused).toBe(2)
    expect(t.problems.at(-1)).toBe('speech_skipped')
    // told once: the next words are fine
    feed((p, at) => t.ears.push('mic', p, at), sound([4000, true]), 20_000)
    await t.ears.flush()
    await t.ears.close()
  })
  it('loses nothing when the whole service fails for a while', async () => {
    for (const e of [new Error('the engine did not start'), new DOMException('too slow', 'TimeoutError'), new AppError('speech_refused', '400'), new AppError('speech_limit', '429'), new AppError('speech_offline', 'offline')]) {
      let calls = 0
      const t = await open({ drafts: false, read: async (pcm) => { if (++calls <= 15) throw e; return lengths(pcm) } })
      feed((p, at) => t.ears.push('mic', p, at), three())
      await t.ears.flush()
      expect(t.finals().map((h) => h.text).sort()).toEqual(['2 s', '4 s', '6 s'])
      expect(t.problems.at(-1)).toBeNull()
      await t.ears.close()
    }
  })
  it('lets others go first when one stretch gets no answer, and does not give it up', async () => {
    let stuck = true
    const t = await open({ drafts: false, read: async (pcm) => { if (stuck && pcm.length < 16_000 * 3) throw new Error('500'); return lengths(pcm) } })
    feed((p, at) => t.ears.push('mic', p, at), three())
    const flushed = t.ears.flush()
    await vi.waitFor(() => expect(t.finals().map((h) => h.text)).toEqual(['4 s', '6 s']))
    await new Promise((done) => setTimeout(done, 100))
    stuck = false
    await flushed
    expect(t.finals()).toHaveLength(3)
    await t.ears.close()
  })

  /** the real requests and waits, on a clock that a test moves; `up` says when the service works */
  const outage = async (stretches: number, up: (seconds: number) => boolean) => {
    vi.useFakeTimers()
    const began = Date.now()
    const sent = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => up((Date.now() - began) / 1000) ? new Response('{"text":"Olá"}') : new Response('', { status: 503 }))
    const heard: Heard[] = []
    const reader = new OpenAiReader(() => ({ url: 'https://example.com/v1', model: 'm', key: 'k' }))
    const ears = await new ChunkedRecogniser({ reader, language: () => 'pt', words: () => [], log }).open({ heard: (h) => heard.push(h), problem: () => undefined })
    feed((p, at) => ears.push('mic', p, at), joined(Array.from({ length: stretches }, () => sound([1000, true], [1000, false]))))
    return { ears, lines: () => heard.filter((h) => h.final).length, end: () => { sent.mockRestore(); vi.useRealTimers() } }
  }
  it('keeps the last words through 20 s of 503 around stop', async () => {
    const t = await outage(1, (s) => s >= 20)
    try {
      const flushed = t.ears.flush().then(() => 'all', () => 'lost')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await Promise.race([flushed, 'waiting'])).toBe('all')
      expect(t.lines()).toBe(1)
    } finally { t.end() }
  })
  it('keeps everything when paused during a long outage', async () => {
    const t = await outage(10, (s) => s >= 1800)
    try {
      const flushed = t.ears.flush().then(() => 'all', () => 'lost')
      await vi.advanceTimersByTimeAsync(1_790_000)
      expect(await Promise.race([flushed, 'waiting'])).toBe('waiting')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await Promise.race([flushed, 'waiting'])).toBe('all')
      expect(t.lines()).toBe(10)
    } finally { t.end() }
  })
  it('keeps everything when one good answer comes in the middle of an outage', async () => {
    let good = 0
    const t = await outage(12, (s) => s >= 300 || (s >= 60 && !good++))
    try {
      await vi.advanceTimersByTimeAsync(290_000)
      expect(t.lines()).toBe(1)
      const flushed = t.ears.flush().then(() => 'all', () => 'lost')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await Promise.race([flushed, 'waiting'])).toBe('all')
      expect(t.lines()).toBe(12)
    } finally { t.end() }
  })
  it('keeps a limited amount while the service is away, and says when some had to go', async () => {
    let away = true
    const t = await open({ drafts: false, read: async (pcm) => { if (away) throw new AppError('speech_offline', 'offline'); return lengths(pcm) } }, undefined, 10_000)
    feed((p, at) => t.ears.push('mic', p, at), three())
    expect(t.problems).toContain('speech_full')
    away = false
    await t.ears.flush()
    expect(t.finals().map((h) => h.text)).toEqual(['2 s', '6 s'])
    expect(t.problems.at(-1)).toBe('speech_skipped')
    await t.ears.close()
  })
  describe('a service that hangs', () => {
    const hang = async (answerAfter: number, near = false) => {
      vi.useFakeTimers()
      const sent = vi.spyOn(globalThis, 'fetch').mockImplementation((_u, init) => new Promise((done, fail) => {
        const t = setTimeout(() => done(new Response('{"text":"Olá"}')), answerAfter)
        init!.signal!.addEventListener('abort', () => { clearTimeout(t); fail(init!.signal!.reason as Error) })
      }))
      // the real one does not follow the clock of the test
      const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('too slow', 'TimeoutError')), ms); return c.signal })
      const told: [number, string | null][] = [], heard: Heard[] = [], began = Date.now()
      const reader = new OpenAiReader(() => ({ url: near ? 'http://localhost:1/v1' : 'https://example.com/v1', model: 'm', key: 'k' }), near)
      const ears = await new ChunkedRecogniser({ reader, language: () => 'pt', words: () => [], log }).open({ heard: (h) => heard.push(h), problem: (p) => told.push([Date.now() - began, p]) })
      const talk = async (seconds: number, loud = true) => { for (let i = 0; i < seconds; i++) { ears.push('mic', sound([1000, loud]), Date.now() - began); await vi.advanceTimersByTimeAsync(1000) } }
      return { ears, told, heard, talk, end: async () => { await ears.close(); sent.mockRestore(); limit.mockRestore(); vi.useRealTimers() } }
    }
    it('is told within a minute of the first word, also when nobody pauses', async () => {
      const t = await hang(1e9)
      try {
        await t.talk(60)
        expect(t.told).toEqual([[expect.any(Number), 'speech_slow']])
        expect(t.told[0]![0]).toBeLessThan(60_000)
      } finally { await t.end() }
    })
    it('says when it is over, and nothing about one that takes its time, silence, or a program on this computer', async () => {
      const late = await hang(40_000)
      try {
        await late.talk(2)
        await late.talk(60, false)
        expect(late.told.map(([, p]) => p)).toEqual(['speech_slow', null])
        expect(late.heard).toHaveLength(1)
      } finally { await late.end() }
      for (const [answerAfter, near] of [[20_000, false], [50_000, true]] as const) {
        const quiet = await hang(answerAfter, near)
        try { await quiet.talk(3); await quiet.talk(120, false); expect(quiet.told).toEqual([]); expect(quiet.heard).toHaveLength(1) } finally { await quiet.end() }
      }
    })
    it('a failure that is told is not covered up by the next wait', async () => {
      const t = await hang(1e9)
      try {
        await t.talk(2)
        await t.talk(200, false)
        expect(t.told.map(([, p]) => p)).toEqual(['speech_slow', 'speech_failed'])
      } finally { await t.end() }
    })
  })
  it('uses the language of the conversation for short answers', async () => {
    const asked: ReadOptions[] = []
    const t = await open({ drafts: false, read: async (_p, o) => { asked.push(o); return { language: 'portuguese', pieces: [{ startMs: 0, endMs: 1, text: 'x'.repeat(80) }] } } })
    feed((p, at) => t.ears.push('mic', p, at), sound([5000, true], [1000, false], [800, true], [1000, false]))
    await t.ears.flush()
    expect(asked.map((o) => o.language)).toEqual([undefined, 'portuguese'])
    await t.ears.close()
  })
  it('takes only an expected language for the one of the conversation', async () => {
    const asked: ReadOptions[] = [], found = ['galician', 'portuguese']
    const reader: Reader = { drafts: false, read: async (_p, o) => { asked.push(o); return { language: found.shift() ?? 'english', pieces: [{ startMs: 0, endMs: 1, text: 'x'.repeat(80) }] } } }
    await readAll(reader, sound([5000, true], [1000, false], [800, true], [1000, false], [800, true], [1000, false]), { words: [], expected: ['pt', 'en'] })
    expect(asked.map((o) => [o.language, o.expected])).toEqual([[undefined, ['pt', 'en']], [undefined, ['pt', 'en']], ['portuguese', ['pt', 'en']]])
  })
  it('reads a whole file with progress', async () => {
    const seen: number[] = []
    const r = await readAll({ drafts: false, read: async () => ({ language: 'pt', pieces: [{ startMs: 0, endMs: 100, text: 'olá' }] }) }, sound([2000, true], [1000, false], [2000, true]), { words: [], onProgress: (p) => seen.push(p) })
    expect(r.segments).toHaveLength(2)
    expect(seen.at(-1)).toBe(1)
  })
  it('sends long parts where voices are told apart, and never takes two voices of different parts for one', async () => {
    const parts: number[] = []
    const reader: Reader = { drafts: false, partMs: 6000, read: async (pcm) => { parts.push(pcm.length / 16); return { language: 'pt', pieces: [{ startMs: 0, endMs: 100, text: 'olá', speaker: '1' }, { startMs: 200, endMs: 300, text: 'oi', speaker: '0' }] } } }
    const pcm = sound([2000, true], [1000, false], [2000, true], [1000, false], [2000, true], [1000, false], [2000, true])
    const r = await readAll(reader, pcm, { words: [] })
    expect(parts).toHaveLength(2)
    // the silence between two utterances of one part is sent too, or the times would be wrong
    expect(parts[0]).toBeGreaterThan(4800)
    expect(Math.max(...parts)).toBeLessThanOrEqual(6000)
    expect(r.segments.map((s) => s.speaker)).toEqual(['1', '0', '3', '2'])
    expect(r.segments[2]!.startMs).toBeGreaterThan(5000)
  })
  describe('a long file', () => {
    const pcm = sound([2000, true], [1000, false], [2000, true], [1000, false], [2000, true], [1000, false], [2000, true])
    const words = (text: string) => ({ language: 'pt', pieces: [{ startMs: 0, endMs: 100, text }] })
    const watch = (): { log: string[]; parts: SpeechParts } => {
      const log: string[] = []
      return { log, parts: { read: (p) => { log.push(`read ${p.segments.map((s) => s.text).join()}`) }, refused: () => { log.push('refused') }, waiting: (c) => { log.push(`waiting ${c}`) } } }
    }
    it('waits as long as the connection is away, and gives over each stretch as it is read', async () => {
      let n = 0
      const { log, parts } = watch()
      await readAll({ drafts: false, read: async () => { if (++n > 1 && n < 30) throw new AppError('speech_offline', 'x'); return words(String(n)) } }, pcm, { words: [], parts, waits: [0] })
      expect(log.filter((l, i) => l !== log[i - 1])).toEqual(['read 1', 'waiting speech_offline', 'waiting null', 'read 30', 'read 31', 'read 32'])
    })
    it('goes on after a stretch that is refused, but not when all are', async () => {
      let n = 0
      const some = watch(), none = watch(), no = new AppError('speech_refused', 'x')
      await readAll({ drafts: false, read: async () => { if (++n === 2 || n === 3) throw no; return words(String(n)) } }, pcm, { words: [], parts: some.parts, waits: [0] })
      expect(some.log).toEqual(['read 1', 'refused', 'read 4', 'read 5'])
      await expect(readAll({ drafts: false, read: async () => { throw no } }, pcm, { words: [], parts: none.parts, waits: [0] })).rejects.toMatchObject({ code: 'speech_failed' })
      expect(none.log).toEqual(['refused', 'refused', 'refused'])
    })
    it('stops waiting when it is cancelled, and does not wait for a key', async () => {
      const cancel = new AbortController(), { parts } = watch()
      const run = readAll({ drafts: false, read: async () => { throw new AppError('speech_offline', 'x') } }, pcm, { words: [], parts, waits: [60_000], signal: cancel.signal })
      setTimeout(() => cancel.abort(), 30)
      await expect(run).rejects.toThrow()
      await expect(readAll({ drafts: false, read: async () => { throw new AppError('speech_key', 'x') } }, pcm, { words: [], parts, waits: [60_000] })).rejects.toMatchObject({ code: 'speech_key' })
    })
  })
})

describe('models', () => {
  const data = Buffer.alloc(300_000, 'model')
  const model: Model = { id: 'light', file: 'm.bin', url: 'http://x/m.bin', bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
  const serve = (body: Buffer, seen: (string | null)[] = []) => (async (_u: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('range')
    seen.push(range)
    const from = range ? Number(/\d+/.exec(range)![0]) : 0
    return new Response(new Uint8Array(body.subarray(from)), { status: range ? 206 : 200 })
  }) as unknown as typeof fetch
  it('saves a model once it matches its checksum', async () => {
    const s = new ModelStore(dir, [model], () => undefined, serve(data))
    expect(s.list()[0]!.state).toBe('absent')
    await s.download('light')
    expect(s.list()[0]!.state).toBe('ready')
    s.remove('light')
    expect(s.has('light')).toBe(false)
  })
  it('goes on from where an interrupted download stopped', async () => {
    writeFileSync(join(dir, 'm.bin.part'), data.subarray(0, 100_000))
    const seen: (string | null)[] = []
    await new ModelStore(dir, [model], () => undefined, serve(data, seen)).download('light')
    expect(seen).toEqual(['bytes=100000-'])
    expect(readFileSync(join(dir, 'm.bin')).equals(data)).toBe(true)
  })
  it('refuses a file that is not the right one', async () => {
    const s = new ModelStore(dir, [model], () => undefined, serve(Buffer.alloc(data.length, 'other')))
    await expect(s.download('light')).rejects.toMatchObject({ code: 'model_damaged' })
    expect(existsSync(join(dir, 'm.bin'))).toBe(false)
    expect(existsSync(join(dir, 'm.bin.part'))).toBe(false)
  })
  it('starts over when the server ignores where to go on from', async () => {
    writeFileSync(join(dir, 'm.bin.part'), data.subarray(0, 100_000))
    await new ModelStore(dir, [model], () => undefined, (async () => new Response(new Uint8Array(data))) as unknown as typeof fetch).download('light')
    expect(readFileSync(join(dir, 'm.bin')).equals(data)).toBe(true)
  })
  it('ends a download that is larger than announced', async () => {
    let sent = 0
    const endless = new ReadableStream({ pull: (c) => { sent += 100_000; if (sent > 5_000_000) c.close(); else c.enqueue(new Uint8Array(100_000)) } })
    const s = new ModelStore(dir, [model], () => undefined, (async () => new Response(endless)) as unknown as typeof fetch)
    await expect(s.download('light')).rejects.toMatchObject({ code: 'model_damaged' })
    expect(sent).toBeLessThan(2_000_000)
    expect(existsSync(join(dir, 'm.bin.part'))).toBe(false)
  })
  it('gives the room back when the disk is full', async () => {
    const { createWriteStream } = fs
    fs.createWriteStream = ((path: string) => {
      writeFileSync(path, data.subarray(0, 1000))
      return new Writable({ write: (_c, _e, done) => { done(Object.assign(new Error('no space left'), { code: 'ENOSPC' })) } })
    }) as never
    syncBuiltinESMExports()
    try { await expect(new ModelStore(dir, [model], () => undefined, serve(data)).download('light')).rejects.toMatchObject({ code: 'disk_full' }) } finally { fs.createWriteStream = createWriteStream; syncBuiltinESMExports() }
    expect(existsSync(join(dir, 'm.bin.part'))).toBe(false)
  })
  it('installs nothing when cancelled while the file is being checked', async () => {
    writeFileSync(join(dir, 'm.bin.part'), data)
    const s = new ModelStore(dir, [model], () => undefined, serve(data)), going = s.download('light')
    s.cancel('light')
    await going
    expect(existsSync(join(dir, 'm.bin'))).toBe(false)
    expect(existsSync(join(dir, 'm.bin.part'))).toBe(false)
  })
  it('stops when asked', async () => {
    const never = (async (_u: string, i: RequestInit) => new Promise((_, no) => i.signal!.addEventListener('abort', () => no(i.signal!.reason as Error)))) as unknown as typeof fetch
    const s = new ModelStore(dir, [model], () => undefined, never)
    const going = s.download('light')
    expect(s.list()[0]!.state).toBe('downloading')
    s.cancel('light')
    await going
    expect(s.list()[0]!.state).toBe('absent')
  })
})

describe('whisper on this computer', () => {
  const engine = (mode: string, gpu = true, model = () => join(dir, 'model.bin'), told: object = {}, program = 'whisper-server.exe') => {
    vi.stubEnv('ACAI_TEST_WHISPER', mode)
    writeFileSync(join(dir, 'model.bin'), 'x')
    return new WhisperReader({ program, vad: join(dir, 'none'), model, gpu: () => gpu, pidFile: join(dir, 'speech.pid'), log: { ...(log as object), ...told } as never, startMs: 15_000, readMs: mode === 'gpu-hangs' ? 1000 : 15_000, firstMs: mode === 'first-hangs' ? 500 : 15_000, command: [process.execPath, [join(import.meta.dirname, 'fixtures/whisper.mjs')]] })
  }
  afterEach(() => vi.unstubAllEnvs())
  it('starts the engine, reads, and cleans what comes back', async () => {
    const w = engine('')
    try {
      const r = await w.read(sound([2000, true]), { words: ['Acme'] })
      expect(r).toEqual({ language: 'portuguese', pieces: [{ startMs: 0, endMs: 1000, text: 'língua auto, feixe padrão' }] })
      expect((await w.read(sound([2000, true]), { words: [], language: 'pt', draft: true })).pieces[0]!.text).toBe('língua pt, feixe 1')
      expect(existsSync(join(dir, 'speech.pid'))).toBe(true)
    } finally { w.stop() }
    await vi.waitFor(() => expect(existsSync(join(dir, 'speech.pid'))).toBe(false), 5000)
  }, 20_000)
  it.each([['chatty', 'Vulkan0'], ['no-card', null]])('tells which card the engine runs on: %s', async (mode, backend) => {
    const told: unknown[] = []
    const w = engine(mode!, true, undefined, { info: (_m: string, more?: { backend?: unknown }) => { if (more && 'backend' in more) told.push(more.backend) } })
    try { await w.prepare(); expect(told).toEqual([backend]) } finally { w.stop() }
  }, 20_000)
  it('ends an engine at once, also one that would finish what it reads first', async () => {
    const w = engine('deaf'), pid = join(dir, 'speech.pid')
    await w.prepare()
    w.stop()
    await vi.waitFor(() => expect(existsSync(pid)).toBe(false), 5000)
  }, 20_000)
  it.runIf(process.platform !== 'linux')('ends an engine that a crash left behind, and no other program', async () => {
    const left = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const gone = (child: ReturnType<typeof left>) => child.exitCode !== null || child.signalCode !== null
    const other = left(), same = left()
    try {
      writeFileSync(join(dir, 'speech.pid'), String(other.pid))
      const w = engine('')
      try { await w.prepare() } finally { w.stop() }
      writeFileSync(join(dir, 'speech.pid'), String(same.pid))
      const again = engine('', true, undefined, undefined, process.execPath)
      try { await again.prepare() } finally { again.stop() }
      await vi.waitFor(() => expect(gone(same)).toBe(true), 5000)
      expect(gone(other)).toBe(false)
    } finally { other.kill(); same.kill() }
  }, 30_000)
  it('uses the processor when the graphics card fails', async () => {
    const w = engine('no-gpu')
    try { expect((await w.read(sound([1000, true]), { words: [] })).pieces).toHaveLength(1) } finally { w.stop() }
  }, 20_000)
  it.each(['gpu-crashes', 'gpu-hangs'])('goes on with the processor when the graphics card fails while reading: %s', async (mode) => {
    const w = engine(mode), pcm = sound([1000, true])
    try {
      // the card is to blame, not the stretch
      await expect(w.read(pcm, { words: [] })).rejects.not.toMatchObject({ code: 'speech_refused' })
      expect((await w.read(pcm, { words: [] })).pieces).toHaveLength(1)
    } finally { w.stop() }
  }, 20_000)
  it.each(['first-crashes', 'first-hangs'])('finds out that the graphics card does not work before any words depend on it: %s', async (mode) => {
    const w = engine(mode)
    try { expect((await w.read(sound([1000, true]), { words: [] })).pieces).toHaveLength(1) } finally { w.stop() }
  }, 20_000)
  it('opens a program for the first time without holding the app, and only once', async () => {
    const first = openedOnce(process.execPath)
    expect(openedOnce(process.execPath)).toBe(first)
    await first
    await openedOnce(join(dir, 'not-there.exe'))
  }, 20_000)
  it('takes a stop for a stop, not for a card that does not work', async () => {
    const w = engine('first-hangs'), pid = join(dir, 'speech.pid')
    try {
      const going = w.prepare()
      going.catch(() => undefined)
      await vi.waitFor(() => expect(existsSync(pid)).toBe(true), 5000)
      w.stop()
      await expect(going).rejects.toThrow()
      await vi.waitFor(() => expect(existsSync(pid)).toBe(false), 5000)
      vi.stubEnv('ACAI_TEST_WHISPER', '')
      expect(await w.prepare()).toBe(true)
    } finally { w.stop() }
  }, 20_000)
  it('never divides a word between two lines', async () => {
    const w = engine('long')
    try { expect((await w.read(sound([1000, true]), { words: [] })).pieces.map((p) => p.text)).toEqual(['precisamos da assinatura', 'antes do fim do mês']) } finally { w.stop() }
  }, 20_000)
  it.each(['gpu-hangs', 'first-hangs'])('tries the card again in the next recording when it was only too slow once: %s', async (mode) => {
    const w = engine(mode), pcm = sound([1000, true])
    try {
      w.warm()
      if (mode === 'gpu-hangs') await expect(w.read(pcm, { words: [] })).rejects.toThrow()
      expect((await w.read(pcm, { words: [] })).pieces).toHaveLength(1)
      expect(await w.prepare()).toBe(false)
      w.rest()
      vi.stubEnv('ACAI_TEST_WHISPER', '')
      w.warm()
      expect(await w.prepare()).toBe(true)
    } finally { w.stop() }
  }, 20_000)
  it('takes a crash without the graphics card as a refusal of the stretch', async () => {
    const w = engine('crashes', false)
    try { await expect(w.read(sound([1000, true]), { words: [] })).rejects.toMatchObject({ code: 'speech_refused' }) } finally { w.stop() }
  }, 20_000)
  it('stays with the model a recording began with, also when another one is chosen', async () => {
    let chosen = 'model.bin'
    const w = engine('', true, () => join(dir, chosen)), pid = () => readFileSync(join(dir, 'speech.pid'), 'utf8')
    try {
      const recording = w.frozen(), pcm = sound([1000, true])
      await recording.read(pcm, { words: [] })
      const first = pid()
      chosen = 'not-downloaded.bin'
      expect((await recording.read(pcm, { words: [] })).pieces).toHaveLength(1)
      expect(pid()).toBe(first)
      await expect(w.frozen().read(pcm, { words: [] })).rejects.toMatchObject({ code: 'speech_no_model' })
    } finally { w.stop() }
  }, 20_000)
  it('comes back after the engine ends by itself', async () => {
    const w = engine('dies-once')
    try {
      await w.read(sound([1000, true]), { words: [] })
      await expect(w.read(sound([1000, true]), { words: [] })).rejects.toThrow()
      await vi.waitFor(async () => expect((await w.read(sound([1000, true]), { words: [] })).pieces).toHaveLength(1), 8000)
    } finally { w.stop() }
  }, 20_000)
})

describe('a service with OpenAI requests', () => {
  let server: Server, status = 200, asked: { auth?: string; body: string }[] = []
  const answers: Record<string, unknown> = { verbose_json: { language: 'portuguese', segments: [{ start: 0.5, end: 1, text: 'Olá, Acme' }] }, json: { text: 'Olá' } }
  beforeEach(async () => {
    status = 200; asked = []
    server = createServer((req, res) => {
      const parts: Buffer[] = []
      req.on('data', (d: Buffer) => parts.push(d)).on('end', () => {
        const body = Buffer.concat(parts).toString('latin1')
        asked.push({ ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), body })
        res.statusCode = req.url === '/v1/audio/transcriptions' ? status : 404
        res.end(JSON.stringify(answers[body.includes('verbose_json') ? 'verbose_json' : 'json']))
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  })
  afterEach(() => { server.close() })
  const reader = (model: string, path = '/v1/') => new OpenAiReader(() => ({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, model, key: 'k-1' }))
  it('sends the sound and reads times, language and text', async () => {
    expect(await reader('whisper-1').read(sound([1000, true]), { words: ['Acme'] })).toEqual({ language: 'pt', pieces: [{ startMs: 500, endMs: 1000, text: 'Olá, Acme' }] })
    expect(asked[0]!.auth).toBe('Bearer k-1')
    expect(asked[0]!.body).toContain('RIFF')
    expect((await reader('gpt-4o-transcribe').read(sound([1000, true]), { words: [] })).pieces).toEqual([{ startMs: 0, endMs: 1000, text: 'Olá' }])
  })
  it('tells several languages only to the model that takes them, in its own way', async () => {
    const fields = (i: number) => [...asked[i]!.body.matchAll(/name="(languages?(?:\[\])?|response_format)"\r\n\r\n(\S+)/g)].map((m) => `${m[1]}=${m[2]}`)
    await reader('gpt-transcribe').read(sound([1000, true]), { words: [], expected: ['pt', 'en'], language: 'pt' })
    await reader('gpt-transcribe').read(sound([1000, true]), { words: [], language: 'pt' })
    await reader('whisper-1').read(sound([1000, true]), { words: [], expected: ['pt', 'en'] })
    await reader('gpt-4o-transcribe').read(sound([1000, true]), { words: [], language: 'pt' })
    expect([0, 1, 2, 3].map(fields)).toEqual([['response_format=json', 'languages[]=pt', 'languages[]=en'], ['response_format=json', 'languages[]=pt'], ['response_format=verbose_json'], ['response_format=json', 'language=pt']])
  })
  it('explains refusals', async () => {
    status = 401
    await expect(reader('whisper-1').read(sound([500, true]), { words: [] })).rejects.toMatchObject({ code: 'speech_key' })
    status = 429
    await expect(reader('whisper-1').read(sound([500, true]), { words: [] })).rejects.toMatchObject({ code: 'speech_limit' })
    await expect(reader('whisper-1', '/nope').read(sound([500, true]), { words: [] })).rejects.toMatchObject({ code: 'speech_address' })
  })
  it('never repeats what the service says, which may hold the key', async () => {
    const echo = createServer((req, res) => { res.statusCode = Number(req.url!.slice(1, 4)); res.end(`no: ${req.headers.authorization}`) })
    await new Promise<void>((done) => echo.listen(0, '127.0.0.1', done))
    try {
      for (const code of [200, 400, 401, 404, 500]) {
        const r = new OpenAiReader(() => ({ url: `http://127.0.0.1:${(echo.address() as { port: number }).port}/${code}`, model: 'm', key: 'k-secret' }))
        const e = await r.read(sound([500, true]), { words: [] }).catch((x: unknown) => x)
        expect(e).toMatchObject({ code: expect.stringMatching(/^speech_/) })
        expect(String(e)).not.toContain('k-secret')
      }
    } finally { echo.close() }
  })
  it('sends sound and keys nowhere else when it is redirected', async () => {
    const { port } = server.address() as { port: number }
    const door = createServer((_q, res) => { res.writeHead(307, { location: `http://127.0.0.1:${port}/v1/audio/transcriptions` }).end() })
    await new Promise<void>((done) => door.listen(0, '127.0.0.1', done))
    const url = `http://127.0.0.1:${(door.address() as { port: number }).port}`, pcm = sound([500, true])
    try {
      await expect(new OpenAiReader(() => ({ url, model: 'm', key: 'k' })).read(pcm, { words: [] })).rejects.toMatchObject({ code: 'speech_address' })
      await expect(new DeepgramReader({ url, key: () => 'k', log }).read(pcm, { words: [] })).rejects.toMatchObject({ code: 'speech_address' })
      expect(asked).toEqual([])
    } finally { door.close() }
  })
  it('says that there is no connection', async () => {
    const { port } = server.address() as { port: number }
    await new Promise((done) => server.close(done))
    await expect(new OpenAiReader(() => ({ url: `http://127.0.0.1:${port}/v1`, model: 'm', key: 'k' })).read(sound([500, true]), { words: [] })).rejects.toMatchObject({ code: 'speech_offline' })
  })
  it('checks the address again before each request', async () => {
    const sent = vi.spyOn(globalThis, 'fetch')
    try {
      await expect(new OpenAiReader(() => ({ url: 'http://example.com/v1', model: 'm', key: 'k' })).read(sound([500, true]), { words: [] })).rejects.toMatchObject({ code: 'speech_address' })
      expect(sent).not.toHaveBeenCalled()
    } finally { sent.mockRestore() }
  })
  it('tells a stretch that is not wanted from a service in trouble', async () => {
    const codes: Record<number, string> = {}
    for (status of [400, 413, 422, 408, 429, 500, 503]) await reader('whisper-1').read(sound([500, true]), { words: [] }).catch((e: AppError) => { codes[status] = e.code })
    expect(codes).toEqual({ 400: 'speech_refused', 413: 'speech_refused', 422: 'speech_refused', 408: 'speech_failed', 429: 'speech_limit', 500: 'speech_failed', 503: 'speech_failed' })
  })
  it('sends nothing unencrypted to another computer', () => {
    expect(() => safeUrl('http://example.com/v1')).toThrow()
    expect(() => safeUrl('http://localhost.example.com/v1')).toThrow()
    expect(safeUrl('http://localhost:8080/v1').port).toBe('8080')
  })
})

/** The part of the WebSocket protocol a test needs. */
function socketServer(onText: (say: (o: unknown) => void, text: string) => void, onSound: (say: (o: unknown) => void, bytes: number, end: () => void) => void, onOpen: (end: () => void) => void = () => undefined, onAsk = (_q: IncomingMessage, res: ServerResponse) => { res.end('{}') }) {
  const seen: { url: string; protocol: string }[] = []
  const server = createServer(onAsk)
  server.on('upgrade', (req, socket) => {
    seen.push({ url: req.url!, protocol: req.headers['sec-websocket-protocol'] ?? '' })
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: token\r\n\r\n`)
    const say = (o: unknown) => { const b = Buffer.from(JSON.stringify(o)); socket.write(Buffer.concat([b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]), b])) }
    onOpen(() => socket.destroy())
    let rest = Buffer.alloc(0)
    socket.on('error', () => undefined)
    socket.on('data', (d: Buffer) => {
      rest = Buffer.concat([rest, d])
      for (;;) {
        if (rest.length < 6) return
        let n = rest[1]! & 127, at = 2
        if (n === 126) { n = rest.readUInt16BE(2); at = 4 }
        if (rest.length < at + 4 + n) return
        const mask = rest.subarray(at, at + 4), body = Buffer.from(rest.subarray(at + 4, at + 4 + n)).map((b, i) => b ^ mask[i % 4]!)
        const op = rest[0]! & 15
        rest = rest.subarray(at + 4 + n)
        if (op === 1) onText(say, Buffer.from(body).toString()); else if (op === 2) onSound(say, body.length, () => socket.destroy()); else if (op === 8) socket.end()
      }
    })
  })
  return { server, seen, listen: () => new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}`))) }
}
const result = (text: string, start: number, duration: number, more = {}) => ({ type: 'Results', start, duration, channel: { alternatives: [{ transcript: text, words: text ? [{ start, end: start + duration }] : [] }] }, ...more })

describe('Deepgram', () => {
  it('shows words as they come and finishes the line when the person stops', async () => {
    let bytes = 0
    const s = socketServer((say, text) => { if (text.includes('Finalize')) say(result('', bytes / 32_000, 0, { is_final: true, from_finalize: true })) }, (say, n) => {
      bytes += n
      if (bytes === 32_000) say(result('bom', 0, 1))
      if (bytes === 64_000) say(result('Bom dia', 0, 2, { is_final: true }))
      if (bytes === 96_000) say(result('pessoal.', 2, 1, { is_final: true, speech_final: true }))
    })
    const url = await s.listen(), heard: Heard[] = []
    const ears = await new DeepgramRecogniser({ url, key: () => 'dg-key', language: () => 'pt', words: () => ['Acme'], log }).open({ heard: (h) => heard.push(h), problem: () => undefined })
    feed((p, at) => ears.push('mic', p, at), sound([3000, true]), 10_000)
    await vi.waitFor(() => expect(heard.at(-1)?.final).toBe(true))
    await ears.flush()
    expect(heard.map((h) => h.text)).toEqual(['bom', 'Bom dia', 'Bom dia pessoal.', 'Bom dia pessoal.'])
    expect(heard.at(-1)).toMatchObject({ startMs: 10_000, endMs: 13_000, side: 'mic' })
    expect(s.seen[0]).toMatchObject({ protocol: 'token, dg-key' })
    expect(s.seen[0]!.url).not.toContain('dg-key')
    expect(s.seen[0]!.url).toContain('keyterm=Acme')
    await ears.close()
    s.server.closeAllConnections(); s.server.close()
  })
  it('is told every expected language, or the only one', async () => {
    const asked = async (language: string | undefined, expected: string[]) => {
      const s = socketServer(() => undefined, () => undefined), url = await s.listen()
      const ears = await new DeepgramRecogniser({ url, key: () => 'k', language: () => language, expected: () => expected, words: () => [], log }).open({ heard: () => undefined, problem: () => undefined })
      feed((p, at) => ears.push('mic', p, at), sound([500, true]))
      await vi.waitFor(() => expect(s.seen).toHaveLength(1))
      await ears.close()
      s.server.closeAllConnections(); s.server.close()
      const q = new URL(s.seen[0]!.url, 'http://x').searchParams
      return [q.get('language'), q.getAll('language_hint')]
    }
    expect(await asked(undefined, ['pt', 'en'])).toEqual(['multi', ['pt', 'en']])
    expect(await asked('pt', [])).toEqual(['pt', []])
    expect(await asked(undefined, [])).toEqual(['multi', []])
  })
  it('tells the voices of the other side apart, and starts counting anew after a lost connection', async () => {
    const said = (words: [string, number][], start: number, more = {}) => ({ type: 'Results', start, duration: 1, channel: { alternatives: [{ transcript: words.map((w) => w[0]).join(' '), words: words.map(([word, speaker], i) => ({ word, punctuated_word: word, speaker, start: start + i * 0.2, end: start + i * 0.2 + 0.2 })) }] }, ...more })
    let connection = 0, bytes = 0
    const s = socketServer(() => undefined, (say, n, end) => {
      if (connection !== s.seen.length) { connection = s.seen.length; bytes = 0 }
      bytes += n
      if (connection === 1 && bytes === 32_000) { say(said([['Tudo', 0], ['certo?', 1]], 0)); say(said([['Tudo', 0], ['certo?', 0], ['Tudo.', 1]], 0, { is_final: true, speech_final: true })) }
      if (connection === 1 && bytes === 64_000) end()
      if (connection === 2 && bytes === 32_000) say(said([['Voltei', 0]], 0, { is_final: true, speech_final: true }))
    })
    const url = await s.listen(), heard: Heard[] = []
    const ears = await new DeepgramRecogniser({ url, key: () => 'k', language: () => undefined, words: () => [], log }).open({ heard: (h) => heard.push(h), problem: () => undefined })
    feed((p, at) => ears.push('system', p, at), sound([1000, true]))
    await vi.waitFor(() => expect(heard.filter((h) => h.final)).toHaveLength(2))
    expect(heard.filter((h) => h.final).map((h) => [h.speaker, h.text, h.startMs])).toEqual([['0', 'Tudo certo?', 0], ['1', 'Tudo.', 400]])
    feed((p, at) => ears.push('system', p, at), sound([1000, true]), 1000)
    await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ final: true, text: 'Voltei', speaker: '2' }), 5000)
    expect(s.seen[0]!.url).toContain('diarize=true')
    await ears.close()
    s.server.closeAllConnections(); s.server.close()
  })
  it('tells people at one microphone apart only when asked to, and for the whole recording', async () => {
    const talk = async (room: boolean) => {
      const words = [{ word: 'Vamos?', speaker: 0, start: 0, end: 0.4 }, { word: 'Vamos.', speaker: 1, start: 0.5, end: 1 }]
      let bytes = 0, now = room
      const s = socketServer(() => undefined, (say, n, end) => {
        bytes += n
        // without being asked, the service does not say who spoke
        const apart = s.seen.at(-1)!.url.includes('diarize=true')
        if (bytes === 32_000) say({ type: 'Results', start: 0, duration: 1, is_final: true, speech_final: true, channel: { alternatives: [{ transcript: 'Vamos? Vamos.', words: words.map(({ speaker, ...w }) => ({ ...w, ...(apart ? { speaker } : {}) })) }] } })
        if (bytes === 64_000) end()
      })
      const url = await s.listen(), heard: Heard[] = []
      const ears = await new DeepgramRecogniser({ url, key: () => 'k', language: () => 'pt', words: () => [], log, room: () => now }).open({ heard: (h) => heard.push(h), problem: () => undefined })
      feed((p, at) => ears.push('mic', p, at), sound([1000, true]))
      await vi.waitFor(() => expect(heard.some((h) => h.final)).toBe(true))
      // changed in the middle: the voices of one recording are not told in two ways
      now = !room
      feed((p, at) => ears.push('mic', p, at), sound([1000, true]), 1000)
      await vi.waitFor(() => expect(s.seen).toHaveLength(2), 5000)
      await ears.close()
      s.server.closeAllConnections(); s.server.close()
      return { asked: s.seen.map((x) => x.url.includes('diarize=true')), said: heard.filter((h) => h.final).map((h) => [h.speaker, h.text]) }
    }
    expect(await talk(true)).toEqual({ asked: [true, true], said: [['0', 'Vamos?'], ['1', 'Vamos.']] })
    expect(await talk(false)).toEqual({ asked: [false, false], said: [[undefined, 'Vamos? Vamos.']] })
  })
  it('sends again what was not understood when the connection drops', async () => {
    let connection = 0, bytes = 0
    const s = socketServer(() => undefined, (say, n, end) => {
      if (n && connection !== s.seen.length) { connection = s.seen.length; bytes = 0 }
      bytes += n
      if (connection === 1 && bytes === 32_000) say(result('um', 0, 1, { is_final: true, speech_final: true }))
      if (connection === 1 && bytes === 64_000) end()
      if (connection === 2 && bytes === 64_000) say(result('dois três', 0, 2, { is_final: true, speech_final: true }))
    })
    const url = await s.listen(), heard: Heard[] = []
    const ears = await new DeepgramRecogniser({ url, key: () => 'k', language: () => undefined, words: () => [], log }).open({ heard: (h) => heard.push(h), problem: () => undefined })
    feed((p, at) => ears.push('system', p, at), sound([1000, true]))
    await vi.waitFor(() => expect(heard.some((h) => h.final)).toBe(true))
    feed((p, at) => ears.push('system', p, at), sound([2000, true]), 1000)
    await vi.waitFor(() => expect(heard.filter((h) => h.final)).toHaveLength(2), 5000)
    expect(heard.at(-1)).toMatchObject({ text: 'dois três', startMs: 1000, endMs: 3000 })
    await ears.close()
    s.server.closeAllConnections(); s.server.close()
  })
})

describe('words for the Whisper models', () => {
  it('stop where the model stops reading, keeping the first ones', () => {
    const words = Array.from({ length: 100 }, (_, i) => `Fornecedor Número ${i}`.padEnd(30, 'x'))
    expect(fitWords(words, WORD_TOKENS.openai)).toEqual(words.slice(0, 18))
    expect(fitWords(words.slice(0, 3), WORD_TOKENS.local)).toEqual(words.slice(0, 3))
  })
})

describe('Deepgram keyterms', () => {
  it('stop short of the limit that would have the whole request refused', async () => {
    const s = socketServer(() => undefined, () => undefined)
    const url = await s.listen(), words = Array.from({ length: 300 }, (_, i) => `Fornecedor Número ${i}`.padEnd(30, 'x'))
    const ears = await new DeepgramRecogniser({ url, key: () => 'dg-key', language: () => 'pt', words: () => words, log }).open({ heard: () => undefined, problem: () => undefined })
    feed((p, at) => ears.push('mic', p, at), sound([1000, true]), 0)
    await vi.waitFor(() => expect(s.seen).toHaveLength(1))
    const sent = new URL(s.seen[0]!.url, url).searchParams.getAll('keyterm')
    // the first ones go, and at three characters a token they stay under 450 of Deepgram's 500
    expect(sent).toEqual(words.slice(0, 40))
    await ears.close()
    s.server.closeAllConnections(); s.server.close()
  })
})

describe('Deepgram when things go wrong', () => {
  let s: ReturnType<typeof socketServer>
  afterEach(() => { s.server.closeAllConnections(); s.server.close() })
  const listen = async (o: { key?: () => string | null; forgotten?: () => AbortSignal; url?: string; quietMs?: number } = {}) => {
    const heard: Heard[] = [], problems: (string | null)[] = []
    const url = o.url ?? await s.listen()
    const ears = await new DeepgramRecogniser({ key: () => 'k', language: () => 'pt', words: () => [], log, quietMs: 600, ...o, url }).open({ heard: (h) => heard.push(h), problem: (p) => problems.push(p) })
    return { ears, heard, problems }
  }
  const nothing = () => undefined

  it('does not wait for a last answer that never comes', async () => {
    let bytes = 0
    s = socketServer(nothing, (say, n) => { bytes += n; if (bytes === 32_000) say(result('Bom dia.', 0, 1, { is_final: true })) })
    const t = await listen()
    feed((p, at) => t.ears.push('mic', p, at), sound([1000, true], [1000, false]))
    await vi.waitFor(() => expect(t.heard).toHaveLength(1))
    const at = performance.now()
    await t.ears.flush()
    expect(performance.now() - at).toBeLessThan(1500)
    expect(t.heard.at(-1)).toMatchObject({ text: 'Bom dia.', final: true })
    await t.ears.close()
  })
  it('waits while the last answers are still coming', async () => {
    s = socketServer((say, text) => { if (text.includes('Finalize')) for (const i of [1, 2, 3]) setTimeout(() => say(result(`${i}`, i - 1, 1, { is_final: true })), i * 250) }, nothing)
    const t = await listen()
    feed((p, at) => t.ears.push('mic', p, at), sound([3000, true], [1000, false]))
    await t.ears.flush()
    expect(t.heard.at(-1)).toMatchObject({ text: '1 2 3', final: true })
    await t.ears.close()
  })
  it('waits for a slow first answer with a minute of sound in line', async () => {
    let bytes = 0
    s = socketServer(nothing, (say, n) => { if (!bytes) setTimeout(() => say(result('Tudo o que foi dito.', 0, 60, { is_final: true })), 4500); bytes += n })
    const t = await listen({ quietMs: 3000 })
    feed((p, at) => t.ears.push('mic', p, at), sound([60_000, true]))
    await t.ears.flush()
    expect(bytes).toBe(60 * 32_000)
    expect(t.heard.at(-1)).toMatchObject({ text: 'Tudo o que foi dito.', final: true })
    await t.ears.close()
  }, 15_000)
  it('says that words are gone when sound never gets an answer', async () => {
    s = socketServer(nothing, nothing)
    const much = await listen({ quietMs: 50 })
    feed((p, at) => much.ears.push('mic', p, at), sound([60_000, true]))
    const flushed = much.ears.flush().then(() => 'done', (e: AppError) => e.code)
    await new Promise((done) => setTimeout(done, 700))
    expect(await Promise.race([flushed, 'waiting'])).toBe('waiting')
    await much.ears.close()
    expect(await flushed).toBe('speech_skipped')

    const little = await listen({ quietMs: 50, url: `http://127.0.0.1:${(s.server.address() as { port: number }).port}` })
    feed((p, at) => little.ears.push('mic', p, at), sound([1000, true]))
    await expect(little.ears.flush()).rejects.toMatchObject({ code: 'speech_skipped' })
    await little.ears.close()
  })
  it('ends a line where the sound before a gap ends', async () => {
    let bytes = 0
    s = socketServer(nothing, (say, n) => { bytes += n; if (bytes === 64_000) say(result('Antes da pausa.', 0, 1, { is_final: true, speech_final: true })) })
    const t = await listen()
    feed((p, at) => t.ears.push('mic', p, at), sound([1000, true]), 0)
    feed((p, at) => t.ears.push('mic', p, at), sound([1000, true]), 60_000)
    await vi.waitFor(() => expect(t.heard.at(-1)).toMatchObject({ final: true, startMs: 0, endMs: 1000 }))
    await t.ears.close()
  })
  it('hands over little at once, so that a forgotten key takes the rest back', async () => {
    let bytes = 0, key: string | null = 'k'
    const gone = new AbortController(), sockets: Duplex[] = []
    s = socketServer(nothing, (_say, n) => { bytes += n })
    // a connection too slow for what is waiting
    s.server.on('upgrade', (_q, socket) => { sockets.push(socket); socket.pause() })
    const t = await listen({ key: () => key, forgotten: () => gone.signal }), second = new Int16Array(16_000)
    for (let i = 0; i < 590; i++) t.ears.push('mic', second, i * 1000)
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    await new Promise((done) => setTimeout(done, 500))
    key = null
    gone.abort()
    sockets[0]!.resume()
    await new Promise((done) => setTimeout(done, 1500))
    expect(bytes).toBeLessThan(590 * second.byteLength / 2)
    await t.ears.close()
  }, 15_000)
  it('slows down and says so when the service lets it in only to close', async () => {
    s = socketServer(nothing, nothing, (end) => setTimeout(end, 20))
    const t = await listen()
    feed((p, at) => t.ears.push('mic', p, at), sound([500, true]))
    await new Promise((done) => setTimeout(done, 3000))
    expect(s.seen.length).toBeLessThanOrEqual(3)
    expect(t.problems).toEqual(['speech_failed'])
    await t.ears.close()
  }, 10_000)
  it('stops sending at once when the key is forgotten, and goes on with a new one', async () => {
    let bytes = 0, key: string | null = 'first', gone = new AbortController()
    const asked: string[] = []
    s = socketServer(nothing, (say, n) => { bytes += n; say(result('', 0, 0)) }, undefined, (q, res) => { asked.push(q.url!); res.end('{}') })
    const t = await listen({ key: () => key, forgotten: () => gone.signal })
    const talk = (from: number) => feed((p, at) => t.ears.push('mic', p, at), sound([500, true]), from)
    talk(0)
    await vi.waitFor(() => expect(bytes).toBe(16_000))
    key = null
    gone.abort()
    gone = new AbortController()
    expect(t.problems).toEqual(['speech_key'])
    talk(500)
    await new Promise((done) => setTimeout(done, 2500))
    expect(bytes).toBe(16_000)
    expect(s.seen).toHaveLength(1)
    expect(asked).toEqual([])
    key = 'second'
    await vi.waitFor(() => expect(bytes).toBe(16_000 + 32_000), 5000)
    expect(s.seen[1]!.protocol).toBe('token, second')
    await vi.waitFor(() => expect(t.problems.at(-1)).toBeNull())
    await t.ears.close()
  }, 15_000)
  it('takes a key that cannot be sent as a wrong one', async () => {
    s = socketServer(nothing, nothing)
    const t = await listen({ key: () => 'two words' })
    t.ears.push('mic', sound([100, true]), 0)
    expect(t.problems).toEqual(['speech_key'])
    await t.ears.close()
  })
  it('keeps the last ten minutes without a connection, and says that the rest is gone', async () => {
    let bytes = 0
    s = socketServer(nothing, (_say, n) => { bytes += n })
    const url = await s.listen(), { port } = new URL(url)
    await new Promise((done) => s.server.close(done))
    const t = await listen({ url }), second = new Int16Array(16_000)
    for (let i = 0; i < 600; i++) t.ears.push('mic', second, i * 1000)
    expect(t.problems).not.toContain('speech_full')
    for (let i = 600; i < 660; i++) t.ears.push('mic', second, i * 1000)
    expect(t.problems.at(-1)).toBe('speech_full')
    await new Promise<void>((done) => s.server.listen(Number(port), '127.0.0.1', done))
    // 19 MB go out in small parts, each after a short wait, so a busy computer needs a while
    await vi.waitFor(() => expect(bytes).toBe(600 * second.byteLength), 45_000)
    await t.ears.close()
  }, 60_000)
  it('sends the key nowhere else when asking why it was refused', async () => {
    const asked: unknown[] = []
    const other = createServer((q, res) => { asked.push(q.headers); res.end('{}') })
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
    s = socketServer(nothing, nothing, (end) => end(), (_q, res) => { res.writeHead(307, { location: `http://127.0.0.1:${(other.address() as { port: number }).port}/` }).end() })
    const t = await listen()
    t.ears.push('mic', sound([100, true]), 0)
    try { await vi.waitFor(() => expect(t.problems).toEqual(['speech_offline']), 5000); expect(asked).toEqual([]) } finally { await t.ears.close(); other.close() }
  }, 10_000)
})

describe('a Deepgram connection that stays open and answers nothing', () => {
  /** a service on a clock that a test moves; `answer` gets the sound a connection was sent so far, in ms */
  class Socket extends EventTarget {
    static OPEN = 1
    static all: Socket[] = []
    static answer: (s: Socket, n: number, ms: number) => void = () => undefined
    readyState = 0; bufferedAmount = 0; ms = 0; at = Date.now(); n = Socket.all.push(this)
    constructor() { super(); setTimeout(() => { if (this.readyState) return; this.readyState = 1; this.dispatchEvent(new Event('open')) }, 50) }
    send(d: string | Int16Array): void { if (typeof d !== 'string') { this.ms += d.length / 16; Socket.answer(this, this.n, this.ms) } }
    say(o: unknown): void { setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(o) })), 10) }
    close(): void { this.readyState = 3 }
  }
  let clock = 0
  const listen = async () => {
    const heard: Heard[] = [], told: [number, string | null][] = [], began = Date.now()
    clock = 0
    const ears = await new DeepgramRecogniser({ key: () => 'k', language: () => 'pt', words: () => [], log }).open({ heard: (h) => heard.push(h), problem: (p) => told.push([Date.now() - began, p]) })
    const push = async (seconds: number, make: () => Int16Array) => { for (let i = 0; i < seconds * 10; i++) { ears.push('mic', make(), clock); clock += 100; await vi.advanceTimersByTimeAsync(100) } }
    return { ears, heard, told, talk: (s: number) => push(s, () => sound([100, true])), rest: (s: number) => push(s, () => sound([100, false])), push }
  }
  beforeEach(() => { vi.useFakeTimers(); Socket.all = []; Socket.answer = () => undefined; vi.stubGlobal('WebSocket', Socket) })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('is told within a minute, and stays told until an answer comes', async () => {
    const t = await listen()
    await t.talk(58)
    expect(t.told).toEqual([[expect.any(Number), 'speech_failed']])
    await t.talk(60)
    expect(t.told).toHaveLength(1)
    await t.ears.close()
  })
  it('is given up for another one, which gets everything that was said, once', async () => {
    Socket.answer = (s, n, ms) => { if (n === 1 && ms === 2000) s.say(result('um', 0, 2, { is_final: true, speech_final: true })); if (n === 2 && ms === 20_000) s.say(result('dois', 0, 20, { is_final: true, speech_final: true })) }
    const t = await listen()
    await t.talk(40)
    expect(Socket.all).toHaveLength(2)
    expect(t.told.map(([, p]) => p)).toEqual(['speech_failed', null])
    expect(t.heard.filter((h) => h.final).map((h) => [h.text, h.startMs, h.endMs])).toEqual([['um', 0, 2000], ['dois', 2000, 22_000]])
    // nothing the first one still says counts
    Socket.all[0]!.say(result('dois', 2, 20, { is_final: true, speech_final: true }))
    await vi.advanceTimersByTimeAsync(20)
    expect(t.heard.filter((h) => h.final)).toHaveLength(2)
    await t.ears.close()
  })
  it('counts short answers together', async () => {
    const t = await listen()
    for (let i = 0; i < 12; i++) { await t.talk(0.4); await t.rest(4) }
    expect(t.told.map(([, p]) => p)).toEqual(['speech_failed'])
    await t.ears.close()
  })
  it('says nothing in silence, for a click, or while old sound is still being answered', async () => {
    const t = await listen()
    await t.rest(200)
    await t.talk(0.1)
    await t.rest(60)
    expect(t.told).toEqual([])
    expect(Socket.all).toHaveLength(1)
    await t.ears.close()
    // two minutes behind for all the time, but it goes on
    let done = 0
    Socket.answer = (s, _n, ms) => { if (ms >= done + 120_000 && ms % 10_000 === 0) { s.say(result(`${done}`, done / 1000, 10, { is_final: true })); done += 10_000 } }
    Socket.all = []
    const slow = await listen()
    for (let i = 0; i < 1200; i++) { slow.ears.push('mic', sound([100, true]), clock); clock += 100 }
    await slow.talk(120)
    expect(slow.told).toEqual([])
    expect(Socket.all).toHaveLength(1)
    await slow.ears.close()
  })
  it('keeps no more sound than what is to be sent again, however long the answer takes', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void, held = () => { gc(); gc(); return process.memoryUsage().arrayBuffers / 1e6 }
    const t = await listen(), said = sound([800, true], [200, false]), before = held()
    // people take turns for forty minutes, and the last ten are kept: 19.2 MB
    for (let i = 0; i < 2400; i++) { t.ears.push('mic', said.slice(), i * 1000); await vi.advanceTimersByTimeAsync(1000) }
    const kept = held() - before
    expect(kept).toBeGreaterThan(19)
    expect(kept).toBeLessThan(23)
    expect(t.told.map(([, p]) => p)).toContain('speech_full')
    await t.ears.close()
  })
  it('never hides that there is no key', async () => {
    let key: string | null = 'k'
    const gone = new AbortController(), told: (string | null)[] = []
    const ears = await new DeepgramRecogniser({ key: () => key, forgotten: () => gone.signal, language: () => 'pt', words: () => [], log }).open({ heard: () => undefined, problem: (p) => told.push(p) })
    for (let i = 0; i < 600; i++) { if (i === 30) { key = null; gone.abort() } ears.push('mic', sound([100, true]), i * 100); await vi.advanceTimersByTimeAsync(100) }
    expect(told).toEqual(['speech_key'])
    await ears.close()
  })
})

describe('the last guess of Deepgram', () => {
  type Say = (o: unknown) => void
  let s: ReturnType<typeof socketServer>, t: ReturnType<typeof testHost>
  beforeEach(() => { t = testHost([notes]); t.host.db.migrate(RECORDING_MIGRATIONS) })
  afterEach(() => { t.dispose(); s.server.closeAllConnections(); s.server.close() })
  /** words one after the other, each as long as the next */
  const said = (text: string, from: number, ms: number, more = {}) => {
    const words = text.split(' ').filter(Boolean), one = ms / Math.max(1, words.length)
    return { type: 'Results', start: from / 1000, duration: ms / 1000, channel: { alternatives: [{ transcript: text, words: words.map((word, i) => ({ word, punctuated_word: word, start: (from + i * one) / 1000, end: (from + (i + 1) * one) / 1000 })) }] }, ...more }
  }
  const sure = { is_final: true }, last = { is_final: true, from_finalize: true }
  /** `at` has what the service says once it has so many ms of sound, for each connection; `asked` what it says to a request for the last words */
  const meeting = async (at: Record<number, ((say: Say, end: () => void) => void) | undefined>[], o: { asked?: (say: Say, time: number) => void; limits?: RecorderDeps['limits'] } = {}) => {
    let bytes = 0, connection = 0, times = 0, say: Say = () => undefined
    s = socketServer((answer, text) => { if (text.includes('Finalize')) o.asked?.(answer, ++times) }, (answer, n, end) => {
      if (connection !== s.seen.length) { connection = s.seen.length; bytes = 0 }
      say = answer
      bytes += n
      at[connection - 1]?.[bytes / 32]?.(answer, end)
    })
    const url = await s.listen(), id = t.host.ctx('test').use('notes').create().id, lost = vi.fn()
    let hearing!: Hearing
    const tell = { changed: vi.fn(), levels: vi.fn(), line: vi.fn(), removed: vi.fn(), droppedOn: vi.fn(), amended: vi.fn(() => () => undefined), restored: vi.fn(), lost, ended: vi.fn() }
    const r = new Recorder({
      store: new RecordingStore(t.host.db), bus: t.host.bus, log, notes: () => t.host.ctx('test').use('notes'), tell, person: (n) => `Pessoa ${n}`, ...(o.limits ? { limits: o.limits } : {}),
      source: () => ({ open: async (on) => { hearing = on; return { close: async () => undefined } } }),
      recogniser: () => new EchoGuard(new DeepgramRecogniser({ url, key: () => 'k', language: () => 'pt', words: () => [], log, quietMs: 300 })),
    })
    await r.start(id)
    const lines = () => r.segments(id).map((l) => l.text)
    return {
      r, id, lost, lines, hear: (from: number, pcm: Int16Array) => feed((p, atMs) => hearing.frame({ side: 'mic', pcm: p, atMs }), pcm, from), open: () => r.segments(id).filter((l) => !l.final).length, say: (x: unknown) => say(x), connections: () => s.seen.length,
      talk: (from: number, ...parts: [number, boolean][]) => feed((pcm, atMs) => hearing.frame({ side: 'mic', pcm, atMs }), sound(...parts), from),
      shows: (...all: string[]) => vi.waitFor(() => expect(lines()).toEqual(all), 5000),
    }
  }
  /** one second that is sure, and one that is a guess */
  const greeting = { 1000: (say: Say) => say(said('Bom dia', 0, 1000, sure)), 2000: (say: Say) => say(said('a todos', 1000, 1000)) }

  it('is kept at a stop when the service gives no answer', async () => {
    const m = await meeting([greeting])
    m.talk(0, [2000, true], [500, false])
    await m.shows('Bom dia a todos')
    const changed = vi.fn()
    t.host.bus.on('note.updated', ({ fields }) => { if (fields.includes('transcript')) changed() })
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todos'], 0, 0])
    // the line is finished once, not written again when the engine closes
    expect(changed).not.toHaveBeenCalled()
  })
  it('is kept, and the person told, when more was said that nobody guessed', async () => {
    const m = await meeting([greeting])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    m.talk(2000, [800, true])
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todos'], 0, 1])
  })
  it.each([['a todas', 'Bom dia a todas'], ['', 'Bom dia']])('gives way to an answer in time: "%s"', async (answer, line) => {
    const m = await meeting([greeting], { asked: (say) => setTimeout(() => say(said(answer, 1000, 1000, last)), 100) })
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([[line], 0, 0])
  })
  it('goes when the service hears no words there after all', async () => {
    const m = await meeting([{ 1000: (say) => say(said('Oi', 0, 1000)), 2000: (say) => say(said('', 0, 2000, sure)) }])
    m.talk(0, [1000, true])
    await m.shows('Oi')
    m.talk(1000, [1000, false])
    await m.shows()
    await m.r.stop('user')
    expect(m.lines()).toEqual([])
  })
  it('is put right by an answer after the stop, in the same line', async () => {
    const m = await meeting([greeting], { limits: { flushMs: 400 } })
    m.talk(0, [2000, true], [4000, false])
    await m.shows('Bom dia a todos')
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.r.state().state]).toEqual([['Bom dia a todos'], 0, 'idle'])
    m.say(said('a todas', 1000, 5000, last))
    await m.shows('Bom dia a todas')
    await vi.waitFor(() => expect(m.r.busy()).toBe(false))
    expect([m.lines(), m.lost.mock.calls.length]).toEqual([['Bom dia a todas'], 0])
  })
  it('is kept when the answer after the stop never comes, and the person is told', async () => {
    const m = await meeting([greeting], { limits: { flushMs: 200, lateMs: 400 } })
    m.talk(0, [2000, true], [4000, false])
    await m.shows('Bom dia a todos')
    await m.r.stop('user')
    await vi.waitFor(() => expect(m.r.busy()).toBe(false), 5000)
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todos'], 0, 1])
  })
  it('is saved as it was last guessed when more of it is guessed after the stop', async () => {
    const m = await meeting([greeting], { limits: { flushMs: 200, lateMs: 500 } })
    m.talk(0, [2000, true], [4000, false])
    await m.shows('Bom dia a todos')
    await m.r.stop('user')
    m.say(said('a todos vocês', 1000, 2000))
    await vi.waitFor(() => expect(m.r.busy()).toBe(false), 5000)
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos vocês'], 0])
  })
  it('is kept in a pause, and put right by an answer that comes during it', async () => {
    const m = await meeting([greeting])
    m.talk(0, [2000, true], [500, false])
    await m.shows('Bom dia a todos')
    await m.r.pause()
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos'], 0])
    m.say({ type: 'UtteranceEnd' })
    await new Promise((done) => setTimeout(done, 100))
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos'], 0])
    m.say(said('a todas', 1000, 1500, sure))
    await m.shows('Bom dia a todas')
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todas'], 0, 0])
  })
  it('is not written twice when people go on after a pause', async () => {
    // the service still has the second before the pause to answer for, and takes it together with what follows
    const m = await meeting([{ ...greeting, 3500: (say) => say(said('a todos Voltei agora', 1000, 2000)) }])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [1000, true], [500, false])
    await m.shows('Bom dia a todos', 'Voltei agora')
    expect(m.open()).toBe(1)
    m.say(said('a todos Voltei já', 1000, 2000, sure))
    await m.shows('Bom dia a todos', 'Voltei já')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos', 'Voltei já'], 0])
  })
  it('stays when the service goes on behind it', async () => {
    const m = await meeting([{ ...greeting, 3000: (say) => say(said('Voltei', 2000, 1000, { ...sure, speech_final: true })) }])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [1000, true])
    await m.shows('Bom dia a todos', 'Voltei')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos', 'Voltei'], 0])
  })
  it('shows what is said after a pause that the service did not answer in time', async () => {
    const before = said('a todos', 1000, 1000), after = said('Voltei', 6000, 1000), [x, y] = [before, after].map((r) => r.channel.alternatives[0]!)
    const later = { ...before, duration: 6, channel: { alternatives: [{ transcript: 'a todos Voltei', words: [...x!.words, ...y!.words] }] } }
    const m = await meeting([{ ...greeting, 7000: (say) => say(later) }], { limits: { flushMs: 200 } })
    m.talk(0, [2000, true], [4000, false])
    await m.shows('Bom dia a todos')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [1000, true])
    await m.shows('Bom dia a todos', 'Voltei')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos', 'Voltei'], 0])
  })
  it('ends at its last word, not where the service had listened to', async () => {
    const bom = { ...said('Bom', 0, 600), duration: 1 }
    const m = await meeting([{ 1000: (say) => say(bom), 2000: (say) => say({ ...bom, duration: 2, ...sure, speech_final: true, channel: { alternatives: [{ transcript: 'Bom dia gente', words: [[0, 0.6], [0.95, 1.3], [1.4, 1.9]].map(([start, end], i) => ({ word: ['Bom', 'dia', 'gente'][i]!, start, end })) }] } }) }])
    m.talk(0, [1000, true])
    await m.shows('Bom')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [1000, true])
    await m.shows('Bom', 'dia gente')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom', 'dia gente'], 0])
  })
  it.each([[950, 1000], [580, 1100]])('leaves a word that begins at %i ms to the line after it, also without an answer', async (start, end) => {
    const guess = (words: [string, number, number][], ms: number) => ({ type: 'Results', start: 0, duration: ms / 1000, channel: { alternatives: [{ transcript: words.map((w) => w[0]).join(' '), words: words.map(([word, a, b]) => ({ word, start: a / 1000, end: b / 1000 })) }] } })
    const m = await meeting([{ 1000: (say) => say(guess([['Bom', 0, 600]], 1000)), 1500: (say) => say(guess([['Bom', 0, 600], ['dia', start, end]], 1500)) }])
    m.talk(0, [1000, true])
    await m.shows('Bom')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [500, true])
    await m.shows('Bom', 'dia')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom', 'dia'], 0])
  })
  it('does not begin a line when the service falls silent while people go on', async () => {
    const m = await meeting([greeting], { limits: { flushMs: 200 } })
    m.talk(0, [2000, true], [4000, false])
    await m.shows('Bom dia a todos')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [500, true])
    m.say(said('a todos', 1000, 5000, sure))
    m.say(said('Volto', 6000, 500))
    await m.shows('Bom dia a todos', 'Volto')
    await new Promise((done) => setTimeout(done, 600))
    m.talk(500, [500, true])
    m.say(said('Volto logo', 6000, 1000))
    await m.shows('Bom dia a todos', 'Volto logo')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos', 'Volto logo'], 0])
  })
  it('does not begin a line with every guess after a pause without an answer', async () => {
    const m = await meeting([{ ...greeting, ...Object.fromEntries([1, 2, 3].map((n) => [6000 + n * 500, (say: Say) => say({ ...said('Volto logo mais'.split(' ').slice(0, n).join(' '), 6000, n * 500), start: 1, duration: 5 + n / 2 })])) }], { limits: { flushMs: 200 } })
    m.talk(0, [2000, true], [4000, false])
    await m.shows('Bom dia a todos')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [500, true])
    await m.shows('Bom dia a todos', 'Volto')
    m.talk(500, [500, true])
    await m.shows('Bom dia a todos', 'Volto logo')
    m.talk(1000, [500, true])
    await m.shows('Bom dia a todos', 'Volto logo mais')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todos', 'Volto logo mais'], 0])
  })
  it.each([{ speech_final: true }, { from_finalize: true }])('is not cut from its line by an answer to a part of it after the stop: %o', async (more) => {
    const m = await meeting([{ 3000: (say) => say(said('Bom dia gente', 0, 3000)) }], { limits: { flushMs: 200, lateMs: 500 } })
    m.talk(0, [3000, true], [3500, false])
    await m.shows('Bom dia gente')
    await m.r.stop('user')
    m.say(said('Boa dia', 0, 2000, { ...sure, ...more }))
    m.say({ type: 'UtteranceEnd' })
    await vi.waitFor(() => expect(m.r.busy()).toBe(false), 5000)
    expect([m.lines(), m.open()]).toEqual([['Boa dia gente'], 0])
  })
  /** words with their own times, each of one voice */
  const voices = (ms: number, words: [string, number, number, number][], more = {}) => ({ type: 'Results', start: 0, duration: ms / 1000, channel: { alternatives: [{ transcript: words.map((w) => w[0]).join(' '), words: words.map(([word, a, b, speaker]) => ({ word, punctuated_word: word, start: a / 1000, end: b / 1000, speaker })) }] }, ...more })
  it('of several voices gives way as a whole to a late answer that hears only one', async () => {
    const m = await meeting([{ 3000: (say) => say(voices(3000, [['pode', 0, 900, 0], ['ser', 1000, 1900, 1], ['sexta', 2000, 2900, 0]])) }], { limits: { flushMs: 200, lateMs: 500 } })
    m.talk(0, [3000, true])
    await m.shows('pode', 'ser', 'sexta')
    await m.r.stop('user')
    m.say(voices(3000, [['pode', 0, 900, 0], ['ser', 1000, 1900, 0], ['sexta', 2000, 2900, 0]], last))
    await vi.waitFor(() => expect(m.r.busy()).toBe(false), 5000)
    expect([m.lines(), m.open()]).toEqual([['pode ser sexta'], 0])
  })
  it('does not write a long word again after a pause when another voice spoke inside it', async () => {
    const both: [string, number, number, number][] = [['oi', 100, 1900, 0], ['sim', 600, 900, 1]]
    const m = await meeting([{ 2000: (say) => say(voices(2000, both)), 3000: (say) => say(voices(3000, [...both, ['novo', 2200, 2700, 1]])) }], { limits: { flushMs: 200 } })
    m.talk(0, [2000, true])
    await m.shows('oi', 'sim')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [1000, true])
    await m.shows('oi', 'sim', 'novo')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['oi', 'sim', 'novo'], 0])
  })
  it('does not come back in a pause when the person deleted it', async () => {
    const m = await meeting([{ 3000: (say) => say(said('Bom dia gente', 0, 3000)) }])
    m.talk(0, [3000, true])
    await m.shows('Bom dia gente')
    await m.r.pause()
    const [line] = m.r.segments(m.id)
    m.r.remove(m.id, [line!.id])
    m.say(said('Bom dia', 0, 2000, { ...sure, speech_final: true }))
    m.say({ type: 'UtteranceEnd' })
    await new Promise((done) => setTimeout(done, 100))
    expect(m.lines()).toEqual([])
    await m.r.stop('user')
    expect(m.lines()).toEqual([])
  })
  it.each([false, true])('is put right in its own line when the answer comes after people went on, new words guessed before: %s', async (guessed) => {
    const m = await meeting([{ 1000: (say) => say(said('quinze', 0, 1000)), ...(guessed ? { 1500: (say: Say) => say(said('quinze reais', 0, 1500)) } : {}), 2000: (say) => say(said('cinquenta reais', 0, 2000, { ...sure, speech_final: true })) }])
    m.talk(0, [1000, true])
    await m.shows('quinze')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [1000, true])
    await m.shows('cinquenta', 'reais')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['cinquenta', 'reais'], 0])
  })
  it('is put right in part when only a part of it got an answer', async () => {
    const m = await meeting([{ 1000: (say) => say(said('quinze reais', 0, 1000)), 1500: (say) => say(said('quinze reais hoje', 0, 1500)) }])
    m.talk(0, [1000, true])
    await m.shows('quinze reais')
    await m.r.pause()
    await m.r.resume()
    m.talk(0, [500, true])
    await m.shows('quinze reais', 'hoje')
    m.say(said('cinquenta', 0, 500, sure))
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['cinquenta reais', 'hoje'], 0])
  })
  /** a hum as loud as this, in decibels */
  const hum = (db: number, ms: number) => Int16Array.from({ length: ms * 16 }, (_, i) => Math.round(32768 * Math.SQRT2 * 10 ** (db / 20) * Math.sin(i / 9)))
  it.each([['room noise', -48, false, 0], ['quiet speech', -37, false, 1], ['quiet speech in which the service hears no words', -37, true, 0]] as const)('tells of lost words after it: %s', async (_what, db, answered, times) => {
    const m = await meeting([{ ...greeting, ...(answered ? { 3000: (say: Say) => say(said('', 2000, 1000)) } : {}) }])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    m.hear(2000, hum(db, 1000))
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todos'], 0, times])
  })
  it('is kept when the connection is cut, also while the sound sent again is guessed anew', async () => {
    const m = await meeting([{ ...greeting, 2100: (_say, end) => end() }, { 500: (say) => say(said('a', 0, 500)) }])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    m.talk(2000, [500, false])
    await vi.waitFor(() => expect(m.connections()).toBe(2), 5000)
    await new Promise((done) => setTimeout(done, 200))
    expect(m.lines()).toEqual(['Bom dia a todos'])
    await m.r.stop('user')
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todos'], 0, 0])
  })
  it('gives way to the answer of the next connection', async () => {
    const m = await meeting([{ ...greeting, 2100: (_say, end) => end() }, { 1500: (say) => say(said('a todas', 0, 1500, sure)) }])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    m.talk(2000, [500, false])
    await m.shows('Bom dia a todas')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Bom dia a todas'], 0])
  })
  it('is kept when the connection is cut and never comes back', async () => {
    const m = await meeting([{ ...greeting, 2100: (_say, end) => { s.server.close(); end() } }], { limits: { flushMs: 200, lateMs: 400 } })
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    m.talk(2000, [500, false])
    await m.r.stop('user')
    await vi.waitFor(() => expect(m.r.busy()).toBe(false), 5000)
    expect([m.lines(), m.open(), m.lost.mock.calls.length]).toEqual([['Bom dia a todos'], 0, 1])
  })
  it('keeps the words behind an answer that covers only a part, and those behind the end of a line', async () => {
    const m = await meeting([{ 2000: (say) => say(said('Bom dia a todos', 0, 2000)) }])
    m.talk(0, [2000, true])
    await m.shows('Bom dia a todos')
    m.say(said('Boa dia', 0, 1000, sure))
    await m.shows('Boa dia a todos')
    m.say({ type: 'UtteranceEnd' })
    await m.shows('Boa dia', 'a todos')
    await m.r.stop('user')
    expect([m.lines(), m.open()]).toEqual([['Boa dia', 'a todos'], 0])
  })
})

describe('meetings with a service that answers as it likes', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  /** A service in this process. It hears numbers, sometimes a wrong word first; `right` are those it was sure of. */
  const world = (seed: number) => {
    const random = (): number => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32 }
    const chance = (p: number): boolean => random() < p, sure = new Set<number>(), spoken: { from: number; to: number }[] = []
    let current: Service | null = null
    class Service extends EventTarget {
      static OPEN = 1
      readyState = 0
      bufferedAmount = 0
      /** in ms of the recording: where its sound begins, how much it has, and up to where it is sure */
      first = -1; heard = 0; done = 0
      constructor() { super(); current = this; setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.dispatchEvent(new Event('open')) } }, 20) }
      send(x: string | Int16Array): void {
        if (typeof x === 'string') {
          if (!x.includes('Finalize') || chance(0.5)) return
          const wait = chance(0.5) ? 50 : random() * 3000
          setTimeout(() => this.answer(true, { from_finalize: true }), wait)
          return
        }
        const at = x[0]! * 100
        if (this.first < 0) this.first = this.done = at
        this.heard = at + 100
        const p = random()
        if (p < 0.25) this.answer(false); else if (p < 0.31) this.answer(true, chance(0.5) ? { speech_final: true } : {}); else if (p < 0.33) this.say({ type: 'UtteranceEnd' })
      }
      close(): void { this.readyState = 3 }
      cut(): void { if (this.readyState === 1) { this.readyState = 3; this.dispatchEvent(new Event('close')) } }
      say(o: unknown, arrived = () => undefined as void): void { setTimeout(() => { if (this.readyState === 1) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(o) })); arrived() } }, 5) }
      answer(final: boolean, more = {}): void {
        if (this.first < 0 || this.readyState !== 1) return
        // it is only sure of whole words, and not always of all of them
        const there = spoken.map((w, n) => ({ ...w, n })).filter((w) => w.from >= this.done && w.to <= this.heard)
        const some = final && there.length > 1 && chance(0.4) ? there.slice(0, 1 + Math.floor(random() * (there.length - 1))) : there
        const cut = spoken.find((w) => w.from < this.heard && w.to > this.heard)
        const until = some.length < there.length ? some.at(-1)!.to : final && cut ? cut.from : this.heard, off = (): number => random() * 60 - 30
        const words = some.map((w) => ({ word: `${final || chance(0.8) ? 'n' : 'x'}${w.n}`, start: Math.max(0, w.from + off() - this.first) / 1000, end: (w.to + off() - this.first) / 1000 }))
        if (final && until <= this.done) return
        this.say({ type: 'Results', is_final: final, start: (this.done - this.first) / 1000, duration: (until - this.done) / 1000, channel: { alternatives: [{ transcript: words.map((w) => w.word).join(' '), words }] }, ...more }, () => { if (final) for (const w of some) sure.add(w.n) })
        if (final) this.done = until
      }
    }
    return { random, chance, sure, spoken, Service, cut: () => current?.cut() }
  }
  const meet = async (seed: number) => {
    const w = world(seed), t = testHost([notes])
    vi.stubGlobal('WebSocket', w.Service)
    vi.stubGlobal('fetch', async () => new Response('{}'))
    try {
      t.host.db.migrate(RECORDING_MIGRATIONS)
      const id = t.host.ctx('test').use('notes').create().id, seen = new Set<number>()
      const numbers = (): number[] => r.segments(id).flatMap((l) => l.text.split(' ')).map((x) => Number(x.slice(1)))
      let hearing!: Hearing, at = 0, frames = 0
      const tell = { changed: vi.fn(), levels: vi.fn(), line: vi.fn(), removed: vi.fn(), droppedOn: vi.fn(), amended: vi.fn(() => () => undefined), restored: vi.fn(), lost: vi.fn(), ended: vi.fn() }
      const r: Recorder = new Recorder({
        store: new RecordingStore(t.host.db), bus: t.host.bus, log, notes: () => t.host.ctx('test').use('notes'), tell, person: (n) => `Pessoa ${n}`, limits: { flushMs: w.chance(0.5) ? 20_000 : 1000, lateMs: 5000 },
        source: () => ({ open: async (on) => { hearing = on; at = 0; return { close: async () => undefined } } }),
        recogniser: () => new EchoGuard(new DeepgramRecogniser({ url: 'http://127.0.0.1:1', key: () => 'k', language: () => 'pt', words: () => [], log })),
      })
      const wait = async (work: Promise<unknown>): Promise<void> => { let over = false; void work.finally(() => { over = true }); while (!over) { await vi.advanceTimersByTimeAsync(100); for (const n of numbers()) seen.add(n) } }
      await wait(r.start(id))
      for (let part = 0; part < 3; part++) {
        for (let i = 0; i < 40; i++) {
          const now = frames * 100, last = w.spoken.at(-1)
          if (i < 37 && now >= (last?.to ?? 0) && w.chance(0.6)) w.spoken.push({ from: now, to: now + 100 + Math.floor(w.random() * 3) * 100 })
          // the first sample says which piece of the recording this is
          const pcm = new Int16Array(1600).fill(9000); pcm[0] = frames++
          hearing.frame({ side: 'mic', pcm, atMs: at }); at += 100
          if (w.chance(0.01)) w.cut()
          await vi.advanceTimersByTimeAsync(100)
          for (const n of numbers()) seen.add(n)
        }
        if (part < 2) { await wait(r.pause()); await vi.advanceTimersByTimeAsync(w.random() * 4000); await wait(r.resume()) }
      }
      await wait(r.stop('user'))
      while (r.busy()) await vi.advanceTimersByTimeAsync(500)
      const all = numbers(), texts = r.segments(id).flatMap((l) => l.text.split(' '))
      return {
        lost: [...new Set([...seen, ...w.sure])].filter((n) => !all.includes(n)), doubled: all.filter((n, i) => all.indexOf(n) !== i),
        wrong: texts.filter((x) => x.startsWith('x') && w.sure.has(Number(x.slice(1)))), open: r.segments(id).filter((l) => !l.final).length, order: all.every((n, i) => !i || n > all[i - 1]!),
      }
    } finally { t.dispose() }
  }
  it('loses and doubles no word that was shown, over pauses and cuts', async () => {
    vi.useFakeTimers()
    const bad: unknown[] = [], [first, last] = (process.env.MEETINGS ?? '1-40').split('-').map(Number) as [number, number]
    for (let seed = first; seed <= last; seed++) {
      const m = await meet(seed)
      if (m.lost.length || m.doubled.length || m.wrong.length || m.open || !m.order) bad.push({ seed, ...m })
    }
    expect(bad).toEqual([])
  }, 60_000)
})

describe('the module', () => {
  it('tells what is missing, keeps keys to itself and downloads on request', async () => {
    const t = testHost([notes, recording, transcribe])
    try {
      await t.host.start()
      const c = t.client(transcribeContract)
      expect(await c.status()).toMatchObject({ engine: 'local', gap: 'speech_no_model' })
      await c.download({ id: 'balanced' })
      expect(await c.status()).toMatchObject({ gap: null })
      t.host.settings.set('speech.engine', 'deepgram')
      expect(await c.status()).toMatchObject({ gap: 'speech_key' })
      await c.setKey({ engine: 'deepgram', key: 'very-secret' })
      expect(await c.status()).toMatchObject({ gap: null, keys: { deepgram: true, openai: false } })
      expect(JSON.stringify([t.sent, await c.status()])).not.toContain('very-secret')
      t.host.settings.set('speech.engine', 'openai')
      expect((await c.status()).gap).toBe('speech_key')
      t.host.settings.set('speech.address', 'http://localhost:9000/v1')
      expect((await c.status()).gap).toBeNull()
    } finally { await t.dispose() }
  })
  it('tries the choices out without saving', async () => {
    const t = testHost([notes, recording, transcribe])
    try {
      await t.host.start()
      const c = t.client(transcribeContract)
      await c.test({ on: true })
      await vi.waitFor(() => expect(t.sent.some((s) => s.channel === 'transcribe:testHeard')).toBe(true), 5000)
      await c.test({ on: false })
      expect(t.sent.some((s) => s.channel === 'transcribe:testEnded')).toBe(true)
    } finally { await t.dispose() }
  })
  it('a try that ends while it opens, or that a recording interrupts, gives the sound back', async () => {
    const t = testHost([notes, recording, transcribe]), ended = () => t.sent.filter((s) => s.channel === 'transcribe:testEnded').length
    try {
      await t.host.start()
      const c = t.client(transcribeContract), rec = t.client(recordingContract), note = await t.client(notesContract).create({})
      await Promise.all([c.test({ on: true }), c.test({ on: false })])
      expect(ended()).toBe(1)
      await c.test({ on: true })
      await rec.start({ noteId: note.id })
      await vi.waitFor(() => expect(ended()).toBe(2))
      expect(await rec.state()).toMatchObject({ state: 'recording', noteId: note.id })
      await expect(c.test({ on: true })).rejects.toMatchObject({ code: 'capture_busy' })
      await rec.stop()
      await c.test({ on: true })
      await c.test({ on: false })
      expect(ended()).toBe(3)
    } finally { await t.dispose() }
  })
})

describe('what a recording began with', () => {
  /** a service that answers when told to */
  const service = async () => {
    const asked: (string | undefined)[] = [], held: (() => void)[] = [], ended: number[] = []
    let hold = false
    const server = createServer((req, res) => {
      const n = asked.push(req.headers.authorization)
      res.on('close', () => { if (!res.writableFinished) ended.push(n) })
      req.resume().on('end', () => { const answer = () => { res.end('{"text":"Olá"}') }; if (hold) held.push(answer); else answer() })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return { asked, held, ended, wait: () => { hold = true }, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, close: () => { server.closeAllConnections(); server.close() } }
  }
  const begin = async (t: ReturnType<typeof testHost>) => {
    const problems: (string | null)[] = [], heard: string[] = []
    const ears = await t.host.ctx('test').use('speech').live().open({ heard: (h) => heard.push(h.text), problem: (p) => problems.push(p) })
    let at = 0
    return { ears, problems, heard, talk: () => { feed((p, ms) => ears.push('mic', p, ms), sound([1000, true], [1000, false]), at); at += 2000 } }
  }
  const setUp = async (url: string) => {
    const t = testHost([transcribe], { fake: false }), c = t.client(transcribeContract)
    t.host.settings.set('speech.engine', 'openai')
    t.host.settings.set('speech.address', url)
    return { t, c }
  }

  it('the key goes only to the server it was typed for, and a new address counts from the next recording', async () => {
    const mine = await service(), other = await service(), { t, c } = await setUp(mine.url)
    try {
      await c.setKey({ engine: 'openai', key: 'k-mine' })
      const r = await begin(t)
      r.talk()
      await vi.waitFor(() => expect(mine.asked).toEqual(['Bearer k-mine']))
      t.host.settings.set('speech.address', other.url)
      expect(await c.status()).toMatchObject({ keys: { openai: false } })
      r.talk()
      await vi.waitFor(() => expect(mine.asked).toHaveLength(2))
      expect(other.asked).toEqual([])
      await r.ears.close()
      const next = await begin(t)
      next.talk()
      await vi.waitFor(() => expect(other.asked).toEqual([undefined]))
      await next.ears.close()
      t.host.settings.set('speech.address', 'https://example.com/v1')
      expect(await c.status()).toMatchObject({ gap: 'speech_key' })
    } finally { await t.dispose(); mine.close(); other.close() }
  })
  it('forgetting the key ends what is being sent and sends nothing more', async () => {
    const s = await service(), { t, c } = await setUp(s.url)
    try {
      await c.setKey({ engine: 'openai', key: 'k' })
      const r = await begin(t)
      s.wait()
      r.talk()
      await vi.waitFor(() => expect(s.held).toHaveLength(1))
      await c.setKey({ engine: 'openai', key: null })
      await vi.waitFor(() => expect(s.ended).toEqual([1]))
      await vi.waitFor(() => expect(r.problems).toEqual(['speech_key']))
      r.talk()
      await new Promise((done) => setTimeout(done, 1500))
      expect(s.asked).toHaveLength(1)
      await r.ears.close()
    } finally { await t.dispose(); s.close() }
  })
  it('the model on this computer stays the same until the next recording', async () => {
    const t = testHost([transcribe], { fake: false }), models = join(t.dir, 'models'), used: string[] = []
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async (_p, _o, choice) => { used.push(choice!.model); return { language: 'pt', pieces: [] } }),
    ]
    try {
      mkdirSync(models, { recursive: true })
      const file = join(models, MODELS.find((m) => m.id === 'balanced')!.file)
      writeFileSync(file, 'x')
      const r = await begin(t)
      t.host.settings.set('speech.model', 'precise')
      r.talk()
      await r.ears.flush()
      expect(new Set(used)).toEqual(new Set([file]))
      await r.ears.close()
    } finally { for (const s of spies) s.mockRestore(); await t.dispose() }
  })
  it('closing the app ends the engine only after the last words', async () => {
    const s = await service(), { t } = await setUp(s.url), end = vi.spyOn(WhisperReader.prototype, 'stop')
    try {
      const r = await begin(t)
      s.wait()
      r.talk()
      await vi.waitFor(() => expect(s.held).toHaveLength(1))
      const flushed = r.ears.flush(), over = t.dispose()
      await new Promise((done) => setTimeout(done, 100))
      expect(end).not.toHaveBeenCalled()
      s.held[0]!()
      await flushed
      expect(r.heard).toEqual(['Olá'])
      await r.ears.close()
      await over
      expect(end).toHaveBeenCalled()
    } finally { end.mockRestore(); s.close() }
  })
})

describe('a kept recording read again', () => {
  const choice = { engine: 'openai' as const, language: 'es' }
  const how = (over = {}) => ({ signal: new AbortController().signal, onProgress: () => undefined, waiting: () => undefined, turn: async () => undefined, ...over })
  it('goes to the service, model and language that were chosen for it, whatever recordings use', async () => {
    const bodies: string[] = []
    const server = createServer((req, res) => { let b = ''; req.setEncoding('latin1').on('data', (d) => { b += d }).on('end', () => { bodies.push(b); res.end('{"text":"Hola"}') }) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const t = testHost([transcribe], { fake: false }), reread = t.host.ctx('test').use('reread')
    try {
      t.host.settings.set('speech.address', `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`)
      t.host.settings.set('speech.addressModel', 'mine')
      expect(t.host.settings.get('speech.engine')).toBe('local')
      let turns = 0
      const got = await reread.read(sound([1000, true], [1000, false]), { ...choice, model: 'mine' }, how({ turn: async () => { turns++ } }))
      expect(got.said.map((g) => g.text)).toEqual(['Hola'])
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatch(/name="model"\r\n\r\nmine/)
      expect(bodies[0]).toMatch(/name="language"\r\n\r\nes/)
      // several go to a model that takes them, and none to one that would take the list for a name
      for (const model of ['gpt-transcribe', 'mine']) await reread.read(sound([1000, true]), { engine: 'openai', language: 'pt,en', model }, how())
      expect(bodies[1]!.match(/name="languages\[\]"\r\n\r\n(pt|en)/g)).toHaveLength(2)
      expect(bodies[2]).not.toContain('name="language')
      const cost = (language: string) => reread.options(language).find((o) => o.engine === 'deepgram')!.perMinute!
      expect(cost('pt,en')).toBe(cost('auto'))
      expect(cost('pt')).toBeLessThan(cost('auto'))
      // only what this computer reads itself makes way for a recording
      expect(turns).toBe(0)
      // a server on this computer sends the sound to nobody
      expect(reread.options('es').at(-1)).toMatchObject({ engine: 'openai', model: 'mine', sendsTo: null, gap: null, perMinute: null })
    } finally { await t.dispose(); server.close() }
  })
  it('says where the sound would go and what is missing', async () => {
    const t = testHost([transcribe], { fake: false }), options = () => t.host.ctx('test').use('reread').options('pt')
    try {
      const of = (engine: string) => options().filter((o) => o.engine === engine)
      expect(of('local').map((o) => [o.model, o.sendsTo, o.perMinute])).toEqual([['light', null, null], ['balanced', null, null], ['precise', null, null]])
      expect(of('local').every((o) => o.gap === 'speech_missing' || o.gap === 'speech_no_model')).toBe(true)
      expect(of('deepgram')).toEqual([{ engine: 'deepgram', model: 'nova-3', sendsTo: 'Deepgram', gap: 'speech_key', perMinute: 0.0043, speed: null }])
      expect(of('openai').map((o) => [o.model, o.sendsTo, o.gap])).toContainEqual(['gpt-4o-transcribe', 'api.openai.com', 'speech_key'])
      await t.client(transcribeContract).setKey({ engine: 'deepgram', key: 'k' })
      expect(of('deepgram')[0]!.gap).toBeNull()
      t.host.settings.set('speech.address', 'https://speech.example.com/v1')
      expect(of('openai')).toEqual([{ engine: 'openai', model: 'whisper-1', sendsTo: 'speech.example.com', gap: 'speech_key', perMinute: null, speed: null }])
    } finally { await t.dispose() }
  })
  it('on this computer waits for its turn before each stretch, and remembers how fast it was', async () => {
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async () => { await new Promise((ok) => setTimeout(ok, 5)); return { language: 'pt', pieces: [{ startMs: 0, endMs: 500, text: 'Oi' }] } }),
    ]
    const t = testHost([transcribe], { fake: false }), order: string[] = []
    try {
      const long = sound(...Array.from({ length: 40 }, () => [[1000, true], [1000, false]] as [number, boolean][]).flat())
      await t.host.ctx('test').use('reread').read(long, { engine: 'local', model: 'light', language: 'auto' }, how({ turn: async () => { order.push('turn') } }))
      expect(order.length).toBe(vi.mocked(WhisperReader.prototype.read).mock.calls.length)
      expect(order.length).toBeGreaterThan(1)
      expect(t.host.ctx('test').use('reread').options('pt')[0]!.speed).toBeGreaterThan(1)
    } finally { for (const s of spies) s.mockRestore(); await t.dispose() }
  })
})
