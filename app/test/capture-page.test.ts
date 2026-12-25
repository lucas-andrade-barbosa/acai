import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Capture as Page } from '../src/renderer/src/modules/recording/capture'

const order = { microphone: 'default', name: '', system: true, echo: true }

/** Devices that count how many are open, and how many are being opened at once. */
class Track extends EventTarget {
  readyState = 'live'
  constructor(readonly kind: string) { super(); live.add(this) }
  stop() { this.readyState = 'ended'; live.delete(this) }
  getSettings() { return { echoCancellation: echo ? 'all' : false } }
  applyConstraints() { return new Promise(() => undefined) }
}
class Stream {
  constructor(private tracks: Track[]) {}
  getTracks() { return this.tracks }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio') }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video') }
}
let echo: boolean, module: () => Promise<void>
let live: Set<Track>, contexts: number, opening: number, most: number, asked: number, told: string[]
let take: (kind: 'mic' | 'system') => Promise<Track[]>
let devices: EventTarget & { labels: string }
let capture: Page
/** how often main opens a side again */
let left: Record<'mic' | 'system', number>

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  left = { mic: 20, system: 20 }
  echo = true; module = async () => undefined
  live = new Set(); contexts = opening = most = asked = 0; told = []
  take = async (kind) => kind === 'mic' ? [new Track('audio')] : [new Track('audio'), new Track('video')]
  const open = (kind: 'mic' | 'system') => async () => {
    asked++; most = Math.max(most, ++opening)
    try { await new Promise((done) => setTimeout(done, 50)); return new Stream(await take(kind)) } finally { opening-- }
  }
  devices = Object.assign(new EventTarget(), {
    labels: 'first', getUserMedia: open('mic'), getDisplayMedia: open('system'),
    enumerateDevices: async () => ['audioinput', 'audiooutput'].map((kind) => ({ kind, deviceId: 'default', groupId: 'g', label: devices.labels })),
  })
  vi.stubGlobal('navigator', { mediaDevices: devices })
  vi.stubGlobal('MediaStream', Stream)
  vi.stubGlobal('AudioContext', class {
    state = 'running'; audioWorklet = { addModule: () => module() }
    constructor() { contexts++ }
    async resume() {}
    async close() { await Promise.resolve(); this.state = 'closed'; contexts-- }
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
  })
  vi.stubGlobal('AudioWorkletNode', class { port = { onmessage: null }; disconnect() {} })
  vi.stubGlobal('window', { acai: { invoke: async (channel: string, input: { side?: string; fault?: string | null }) => { told.push(`${channel}${input?.side ? `:${input.side}${channel === 'capture.fault' ? `:${input.fault}` : ''}` : ''}`); 
    if (channel !== 'capture.reopen') return { ok: true }
    const side = input!.side as 'mic' | 'system'
    if (left[side]-- <= 0) return { ok: true, value: false }
    await (side === 'mic' ? capture.openMic() : capture.openSystem())
    return { ok: true, value: true }
  } } })
  const { Capture } = await import('../src/renderer/src/modules/recording/capture')
  capture = new Capture()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const pass = <T>(work: Promise<T>, ms = 1000) => Promise.all([work, vi.advanceTimersByTimeAsync(ms)]).then(([v]) => v)

describe('the page that opens the devices', () => {
  it('opens one device at a time and lets go of everything', async () => {
    expect(await pass(capture.open(order))).toEqual({ mic: null, system: null })
    expect(most).toBe(1)
    expect(live.size).toBe(2) // the picture that came with the computer's sound is already gone
    await capture.close()
    expect([live.size, contexts]).toEqual([0, 0])
  })
  it('leaves nothing open after many quick starts and stops', async () => {
    for (let i = 0; i < 20; i++) {
      const opened = capture.open(order).catch(() => undefined)
      await vi.advanceTimersByTimeAsync(i * 7)
      await capture.close()
      await pass(opened)
    }
    await vi.advanceTimersByTimeAsync(60_000)
    expect([live.size, contexts, most]).toEqual([0, 0, 1])
  })
  it('asks for the default one when the devices have no id, as they do without a permission', async () => {
    const chosen: unknown[] = [], get = devices as unknown as { getUserMedia(o: { audio: { deviceId: unknown } }): Promise<unknown>; enumerateDevices(): Promise<unknown> }
    get.getUserMedia = async (o) => { chosen.push(o.audio.deviceId); throw new DOMException('no', o.audio.deviceId === 'default' ? 'NotAllowedError' : 'OverconstrainedError') }
    get.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: '', groupId: '', label: '' }]
    expect(await pass(capture.open(order))).toMatchObject({ mic: 'denied' })
    expect(chosen[0]).toBe('default')
  })
  it('lets go of a device that answers too late', async () => {
    let answer = (_: Track[]) => undefined as void
    take = (kind) => kind === 'mic' ? new Promise((done) => { answer = done }) : Promise.resolve([new Track('audio')])
    const opened = expect(capture.open(order)).rejects.toThrow('no answer')
    await vi.advanceTimersByTimeAsync(13_000)
    await opened
    // the other side is not asked for on top of it
    expect([asked, told]).toEqual([1, ['capture.stuck']])
    answer([new Track('audio')])
    await vi.advanceTimersByTimeAsync(10)
    expect([live.size, contexts]).toEqual([0, 0])
  })
  it('stops asking after a minute and says that it gave up', async () => {
    await pass(capture.open(order))
    take = () => Promise.reject(new DOMException('gone', 'NotReadableError'))
    for (const t of [...live]) { t.stop(); t.dispatchEvent(new Event('ended')) }
    await vi.advanceTimersByTimeAsync(120_000)
    expect(told).toContain('capture.fault:mic:busy')
    expect(told.at(-1)).toBe('capture.gaveUp')
    const before = asked
    await vi.advanceTimersByTimeAsync(600_000)
    expect(asked).toBe(before)
    expect(asked).toBeLessThanOrEqual(2 + 2 * 6)
  })
  it('gives up on a device that opens and dies, instead of opening it for ever', async () => {
    await pass(capture.open(order))
    const kill = () => { for (const t of [...live]) { t.stop(); t.dispatchEvent(new Event('ended')) } }
    const before = asked
    for (let i = 0; i < 1200; i++) { kill(); await vi.advanceTimersByTimeAsync(100) }
    expect(asked - before).toBeLessThanOrEqual(2 * 6)
    expect(told).toContain('capture.fault:mic:stopped')
    expect(told.at(-1)).toBe('capture.gaveUp')
    expect([live.size, most]).toEqual([0, 1])
  })
  it('asks once and no more when the system stops answering in the middle', async () => {
    await pass(capture.open(order))
    take = () => new Promise(() => undefined)
    for (const t of [...live]) { t.stop(); t.dispatchEvent(new Event('ended')) }
    await vi.advanceTimersByTimeAsync(3_600_000)
    devices.labels = 'other'; devices.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect([asked, opening, most]).toEqual([3, 1, 1])
    expect(told.filter((x) => x === 'capture.stuck')).toHaveLength(1)
  })
  it('gives up on a device that dies every 11 seconds for three hours', async () => {
    await pass(capture.open(order))
    for (let i = 0; i < 1000; i++) { for (const t of [...live]) { t.stop(); t.dispatchEvent(new Event('ended')) } devices.labels = `d${i}`; devices.dispatchEvent(new Event('devicechange')); await vi.advanceTimersByTimeAsync(11_000) }
    expect(asked).toBeLessThanOrEqual(2 + 2 * 20)
    expect(told).toContain('capture.fault:system:stopped')
    expect(told.at(-1)).toBe('capture.gaveUp')
    expect(live.size).toBe(0)
  })
  it('keeps a device that works when main opens nothing more', async () => {
    await pass(capture.open(order))
    left = { mic: 0, system: 0 }
    await vi.advanceTimersByTimeAsync(20_000)
    devices.labels = 'other'; devices.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect([live.size, asked]).toEqual([2, 2])
    expect(told).not.toContain('capture.fault:mic:stopped')
  })
  it('follows what the person changes while it listens', async () => {
    await pass(capture.open(order))
    const [mic] = [...live]
    await pass(capture.change({ ...order, system: false }))
    expect([[...live], asked, told.at(-1)]).toEqual([[mic], 2, 'capture.fault:system:null'])
    // neither the watchdog nor other devices bring it back
    capture.check('system')
    devices.labels = 'other'; devices.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect([live.size, asked]).toEqual([1, 3])
    await pass(capture.change(order))
    expect([live.size, asked]).toEqual([2, 4])
    const before = [...live]
    await pass(capture.change({ ...order, microphone: 'headset' }))
    expect([live.size, asked, before.filter((t) => live.has(t)).length]).toEqual([2, 5, 1])
    // turned off while it is still being opened
    await pass(capture.change({ ...order, system: false }))
    const on = capture.change(order), off = capture.change({ ...order, system: false })
    await pass(Promise.all([on, off]))
    expect([live.size, most]).toEqual([1, 1])
  })
  it("closes and opens the computer's sound however fast the changes come", async () => {
    await pass(capture.open(order))
    // both choices at once, and another one while the microphone opens
    const off = [capture.change({ ...order, microphone: 'headset', system: false })]
    // it does not wait for the microphone
    expect([...live].map((t) => t.kind)).toEqual(['audio'])
    await vi.advanceTimersByTimeAsync(5)
    off.push(capture.change({ ...order, microphone: 'headset', system: false, echo: false }))
    await pass(Promise.all(off))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(live.size).toBe(1)
    // and back on, the same way, without the watchdog
    const before = asked, on = [capture.change({ ...order, echo: false })]
    await vi.advanceTimersByTimeAsync(5)
    on.push(capture.change(order))
    await pass(Promise.all(on))
    expect([live.size, asked - before, most]).toEqual([2, 3, 1])
    // turned on and off again meanwhile
    await pass(capture.change({ ...order, system: false }))
    const both = [capture.change({ ...order, microphone: 'headset' })]
    await vi.advanceTimersByTimeAsync(5)
    both.push(capture.change({ ...order, system: false }))
    await pass(Promise.all(both))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(live.size).toBe(1)
  })
  it('finds the chosen microphone by its name when its id is a new one', async () => {
    const asked: unknown[] = [], get = devices as unknown as { getUserMedia(o: { audio: { deviceId: unknown } }): Promise<unknown>; enumerateDevices(): Promise<unknown> }
    const open = get.getUserMedia
    get.getUserMedia = (o) => { asked.push(o.audio.deviceId); return open(o) }
    get.enumerateDevices = async () => [['default', 'Padrão'], ['new-id', 'Fone']].map(([deviceId, label]) => ({ kind: 'audioinput', deviceId, groupId: 'g', label }))
    await pass(capture.open({ ...order, microphone: 'old-id', name: 'Fone' }))
    await pass(capture.open({ ...order, microphone: 'old-id', name: 'Outro' }))
    expect(asked).toEqual([{ exact: 'new-id' }, 'default'])
  })
  it('says when the system does not take out the echo', async () => {
    echo = false
    const set = vi.spyOn(Track.prototype, 'applyConstraints').mockResolvedValue(undefined)
    expect(await pass(capture.open(order))).toEqual({ mic: null, system: null, echoes: true })
    expect(await pass(capture.open({ ...order, echo: false }))).toEqual({ mic: null, system: null })
    set.mockRestore()
  })
  it('asks for the list of devices once, however many want it', async () => {
    const list = vi.spyOn(devices as unknown as { enumerateDevices(): Promise<unknown> }, 'enumerateDevices').mockReturnValue(new Promise(() => undefined))
    for (let i = 0; i < 5; i++) void capture.microphones()
    expect(list).toHaveBeenCalledTimes(1)
  })
  it('starts counting again once a device proved steady', async () => {
    await pass(capture.open(order))
    for (let i = 0; i < 10; i++) {
      for (const t of [...live]) { t.stop(); t.dispatchEvent(new Event('ended')) }
      await vi.advanceTimersByTimeAsync(12_000)
      expect(live.size).toBe(2)
    }
    expect(told).not.toContain('capture.fault:mic:stopped')
  })
  it('is not driven round by devices that change all the time', async () => {
    await pass(capture.open(order))
    const before = asked
    for (let i = 0; i < 100; i++) { devices.labels = `d${i}`; devices.dispatchEvent(new Event('devicechange')); await vi.advanceTimersByTimeAsync(600) }
    expect(asked - before).toBeLessThanOrEqual(2 * 7)
    expect([live.size, most]).toEqual([2, 1])
    // calm again: a new device is followed at once
    await vi.advanceTimersByTimeAsync(20_000)
    const calm = asked
    devices.labels = 'last'; devices.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked).toBe(calm + 2)
  })
  it('a start that was overtaken opens nothing', async () => {
    let loaded = () => undefined as void
    module = () => new Promise<void>((done) => { loaded = done })
    const first = capture.open(order).catch((e: DOMException) => e.name)
    await vi.advanceTimersByTimeAsync(10)
    module = async () => undefined
    const second = capture.open(order)
    await vi.advanceTimersByTimeAsync(10)
    loaded()
    await pass(second)
    expect(await first).toBe('AbortError')
    expect([live.size, contexts, asked]).toEqual([2, 1, 2])
  })
  it('lets go of a microphone whose setup never ends', async () => {
    echo = false
    const opened = expect(capture.open(order)).rejects.toThrow('no answer')
    await vi.advanceTimersByTimeAsync(13_000)
    await opened
    expect([live.size, contexts]).toEqual([0, 0])
  })
  it('opens a side again when main hears nothing from it', async () => {
    await pass(capture.open(order))
    capture.check('mic')
    expect(told.at(-1)).toBe('capture.fault:mic:lost')
    await vi.advanceTimersByTimeAsync(1000)
    expect(told.at(-1)).toBe('capture.fault:mic:null')
    expect(live.size).toBe(2)
  })
  it('follows a change of devices without opening one twice at once', async () => {
    await pass(capture.open(order))
    for (const label of ['second', 'third']) { devices.labels = label; devices.dispatchEvent(new Event('devicechange')); await vi.advanceTimersByTimeAsync(430) }
    await vi.advanceTimersByTimeAsync(2000)
    expect([live.size, most]).toEqual([2, 1])
    await capture.close()
    expect([live.size, contexts]).toEqual([0, 0])
  })
})

describe('the page on a Mac', () => {
  const mac = { sure: false, mic: null, system: null }
  /** what the microphone was asked to do about the echo */
  let echoes: unknown[]
  beforeEach(() => {
    echoes = []
    const get = devices as unknown as { getUserMedia(o: { audio: { echoCancellation: unknown } }): Promise<unknown> }, open = get.getUserMedia
    get.getUserMedia = (o) => { echoes.push(o.audio.echoCancellation); return open(o) }
  })
  const over = (): Track => { const t = new Track('audio'); t.stop(); return t }
  const slow = (ms: number, tracks: () => Track[]) => { take = async (kind) => { if (kind === 'mic') return [new Track('audio')]; await new Promise((done) => setTimeout(done, ms)); return tracks() } }

  it('goes on with the microphone while macOS asks about the computer', async () => {
    slow(40_000, () => [new Track('audio'), new Track('video')])
    expect(await pass(capture.open({ ...order, mac }), 5000)).toEqual({ mic: null, system: 'asking' })
    expect(told).toContain('capture.fault:system:asking')
    await vi.advanceTimersByTimeAsync(40_000)
    expect(told.at(-1)).toBe('capture.fault:system:null')
    expect(told).not.toContain('capture.stuck')
    // the echo is hearing the computer too, so it waits for the same answer
    expect(echoes).toEqual([true])
    await pass(capture.change({ ...order, mac: { ...mac, sure: true } }))
    expect(echoes).toEqual([true, 'all'])
    expect([live.size, most]).toEqual([2, 1])
    await capture.close()
    expect(live.size).toBe(0)
  })
  it('knows a no by the sound that is over as it comes, and does not ask again', async () => {
    take = async (kind) => kind === 'mic' ? [new Track('audio')] : [over()]
    expect(await pass(capture.open({ ...order, mac }))).toEqual({ mic: null, system: 'denied' })
    const before = asked
    await vi.advanceTimersByTimeAsync(600_000)
    expect(asked).toBe(before)
    expect(told).not.toContain('capture.gaveUp')
    expect(told.filter((x) => x.startsWith('capture.fault:system'))).toEqual(['capture.fault:system:denied'])
  })
  it('takes sound that ends as soon as it began for a no as well', async () => {
    await pass(capture.open({ ...order, mac }), 200)
    const system = [...live].at(-1)!
    system.stop(); system.dispatchEvent(new Event('ended'))
    const before = asked
    await vi.advanceTimersByTimeAsync(600_000)
    expect([told.at(-1), asked]).toEqual(['capture.fault:system:denied', before])
  })
  it('keeps the microphone when the question is never answered', async () => {
    take = (kind) => kind === 'mic' ? Promise.resolve([new Track('audio')]) : new Promise(() => undefined)
    await pass(capture.open({ ...order, mac }), 5000)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(told).not.toContain('capture.stuck')
    expect([told.at(-1), live.size]).toEqual(['capture.fault:system:stopped', 1])
  })
  it('does not open what macOS forbids or is too old for', async () => {
    expect(await pass(capture.open({ ...order, mac: { ...mac, system: 'old' } }))).toEqual({ mic: null, system: 'old' })
    expect(asked).toBe(1)
    expect(await pass(capture.open({ ...order, mac: { ...mac, mic: 'denied' } }))).toEqual({ mic: 'denied', system: null })
    expect(asked).toBe(2)
    await vi.advanceTimersByTimeAsync(600_000)
    expect([asked, told.includes('capture.gaveUp')]).toEqual([2, false])
  })
  it('ends when neither side can be heard any more', async () => {
    slow(20_000, () => [over()])
    expect(await pass(capture.open({ ...order, mac: { ...mac, mic: 'denied' } }), 5000)).toEqual({ mic: 'denied', system: 'asking' })
    expect(told).not.toContain('capture.gaveUp')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(told.at(-1)).toBe('capture.gaveUp')
  })
  it('opens the microphone without taking out the computer when macOS does not do both', async () => {
    const plain = take
    let first = true
    take = async (kind) => { if (kind === 'mic' && first) { first = false; throw new DOMException('no', 'NotReadableError') } return plain(kind) }
    expect(await pass(capture.open({ ...order, mac: { ...mac, sure: true } }))).toEqual({ mic: null, system: null, echoes: true })
    expect(echoes).toEqual(['all', true])
    expect(live.size).toBe(2)
  })
  it('still gives up a device that does not answer once the question is settled', async () => {
    take = (kind) => kind === 'mic' ? Promise.resolve([new Track('audio')]) : new Promise(() => undefined)
    const opened = expect(capture.open({ ...order, mac: { ...mac, sure: true } })).rejects.toThrow('no answer')
    await vi.advanceTimersByTimeAsync(13_000)
    await opened
    expect(told).toContain('capture.stuck')
  })
})
