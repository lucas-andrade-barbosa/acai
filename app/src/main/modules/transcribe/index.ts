import { availableParallelism, totalmem } from 'node:os'
import { join } from 'node:path'
import { app, net } from 'electron'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { decodeContract } from '@shared/contracts/imports'
import { languagesOf, MODEL_IDS, transcribeContract as contract, type Engine, type ModelId, type SpeechGap, type SpeechStatus } from '@shared/contracts/transcribe'
import type { AgainOption } from '@shared/contracts/again'
import { defineModule } from '../../core/module'
import type { SpeechParts } from '../../services'
import type { Read, Span } from '../recording/match'
import type { Recogniser, RecogniserStream } from '../recording/ports'
import { FakeRecogniser } from '../recording/fake'
import { room as roomAt } from '../recording/room'
import { AutoModel, fastCard, Pace, sample, SMALLER, tooSlow, type Picked } from './auto'
import { Decoder } from './decoder'
import { DeepgramReader, DeepgramRecogniser, MODEL as DEEPGRAM_MODEL } from './deepgram'
import { EchoGuard } from './echo'
import { FAKE_COMPUTER, FAKE_MODELS, FakeReader, fakeFetch } from './fake'
import { ChunkedRecogniser, readAll } from './live'
import { MODELS, ModelStore } from './models'
import { OpenAiReader, safeUrl } from './openai'
import { OPENAI_MODELS, priceOf, PRICES_OF } from './prices'
import { safeError } from '../../core/uncaught'
import type { Reader, SpeechService } from './reader'
import { WhisperReader } from './whisper'

declare module '../../core/module' { interface Services { speech: SpeechService; calls: { /** a call goes on in some program, as far as can be seen */ talking(): boolean } } }

const TEST_MS = 60_000
/** how long closing the app waits for the last words: a little longer than the recorder does itself */
const QUIT_MS = 4000
let whisper: WhisperReader | undefined
let store: ModelStore | undefined
let auto: AutoModel | undefined
let files: Decoder | undefined
/** what recordings are still writing down */
const open = new Set<RecogniserStream>()
let allClosed: () => void = () => undefined
let prepare: (() => void) | undefined
let later: NodeJS.Timeout | undefined
/** the app opens first */
const PREPARE_MS = 10_000

export default defineModule({
  id: 'transcribe',
  settings: {
    'speech.engine': z.enum(['local', 'openai', 'deepgram']).default('local'),
    /** stored once the person chose one */
    'speech.model': z.enum(MODEL_IDS).default('balanced'),
    /** the one the app chose for this computer, for someone who chose none */
    'speech.auto': z.object({ model: z.enum(MODEL_IDS), over: z.boolean(), next: z.enum(MODEL_IDS).optional(), no: z.literal(true).optional() }).nullable().default(null),
    /** a model the person chose that fell behind in a recording, and whether they answered to being told */
    'speech.behind': z.object({ model: z.enum(MODEL_IDS), told: z.boolean() }).nullable().default(null),
    'speech.gpu': z.boolean().default(true),
    /** `auto`, a language code, or several codes with commas */
    'speech.language': z.string().regex(/^(auto|[a-z]{2}(,[a-z]{2}){0,15})$/).default('auto'),
    /** several people around the person's microphone: their voices are told apart too, where the engine can */
    'speech.room': z.boolean().default(false),
    /** names and terms to expect */
    'speech.words': z.array(z.string().trim().min(1).max(80)).max(200).default([]),
    'speech.address': z.string().max(500).default('https://api.openai.com/v1'),
    /** how many minutes of sound each model read in a minute on this computer, the last time a whole recording was read */
    'speech.speeds': z.record(z.string(), z.number().positive()).default({}),
    'speech.addressModel': z.string().trim().min(1).max(200).default('whisper-1'),
    /** the engine and the model that were used once on this computer, so that no conversation waits for the first time */
    'speech.prepared': z.string().max(300).default(''),
  },
  setup(ctx) {
    const { settings, secrets, log } = ctx
    let was = ''
    const changed = (): void => {
      // kept sound is read on this computer, whatever is chosen for new recordings
      const now = status(), is = `${gap('local') === null} ${now.coming}`
      ctx.broadcast(contract, 'changed', now)
      if (is !== was) { was = is; ctx.bus.emit('speech.changed', {}) }
    }
    const models = store = ctx.fake ? new ModelStore(ctx.paths.models, FAKE_MODELS, changed, fakeFetch) : new ModelStore(ctx.paths.models, MODELS, changed)
    const bin = join(ctx.paths.resources, 'bin')
    const local = whisper = new WhisperReader({
      program: join(bin, process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server'), vad: join(bin, 'speech-activity.bin'),
      model: () => models.path(model()), gpu: () => settings.get('speech.gpu'), pidFile: join(ctx.paths.userData, 'speech.pid'), log,
    })
    // the demo gets one by itself only on a first run
    const byItself = !ctx.fake || process.env.ACAI_ONBOARDING === '1'
    const picks = auto = new AutoModel({
      models, log, changed, get: () => settings.get<Picked | null>('speech.auto'), set: (p) => settings.set('speech.auto', p),
      wanted: () => byItself && ctx.db.writable && engine() === 'local' && !settings.has('speech.model') && (ctx.fake || local.installed()),
      online: () => ctx.fake || (net?.isOnline() ?? true),
      slow: async (id) => {
        const speech = ctx.fake ? null : sample(join(bin, 'sample.wav'))
        if (!speech) return false
        if (!calm() || rereading()) return null
        // the first use says nothing about the next ones
        try { await prepared(id) } catch (e) { log.warn('speech engine not prepared', { why: safeError(e) }); return false }
        const r = reader('local', id)
        r.warm?.()
        const read = async (): Promise<number | null> => {
          const took = { ms: null as number | null }
          // an engine that gives up after a long time is slow; one that fails at once is something else
          try { await r.read(speech, { words: words(), took: (ms) => { took.ms = ms } }) } catch { return took.ms !== null && took.ms >= speech.length / 16 ? took.ms : null }
          return took.ms
        }
        try { return await tooSlow(read, speech.length / 16, () => calm() && !rereading()) } finally { r.rest?.() }
      },
      computer: async () => ctx.fake ? FAKE_COMPUTER : {
        memory: totalmem(), threads: availableParallelism(), free: await roomAt(models.path('light')),
        // the short list, which Electron has already; the long one starts a program
        card: settings.get<boolean>('speech.gpu') && fastCard(await Promise.race([app?.getGPUInfo('basic').catch(() => null), new Promise((done) => setTimeout(done, 5000, null))])),
      },
    })
    /** the model this computer uses: the person's choice before the app's */
    const model = (): ModelId => settings.has('speech.model') ? settings.get('speech.model') : settings.get<Picked | null>('speech.auto')?.model ?? settings.get('speech.model')
    /** the missing model is on its way */
    const coming = (): boolean => {
      const id = model()
      if (engine() !== 'local' || gap() !== 'speech_no_model') return false
      return models.list().some((m) => m.id === id && m.state === 'downloading') || (!settings.has('speech.model') && (picks.state === 'getting' || picks.state === 'waiting'))
    }
    /** files and kept sound that this computer reads now */
    let using = 0
    const talking = (): boolean => { try { return ctx.use('calls').talking() } catch { return false } }
    /** nobody needs the engine, or a computer that is not busy */
    const calm = (): boolean => !open.size && !using && !talking()
    const freed = (): void => { if (prepare && calm()) { prepare(); picks.look() } }
    const used = async <T>(work: () => Promise<T>): Promise<T> => { using++; try { return await work() } finally { using--; freed() } }
    ctx.bus.on('call.ended', freed)
    // a new engine or model is slow the first time: an antivirus reads it, and a graphics card prepares its programs
    const preparing = new Map<string, Promise<boolean>>()
    const whatOf = (id: ModelId): string => `${id}|${local.version()}|${settings.get('speech.gpu')}`
    /** Whether the card was used, or is not wanted. Whoever asks while it goes on waits for the same. */
    const prepared = (id: ModelId): Promise<boolean> => {
      const what = whatOf(id)
      let work = preparing.get(what)
      if (!work) preparing.set(what, work = local.prepare({ model: models.path(id), gpu: settings.get('speech.gpu') }).then((card) => { if (card) settings.set('speech.prepared', what); return card }).finally(() => preparing.delete(what)))
      return work
    }
    prepare = () => {
      const id = model()
      // never between two stretches of a recording, a call or a file: when they end this is asked again
      if (!calm() || preparing.size || ctx.fake || engine() !== 'local' || !local.installed() || !models.has(id) || settings.get('speech.prepared') === whatOf(id)) return
      // what was chosen meanwhile gets its turn; what failed waits for the next occasion
      prepared(id).then((card) => { if (card) prepare?.() }, (e: unknown) => log.warn('speech engine not prepared', { why: safeError(e) }))
    }
    const forget = { openai: new AbortController(), deepgram: new AbortController() }
    const forgotten = (engine: 'openai' | 'deepgram') => () => forget[engine].signal
    const deepgram = { key: () => secrets.get('speech.deepgram'), forgotten: forgotten('deepgram'), log }
    const address = (): string => settings.get('speech.address')
    /** the stored key, only for the server it was typed for */
    const keyFor = (url: string): string | null => {
      try {
        const { origin, key } = JSON.parse(secrets.get('speech.openai') ?? '{}') as { origin?: string; key?: string }
        return key && origin === safeUrl(url).origin ? key : null
      } catch { return null }
    }
    const setKey = (of: 'openai' | 'deepgram', value: string | null): void => {
      if (value === null) {
        secrets.delete(`speech.${of}`)
        // sound on its way out stops too
        forget[of].abort(new AppError('speech_key', 'The key was forgotten.'))
        forget[of] = new AbortController()
      } else {
        if (!/^[\x21-\x7e]+$/.test(value)) throw new AppError('speech_key', 'This does not look like a key.')
        secrets.set(`speech.${of}`, of === 'openai' ? JSON.stringify({ origin: safeUrl(address()).origin, key: value }) : value)
      }
      changed()
    }
    const languages = (): string[] => languagesOf(settings.get('speech.language'))
    /** the only one spoken */
    const language = (): string | undefined => { const all = languages(); return all.length === 1 ? all[0] : undefined }
    /** when there are several; an engine that takes only one finds out by itself */
    const expected = (): string[] => { const all = languages(); return all.length > 1 ? all : [] }
    /** the words of the person's own page first, so they are the last to be left out, then this page's list; each once */
    const words = (): string[] => {
      let own: string[] = []
      try { own = ctx.use('profile').words() } catch { /* without that module there is only the list here */ }
      return [...new Set([...own, ...settings.get<string[]>('speech.words')])]
    }
    const engine = (): Engine => settings.get('speech.engine')
    /** The chosen engine as it is set up now: another model or address counts from the next recording. */
    const reader = (of = engine(), which?: string): Reader => {
      switch (of) {
        case 'local': return local.frozen(which && models.path(which as ModelId))
        case 'deepgram': return new DeepgramReader(deepgram)
        case 'openai': {
          const url = address(), named = which ?? settings.get<string>('speech.addressModel'), keyed = keyFor(url) !== null
          return new OpenAiReader(() => {
            const key = keyFor(url)
            if (keyed && !key) throw new AppError('speech_key', 'The key was forgotten.')
            return { url, model: named, key, forgotten: forget.openai.signal }
          }, service().own)
        }
      }
    }
    const rereading = (): boolean => { try { return !!ctx.use('again').running() } catch { return false } }
    /**
     * This computer's engine for a conversation. One that begins before the model is there reads with the one that is chosen when it
     * arrives. When the app's own choice falls behind, the smaller one takes over as soon as it is there.
     */
    const here = (): Reader => {
      let got: { id: ModelId; r: Reader; pace: Pace } | undefined
      const now = (): NonNullable<typeof got> => {
        const id = model()
        if (got && (id === got.id || settings.has('speech.model') || !models.has(id))) return got
        if (gap('local')) throw new AppError(coming() ? 'speech_coming' : 'speech_no_model', 'The speech model is not on this computer yet.')
        const r = reader('local')
        if (!got) r.warm?.()
        return got = { id, r, pace: new Pace() }
      }
      return {
        drafts: local.drafts, late: local.late, answerMs: local.answerMs, warm: () => { if (!gap('local')) now() }, rest: () => got?.r.rest?.(),
        read: async (pcm, o) => {
          const g = now(), took = { ms: null as number | null }
          try { return await g.r.read(pcm, { ...o, took: (ms) => { took.ms = ms } }) } finally {
            // nobody waits for a guess
            if (took.ms !== null && !o.draft && !o.signal?.aborted && g.pace.behind(pcm.length / 16, took.ms)) { picks.behind(); fellBehind(g.id) }
          }
        },
      }
    }
    /** What the person chose stays, but they are told, once for each model. */
    const fellBehind = (id: ModelId): void => { if (settings.has('speech.model') && SMALLER[id] && settings.get<{ model: ModelId } | null>('speech.behind')?.model !== id) settings.set('speech.behind', { model: id, told: false }) }
    const suggested = (): ModelId | null => {
      const b = settings.get<{ model: ModelId; told: boolean } | null>('speech.behind')
      return b && !b.told && engine() === 'local' && settings.has('speech.model') && b.model === model() ? SMALLER[b.model] ?? null : null
    }
    /** Says from the start that the words come later, until the first are read. */
    const awaited = (make: (read: () => void) => Recogniser): Recogniser => ({
      open: async (on) => {
        let told = true
        const s = await make(() => { if (told) { told = false; on.problem(null) } }).open({ ...on, problem: (code) => { if (told && code === 'speech_coming') return; told = false; on.problem(code) } })
        on.problem('speech_coming')
        return s
      },
    })
    const gap = (of = engine(), which = model()): SpeechGap | null => {
      switch (of) {
        case 'local': return !ctx.fake && !local.installed() ? 'speech_missing' : models.has(which) ? null : 'speech_no_model'
        case 'deepgram': return secrets.has('speech.deepgram') ? null : 'speech_key'
        case 'openai': try { return safeUrl(address()).protocol === 'http:' || keyFor(address()) ? null : 'speech_key' } catch { return 'speech_address' }
      }
    }
    /** who gets the sound when it leaves this computer */
    const sendsTo = (): string | null => {
      if (engine() !== 'openai') return engine() === 'deepgram' ? 'Deepgram' : null
      try { const u = safeUrl(address()); return u.protocol === 'https:' ? u.host : null } catch { return null }
    }
    const status = (): SpeechStatus => {
      const picked = settings.get<Picked | null>('speech.auto')
      return { engine: engine(), sendsTo: sendsTo(), gap: gap(), models: models.list(), model: model(), auto: picked && { model: picked.model, next: picked.next ?? null, state: picked.over ? 'over' : picks.state ?? 'over' }, coming: coming(), suggested: suggested(), keys: { openai: keyFor(address()) !== null, deepgram: secrets.has('speech.deepgram') } }
    }
    /** the demo hears its own script, whatever was chosen */
    const need = (): void => { const g = gap(); if (g && !ctx.fake) throw new AppError(coming() ? 'speech_coming' : g, `Speech is not set up: ${g}`) }
    const room = (): boolean => engine() === 'deepgram' && settings.get<boolean>('speech.room')
    const live = (): Recogniser => {
      if (ctx.fake) return new FakeRecogniser(room())
      const chunked = (reader: Reader): Recogniser => new EchoGuard(new ChunkedRecogniser({ reader, language, expected, words, log }))
      if (coming()) return awaited((read) => { const r = here(); return chunked({ ...r, read: async (pcm, o) => { const found = await r.read(pcm, o); read(); return found } }) })
      need()
      return engine() === 'deepgram' ? new EchoGuard(new DeepgramRecogniser({ ...deepgram, language, expected, words, room })) : chunked(engine() === 'local' ? here() : reader())
    }
    const decoder = files = new Decoder()
    /** only the hidden page that reads a file may have it */
    const own = (senderId: number): void => { if (!decoder.owns(senderId)) throw new AppError('forbidden', 'not allowed') }
    ctx.handle(decodeContract, {
      size: (_i, { senderId }) => { own(senderId); return decoder.size() },
      read: ({ start, end }, { senderId }) => { own(senderId); return decoder.read(start, end) },
      sound: ({ at, pcm }, { senderId }) => { own(senderId); decoder.sound(at, pcm) },
    })
    /** The engine must not end before these have. */
    const counted = (r: Recogniser): Recogniser => ({
      open: async (on) => {
        const s = await r.open(on)
        open.add(s)
        return { push: (...a) => s.push(...a), flush: () => s.flush(), close: async () => { try { await s.close() } finally { open.delete(s); if (!open.size) { allClosed(); freed() } } } }
      },
    })
    ctx.provide('speech', {
      live: () => counted(live()), coming: () => !ctx.fake && coming(),
      here: () => ctx.fake || gap('local') ? null : { model: model(), language: settings.get('speech.language') },
    })
    ctx.provide('transcribe', {
      ready: () => ctx.fake || gap() === null,
      sendsTo,
      transcribe: async (pcm, o) => {
        need()
        const said = o.language ?? language()
        const read = () => readAll(ctx.fake ? new FakeReader() : reader(), pcm, { words: [...words(), ...(o.vocabulary ?? [])], ...(said ? { language: said } : { expected: expected() }), ...(o.signal ? { signal: o.signal } : {}), ...(o.onProgress ? { onProgress: o.onProgress } : {}), ...(o.parts ? { parts: o.parts } : {}) })
        return engine() === 'local' ? used(read) : read()
      },
      decode: (path, signal) => decoder.decode(path, signal),
    })

    // ---- a kept recording, once more
    const service = (): { host: string; own: boolean } => { try { const u = safeUrl(address()); return { host: u.host, own: u.protocol === 'http:' } } catch { return { host: address(), own: false } } }
    const only = (chosen: string): string | undefined => { const all = languagesOf(chosen); return all.length === 1 ? all[0] : undefined }
    ctx.provide('reread', {
      pricesOf: PRICES_OF,
      options: (chosen) => {
        const { host, own: here } = service(), speeds = settings.get<Record<string, number>>('speech.speeds'), named = settings.get<string>('speech.addressModel')
        const price = (of: Engine, model: string): number | null => priceOf(of === 'openai' ? host : of, model, only(chosen), words().length > 0)
        const option = (of: Engine, model: string, sendsTo: string | null, which?: ModelId): AgainOption => ({ engine: of, model, sendsTo, gap: ctx.fake ? null : gap(of, which), perMinute: sendsTo ? price(of, model) : null, speed: speeds[`${of}:${model}`] ?? null })
        return [
          ...MODEL_IDS.map((id) => option('local', id, null, id)),
          option('deepgram', DEEPGRAM_MODEL, 'Deepgram'),
          ...[...new Set([named, ...(host === 'api.openai.com' ? OPENAI_MODELS : [])])].map((m) => option('openai', m, here ? null : host)),
        ]
      },
      read: async (pcm, choice, o) => {
        const r: Reader = ctx.fake ? new FakeReader(choice.model) : reader(choice.engine, choice.model)
        // live words come first: another model would be loaded anew for every sentence
        let waited = 0, warm = false
        const patient: Reader = choice.engine !== 'local' ? r : {
          drafts: r.drafts, warm: () => undefined, rest: () => { if (warm) r.rest?.() },
          read: async (sound, how) => { const from = Date.now(); await o.turn(); waited += Date.now() - from; how.signal?.throwIfAborted(); if (!warm) { warm = true; r.warm?.() } return r.read(sound, how) },
        }
        const said: Read[] = [], refused: Span[] = []
        let part = 0
        const from = Date.now(), parts: SpeechParts = { read: ({ segments }) => { said.push(...segments.map((s) => ({ ...s, part }))); part++ }, refused: (gap) => { refused.push(gap) }, waiting: o.waiting }
        const read = () => readAll(patient, pcm, { words: words(), signal: o.signal, onProgress: o.onProgress, parts, ...(only(choice.language) ? { language: only(choice.language)! } : { expected: languagesOf(choice.language) }) })
        await (choice.engine === 'local' ? used(read) : read())
        const spent = Date.now() - from - waited, ms = pcm.length / 16
        // a short one says more about loading the model than about reading
        if (choice.engine === 'local' && !ctx.fake && ms > 60_000 && spent > 0) settings.set('speech.speeds', { ...settings.get<Record<string, number>>('speech.speeds'), [`local:${choice.model}`]: Math.round(ms / spent * 10) / 10 || 0.1 })
        return { said, refused }
      },
    })

    // ---- trying it out
    let trial: { end(): Promise<void> } | null = null
    const endTrial = async (): Promise<void> => { const t = trial; trial = null; await t?.end() }
    const startTrial = async (): Promise<void> => {
      const before = endTrial(), cancel = new AbortController()
      let ears: RecogniserStream | undefined, sound: { close(): Promise<void> } | undefined, over = false
      const timer = setTimeout(() => void endTrial(), TEST_MS)
      const finish = async (): Promise<void> => {
        if (over) return
        over = true
        clearTimeout(timer)
        const e = ears
        if (e) {
          await Promise.race([e.flush().catch(() => undefined), new Promise((done) => setTimeout(done, 15_000))])
          await e.close()
        }
        ctx.broadcast(contract, 'testEnded', null)
      }
      const work = (async () => {
        await before
        if (cancel.signal.aborted) return
        need()
        ears = await live().open({ heard: (h) => ctx.broadcast(contract, 'testHeard', { key: h.key, side: h.side, text: h.text, final: h.final }), problem: (code) => ctx.broadcast(contract, 'testProblem', code === null ? null : { code }) })
        const to = ears
        sound = await ctx.use('sound').borrow({ frame: (f) => to.push(f.side, f.pcm, f.atMs), problem: () => undefined, ended: () => undefined }, () => { if (trial === mine) trial = null; void finish() }, cancel.signal)
      })()
      // known from the first moment, so that it can be ended before anything is open
      const mine = trial = { end: async () => { cancel.abort(); await work.catch(() => undefined); await sound?.close(); await finish() } }
      try { await work } catch (e) {
        if (trial === mine) trial = null
        if ((e as { code?: string }).code === 'capture_cancelled') return finish()
        over = true
        clearTimeout(timer)
        await ears?.close()
        throw e
      }
    }

    ctx.handle(contract, {
      status,
      download: async ({ id }) => { await models.download(id); prepare?.() },
      cancelDownload: ({ id }) => { const p = settings.get<Picked | null>('speech.auto'); if (p && (p.next ?? p.model) === id) picks.refuse(); models.cancel(id) },
      removeModel: ({ id }) => {
        // whoever deletes models does not want the app to fetch one
        if (settings.get('speech.auto')) picks.refuse()
        else if (!settings.has('speech.model')) settings.set('speech.model', model())
        local.drop(models.path(id))
        models.remove(id)
      },
      setKey: ({ engine: of, key }) => setKey(of, key),
      test: ({ on }) => on ? startTrial() : endTrial(),
    })
    ctx.bus.on('setting.changed', ({ key: k }) => {
      if (!k.startsWith('speech.')) return
      if (k === 'speech.model' && settings.has(k) && settings.get<Picked | null>('speech.auto')?.over === false && model() !== settings.get<Picked>('speech.auto').model) picks.refuse()
      if (k === 'speech.model' || k === 'speech.engine') picks.look()
      changed()
      if (/^speech\.(engine|model|gpu|auto)$/.test(k)) prepare?.()
    })
    ctx.bus.on('library.restored', () => { picks.look(); changed() })
  },
  start() { auto?.start(); later = setTimeout(() => prepare?.(), PREPARE_MS).unref() },
  async stop() {
    clearTimeout(later)
    prepare = undefined
    files?.close()
    auto?.stop()
    store?.close()
    let timer: NodeJS.Timeout | undefined
    if (open.size) await Promise.race([new Promise<void>((done) => { allClosed = done }), new Promise<void>((done) => { timer = setTimeout(done, QUIT_MS) })])
    clearTimeout(timer)
    open.clear()
    whisper?.stop()
  },
})
