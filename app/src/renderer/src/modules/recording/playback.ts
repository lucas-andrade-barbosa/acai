import type { KeptSound } from '@shared/contracts/recording'

/** The part of an audio element that is used here. */
export type Sound = Pick<HTMLAudioElement, 'src' | 'currentTime' | 'playbackRate' | 'seeking' | 'play' | 'pause' | 'removeAttribute' | 'addEventListener' | 'removeEventListener'>
export interface Shown {
  /** where it is, in the recorded time of the note */
  at: number
  /** the person has listened to something, so there is a place to show */
  on: boolean
  playing: boolean
  speed: number
}
const SPEEDS = [1, 1.25, 1.5, 2]

/** Plays the stretches of a recording one after another, as if they were one. Only `play` makes a sound. */
export class Playback {
  private parts: KeptSound[] = []
  private part: KeptSound | null = null
  private now: Shown = { at: 0, on: false, playing: false, speed: 1 }

  constructor(private audio: Sound, private urlOf: (id: string) => string, private show: (now: Shown) => void, private failed: () => void) {}
  /** Follows the element until the returned function is called, which also silences it. */
  open(): () => void {
    const events = [['timeupdate', this.moved], ['ended', this.ended], ['error', this.broke], ['play', this.began]] as const
    for (const [name, fn] of events) this.audio.addEventListener(name, fn)
    return () => { this.use([]); this.stop(); for (const [name, fn] of events) this.audio.removeEventListener(name, fn) }
  }

  /** What there is to hear; what was playing goes on when it is still there. */
  use(parts: KeptSound[]): void {
    this.parts = parts
    if (!this.part || parts.some((p) => p.id === this.part!.id)) return
    this.stop()
    this.part = null
    this.audio.removeAttribute('src')
    this.set({ on: false, at: 0 })
  }
  play(ms?: number): void {
    const end = this.parts.at(-1)
    this.go(ms ?? (end && this.now.at >= end.startMs + end.ms - 50 ? 0 : this.now.at), true)
  }
  seek(ms: number): void { this.go(ms, this.now.playing) }
  stop(): void { this.set({ playing: false }); this.audio.pause() }
  faster(): void {
    const speed = SPEEDS[(SPEEDS.indexOf(this.now.speed) + 1) % SPEEDS.length]!
    this.audio.playbackRate = speed
    this.set({ speed })
  }

  private set(change: Partial<Shown>): void { this.now = { ...this.now, ...change }; this.show(this.now) }
  private go(ms: number, run: boolean): void {
    const { audio } = this, part = this.parts.find((p) => p.startMs + p.ms > ms + 1)
    if (!part) return this.stop()
    const at = Math.max(ms, part.startMs)
    if (this.part?.id !== part.id) { this.part = part; audio.src = this.urlOf(part.id) }
    audio.currentTime = (at - part.startMs) / 1000
    audio.playbackRate = this.now.speed
    this.set({ at, on: true, playing: run })
    // another order may come before it starts; that is no failure
    if (run) audio.play().catch((e: DOMException) => { if (e.name !== 'AbortError') this.broke() })
    else audio.pause()
  }
  private moved = (): void => { if (this.part && !this.audio.seeking) this.set({ at: this.part.startMs + this.audio.currentTime * 1000 }) }
  private ended = (): void => { if (this.part && this.now.playing) this.go(this.part.startMs + this.part.ms, true) }
  // `play` does not tell when it breaks later
  private broke = (): void => { if (this.now.playing) { this.stop(); this.failed() } }
  // the play key of a keyboard or headset reaches the element by itself, also while the app is locked
  private began = (): void => { if (!this.now.playing) this.audio.pause() }
}
