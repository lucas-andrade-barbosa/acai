import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/contract'
import { againContract, type AgainOption } from '@shared/contracts/again'
import { notesContract } from '@shared/contracts/notes'
import { recordingContract } from '@shared/contracts/recording'
import { transcribeContract, type ModelId } from '@shared/contracts/transcribe'
import { logger } from '@main/core/log'
import { defineModule } from '@main/core/module'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { FakeSource } from '@main/modules/recording/fake'
import type { Heard } from '@main/modules/recording/ports'
import transcribe from '@main/modules/transcribe'
import { AutoModel, fastCard, Pace, pickModel, tooSlow, type Computer, type Picked } from '@main/modules/transcribe/auto'
import { ChunkedRecogniser } from '@main/modules/transcribe/live'
import { MODELS, ModelStore, type Model } from '@main/modules/transcribe/models'
import { wav } from '@main/modules/transcribe/reader'
import { WhisperReader } from '@main/modules/transcribe/whisper'
import { testHost } from './helpers'

const GB = 1024 ** 3, MB = 1024 ** 2
const sizes = Object.fromEntries(MODELS.map((m) => [m.id, m.bytes])) as Record<ModelId, number>
const good: Computer = { memory: 32 * GB, threads: 16, card: true, free: 100 * GB }

describe('the model for a computer', () => {
  it.each<[string, Partial<Computer>, ModelId | null]>([
    ['a fast graphics card, plenty of everything', {}, 'precise'],
    ['16 GB, of which the graphics take some', { memory: 13.9 * GB }, 'precise'],
    ['the same without a card that is surely fast', { card: false }, 'light'],
    ['a fast card in a computer with 8 GB', { memory: 7.8 * GB }, 'balanced'],
    ['a fast card beside six processors', { threads: 6 }, 'balanced'],
    ['an ordinary laptop', { memory: 7.8 * GB, threads: 8, card: false }, 'light'],
    ['six cores with one thread each, beside a fast card', { memory: 15.9 * GB, threads: 6 }, 'balanced'],
    ['two cores with two threads each', { memory: 15.9 * GB, threads: 4, card: false }, 'light'],
    ['4 GB', { memory: 3.9 * GB, threads: 8, card: false }, 'light'],
    ['8 GB, of which the graphics take 2', { memory: 5.9 * GB, threads: 12, card: false }, 'light'],
    ['a fast card in a weak computer', { memory: 3.9 * GB, threads: 4 }, 'light'],
    ['a disk with room for the middle one', { free: 2 * GB + 300 * MB }, 'balanced'],
    ['a disk with room for the smallest', { free: 2 * GB + 100 * MB }, 'light'],
    ['a full disk', { free: 1 * GB }, null],
    ['a disk that does not say', { free: Infinity }, 'precise'],
  ])('%s', (_what, c, model) => { expect(pickModel({ ...good, ...c }, sizes)).toBe(model) })

  it.each<[string, unknown, boolean]>([
    ['RTX 3060', { gpuDevice: [{ vendorId: 0x8086, deviceId: 0x4680 }, { vendorId: 0x10de, deviceId: 0x2503 }] }, true],
    ['GTX 1650', { gpuDevice: [{ vendorId: 0x10de, deviceId: 0x1f82 }] }, true],
    ['GTX 1080, from before', { gpuDevice: [{ vendorId: 0x10de, deviceId: 0x1b80 }] }, false],
    ['graphics inside the processor', { gpuDevice: [{ vendorId: 0x8086, deviceId: 0x9a49 }] }, false],
    ['a Radeon, which may be inside the processor', { gpuDevice: [{ vendorId: 0x1002, deviceId: 0x73df }] }, false],
    ['nothing known', null, false], ['something else', { gpuDevice: 'x' }, false],
  ])('a fast card: %s', (_what, info, fast) => { expect(fastCard(info, 'win32', 'x64')).toBe(fast) })
  it('counts on the graphics of every Mac with Apple Silicon, and of no Intel one', () => {
    expect(fastCard(null, 'darwin', 'arm64')).toBe(true)
    expect(fastCard({ gpuDevice: [{ vendorId: 0x10de, deviceId: 0x2484 }] }, 'darwin', 'x64')).toBe(false)
  })
})

describe('whether a model keeps up', () => {
  const measured = async (times: (number | null)[], alone = () => true) => { let n = 0; return [await tooSlow(async () => times[n++]!, 11_000, alone), n] }
  it('takes the best of three readings of a short speech', async () => {
    expect(await measured([800])).toEqual([false, 1])
    // something else was busy
    expect(await measured([9000, 5000, 900])).toEqual([false, 3])
    expect(await measured([9000, 5000, 5000])).toEqual([true, 3])
  })
  it('waits for another time while the engine is needed, and does not judge what says nothing', async () => {
    expect(await measured([9000], () => false)).toEqual([null, 0])
    let calm = true
    expect(await tooSlow(async () => { calm = false; return 9000 }, 11_000, () => calm)).toBeNull()
    expect(await measured([null])).toEqual([false, 1])
  })
  it.each<[string, [number, number][], boolean]>([
    ['quick', Array.from({ length: 20 }, () => [12_000, 2000]), false],
    ['as slow as a full processor makes it', Array.from({ length: 6 }, () => [12_000, 9000]), true],
    ['too little said to tell', [[12_000, 9000], [12_000, 9000]], false],
    // measured without a graphics card: 11 to 20 seconds for 12.2
    ['Equilibrado on a processor alone, from the third stretch', [[12_200, 11_000], [12_200, 20_000], [12_200, 11_000]], true],
    ['the model still loading, then quick', [[12_000, 30_000], [12_000, 1500], [12_000, 1500], [12_000, 1500]], false],
    ['one stretch of noise', [...Array.from({ length: 5 }, (): [number, number] => [12_000, 2000]), [10_000, 45_000]], false],
    ['slow at first, and quick since', [...Array.from({ length: 2 }, (): [number, number] => [12_000, 7000]), ...Array.from({ length: 8 }, (): [number, number] => [12_000, 1000])], false],
    ['many short answers that take as long as they are, with pauses between them', Array.from({ length: 40 }, () => [2000, 1900]), false],
    ['short answers on a processor alone', Array.from({ length: 5 }, () => [1500, 8000]), true],
  ])('in a recording: %s', (_what, reads, behind) => { const pace = new Pace(); expect(reads.map(([ms, spent]) => pace.behind(ms, spent)).includes(true)).toBe(behind) })
})

describe('getting it by itself', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acai-auto-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
  const data = Buffer.alloc(100_000, 'model')
  const models: Model[] = (['light', 'balanced', 'precise'] as const).map((id) => ({ id, file: `${id}.bin`, url: `http://x/${id}`, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }))
  /** `answer` is asked for each request; it throws for a network that is away */
  const set = (answer: (range: string | null, signal: AbortSignal) => Response | Promise<Response> = () => new Response(new Uint8Array(data)), over: { computer?: Computer; saved?: Picked } = {}) => {
    const asked: string[] = [], now = { saved: over.saved ?? null as Picked | null, slow: [] as string[], measured: [] as string[], calm: true, wanted: true, online: true, computer: over.computer ?? good }
    const store = new ModelStore(dir, models, () => undefined, (async (url: string, init: RequestInit) => { asked.push(url.slice(9)); return answer(new Headers(init.headers).get('range'), init.signal!) }) as unknown as typeof fetch)
    const auto = new AutoModel({ models: store, log: logger('test'), get: () => now.saved, set: (p) => { now.saved = p }, wanted: () => now.wanted, computer: async () => now.computer, online: () => now.online, changed: () => undefined, slow: async (id) => { now.measured.push(id); return now.calm ? now.slow.includes(id) : null }, waits: [5], lookMs: 5 })
    return { asked, now, store, auto, idle: () => vi.waitFor(() => expect(auto.state).toBeNull()) }
  }
  const hangs = (_r: string | null, signal: AbortSignal) => new Promise<Response>((_, no) => signal.addEventListener('abort', () => no(signal.reason as Error)))

  it('fetches the one for this computer, once', async () => {
    const t = set()
    t.auto.start(); await t.idle()
    expect([t.asked, t.now.saved, t.store.has('precise')]).toEqual([['precise'], { model: 'precise', over: true }, true])
    // whoever takes the file away does not want it
    rmSync(join(dir, 'precise.bin'))
    t.auto.look(); await t.idle()
    expect(t.asked).toHaveLength(1)
  })
  it('keeps to its choice after a restart, and goes on from where it was', async () => {
    const ranges: (string | null)[] = []
    writeFileSync(join(dir, 'light.bin.part'), data.subarray(0, 40_000))
    const t = set((range) => { ranges.push(range); return new Response(new Uint8Array(data.subarray(40_000)), { status: 206 }) }, { saved: { model: 'light', over: false } })
    t.auto.start(); await t.idle()
    expect([t.asked, ranges, t.now.saved]).toEqual([['light'], ['bytes=40000-'], { model: 'light', over: true }])
    expect(readFileSync(join(dir, 'light.bin')).equals(data)).toBe(true)
  })
  it('tries again after failures', async () => {
    let n = 0
    const t = set(() => { if (++n < 4) throw new TypeError('fetch failed'); return new Response(new Uint8Array(data)) })
    t.auto.start()
    await vi.waitFor(() => expect(t.auto.state).toBe('waiting'), { interval: 1 })
    await t.idle()
    expect([n, t.store.has('precise')]).toEqual([4, true])
  })
  it('waits for the network and for room on the disk without asking for anything', async () => {
    const t = set(undefined, { computer: { ...good, free: 0 } })
    t.now.online = false
    t.auto.start()
    await vi.waitFor(() => expect(t.auto.state).toBe('full'))
    expect(t.now.saved).toBeNull()
    t.now.computer = good
    await vi.waitFor(() => expect(t.auto.state).toBe('waiting'))
    expect(t.asked).toEqual([])
    t.now.online = true
    await t.idle()
    expect(t.store.has('precise')).toBe(true)
  })
  it('gives up a file that is always damaged, until the next start', async () => {
    const t = set(() => new Response(new Uint8Array(Buffer.alloc(data.length, 'other'))))
    t.auto.start(); await t.idle()
    expect([t.asked.length, t.now.saved]).toEqual([3, { model: 'precise', over: false }])
  })
  it('a no is remembered, also one said while it waits, and leaves nothing behind', async () => {
    const t = set(hangs)
    t.auto.start()
    await vi.waitFor(() => expect(t.asked).toHaveLength(1))
    t.auto.refuse(); await t.idle()
    expect(t.now.saved).toEqual({ model: 'precise', over: true, no: true })
    t.auto.look(); await t.idle()
    expect(t.asked).toHaveLength(1)
    const later = set(() => { throw new TypeError('x') })
    writeFileSync(join(dir, 'precise.bin.part'), 'x')
    later.auto.start()
    await vi.waitFor(() => expect(later.auto.state).toBe('waiting'), { interval: 1 })
    later.auto.refuse(); await later.idle()
    expect(existsSync(join(dir, 'precise.bin.part'))).toBe(false)
  })
  it('stops while another service is used, keeps what it has, and goes on if the person comes back', async () => {
    let part = true
    const t = set((range, signal) => part ? new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(data.subarray(0, 50_000))); signal.addEventListener('abort', () => c.error(signal.reason)) } }))
      : new Response(new Uint8Array(data.subarray(Number(/\d+/.exec(range ?? '0')![0]))), { status: range ? 206 : 200 }))
    t.auto.start()
    await vi.waitFor(() => expect(t.store.left('precise')).toBe(50_000))
    t.now.wanted = false
    t.auto.look(); await t.idle()
    expect([t.store.left('precise'), t.now.saved]).toEqual([50_000, { model: 'precise', over: false }])
    part = false
    t.now.wanted = true
    t.auto.look(); await t.idle()
    expect(t.store.has('precise')).toBe(true)
  })
  it('steps down until one keeps up, and deletes the slow ones it fetched', async () => {
    const t = set()
    t.now.slow = ['precise', 'balanced']
    t.auto.start(); await t.idle()
    expect([t.asked, t.now.measured, t.now.saved]).toEqual([['precise', 'balanced', 'light'], ['precise', 'balanced'], { model: 'light', over: true }])
    expect(models.map((m) => t.store.has(m.id))).toEqual([true, false, false])
  })
  it('measures one that arrived just before the app was closed', async () => {
    writeFileSync(join(dir, 'balanced.bin'), data)
    const t = set(undefined, { saved: { model: 'balanced', over: false } })
    t.auto.start(); await t.idle()
    expect([t.asked, t.now.measured, t.now.saved]).toEqual([[], ['balanced'], { model: 'balanced', over: true }])
  })
  it('measures it later when the computer is busy, and does not say that something is missing meanwhile', async () => {
    writeFileSync(join(dir, 'balanced.bin'), data)
    const t = set(undefined, { saved: { model: 'balanced', over: false } })
    t.now.calm = false
    t.auto.start()
    await vi.waitFor(() => expect(t.now.measured.length).toBeGreaterThan(2))
    expect([t.auto.state, t.now.saved]).toEqual([null, { model: 'balanced', over: false }])
    t.now.calm = true
    await vi.waitFor(() => expect(t.now.saved).toEqual({ model: 'balanced', over: true }))
    expect([t.asked, t.store.has('balanced')]).toEqual([[], true])
  })
  it('picks again when there is no room any more for the one of which nothing was fetched', async () => {
    const room = { ...good, free: 2 * GB }
    const t = set(undefined, { computer: good, saved: { model: 'precise', over: false } })
    // files of this test are small: the room is that of the smallest
    vi.spyOn(t.store, 'sizes').mockReturnValue({ light: 100 * MB, balanced: 600 * MB, precise: 3 * GB })
    vi.spyOn(t.store, 'left').mockImplementation((id) => ({ light: 100 * MB, balanced: 600 * MB, precise: 3 * GB })[id])
    t.now.computer = { ...room, free: 2 * GB + 200 * MB }
    t.auto.start(); await t.idle()
    expect([t.asked, t.now.saved]).toEqual([['light'], { model: 'light', over: true }])
  })
  it('steps down when a recording falls behind, and keeps the slow one until the other is there', async () => {
    let arrive: () => void = () => undefined
    const t = set(() => new Promise((done) => { arrive = () => done(new Response(new Uint8Array(data))) }), { saved: { model: 'balanced', over: true } })
    writeFileSync(join(dir, 'balanced.bin'), data)
    t.auto.start()
    t.auto.behind(); t.auto.behind()
    await vi.waitFor(() => expect(t.asked).toEqual(['light']))
    expect([t.now.saved, t.store.has('balanced')]).toEqual([{ model: 'balanced', over: false, next: 'light' }, true])
    arrive(); await t.idle()
    expect([t.now.saved, t.store.has('balanced'), t.store.has('light')]).toEqual([{ model: 'light', over: true }, false, true])
    t.auto.behind()
    expect(t.now.saved).toEqual({ model: 'light', over: true })
  })
  it('a no to the smaller one keeps the one there is, for good', async () => {
    const t = set(hangs, { saved: { model: 'balanced', over: true } })
    writeFileSync(join(dir, 'balanced.bin'), data)
    t.auto.start(); t.auto.behind()
    await vi.waitFor(() => expect(t.asked).toEqual(['light']))
    t.auto.refuse(); await t.idle()
    t.auto.behind(); await t.idle()
    expect([t.asked, t.now.saved, t.store.has('balanced')]).toEqual([['light'], { model: 'balanced', over: true, no: true }, true])
  })
  it('never steps down from what the person chose', async () => {
    const t = set(undefined, { saved: { model: 'balanced', over: true } })
    t.now.wanted = false
    t.auto.start(); t.auto.behind(); await t.idle()
    expect([t.asked, t.now.saved]).toEqual([[], { model: 'balanced', over: true }])
  })
  it('does nothing for someone who has a model, or after the app was closed', async () => {
    const t = set()
    writeFileSync(join(dir, 'light.bin'), 'x')
    t.auto.start(); await t.idle()
    rmSync(join(dir, 'light.bin'))
    t.auto.stop(); t.auto.look(); await t.idle()
    expect([t.asked, t.now.saved]).toEqual([[], null])
  })
})

describe('the first run', () => {
  beforeEach(() => { vi.stubEnv('ACAI_ONBOARDING', '1'); vi.stubEnv('ACAI_FAKE_DOWNLOAD_MS', '5') })
  afterEach(() => vi.unstubAllEnvs())
  const app = (before: (t: ReturnType<typeof testHost>) => void = () => undefined, dir?: string) => {
    const t = testHost([notes, recording, transcribe], dir ? { dir } : {})
    before(t)
    return { t, c: t.client(transcribeContract), settings: t.host.settings, start: () => t.host.start() }
  }
  const quiet = () => new Promise((done) => setTimeout(done, 150))

  it('gets the model for someone who chose nothing, and says so', async () => {
    const a = app()
    try {
      await a.start()
      await vi.waitFor(async () => expect(await a.c.status()).toMatchObject({ model: 'balanced', auto: { model: 'balanced', state: 'getting' }, coming: true, gap: 'speech_no_model' }))
      await vi.waitFor(async () => expect(await a.c.status()).toMatchObject({ model: 'balanced', auto: { state: 'over' }, coming: false, gap: null }), 5000)
      // the choice stays the app's: a backup does not take it to another computer as the person's own
      expect(a.settings.has('speech.model')).toBe(false)
    } finally { await a.t.dispose() }
  })
  it.each<[string, (t: ReturnType<typeof testHost>) => void]>([
    ['chose a model before', (t) => t.host.settings.set('speech.model', 'balanced')],
    ['uses a service', (t) => t.host.settings.set('speech.engine', 'deepgram')],
    ['has a model', (t) => { mkdirSync(join(t.dir, 'models'), { recursive: true }); writeFileSync(join(t.dir, 'models', MODELS[0]!.file), 'x') }],
  ])('fetches nothing for someone who %s', async (_who, before) => {
    const a = app(before)
    try {
      await a.start(); await quiet()
      const s = await a.c.status()
      expect([s.auto, s.coming, s.models.some((m) => m.state === 'downloading'), s.models.filter((m) => m.state === 'ready').length <= 1]).toEqual([null, false, false, true])
    } finally { await a.t.dispose() }
  })
  it('a cancel holds after a restart, and the person can still ask for it', async () => {
    vi.stubEnv('ACAI_FAKE_DOWNLOAD_MS', '100')
    const a = app()
    await a.start()
    await vi.waitFor(async () => expect((await a.c.status()).models[1]!.state).toBe('downloading'))
    await a.c.cancelDownload({ id: 'balanced' })
    await vi.waitFor(async () => expect(await a.c.status()).toMatchObject({ auto: { state: 'over' }, coming: false }))
    await a.t.host.stop()
    vi.stubEnv('ACAI_FAKE_DOWNLOAD_MS', '5')
    const b = app(undefined, a.t.dir)
    try {
      await b.start(); await quiet()
      expect(await b.c.status()).toMatchObject({ gap: 'speech_no_model', coming: false, models: [{ state: 'absent' }, { state: 'absent' }, { state: 'absent' }] })
      await b.c.download({ id: 'balanced' })
      expect((await b.c.status()).gap).toBeNull()
    } finally { await b.t.dispose() }
  })
  it('choosing another stops the first, and a deleted one does not come back', async () => {
    vi.stubEnv('ACAI_FAKE_DOWNLOAD_MS', '30')
    const a = app()
    try {
      await a.start()
      await vi.waitFor(async () => expect((await a.c.status()).models[1]!.state).toBe('downloading'))
      a.settings.set('speech.model', 'light')
      await a.c.download({ id: 'light' })
      expect(await a.c.status()).toMatchObject({ model: 'light', gap: null, models: [{ state: 'ready' }, { state: 'absent' }, { state: 'absent' }] })
      await a.c.removeModel({ id: 'light' }); await quiet()
      expect(await a.c.status()).toMatchObject({ coming: false, models: [{ state: 'absent' }, { state: 'absent' }, { state: 'absent' }] })
    } finally { await a.t.dispose() }
  })
})

describe('a recording that begins before the model is there', () => {
  const quiet = () => new Promise((done) => setTimeout(done, 100))
  const speechFor = (seconds: number) => Int16Array.from({ length: 16_000 * seconds }, (_, i) => Math.round(9000 * Math.sin(i / 9)))
  const quietFor = (seconds: number) => new Int16Array(16_000 * seconds)

  it('is written down by the model that arrives, and stays on this computer', async () => {
    const used: string[] = [], problems: (string | null)[] = [], heard: Heard[] = []
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined), vi.spyOn(WhisperReader.prototype, 'prepare').mockResolvedValue(true),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async (_p, _o, choice) => { used.push(choice!.model); return { language: 'pt', pieces: [{ startMs: 0, endMs: 900, text: 'Bom dia' }] } }),
    ]
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason as Error))))
    const t = testHost([transcribe], { fake: false }), speech = t.host.ctx('test').use('speech')
    try {
      expect(() => speech.live()).toThrow(expect.objectContaining({ code: 'speech_no_model' }))
      void t.client(transcribeContract).download({ id: 'balanced' })
      await vi.waitFor(() => expect(speech.coming!()).toBe(true))
      const ears = await speech.live().open({ heard: (h) => heard.push(h), problem: (p) => problems.push(p) })
      expect(problems).toEqual(['speech_coming'])
      const pcm = Int16Array.from([...speechFor(2), ...quietFor(1)])
      for (let i = 0; i < pcm.length; i += 1600) ears.push('mic', pcm.subarray(i, i + 1600), i / 16)
      await new Promise((done) => setTimeout(done, 50))
      expect([used, heard]).toEqual([[], []])
      // another one is chosen meanwhile, and a file import is told to wait
      await expect(t.host.ctx('test').use('transcribe').transcribe(pcm, {})).rejects.toMatchObject({ code: 'speech_coming' })
      const file = join(t.dir, 'models', MODELS[0]!.file)
      writeFileSync(file, 'x')
      t.host.settings.set('speech.model', 'light')
      await ears.flush()
      expect([new Set(used), heard.filter((h) => h.final).map((h) => h.text), problems.at(-1)]).toEqual([new Set([file]), ['Bom dia'], null])
      await ears.close()
    } finally { for (const s of spies) s.mockRestore(); vi.unstubAllGlobals(); await t.dispose() }
  })

  it('goes on with the smaller model when the one the app chose falls behind, also with what waits already', async () => {
    const used: string[] = [], heard: Heard[] = []
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined), vi.spyOn(WhisperReader.prototype, 'prepare').mockResolvedValue(true),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async (pcm, o, choice) => { if (!o.draft) { used.push(choice!.model); o.took!(pcm.length / 16 * (choice!.model === file(1) ? 11 / 12.2 : 0.1)); await new Promise((done) => setTimeout(done, 30)) } return { language: 'pt', pieces: [{ startMs: 0, endMs: 900, text: `fala ${used.length}` }] } }),
    ]
    const t = testHost([transcribe], { fake: false }), file = (i: number) => join(t.dir, 'models', MODELS[i]!.file)
    try {
      mkdirSync(join(t.dir, 'models'), { recursive: true })
      writeFileSync(file(0), 'x'); writeFileSync(file(1), 'x')
      t.host.settings.set('speech.auto', { model: 'balanced', over: true })
      await t.host.start()
      const ears = await t.host.ctx('test').use('speech').live().open({ heard: (h) => heard.push(h), problem: () => undefined })
      const pcm = Int16Array.from([...speechFor(12), ...quietFor(1)])
      const talk = async (from: number, to: number) => { for (let n = from; n < to; n++) { for (let i = 0; i < pcm.length; i += 1600) ears.push('mic', pcm.subarray(i, i + 1600), n * 13_000 + i / 16) } }
      // all of it is waiting before the third stretch is read
      await talk(0, 20)
      await ears.flush()
      await ears.close()
      const old = used.lastIndexOf(file(1)) + 1
      expect(old).toBeGreaterThanOrEqual(3)
      expect(old).toBeLessThan(10)
      expect(used.slice(old)).toEqual(Array(20 - old).fill(file(0)))
      // each once, in order
      expect(heard.filter((h) => h.final).map((h) => h.text)).toEqual(Array.from({ length: 20 }, (_, i) => `fala ${i + 1}`))
      expect(await t.client(transcribeContract).status()).toMatchObject({ model: 'light', auto: { model: 'light', next: null, state: 'over' }, gap: null })
      expect(existsSync(file(1))).toBe(false)
    } finally { for (const s of spies) s.mockRestore(); await t.dispose() }
  })

  it('only tells the person when the model they chose falls behind, once', async () => {
    const used = new Set<string>()
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined), vi.spyOn(WhisperReader.prototype, 'prepare').mockResolvedValue(true),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async (pcm, o, choice) => { if (!o.draft) { used.add(choice!.model); o.took!(pcm.length / 16) } return { language: 'pt', pieces: [] } }),
    ]
    const t = testHost([transcribe], { fake: false }), c = t.client(transcribeContract), file = (i: number) => join(t.dir, 'models', MODELS[i]!.file)
    const record = async () => {
      const ears = await t.host.ctx('test').use('speech').live().open({ heard: () => undefined, problem: () => undefined }), pcm = Int16Array.from([...speechFor(12), ...quietFor(1)])
      for (let n = 0; n < 5; n++) for (let i = 0; i < pcm.length; i += 1600) ears.push('mic', pcm.subarray(i, i + 1600), n * 13_000 + i / 16)
      await ears.flush(); await ears.close()
    }
    try {
      mkdirSync(join(t.dir, 'models'), { recursive: true })
      for (const i of [0, 1]) writeFileSync(file(i), 'x')
      t.host.settings.set('speech.model', 'balanced')
      await t.host.start()
      expect((await c.status()).suggested).toBeNull()
      await record()
      expect(await c.status()).toMatchObject({ model: 'balanced', suggested: 'light', auto: null })
      expect([used, existsSync(file(1))]).toEqual([new Set([file(1)]), true])
      t.host.settings.set('speech.behind', { model: 'balanced', told: true })
      await record()
      expect((await c.status()).suggested).toBeNull()
    } finally { for (const s of spies) s.mockRestore(); await t.dispose() }
  })
  it('prepares the engine once, and only then measures the model that it fetched', async () => {
    const did: string[] = []
    const slow = (model: string) => model.includes('small')
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined),
      vi.spyOn(WhisperReader.prototype, 'prepare').mockImplementation(async (c) => { did.push(`prepare ${c!.model.includes('small') ? 'balanced' : 'light'}`); await new Promise((done) => setTimeout(done, 20)); return true }),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async (_p, o, choice) => { did.push(`read ${slow(choice!.model) ? 'balanced' : 'light'}`); o.took!(slow(choice!.model) ? 11_000 : 800); return { language: 'en', pieces: [] } }),
    ]
    const resources = mkdtempSync(join(tmpdir(), 'acai-resources-')), t = testHost([transcribe], { fake: false, resources })
    try {
      mkdirSync(join(t.dir, 'models'), { recursive: true })
      for (const i of [0, 1]) writeFileSync(join(t.dir, 'models', MODELS[i]!.file), 'x')
      mkdirSync(join(resources, 'bin'))
      writeFileSync(join(resources, 'bin/sample.wav'), wav(speechFor(11)))
      t.host.settings.set('speech.auto', { model: 'balanced', over: false })
      await t.host.start()
      await vi.waitFor(() => expect(t.host.settings.get('speech.auto')).toEqual({ model: 'light', over: true }))
      await vi.waitFor(() => expect(did).toHaveLength(5))
      expect(did).toEqual(['prepare balanced', 'read balanced', 'read balanced', 'read balanced', 'prepare light'])
    } finally { for (const s of spies) s.mockRestore(); await t.dispose(); rmSync(resources, { recursive: true, force: true }) }
  })

  /** the app chose Equilibrado, which is there and reads `ms` of sound in `took`, after a wait of any length */
  const chosen = async (over: boolean, took: (model: string) => number, wait = async (): Promise<void> => undefined) => {
    const spies = [
      vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true), vi.spyOn(WhisperReader.prototype, 'warm').mockImplementation(() => undefined), vi.spyOn(WhisperReader.prototype, 'prepare').mockResolvedValue(true),
      vi.spyOn(WhisperReader.prototype, 'read').mockImplementation(async (_p, o, choice) => { did.push(choice!.model.includes('small') ? 'balanced' : 'light'); await wait(); o.took?.(took(choice!.model)); return { language: 'pt', pieces: [] } }),
    ]
    const did: string[] = [], call = { on: false }, resources = mkdtempSync(join(tmpdir(), 'acai-resources-'))
    const t = testHost([transcribe, defineModule({ id: 'calls', setup(ctx) { ctx.provide('calls', { talking: () => call.on }) } })], { fake: false, resources })
    mkdirSync(join(t.dir, 'models'), { recursive: true })
    for (const i of [0, 1]) writeFileSync(join(t.dir, 'models', MODELS[i]!.file), 'x')
    mkdirSync(join(resources, 'bin'))
    writeFileSync(join(resources, 'bin/sample.wav'), wav(speechFor(11)))
    t.host.settings.set('speech.auto', { model: 'balanced', over })
    return { t, did, call, there: () => existsSync(join(t.dir, 'models', MODELS[1]!.file)), end: async () => { for (const s of spies) s.mockRestore(); await t.dispose(); rmSync(resources, { recursive: true, force: true }) } }
  }
  it('does not take a wait for the engine for a slow model', async () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now), c = await chosen(true, () => 900, async () => { now += 60_000 })
    try {
      await c.t.host.start()
      const ears = await c.t.host.ctx('test').use('speech').live().open({ heard: () => undefined, problem: () => undefined }), pcm = Int16Array.from([...speechFor(12), ...quietFor(1)])
      for (let n = 0; n < 6; n++) for (let i = 0; i < pcm.length; i += 1600) ears.push('mic', pcm.subarray(i, i + 1600), n * 13_000 + i / 16)
      await ears.flush(); await ears.close(); await quiet()
      expect([new Set(c.did), c.t.host.settings.get('speech.auto'), c.there()]).toEqual([new Set(['balanced']), { model: 'balanced', over: true }, true])
    } finally { clock.mockRestore(); await c.end() }
  })
  it('is not measured during a call, nor while a file is read, but after them', async () => {
    let busy = true
    // slow only because the computer does something else
    const c = await chosen(false, () => (busy ? 20_000 : 900))
    try {
      c.call.on = true
      await c.t.host.start(); await quiet()
      expect([c.did, c.t.host.settings.get('speech.auto')]).toEqual([[], { model: 'balanced', over: false }])
      const file = c.t.host.ctx('test').use('transcribe').transcribe(speechFor(3), { onProgress: () => { c.call.on = false; c.t.host.bus.emit('call.ended', { app: 'x' }) } })
      await file
      const read = c.did.length
      busy = false
      c.t.host.bus.emit('call.ended', { app: 'x' })
      await vi.waitFor(() => expect(c.t.host.settings.get('speech.auto')).toEqual({ model: 'balanced', over: true }))
      expect([c.did.length > read, c.there()]).toEqual([true, true])
    } finally { await c.end() }
  })
  it('wakes what waits when the model arrives, also while a service is chosen, and after a restore', async () => {
    vi.spyOn(WhisperReader.prototype, 'installed').mockReturnValue(true)
    const t = testHost([transcribe], { fake: false })
    let woken = 0
    try {
      t.host.settings.set('speech.engine', 'deepgram')
      await t.host.start()
      const c = t.client(transcribeContract)
      await c.status()
      t.host.bus.on('speech.changed', () => { woken++ })
      mkdirSync(join(t.dir, 'models'), { recursive: true })
      writeFileSync(join(t.dir, 'models', MODELS[1]!.file), 'x')
      t.host.bus.emit('library.restored', {} as never)
      await vi.waitFor(() => expect(woken).toBe(1))
      expect(t.host.ctx('test').use('speech').here!()).not.toBeNull()
    } finally { vi.restoreAllMocks(); await t.dispose() }
  })

  /** recording with an engine that has no model until `arrive` */
  const meeting = async (dir?: string) => {
    const now = { coming: true, here: null as { model: string; language: string } | null }, reads: string[] = [], sound = { said: ['Do som'], refused: [] as { startMs: number; endMs: number }[], until: Promise.resolve() as Promise<void> }
    const options: AgainOption[] = [{ engine: 'local', model: 'balanced', sendsTo: null, gap: null, perMinute: null, speed: null }]
    const ears = defineModule({ id: 'ears', setup(ctx) {
      const reader = { drafts: false, read: async (pcm: Int16Array) => { if (!now.here) throw new AppError('speech_coming', 'x'); return { language: 'pt', pieces: [{ startMs: 0, endMs: pcm.length / 16, text: 'Bom dia' }] } } }
      ctx.provide('speech', { coming: () => now.coming, here: () => now.here, live: () => ({ open: (on) => { on.problem('speech_coming'); return new ChunkedRecogniser({ reader, language: () => 'pt', words: () => [], log: ctx.log, waits: [20] }).open(on) } }) })
      ctx.provide('reread', { pricesOf: '2026-12', options: () => options, read: async (pcm, c) => { reads.push(`${c.engine} ${c.model} ${c.language}`); await sound.until; return { said: (pcm.some((x) => x) ? sound.said : []).map((text) => ({ source: 'mic' as const, startMs: 0, endMs: 2000, text, part: 0, speaker: null })) as never, refused: sound.refused } } })
    } })
    const t = testHost([notes, recording, ears], dir ? { dir } : {})
    await t.host.start()
    const r = t.client(recordingContract), frame = (pcm: Int16Array, atMs: number) => (globalThis as unknown as { acaiSound: { on: Parameters<FakeSource['open']>[0] } }).acaiSound.on.frame({ side: 'mic', pcm, atMs })
    return {
      t, r, now, reads, sound,
      say: () => { frame(speechFor(2), 0); frame(quietFor(1), 2000) },
      arrive: () => { now.coming = false; now.here = { model: 'balanced', language: 'pt' }; t.host.bus.emit('speech.changed', {}) },
      /** the download was cancelled */
      giveUp: () => { now.coming = false; t.host.bus.emit('speech.changed', {}) },
      text: async (noteId: string) => (await r.transcript({ noteId })).map((l) => l.text),
    }
  }

  it('keeps the sound only until the words are written, also when they come after its end', async () => {
    const m = await meeting()
    try {
      const { id } = await m.t.client(notesContract).create({}), settled: string[] = []
      m.t.host.bus.on('recording.settled', ({ noteId }) => { settled.push(noteId) })
      await m.r.start({ noteId: id })
      expect(await m.r.state()).toMatchObject({ problem: { code: 'speech_coming' }, keeping: expect.any(String) })
      m.say()
      const from = Date.now()
      await m.r.stop()
      // nobody waits for words that cannot come yet
      expect(Date.now() - from).toBeLessThan(5000)
      expect([await m.text(id), (await m.r.sound({ noteId: id })).length, settled]).toEqual([[], 1, []])
      expect([(await m.r.state()).writing, await m.r.wordless({ noteId: id })]).toEqual([[id], null])
      m.arrive()
      await vi.waitFor(async () => expect([await m.text(id), await m.r.sound({ noteId: id }), settled]).toEqual([['Bom dia'], [], [id]]))
      expect([m.reads, (await m.r.state()).writing, await m.r.wordless({ noteId: id })]).toEqual([[], [], null])
    } finally { await m.t.dispose() }
  })
  it('is read from its sound when the app was closed before the model arrived', async () => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir)
    try {
      // the note does not say that nothing was heard
      expect([await b.text(id), (await b.r.sound({ noteId: id })).length, (await b.r.state()).writing]).toEqual([[], 1, [id]])
      // nor when nothing is on its way any more: the words can still come
      const told = () => b.t.sent.filter((s) => s.channel === 'recording:changed').at(-1)?.payload
      b.giveUp()
      expect([told(), await b.r.wordless({ noteId: id })]).toEqual([expect.objectContaining({ writing: [] }), 'unread'])
      b.arrive()
      await vi.waitFor(async () => expect([await b.text(id), await b.r.sound({ noteId: id })]).toEqual([['Do som'], []]))
      expect([b.reads, (await b.r.state()).writing, await b.r.wordless({ noteId: id })]).toEqual([['local balanced pt'], [], null])
    } finally { await b.t.dispose() }
  })
  it('is also written when the sound is kept anyway, and the sound stays', async () => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    a.t.host.settings.set('recording.keepSound', true)
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir)
    try {
      expect(await b.r.wordless({ noteId: id })).toBe('unread')
      // it was wanted then, whatever is wanted now
      b.t.host.settings.set('recording.keepSound', false)
      b.arrive()
      await vi.waitFor(async () => expect([await b.text(id), (await b.r.state()).writing]).toEqual([['Do som'], []]))
      await quiet()
      expect([(await b.r.sound({ noteId: id })).length, b.reads.length, await b.r.wordless({ noteId: id })]).toEqual([1, 1, null])
    } finally { await b.t.dispose() }
  })
  it('deletes the sound in which nobody spoke, and the note says so', async () => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir)
    try {
      b.sound.said = []
      b.arrive()
      await vi.waitFor(async () => expect([await b.r.sound({ noteId: id }), await b.r.wordless({ noteId: id })]).toEqual([[], 'silence']))
      expect([await b.text(id), b.reads.length]).toEqual([[], 1])
    } finally { await b.t.dispose() }
  })
  it('keeps the sound of which the engine did not take all', async () => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir)
    try {
      Object.assign(b.sound, { said: [], refused: [{ startMs: 0, endMs: 2000 }] })
      b.arrive()
      await vi.waitFor(async () => expect([b.reads.length, await b.r.wordless({ noteId: id })]).toEqual([1, 'lost']))
      await quiet()
      // once is enough: the person can have it read by another engine
      expect([(await b.r.sound({ noteId: id })).length, b.reads.length]).toEqual([1, 1])
    } finally { await b.t.dispose() }
  })
  it('does not leave the sound of a note that is in the trash when its words come', async () => {
    const m = await meeting()
    try {
      const { id } = await m.t.client(notesContract).create({})
      await m.r.start({ noteId: id }); m.say(); await m.r.stop()
      await m.t.client(notesContract).trash({ ids: [id] })
      m.arrive()
      await vi.waitFor(async () => expect([await m.text(id), await m.r.sound({ noteId: id })]).toEqual([['Bom dia'], []]))
      await m.t.client(notesContract).restore({ ids: [id] })
      await quiet()
      expect([await m.text(id), m.reads]).toEqual([['Bom dia'], []])
    } finally { await m.t.dispose() }
  })
  it('is read when the note comes back from the trash', async () => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir)
    try {
      await b.t.client(notesContract).trash({ ids: [id] })
      b.arrive(); await quiet()
      expect([b.reads, (await b.r.sound({ noteId: id })).length]).toEqual([[], 1])
      await b.t.client(notesContract).restore({ ids: [id] })
      await vi.waitFor(async () => expect([await b.text(id), await b.r.sound({ noteId: id })]).toEqual([['Do som'], []]))
    } finally { await b.t.dispose() }
  })
  it('puts the words of the first part into a note that was continued after a restart, and changes nothing else', async () => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir), settled: unknown[] = []
    try {
      // whoever writes a summary now has the whole meeting, and is told once
      b.t.host.bus.on('recording.settled', ({ noteId }) => { settled.push([noteId, ...b.t.host.db.all<{ text: string }>('SELECT text FROM segments WHERE note_id = :noteId ORDER BY start_ms', { noteId }).map((l) => l.text)]) })
      await b.r.start({ noteId: id }); b.say(); await b.r.stop()
      b.arrive()
      await vi.waitFor(async () => expect([await b.text(id), await b.r.sound({ noteId: id })]).toEqual([['Do som', 'Bom dia'], []]))
      await quiet()
      expect([b.reads.length, b.t.host.db.get('SELECT 1 FROM transcript_again'), settled]).toEqual([1, undefined, [[id, 'Do som', 'Bom dia']]])
    } finally { await b.t.dispose() }
  })
  it.each(['the download is cancelled', 'the sound is deleted', 'the reading fails', 'the model is gone again'])('does not keep a summary waiting for a first part that will not come: %s', async (what) => {
    const a = await meeting(), { id } = await a.t.client(notesContract).create({})
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir), settled: string[] = []
    let fail: (e: Error) => void = () => undefined
    try {
      b.t.host.bus.on('recording.settled', ({ noteId }) => { settled.push(noteId) })
      b.sound.until = new Promise((_, no) => { fail = no })
      b.sound.until.catch(() => undefined)
      await b.r.start({ noteId: id }); b.say(); await b.r.stop()
      if (what === 'the download is cancelled') b.giveUp()
      else {
        b.arrive()
        await vi.waitFor(async () => expect([await b.text(id), b.reads.length]).toEqual([['Bom dia'], 1]))
        await quiet()
        expect(settled).toEqual([])
        if (what === 'the sound is deleted') await b.r.removeSound({ noteId: id })
        else fail(new AppError(what === 'the reading fails' ? 'speech_failed' : 'speech_no_model', 'x'))
      }
      await vi.waitFor(() => expect(settled).toEqual([id]))
      await quiet()
      // told once, and what failed is not tried for ever
      expect([settled, b.reads.length]).toEqual([[id], what === 'the download is cancelled' ? 0 : 1])
    } finally { fail(new Error('over')); await b.t.dispose() }
  })
  it.each(['is there', 'failed', 'was cut off by the trash'])('goes next when a reading that the person asked for %s', async (how) => {
    const a = await meeting(), notes = a.t.client(notesContract), other = (await notes.create({})).id, { id } = await notes.create({})
    a.t.host.settings.set('recording.keepSound', true)
    a.arrive()
    await a.r.start({ noteId: other }); a.say(); await a.r.stop()
    a.t.host.settings.set('recording.keepSound', false)
    Object.assign(a.now, { coming: true, here: null })
    await a.r.start({ noteId: id }); a.say()
    await a.t.host.stop()
    const b = await meeting(a.t.dir)
    try {
      let go: () => void = () => undefined, fail: (e: Error) => void = () => undefined
      b.sound.until = new Promise((ok, no) => { go = ok; fail = no })
      b.sound.until.catch(() => undefined)
      await b.t.client(againContract).start({ noteId: other, engine: 'local', model: 'balanced', language: 'pt' })
      await vi.waitFor(() => expect(b.reads).toHaveLength(1))
      b.arrive(); await quiet()
      expect(b.reads).toHaveLength(1)
      b.sound.until = Promise.resolve()
      if (how === 'is there') go(); else if (how === 'failed') fail(new AppError('speech_failed', 'x')); else await b.t.client(notesContract).trash({ ids: [other] })
      await vi.waitFor(async () => expect([await b.text(id), await b.r.sound({ noteId: id })]).toEqual([['Do som'], []]))
      go()
    } finally { await b.t.dispose() }
  })
  it('brings back nothing that the person deleted, and says nothing twice', async () => {
    const m = await meeting()
    try {
      const ids: string[] = [], owe = () => m.t.host.db.run("UPDATE attachments SET meta = json_set(meta, '$.owed', json('true'))")
      m.t.host.settings.set('recording.keepSound', true)
      m.arrive()
      for (let i = 0; i < 3; i++) {
        const { id } = await m.t.client(notesContract).create({})
        ids.push(id)
        await m.r.start({ noteId: id }); m.say(); await m.r.stop()
        await vi.waitFor(async () => expect(await m.text(id)).toEqual(['Bom dia']))
      }
      const [one, all, untouched] = ids as [string, string, string]
      m.t.host.settings.set('recording.keepSound', false)
      owe()
      await m.r.removeLines({ noteId: one, ids: (await m.r.transcript({ noteId: one })).map((l) => l.id) })
      await m.r.removeLines({ noteId: all })
      const before = await m.r.transcript({ noteId: untouched })
      m.arrive()
      await vi.waitFor(async () => expect(await Promise.all(ids.map(async (noteId) => (await m.r.sound({ noteId })).length))).toEqual([0, 0, 0]))
      expect([await m.text(one), await m.text(all), await m.r.transcript({ noteId: untouched })]).toEqual([[], [], before])
      // they took the words out themselves: that needs no explanation
      expect([await m.r.wordless({ noteId: one }), await m.r.wordless({ noteId: all })]).toEqual([null, null])
    } finally { await m.t.dispose() }
  })
  it('stops waiting at once when the download is cancelled, before the end of the recording or after it', async () => {
    for (const after of [true, false]) {
      const m = await meeting()
      try {
        const { id } = await m.t.client(notesContract).create({}), busy = () => m.t.host.ctx('test').use('recording').busy()
        await m.r.start({ noteId: id }); m.say()
        if (!after) m.giveUp()
        const from = Date.now()
        await m.r.stop()
        expect(Date.now() - from).toBeLessThan(5000)
        if (after) { expect([(await m.r.state()).writing, busy()]).toEqual([[id], true]); m.giveUp() }
        await vi.waitFor(async () => expect([(await m.r.state()).writing, busy(), await m.r.wordless({ noteId: id }), (await m.r.sound({ noteId: id })).length]).toEqual([[], false, 'unread', 1]))
        expect(m.t.sent.filter((s) => s.channel === 'recording:wordsLost')).toEqual([])
        // the person gets a model after all
        m.arrive()
        await vi.waitFor(async () => expect([await m.text(id), await m.r.sound({ noteId: id })]).toEqual([['Do som'], []]))
      } finally { await m.t.dispose() }
    }
  })
  it('keeps the sound for good when the person asked for that', async () => {
    const m = await meeting()
    try {
      const { id } = await m.t.client(notesContract).create({})
      await m.r.start({ noteId: id }); m.say()
      m.t.host.settings.set('recording.keepSound', true)
      await m.r.stop()
      m.arrive()
      await vi.waitFor(async () => expect(await m.text(id)).toEqual(['Bom dia']))
      await new Promise((done) => setTimeout(done, 50))
      expect([(await m.r.sound({ noteId: id })).length, m.reads]).toEqual([1, []])
    } finally { await m.t.dispose() }
  })
})
