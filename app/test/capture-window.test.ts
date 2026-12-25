import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { ElectronSource } from '@main/modules/recording/capture'
import { notesContract } from '@shared/contracts/notes'
import { recordingContract } from '@shared/contracts/recording'
import { testHost } from './helpers'

/** Hidden windows whose answers the test decides. */
const fake = vi.hoisted(() => ({ windows: [] as { destroyed: boolean; calls: string[]; emit(name: string, ...a: unknown[]): void }[], loads: true, awake: 0, session: {} as Record<string, (...a: unknown[]) => unknown>, power: { on(_n: string, _f: () => void): void {}, off(): void {}, emit(_n: string): void {} }, answer: (_call: string): unknown => null }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class BrowserWindow {
    destroyed = false; calls: string[] = []; events = new EventEmitter()
    webContents = Object.assign(this.events, { id: fake.windows.length + 1, executeJavaScript: async (code: string) => {
      const call = /window\.acaiCapture\.(\w+)/.exec(code)?.[1]
      if (!call || code.startsWith('new Promise')) return true
      this.calls.push(call)
      return fake.answer(call)
    } })
    constructor() { fake.windows.push(Object.assign(this, { emit: (name: string, ...a: unknown[]) => { this.events.emit(name, ...a) } })) }
    async loadFile() { if (fake.loads) setTimeout(() => this.events.emit('did-finish-load'), 5) }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
  }
  const s = Object.fromEntries(['setPermissionRequestHandler', 'setPermissionCheckHandler', 'setDisplayMediaRequestHandler'].map((k) => [k, (f: () => unknown) => { fake.session[k] = f }]))
  fake.power = new EventEmitter() as never
  return { BrowserWindow, app: {}, nativeTheme: {}, shell: {}, powerMonitor: fake.power, session: { fromPartition: () => s }, powerSaveBlocker: { start: () => { fake.awake++; return 1 }, stop: () => { fake.awake-- } } }
})
const never = () => new Promise<never>(() => undefined)
const log = { info() {}, warn() {}, error() {}, debug() {} } as never
const hearing = () => ({ frame: vi.fn(), problem: vi.fn(), ended: vi.fn() })
const make = () => new ElectronSource(() => ({ microphone: 'default', name: '', system: true, echo: true }), log)
const open = () => fake.windows.filter((w) => !w.destroyed).length

beforeEach(() => { vi.useFakeTimers(); fake.windows.length = 0; fake.loads = true; fake.awake = 0; fake.answer = (call) => call === 'open' ? { mic: null, system: null } : null })
afterEach(() => { vi.useRealTimers() })

describe('the hidden window that opens the devices', () => {
  it('is ended when it never loads or never answers', async () => {
    for (const stuck of ['load', 'open']) {
      if (stuck === 'load') fake.loads = false
      else { fake.loads = true; fake.answer = (call) => call === 'open' ? never() : null }
      const failed = expect(make().open(hearing())).rejects.toMatchObject({ code: 'sound_stuck' })
      await vi.advanceTimersByTimeAsync(36_000)
      await failed
      expect([open(), fake.awake]).toEqual([0, 0])
    }
  })
  it('is ended at once when the start is cancelled, and the next start works', async () => {
    fake.answer = (call) => call === 'open' ? never() : null
    const source = make(), cancel = new AbortController(), failed = expect(source.open(hearing(), cancel.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(100)
    cancel.abort()
    await failed
    expect([open(), fake.awake]).toEqual([0, 0])
    fake.answer = (call) => call === 'open' ? { mic: null, system: null } : null
    const again = source.open(hearing())
    await vi.advanceTimersByTimeAsync(100)
    await again
    expect(open()).toBe(1)
  })
  it('a start right after a stop waits for the devices to be free', async () => {
    const source = make(), first = source.open(hearing())
    await vi.advanceTimersByTimeAsync(100)
    fake.answer = (call) => call === 'close' ? never() : { mic: null, system: null }
    const closed = (await first).close(), second = source.open(hearing())
    await vi.advanceTimersByTimeAsync(1000)
    expect(fake.windows[0]!.calls.filter((c) => c === 'open')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3000)
    await Promise.all([closed, second])
    // the one that did not let go is gone; the new one is alive and stays so
    for (let i = 0; i < 100; i++) { source.frames({ mic: new Int16Array(1600).fill(50), system: new Int16Array(1600), atMs: i * 100 }); await vi.advanceTimersByTimeAsync(100) }
    expect(fake.windows.map((w) => w.destroyed)).toEqual([true, false])
  })
  it('comes back after a crash, and says so when it cannot', async () => {
    const on = hearing(), opened = make().open(on)
    await vi.advanceTimersByTimeAsync(100)
    await opened
    vi.clearAllMocks()
    fake.windows[0]!.emit('render-process-gone', {}, { reason: 'crashed' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(on.problem.mock.calls).toEqual([['mic', 'mic_lost'], ['system', 'system_lost'], ['mic', null], ['system', null]])
    expect([open(), fake.windows.length]).toEqual([1, 2])
    fake.loads = false
    fake.windows[1]!.emit('render-process-gone', {}, { reason: 'crashed' })
    await vi.advanceTimersByTimeAsync(240_000)
    expect(on.ended.mock.calls).toEqual([['sound_stuck']])
    expect(fake.windows).toHaveLength(3)
    expect(open()).toBe(0)
  })
  it('gives up on crashes for the whole recording, however far apart', async () => {
    const on = hearing(), opened = make().open(on)
    await vi.advanceTimersByTimeAsync(100)
    await opened
    for (let i = 0; i < 20 && open(); i++) { fake.windows.at(-1)!.emit('render-process-gone', {}, { reason: 'crashed' }); for (let s = 0; s < 4; s++) await vi.advanceTimersByTimeAsync(1000) }
    expect([fake.windows.length, open(), on.ended.mock.calls]).toEqual([6, 0, [['mic_lost']]])
  })
  it('ends the window and tells once when the system does not answer, and does not try again by itself', async () => {
    const on = hearing(), source = make(), opened = source.open(on)
    await vi.advanceTimersByTimeAsync(100)
    const stream = await opened
    source.stuck()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect([fake.windows.length, open(), on.ended.mock.calls]).toEqual([1, 0, [['sound_stuck']]])
    await stream.close()
    // the person may
    const again = source.open(hearing())
    await vi.advanceTimersByTimeAsync(100)
    await again
    expect([fake.windows.length, open()]).toEqual([2, 1])
  })
  it('a list of microphones that never comes does not end a recording', async () => {
    fake.answer = (call) => call === 'microphones' ? never() : { mic: null, system: null }
    const on = hearing(), source = make(), opened = source.open(on), pcm = new Int16Array(1600).fill(50)
    await vi.advanceTimersByTimeAsync(100)
    await opened
    const list = expect(source.microphones()).rejects.toMatchObject({ code: 'sound_stuck' })
    for (let t = 0; t < 15_000; t += 100) { source.frames({ mic: pcm, system: pcm, atMs: t }); await vi.advanceTimersByTimeAsync(100) }
    await list
    expect([open(), fake.windows.length, on.ended.mock.calls]).toEqual([1, 1, []])
  })
  it('opens a side again at most 20 times in a recording, also across a crash', async () => {
    const source = make(), opened = source.open(hearing())
    await vi.advanceTimersByTimeAsync(100)
    const stream = await opened
    for (let i = 0; i < 15; i++) expect(await source.reopen('mic')).toBe(true)
    fake.windows[0]!.emit('render-process-gone', {}, { reason: 'crashed' })
    await vi.advanceTimersByTimeAsync(1000)
    expect((await Promise.all(Array.from({ length: 10 }, () => source.reopen('mic')))).filter(Boolean)).toHaveLength(5)
    expect(await source.reopen('system')).toBe(true)
    await stream.close()
    const next = source.open(hearing())
    await vi.advanceTimersByTimeAsync(100)
    await next
    expect(await source.reopen('mic')).toBe(true)
  })
  it('leaves a side alone that has just come back, whenever that is', async () => {
    const pcm = new Int16Array(1600).fill(50)
    for (let i = 0; i < 20; i++) {
      fake.windows.length = 0
      const source = make(), opened = source.open(hearing())
      await vi.advanceTimersByTimeAsync(100)
      const stream = await opened
      const run = async (ms: number, mic: Int16Array | null) => { for (let t = 0; t < ms; t += 100) { source.frames({ mic, system: pcm, atMs: t }); await vi.advanceTimersByTimeAsync(100) } }
      source.fault('mic', 'lost')
      await run(8000 + i * 100, null)
      source.fault('mic', null)
      await run(3000, null) // a slow device takes a moment to deliver
      await run(8000, pcm)
      expect(fake.windows[0]!.calls).toEqual(['ready', 'open'])
      await stream.close()
    }
  })
  it('tells the window what the person changes, also when that happens while it opens', async () => {
    const order = { microphone: 'default', name: '', system: true, echo: true }, source = new ElectronSource(() => ({ ...order }), log)
    await source.change()
    const opened = source.open(hearing())
    await vi.advanceTimersByTimeAsync(2)
    await vi.waitFor(() => expect(fake.windows[0]!.calls).toContain('ready'))
    await vi.advanceTimersByTimeAsync(100)
    await opened
    await source.change()
    expect(fake.windows[0]!.calls).toEqual(['ready', 'open'])
    order.system = false
    await source.change()
    await source.change()
    expect(fake.windows[0]!.calls).toEqual(['ready', 'open', 'change'])
    // changed while a crashed window comes back
    fake.answer = (call) => { if (call === 'open') order.system = true; return { mic: null, system: null } }
    fake.windows[0]!.emit('render-process-gone', {}, { reason: 'crashed' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(fake.windows[1]!.calls).toEqual(['ready', 'open', 'change'])
  })
  it('a stop while it comes back leaves nothing open', async () => {
    for (const wait of [100, 502, 510]) {
      fake.windows.length = 0
      const source = make(), opened = source.open(hearing())
      await vi.advanceTimersByTimeAsync(100)
      const stream = await opened
      fake.windows[0]!.emit('render-process-gone', {}, { reason: 'crashed' })
      await vi.advanceTimersByTimeAsync(wait)
      const closed = stream.close()
      await vi.advanceTimersByTimeAsync(5000)
      await closed
      // whatever was asked, the last word is to close
      for (const w of fake.windows) if (!w.destroyed && w.calls.length) expect(w.calls.at(-1)).toBe('close')
      await vi.advanceTimersByTimeAsync(60_000)
      expect([open(), fake.awake]).toEqual([0, 0])
    }
  })
  it('notices that sound stopped arriving, on one side or on both', async () => {
    const on = hearing(), source = make(), opened = source.open(on), pcm = new Int16Array(1600).fill(50)
    await vi.advanceTimersByTimeAsync(100)
    await opened
    const run = async (ms: number, f: { mic: Int16Array | null; system: Int16Array | null }) => { for (let t = 0; t < ms; t += 100) { source.frames({ ...f, atMs: t }); await vi.advanceTimersByTimeAsync(100) } }
    await run(20_000, { mic: pcm, system: pcm })
    expect(fake.windows[0]!.calls).toEqual(['ready', 'open'])
    await run(7000, { mic: null, system: pcm })
    expect(fake.windows[0]!.calls).toEqual(['ready', 'open', 'check'])
    // now nothing at all: the window starts again, and the person is told meanwhile
    await vi.advanceTimersByTimeAsync(6100)
    expect(on.problem).toHaveBeenCalledWith('mic', 'mic_lost')
    await vi.advanceTimersByTimeAsync(1000)
    expect(on.problem.mock.lastCall).toEqual(['system', null])
    expect([open(), fake.windows.length]).toEqual([1, 2])
    void (await opened).close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(open()).toBe(0)
  })
  it('may use sound only: no camera, and never the real screen', async () => {
    void make().open(hearing())
    await vi.advanceTimersByTimeAsync(100)
    const ask = (permission: string, details: object = {}) => { let ok: unknown; fake.session.setPermissionRequestHandler!(null, permission, (v: unknown) => { ok = v }, details); return ok }
    expect([ask('media', { mediaTypes: ['audio'] }), ask('display-capture')]).toEqual([true, true])
    expect([ask('media', { mediaTypes: ['video'] }), ask('media', { mediaTypes: ['audio', 'video'] }), ask('geolocation'), ask('notifications')]).toEqual([false, false, false, false])
    expect(['audio', 'video'].map((mediaType) => fake.session.setPermissionCheckHandler!(null, 'media', '', { mediaType }))).toEqual([true, false])
    const given: unknown[] = []
    fake.session.setDisplayMediaRequestHandler!({ frame: 'page' }, (v: unknown) => given.push(v))
    fake.session.setDisplayMediaRequestHandler!({ frame: null }, (v: unknown) => given.push(v))
    expect(given).toEqual([{ video: 'page', audio: 'loopback' }, null])
  })
  it('the computer going to sleep ends the recording', async () => {
    vi.useRealTimers()
    const t = testHost([notes, recording]), why: string[] = []
    try {
      await t.host.start()
      t.host.bus.on('recording.stopped', (e) => { why.push(e.reason) })
      const note = await t.client(notesContract).create({}), rec = t.client(recordingContract)
      await rec.start({ noteId: note.id })
      fake.power.emit('suspend')
      await vi.waitFor(() => expect(why).toEqual(['sleep']))
      expect((await rec.state()).state).toBe('idle')
    } finally { await t.dispose() }
  })
})
