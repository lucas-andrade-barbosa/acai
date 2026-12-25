import type { Side } from '../recording/ports'

export interface Chunk { side: Side; id: number; startMs: number; pcm: Int16Array; final: boolean }

const SIZE = 480 // 30 ms
const FRAME = 30
const frames = (ms: number): number => Math.round(ms / FRAME)
const PRE = frames(300), TAIL = frames(180), END = frames(600), SHORT_END = frames(240)
const RELAXED = frames(12_000), LONGEST = frames(25_000), LOOK_BACK = frames(3000)
const DRAFT_EVERY = frames(1500), LEAST = frames(150)

const decibels = (f: Int16Array): number => {
  let sum = 0
  for (const s of f) sum += s * s
  return Math.max(-90, 10 * Math.log10(sum / f.length / 32768 ** 2 + 1e-12))
}
export function join(parts: Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { all.set(p, at); at += p.length }
  return all
}

/**
 * Cuts one side's sound where people pause, so that no word is split between two readings. The level that counts as speech
 * follows the room's own noise. When nobody pauses for long, the cut goes to the quietest moment and the next chunk starts right there.
 */
export class Chunker {
  private rest = new Int16Array(0)
  private before: Int16Array[] = []
  private recent: boolean[] = []
  private said: { pcm: Int16Array; db: number; voiced: boolean }[] = []
  private startMs = 0
  private nextMs: number | null = null
  private quiet = 0
  private floor = -60
  private drafted = 0
  private id = 0

  constructor(private side: Side, private emit: (c: Chunk) => void, private drafts: boolean) {}

  push(pcm: Int16Array, startMs: number): void {
    // sound that does not follow on (a pause, a lost device) is another utterance
    if (this.nextMs !== null && Math.abs(startMs - this.nextMs) > 250) this.flush()
    this.nextMs = startMs + pcm.length / 16
    const all = this.rest.length ? join([this.rest, pcm]) : pcm
    let at = startMs - this.rest.length / 16
    let i = 0
    for (; i + SIZE <= all.length; i += SIZE, at += FRAME) this.frame(all.slice(i, i + SIZE), at)
    this.rest = all.slice(i)
  }
  /** Hands over what is still open, without waiting for a pause. */
  flush(): void {
    this.end()
    this.rest = new Int16Array(0)
    this.before = []
    this.recent = []
    this.nextMs = null
  }

  private frame(pcm: Int16Array, atMs: number): void {
    const db = decibels(pcm)
    // never so high that a steady loud voice is taken for the room
    this.floor = Math.min(-35, this.floor + (db < this.floor ? (db - this.floor) * 0.3 : Math.min(0.02, db - this.floor)))
    const voiced = db > Math.max(-55, this.floor + 7)
    if (!this.said.length) {
      this.before.push(pcm)
      this.recent.push(voiced)
      if (this.recent.length > 5) this.recent.shift()
      if (this.recent.filter(Boolean).length < 3) { if (this.before.length > PRE) this.before.shift(); return }
      this.id++
      this.startMs = atMs - (this.before.length - 1) * FRAME
      // the frames that raised the alarm are the last ones
      this.said = this.before.map((p, i) => ({ pcm: p, db: decibels(p), voiced: this.recent[this.recent.length - this.before.length + i] ?? false }))
      this.before = []
      this.recent = []
      this.quiet = 0
      this.drafted = 0
      return
    }
    this.said.push({ pcm, db, voiced })
    this.quiet = voiced ? 0 : this.quiet + 1
    const length = this.said.length
    if (this.quiet >= (length > RELAXED ? SHORT_END : END)) return this.end()
    if (length >= LONGEST) return this.split()
    if (this.drafts && length - this.drafted >= DRAFT_EVERY) { this.drafted = length; this.emit({ side: this.side, id: this.id, startMs: this.startMs, pcm: join(this.said.map((f) => f.pcm)), final: false }) }
  }
  private end(): void {
    const said = this.said
    this.said = []
    if (!said.length) return
    const kept = said.slice(0, said.length - Math.max(0, this.quiet - TAIL))
    this.before = said.slice(kept.length).slice(-PRE).map((f) => f.pcm)
    this.quiet = 0
    // a click is no speech; the reader still hears of it when a guess was already shown
    if (said.filter((f) => f.voiced).length < LEAST && !this.drafted) return
    this.emit({ side: this.side, id: this.id, startMs: this.startMs, pcm: join(kept.map((f) => f.pcm)), final: true })
  }
  private split(): void {
    const from = this.said.length - LOOK_BACK
    let cut = from
    for (let i = from; i < this.said.length; i++) if (this.said[i]!.db < this.said[cut]!.db) cut = i
    const next = this.said.slice(cut)
    this.emit({ side: this.side, id: this.id, startMs: this.startMs, pcm: join(this.said.slice(0, cut).map((f) => f.pcm)), final: true })
    this.id++
    this.startMs += cut * FRAME
    this.said = next
    this.drafted = 0
  }
}
