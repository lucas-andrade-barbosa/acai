/** Loudness as 0 to 1. Decibels, so quiet speech still moves a meter. */
export function loudness(pcm: Int16Array): number {
  let sum = 0
  for (const s of pcm) sum += s * s
  const db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, pcm.length)) / 32768 + 1e-6)
  return Math.min(1, Math.max(0, (db + 60) / 50))
}

/** A microphone that is on but muted by the system sends exact silence; a quiet room never does. */
export class SilenceWatch {
  private quietMs = 0
  private told = false
  constructor(private limitMs = 8000, private rate = 16_000) {}
  /** whether what came last was silence */
  get silent(): boolean { return this.quietMs > 0 }
  /** true when it falls silent, false when it is heard again, null when nothing changed */
  hear(pcm: Int16Array): boolean | null {
    const silent = pcm.every((s) => s >= -1 && s <= 1)
    this.quietMs = silent ? this.quietMs + pcm.length * 1000 / this.rate : 0
    if (!this.told && this.quietMs >= this.limitMs) return this.told = true
    if (this.told && !silent) return this.told = false
    return null
  }
}
