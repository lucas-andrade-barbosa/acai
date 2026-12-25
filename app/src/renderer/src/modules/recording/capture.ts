import { captureContract, type CaptureFault, type CaptureOrder, type CaptureResult, type Microphone } from '@shared/contracts/capture'
import { client } from '../../core/api'
import tapUrl from './tap.worklet.js?url&no-inline'

const main = client(captureContract)
type Side = 'mic' | 'system'
interface Open { stream: MediaStream; node: MediaStreamAudioSourceNode; /** which device it is, to notice when another one takes over */ device: string }

const faultOf = (e: unknown): CaptureFault => {
  const name = (e as DOMException).name
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : name === 'NotReadableError' || name === 'AbortError' ? 'busy' : 'lost'
}
let listing: Promise<MediaDeviceInfo[]> | null = null
/** Everyone who asks while a list is on its way gets that one, so that questions never pile up. */
const devices = (kind: MediaDeviceKind) => (listing ??= navigator.mediaDevices.enumerateDevices().finally(() => { listing = null })).then((all) => all.filter((d) => d.kind === kind))
/** The real device behind an id. `default` stands for whichever one the system prefers now. */
async function deviceKey(kind: MediaDeviceKind, id: string, name = ''): Promise<{ id: string; key: string }> {
  const all = await devices(kind)
  const found = all.find((d) => d.deviceId === id) ?? (name ? all.find((d) => d.label === name) : undefined) ?? all.find((d) => d.deviceId === 'default') ?? all[0]
  // without a permission the devices have no id: ask for the default one, so that the answer says "denied"
  return { id: found?.deviceId || 'default', key: found ? `${found.groupId}|${found.label}` : '' }
}

/** Six more tries in about a minute; after that only a change of devices starts again. */
const WAITS = [500, 1000, 3000, 8000, 15_000, 30_000]
/** A request cannot be taken back. After this long the whole window is given up, and nothing asks again by itself. */
const ANSWER_MS = 12_000
/** a device that stays this long is a good one, and its next loss starts counting afresh */
const STEADY_MS = 10_000

/**
 * Runs in the hidden window. Keeps both sides open while the person changes devices.
 * Devices are opened one at a time, are not asked for ever, and are free again when `close` returns.
 * Main counts how often they are opened again and has the last word.
 */
export class Capture {
  private context: AudioContext | null = null
  private tap: AudioWorkletNode | null = null
  private open_: Partial<Record<Side, Open>> = {}
  private order: CaptureOrder | null = null
  private retry: Partial<Record<Side, ReturnType<typeof setTimeout>>> = {}
  private tries: Record<Side, number> = { mic: 0, system: 0 }
  /** the computer's sound was turned on and nobody has opened it yet */
  private owed = false
  /** sides that main will not open again in this recording */
  private spent = new Set<Side>()
  /** the system was asked to take out the echo and does not */
  private echoes = false
  private steady: Partial<Record<Side, ReturnType<typeof setTimeout>>> = {}
  /** sides being opened right now, and those whose device changed meanwhile */
  private busy = new Map<Side, AudioContext>()
  private changed = new Set<Side>()
  /** lets go of what is being opened */
  private letGo = new Set<() => void>()
  /** the devices had been left alone for a while before they changed */
  private calm = false
  private eventAt = -Infinity
  private last: Record<Side, number> = { mic: -Infinity, system: -Infinity }
  private settle: ReturnType<typeof setTimeout> | undefined
  private line: Promise<unknown> = Promise.resolve()

  constructor() { navigator.mediaDevices.addEventListener('devicechange', () => {
    const now = performance.now()
    if (now - this.eventAt > STEADY_MS) this.calm = true
    this.eventAt = now
    this.look()
  }) }

  async microphones(): Promise<Microphone[]> { return (await devices('audioinput')).map((d) => ({ id: d.deviceId, label: d.label })) }

  async open(order: CaptureOrder): Promise<CaptureResult> {
    do await this.close(); while (this.context)
    this.order = order
    let context: AudioContext | null = null
    /** a stop or another start came while this one waited */
    const still = (): void => { if (this.context !== context) throw new DOMException('no longer wanted', 'AbortError') }
    try {
      // no output device is needed to listen; both sides share this clock
      context = this.context = new AudioContext({ sampleRate: 16_000, sinkId: { type: 'none' } } as AudioContextOptions)
      await context.audioWorklet.addModule(tapUrl)
      still()
      this.tap = new AudioWorkletNode(context, 'acai-tap', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
      this.tap.port.onmessage = (e: MessageEvent<{ block: [Int16Array | null, Int16Array | null]; atMs: number }>) => { void main.frames({ mic: e.data.block[0], system: e.data.block[1], atMs: e.data.atMs }) }
      await context.resume()
      still()
      const mic = await this.openMic()
      const system = order.system ? await this.openSystem() : null
      still()
      return { mic, system, ...(this.echoes && !mic ? { echoes: true } : {}) }
    } catch (e) { if (this.context === context) await this.close(); throw e }
  }
  async close(): Promise<void> {
    this.order = null
    clearTimeout(this.settle)
    for (const side of ['mic', 'system'] as const) { this.drop(side); clearTimeout(this.retry[side]); delete this.retry[side]; this.tries[side] = 0; this.last[side] = -Infinity }
    this.owed = false
    this.changed.clear()
    this.spent.clear()
    for (const free of this.letGo) free()
    if (this.tap) { this.tap.port.onmessage = null; this.tap.disconnect() }
    const context = this.context
    this.context = this.tap = null
    if (context && context.state !== 'closed') await context.close()
  }

  /** The person chose something else while it listens. Called by main, as opening the computer's sound asks for a click. */
  async change(order: CaptureOrder): Promise<void> {
    const before = this.order
    if (!before) return
    this.order = order
    // at once: opening a microphone can take long, and another change may come meanwhile
    if (before.system && !order.system) { this.fresh('system'); this.drop('system'); void main.fault({ side: 'system', fault: null }) }
    if (order.system !== before.system) this.owed = order.system
    if (order.microphone !== before.microphone || order.echo !== before.echo) { this.fresh('mic'); await this.openMic() }
    // the last change opens it, also when an earlier one asked for it
    if (this.order !== order || !this.owed) return
    this.owed = false
    this.fresh('system')
    await this.openSystem()
  }
  private fresh(side: Side): void {
    clearTimeout(this.retry[side])
    delete this.retry[side]
    this.tries[side] = 0
    this.spent.delete(side)
  }
  private wanted(side: Side): boolean { return !!this.order && (side === 'mic' || this.order.system) }

  openMic(): Promise<CaptureFault | null> {
    return this.connect('mic', async (order, hold) => {
      const { id, key } = await deviceKey('audioinput', order.microphone, order.name)
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: id === 'default' ? 'default' : { exact: id }, noiseSuppression: false, autoGainControl: true,
        // `all`: the call plays in another program, so what must be taken out is everything the computer plays
        echoCancellation: (order.echo ? 'all' : false) as boolean } })
      hold(stream)
      const track = stream.getAudioTracks()[0]!
      if (order.echo && !track.getSettings().echoCancellation) await track.applyConstraints({ echoCancellation: true }).catch(() => undefined)
      this.echoes = order.echo && !track.getSettings().echoCancellation
      return { stream, key }
    })
  }
  openSystem(): Promise<CaptureFault | null> {
    return this.connect('system', async (_order, hold) => {
      const { key } = await deviceKey('audiooutput', 'default')
      const both = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      hold(both)
      for (const t of both.getVideoTracks()) t.stop()
      const sound = both.getAudioTracks()
      if (!sound.length) throw new DOMException('no sound', 'NotFoundError')
      return { stream: new MediaStream(sound), key }
    })
  }

  /** One device at a time, whoever asks. */
  private connect(side: Side, get: (order: CaptureOrder, hold: (s: MediaStream) => void) => Promise<{ stream: MediaStream; key: string }>): Promise<CaptureFault | null> {
    const context = this.context
    if (context) this.busy.set(side, context)
    const next = this.line.then(async () => {
      const order = this.order
      // a recording that ended while this was waiting wants nothing any more
      if (!order || !context || this.context !== context || !this.wanted(side)) return null
      // everything that opens on the way is let go of, unless it ends up in use
      const held: MediaStream[] = []
      let wanted = true
      const free = (): void => { wanted = false; for (const s of held.splice(0)) for (const t of s.getTracks()) t.stop() }
      this.letGo.add(free)
      this.last[side] = performance.now()
      try {
        const { stream, key } = await answer(get(order, (s) => { held.push(s); if (!wanted) free() }))
        if (this.context !== context || !this.tap || !this.wanted(side)) { free(); return null }
        this.drop(side)
        clearTimeout(this.retry[side])
        const node = context.createMediaStreamSource(stream)
        node.connect(this.tap, 0, side === 'mic' ? 0 : 1)
        this.open_[side] = { stream, node, device: key }
        stream.getAudioTracks()[0]!.addEventListener('ended', () => { if (this.open_[side]?.stream === stream) this.lost(side, 'lost') })
        this.steady[side] = setTimeout(() => { if (!this.retry[side]) this.tries[side] = 0 }, STEADY_MS)
        void main.fault({ side, fault: null })
        return null
      } catch (e) {
        free()
        if (e instanceof NoAnswer) {
          // the request is still there; another one on top of it is what must not happen
          this.order = null
          await main.stuck().catch(() => undefined)
          throw e
        }
        if (this.context !== context) return null
        const fault = faultOf(e)
        this.busy.delete(side)
        this.lost(side, fault)
        return fault
      } finally { this.letGo.delete(free) }
    }).finally(() => {
      if (this.busy.get(side) === context) this.busy.delete(side)
      if (this.changed.delete(side)) this.look()
    })
    this.line = next.catch(() => undefined)
    return next
  }
  private drop(side: Side): void {
    const o = this.open_[side]
    delete this.open_[side]
    clearTimeout(this.steady[side])
    o?.node.disconnect()
    for (const t of o?.stream.getTracks() ?? []) t.stop()
  }
  /** Tells main and tries again, more slowly each time, until it is no use. */
  private lost(side: Side, fault: CaptureFault): void {
    this.drop(side)
    if (!this.wanted(side)) return
    const more = this.later(side)
    void main.fault({ side, fault: more ? fault : 'stopped' })
    const alive = (s: Side): boolean => !!this.open_[s] || !!this.retry[s] || this.busy.has(s)
    if (!alive('mic') && !alive('system')) void main.gaveUp()
  }
  private later(side: Side): boolean {
    clearTimeout(this.retry[side])
    delete this.retry[side]
    const wait = this.spent.has(side) ? undefined : WAITS[this.tries[side]]
    if (wait === undefined) return false
    this.tries[side]++
    this.retry[side] = setTimeout(() => { delete this.retry[side]; this.again(side) }, wait)
    return true
  }
  private again(side: Side): void {
    const context = this.context
    if (!this.wanted(side) || !context || this.busy.has(side) || this.spent.has(side)) return
    this.busy.set(side, context)
    main.reopen({ side }).then((opened) => {
      if (opened || this.context !== context) return
      this.busy.delete(side)
      this.spent.add(side)
      // one that still works stays, although another is preferred by now
      if (!this.open_[side]) this.lost(side, 'lost')
    }).catch(() => undefined).finally(() => { if (this.busy.get(side) === context) this.busy.delete(side) })
  }
  /** Main hears nothing from a side that should be open. */
  check(side: Side): void { if (this.wanted(side) && !this.busy.has(side) && !this.retry[side]) this.lost(side, 'lost') }

  private look(): void { clearTimeout(this.settle); this.settle = setTimeout(() => void this.follow(), 400) }
  /** After headphones are plugged in or out: move to the device the system or the person now prefers. */
  private async follow(): Promise<void> {
    if (!this.order) return
    const [mic, out] = await Promise.all([deviceKey('audioinput', this.order.microphone, this.order.name), deviceKey('audiooutput', 'default')])
    if (!this.order) return
    const { calm } = this
    this.calm = false
    for (const [side, key] of [['mic', mic.key], ['system', out.key]] as const) {
      if (this.open_[side]?.device === key || (side === 'system' && !this.order.system)) continue
      if (this.busy.has(side)) { this.changed.add(side); continue }
      // devices that change all the time, perhaps because they are being opened, use up the same tries
      if (!calm || performance.now() - this.last[side] < 3000) { if (!this.retry[side]) this.later(side); continue }
      clearTimeout(this.retry[side])
      delete this.retry[side]
      this.tries[side] = 0
      this.again(side)
    }
  }
}
class NoAnswer extends Error {}
function answer<T>(work: Promise<T>): Promise<T> {
  return new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new NoAnswer('no answer')), ANSWER_MS)
    work.then(done, fail).finally(() => clearTimeout(timer))
  })
}

declare global { interface Window { acaiCapture?: Capture } }
let started = false
/** The page of the hidden window; it draws nothing. */
export function CapturePage(): null {
  if (!started) {
    started = true
    window.acaiCapture = new Capture()
    window.dispatchEvent(new Event('acai-capture-ready'))
  }
  return null
}
