import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ElectronSource, type SoundAccess } from '@main/modules/recording/capture'
import type { CaptureOrder } from '@shared/contracts/capture'

/** A hidden window whose answers the test decides, and what it was asked. */
const fake = vi.hoisted(() => ({ windows: 0, calls: [] as string[], answer: (_call: string): unknown => null }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class BrowserWindow {
    events = new EventEmitter()
    webContents = Object.assign(this.events, { id: 1, executeJavaScript: async (code: string) => {
      const call = /window\.acaiCapture\.(.+)/.exec(code)?.[1]
      if (!call || code.startsWith('new Promise') || call === 'ready') return true
      fake.calls.push(call)
      return fake.answer(call.split('(')[0]!)
    } })
    constructor() { fake.windows++ }
    async loadFile() { setTimeout(() => this.events.emit('did-finish-load'), 5) }
    isDestroyed() { return false }
    destroy() {}
  }
  const s = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {} }
  return { BrowserWindow, app: {}, nativeTheme: {}, shell: {}, session: { fromPartition: () => s }, powerSaveBlocker: { start: () => 1, stop() {} } }
})
const never = () => new Promise<never>(() => undefined)
const log = { info() {}, warn() {}, error() {}, debug() {} } as never
const hearing = () => ({ frame: vi.fn(), problem: vi.fn(), ended: vi.fn() })
type Known = ReturnType<SoundAccess['computer']>
let mic: ReturnType<SoundAccess['mic']>, known: Known, hearsComputer: boolean, asked: number, answerMic: () => Promise<boolean>, system: boolean
const make = () => new ElectronSource(() => ({ microphone: 'default', name: '', system, echo: true }), log, {
  mic: () => mic, askMic: () => { asked++; return answerMic() }, get hearsComputer() { return hearsComputer }, computer: () => known, setComputer: (k) => { known = k },
})
/** the orders the window was given */
const orders = (call: 'open' | 'change'): CaptureOrder[] => fake.calls.filter((c) => c.startsWith(`${call}(`)).map((c) => JSON.parse(c.slice(call.length + 1, -1)) as CaptureOrder)
const quiet = () => new Int16Array(1600), voice = () => new Int16Array(1600).fill(50)

beforeEach(() => {
  vi.useFakeTimers()
  fake.windows = 0; fake.calls = []; fake.answer = (call) => call === 'open' ? { mic: null, system: null } : null
  mic = 'granted'; known = 'heard'; hearsComputer = true; asked = 0; system = true
  answerMic = async () => { mic = 'granted'; return true }
})
afterEach(() => { vi.useRealTimers() })
const opened = async (source: ElectronSource, on = hearing()) => { const o = source.open(on); await vi.advanceTimersByTimeAsync(100); return { stream: await o, on } }

describe('hearing on a Mac', () => {
  it('asks about the microphone before anything is opened, and only when it was never answered', async () => {
    await (await opened(make())).stream.close()
    expect(asked).toBe(0)
    mic = 'unasked'; fake.windows = 0
    let yes = (): void => {}
    answerMic = () => new Promise((done) => { yes = () => { mic = 'granted'; done(true) } })
    const start = make().open(hearing())
    await vi.advanceTimersByTimeAsync(20_000)
    expect([asked, fake.windows]).toEqual([1, 0])
    yes()
    await vi.advanceTimersByTimeAsync(100)
    await start
    expect(orders('open').at(-1)?.mac).toEqual({ sure: true, mic: null, system: null })
  })
  it('says that the question is still open, instead of waiting for ever', async () => {
    mic = 'unasked'; answerMic = never
    const failed = expect(make().open(hearing())).rejects.toMatchObject({ code: 'mic_asking' })
    await vi.advanceTimersByTimeAsync(46_000)
    await failed
    expect(fake.windows).toBe(0)
  })
  it('stops waiting for the answer when the start is cancelled', async () => {
    mic = 'unasked'; answerMic = never
    const cancel = new AbortController(), failed = expect(make().open(hearing(), cancel.signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(100)
    cancel.abort()
    await failed
    expect(fake.windows).toBe(0)
  })
  it('records the computer alone without the microphone, and nothing at all without both', async () => {
    mic = 'denied'
    fake.answer = (call) => call === 'open' ? { mic: 'denied', system: null } : null
    const { on } = await opened(make())
    expect(orders('open')[0]?.mac).toMatchObject({ mic: 'denied', system: null })
    expect(on.problem.mock.calls).toEqual([['mic', 'mic_denied']])
    for (const without of ['switched off', 'too old']) {
      system = without !== 'switched off'; hearsComputer = without !== 'too old'
      await expect(make().open(hearing())).rejects.toMatchObject({ code: 'mic_denied' })
    }
    // a no to the question is the same
    mic = 'unasked'; system = false; answerMic = async () => { mic = 'denied'; return false }
    await expect(make().open(hearing())).rejects.toMatchObject({ code: 'mic_denied' })
    expect(asked).toBe(1)
  })
  it('does not ask an old macOS for the computer, and says why', async () => {
    hearsComputer = false
    fake.answer = (call) => call === 'open' ? { mic: null, system: 'old' } : null
    const { on } = await opened(make())
    expect(orders('open')[0]?.mac).toMatchObject({ mic: null, system: 'old' })
    expect(on.problem.mock.calls).toEqual([['system', 'system_old']])
    expect(on.ended).not.toHaveBeenCalled()
  })
  it('goes on with the voice while macOS asks about the computer, and takes the echo out once it may', async () => {
    known = 'unknown'
    fake.answer = (call) => call === 'open' ? { mic: null, system: 'asking' } : null
    const source = make(), { on } = await opened(source)
    expect(orders('open')[0]?.mac?.sure).toBe(false)
    for (let i = 0; i < 300; i++) { source.frames({ mic: voice(), system: null, atMs: i * 100 }); await vi.advanceTimersByTimeAsync(100) }
    expect(on.problem.mock.calls).toEqual([['system', 'system_asking']])
    expect(fake.calls).toHaveLength(1)
    source.fault('system', null)
    await vi.advanceTimersByTimeAsync(10)
    expect(known).toBe('open')
    expect(orders('change').map((o) => o.mac?.sure)).toEqual([true])
    expect(on.problem.mock.calls.at(-1)).toEqual(['system', null])
  })
  it('keeps what is wrong when macOS says no, also after it had said yes', async () => {
    fake.answer = (call) => call === 'open' ? { mic: null, system: 'denied' } : null
    const { on } = await opened(make())
    expect(on.problem.mock.calls).toEqual([['system', 'system_denied']])
    expect(known).toBe('unknown')
  })
  it('warns when the computer was never heard, and never again once it was', async () => {
    known = 'open'
    const source = make(), { on, stream } = await opened(source), hear = async (pcm: () => Int16Array, seconds: number) => { for (let i = 0; i < seconds * 10; i++) { source.frames({ mic: voice(), system: pcm(), atMs: i * 100 }); await vi.advanceTimersByTimeAsync(100) } }
    await hear(quiet, 19)
    expect(on.problem).not.toHaveBeenCalled()
    await hear(quiet, 2)
    expect(on.problem.mock.calls).toEqual([['system', 'system_silent']])
    expect(known).toBe('open')
    await hear(voice, 1)
    expect(on.problem.mock.calls.at(-1)).toEqual(['system', null])
    expect(known).toBe('heard')
    await hear(quiet, 60)
    expect(on.problem).toHaveBeenCalledTimes(2)
    await stream.close()
    const next = await opened(source)
    await hear(quiet, 60)
    expect(next.on.problem).not.toHaveBeenCalled()
  })
  it('expects the question again after the system did not answer', async () => {
    const source = make()
    await opened(source)
    source.stuck()
    expect(known).toBe('unknown')
  })
  it('elsewhere nothing of this is asked, told or watched', async () => {
    const source = new ElectronSource(() => ({ microphone: 'default', name: '', system: true, echo: true }), log), { on } = await opened(source)
    for (let i = 0; i < 300; i++) { source.frames({ mic: voice(), system: quiet(), atMs: i * 100 }); await vi.advanceTimersByTimeAsync(100) }
    expect(orders('open')).toEqual([{ microphone: 'default', name: '', system: true, echo: true }])
    expect(on.problem).not.toHaveBeenCalled()
  })
})
