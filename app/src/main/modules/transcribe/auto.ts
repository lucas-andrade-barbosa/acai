import { readFileSync } from 'node:fs'
import type { ModelId } from '@shared/contracts/transcribe'
import type { Logger } from '../../core/log'
import { safeError } from '../../core/uncaught'
import type { ModelStore } from './models'

const GB = 1024 ** 3
/** what the disk keeps free beside the model: the notes, and everything else on this computer, need room too */
const ROOM = 2 * GB

/** What can be known at once, without starting another program. */
export interface Computer {
  /** bytes that the system can use */
  memory: number
  /** logical processors */
  threads: number
  /** a graphics card that is surely fast enough, see `fastCard` */
  card: boolean
  /** bytes free where the models go */
  free: number
}

/**
 * The model that keeps up with a conversation on this computer. When in doubt, the smaller one: a transcript with a few more
 * mistakes is better than one that falls behind. Null when not even the smallest fits on the disk.
 *
 * A minute of speech took a processor with two cores 14 seconds with `light`, 61 with `balanced` and 360 with `precise`. The
 * engine uses four threads on any processor, so without a graphics card that is surely fast only `light` keeps up during a call.
 *
 * - `precise` also needs a computer that is good otherwise: 16 GB, of which Windows shows less when the graphics take a part,
 *   and eight logical processors.
 * - `balanced` is for such a card in an ordinary computer: 8 GB and six logical processors leave something for the call.
 * - `light` is for everything else. It makes more mistakes; whoever does not mind the wait can choose another.
 *
 * The clock of the processor is left out: Windows gives the lowest one, and a good new laptop has less than an old weak
 * computer. This is only the first guess: once the model is there it is measured (`tooSlow`), and again in each recording (`Pace`).
 */
export function pickModel(c: Computer, sizes: Record<ModelId, number>): ModelId | null {
  const ordinary = c.card && c.memory >= 7 * GB && c.threads >= 6
  const strong = ordinary && c.memory >= 13 * GB && c.threads >= 8
  const able: ModelId[] = strong ? ['precise', 'balanced', 'light'] : ordinary ? ['balanced', 'light'] : ['light']
  return able.find((id) => c.free >= sizes[id] + ROOM) ?? null
}

/**
 * Whether Electron's list of graphics cards has one from NVIDIA of 2018 or later (GTX 16, RTX 20 and newer): their numbers grow
 * with each generation. Those of other makers do not tell a card from the graphics inside a processor, so they do not count.
 * On a Mac the list is not needed: the graphics of every Apple Silicon processor are fast, those of Intel Macs are not counted on.
 */
export function fastCard(info: unknown, platform: string = process.platform, arch: string = process.arch): boolean {
  if (platform === 'darwin') return arch === 'arm64'
  const cards = (info as { gpuDevice?: { vendorId?: number; deviceId?: number }[] } | null)?.gpuDevice
  return Array.isArray(cards) && cards.some((g) => g.vendorId === 0x10de && (g.deviceId ?? 0) >= 0x1e00)
}

/** Half a minute for a minute of speech: slower than that, and the text comes ever later while two people talk. */
const LATE = 1 / 2
/** A call and the browser make the engine two or three times slower than it is on a calm computer. */
const CALM = LATE / 2.5

/** The speech that the engine is measured with, in 16 kHz. Null where the installation has none. */
export function sample(path: string): Int16Array | null {
  try {
    const file = readFileSync(path), at = file.indexOf('data') + 8
    return new Int16Array(file.buffer.slice(file.byteOffset + at, file.byteOffset + at + Math.floor((file.length - at) / 2) * 2))
  } catch { return null }
}
/**
 * Whether this computer reads `ms` of speech too slowly for a conversation. `read` says how long the engine worked, or null when
 * that says nothing. The best of three counts, as something else may be busy for a moment. False also when it cannot be told: the
 * recordings will. Null when the engine or the computer was needed for something else: then it is measured another time.
 */
export async function tooSlow(read: () => Promise<number | null>, ms: number, alone: () => boolean): Promise<boolean | null> {
  for (let i = 0; i < 3; i++) {
    if (!alone()) return null
    const spent = await read()
    if (!alone()) return null
    if (spent === null || spent <= ms * CALM) return false
  }
  return true
}
/** what the engine works through for a short answer is as much as for some seconds of speech, and people pause around it */
const SHORT_MS = 5000
/**
 * Whether a model falls behind in a recording, from the last minute of what was said. One stretch alone can take long, for the
 * model that is loaded or for what it is, such as noise, so the slowest is left out and the others have to tell: with stretches
 * of twelve seconds, the third one can.
 */
export class Pace {
  private last: { ms: number; spent: number }[] = []
  behind(ms: number, spent: number): boolean {
    this.last.push({ ms: Math.max(ms, SHORT_MS), spent })
    let sound = this.last.reduce((n, r) => n + r.ms, 0)
    while (sound - this.last[0]!.ms >= 60_000) sound -= this.last.shift()!.ms
    const rest = [...this.last].sort((a, b) => b.spent - a.spent).slice(1), said = rest.reduce((n, r) => n + r.ms, 0)
    return said >= 20_000 && rest.reduce((n, r) => n + r.spent, 0) > said * LATE
  }
}

export const SMALLER: Partial<Record<ModelId, ModelId>> = { precise: 'balanced', balanced: 'light' }
/**
 * The model the app chose. `over`: it is there and keeps up, or the person said `no`: nothing more is fetched. `next`: a
 * smaller one takes its place once it is there, because this one is too slow here.
 */
export interface Picked { model: ModelId; over: boolean; next?: ModelId; no?: true }
interface Deps {
  models: ModelStore; log: Logger
  get(): Picked | null; set(p: Picked): void
  /** the person transcribes on this computer and never chose a model */
  wanted(): boolean
  computer(): Promise<Computer>
  /** Electron does not say whether the connection is one that is paid for by the amount, so that cannot be asked here */
  online(): boolean
  changed(): void
  /** measures a model that is there; null when it has to wait for a calm moment */
  slow(model: ModelId): Promise<boolean | null>
  /** how long to wait after a failure, longer each time, and how often to look for the network and for room on the disk */
  waits?: number[]; lookMs?: number
}
const WAITS = [15_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000]
const LOOK_MS = 15_000
/** a file that arrives damaged this often will not get better until the app is opened again */
const DAMAGED = 3

/** Gets a model for someone who has none and chose none: without asking, and without a word when it has to try again. */
export class AutoModel {
  /** what it is doing; null when there is nothing to do */
  state: 'getting' | 'waiting' | 'full' | null = null
  private on = false
  private busy = false
  private wake: () => void = () => undefined
  constructor(private d: Deps) {}

  start(): void { this.on = true; this.look() }
  /** The app is closing. */
  stop(): void { this.on = false; this.wake() }
  /** Call when something it depends on changed. */
  look(): void {
    const p = this.d.get()
    if (this.busy && p && !this.d.wanted()) this.d.models.pause(p.next ?? p.model)
    this.wake()
    if (!this.busy && this.due()) void this.run()
  }
  /** The person cancelled it, deleted it or chose another: from now on models are theirs to ask for. */
  refuse(): void {
    const p = this.d.get()
    if (!p) return
    this.d.set({ model: p.model, over: true, no: true })
    this.d.models.cancel(p.next ?? p.model)
    this.wake()
  }
  /** A recording showed that the model does not keep up here. */
  behind(): void {
    const p = this.d.get(), next = p && SMALLER[p.model]
    if (!next || p.next || p.no || !this.d.wanted()) return
    this.d.log.info('speech model falls behind', { model: p.model, next })
    this.d.set({ model: p.model, over: false, next })
    this.look()
  }

  private due(): boolean {
    if (!this.on || !this.d.wanted()) return false
    const p = this.d.get()
    return p ? !p.over : !this.d.models.list().some((m) => m.state === 'ready')
  }
  private say(state: AutoModel['state']): void { if (state !== this.state) { this.state = state; if (this.on) this.d.changed() } }
  private sleep(ms: number): Promise<void> {
    return new Promise((done) => {
      const end = (): void => { clearTimeout(t); this.wake = () => undefined; done() }
      const t = setTimeout(end, ms)
      this.wake = end
    })
  }
  /** The model is there. True when nothing is left to do, null when it could not be measured yet. */
  private async settle(model: ModelId): Promise<boolean | null> {
    const { models, log } = this.d, was = this.d.get()!
    if (was.next) {
      this.d.set({ model, over: false })
      // nobody asked for it, and it takes room; a recording goes on with the new one
      try { models.remove(was.model) } catch (e) { log.warn('the slow speech model was not deleted', { why: safeError(e) }) }
    }
    const next = SMALLER[model], slow = next ? await this.d.slow(model) : false
    if (!this.due()) return true
    // a recording found out meanwhile
    if (this.d.get()!.next) return false
    if (slow === null) return null
    if (slow) log.info('speech model is too slow here', { model, next })
    this.d.set(slow ? { model, over: false, next: next! } : { model, over: true })
    return !slow
  }
  private async run(): Promise<void> {
    const { models, log } = this.d, waits = this.d.waits ?? WAITS, lookMs = this.d.lookMs ?? LOOK_MS
    let fails = 0, damaged = 0
    this.busy = true
    this.state = 'getting'
    try {
      while (this.due()) {
        const chosen = this.d.get()?.next ?? this.d.get()?.model
        if (chosen && models.has(chosen)) {
          const done = await this.settle(chosen)
          if (done) break
          // it is there and can be used, so there is nothing to tell meanwhile
          if (done === null) { this.say(null); await this.sleep(lookMs) }
          continue
        }
        const c = await this.d.computer()
        if (!this.due()) break
        let model = this.d.get()?.next ?? this.d.get()?.model ?? pickModel(c, models.sizes())
        // nothing of it was fetched yet, and by now there is only room for a smaller one
        if (model && !this.d.get()?.next && models.left(model) === models.sizes()[model] && c.free < models.left(model) + ROOM / 4) {
          const other = pickModel(c, models.sizes())
          if (other && this.d.get()) this.d.set({ model: other, over: false })
          model = other
        }
        if (!model || c.free < models.left(model) + ROOM / 4) { this.say('full'); await this.sleep(lookMs); continue }
        if (!this.d.get()) {
          log.info('speech model picked', { model, memoryGB: Math.round(c.memory / GB), threads: c.threads, card: c.card })
          this.d.set({ model, over: false })
        }
        if (!this.d.online()) { this.say('waiting'); await this.sleep(lookMs); continue }
        this.say('getting')
        const left = models.left(model)
        try {
          await models.download(model)
          // put aside meanwhile
          if (!models.has(model)) await this.sleep(0)
        } catch (e) {
          const { code } = e as { code?: string }
          log.warn('speech model not fetched yet', { code })
          if (code === 'model_damaged' && ++damaged === DAMAGED) break
          // a poor connection that gets a little further each time
          if (code === 'model_download' && models.left(model) < left) fails = 0
          this.say(code === 'disk_full' ? 'full' : 'waiting')
          await this.sleep(waits[Math.min(fails++, waits.length - 1)]!)
        }
      }
    } catch (e) { log.error('no speech model was fetched', safeError(e)) } finally { this.busy = false; this.say(null) }
  }
}
