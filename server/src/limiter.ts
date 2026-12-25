import { HttpError } from './errors.ts'

const MAX_KEYS = 50_000

export const tooMany = (waitSeconds: number): HttpError => new HttpError(429, 'too_many_requests', waitSeconds)

/** Counts attempts per key in fixed windows. In memory: the server is one process. */
export class Limiter {
  private windows = new Map<string, { count: number; resets: number }>()
  private now: () => number
  constructor(now: () => number = Date.now) { this.now = now }

  /** Counts one attempt. Once there have been more than `max` in the window, how many seconds are left of it; else 0. */
  count(key: string, max: number, windowMs: number): number {
    const now = this.now()
    let w = this.windows.get(key)
    if (!w || w.resets <= now) {
      if (this.windows.size >= MAX_KEYS) this.prune(now)
      this.windows.set(key, (w = { count: 0, resets: now + windowMs }))
    }
    return ++w.count > max ? Math.ceil((w.resets - now) / 1000) : 0
  }

  /** Takes one attempt out again, after it turned out not to count. */
  giveBack(key: string): void {
    const w = this.windows.get(key)
    if (w && w.count > 0) w.count--
  }

  /** Counts one attempt and throws `429` when it is one too many. */
  take(key: string, max: number, windowMs: number): void {
    const wait = this.count(key, max, windowMs)
    if (wait) throw tooMany(wait)
  }

  /** Forgets a key, after the attempt turned out to be legitimate. */
  clear(key: string): void { this.windows.delete(key) }

  private prune(now: number): void {
    for (const [k, w] of this.windows) if (w.resets <= now) this.windows.delete(k)
    // still full: a flood of new keys cannot grow memory without end. Those tried least go first, the oldest before the others,
    // so that the flood pushes out itself and not the count of an account that is being guessed
    if (this.windows.size < MAX_KEYS) return
    const least = [...this.windows].sort(([, a], [, b]) => a.count - b.count).slice(0, MAX_KEYS / 10)
    for (const [k] of least) this.windows.delete(k)
  }
}
