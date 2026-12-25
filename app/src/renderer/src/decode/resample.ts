/** how many turns of the wave the filter looks at on each side; more is sharper and slower */
const REACH = 12
const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a

/** Changes the rate of sound that comes in blocks, as if it had come in one piece. What the new rate cannot hold is filtered away first. */
export class Resampler {
  private half: number
  private up: number
  private down: number
  private filters: Float32Array[] = []
  private kept: Float32Array
  /** where in the source the kept sound begins */
  private from: number
  private taken = 0
  private made = 0

  constructor(readonly rate: number, private to: number) {
    const g = gcd(rate, to), narrow = Math.min(1, to / rate) * 0.94
    this.up = to / g
    this.down = rate / g
    this.half = Math.ceil(REACH / Math.min(1, to / rate))
    this.from = -this.half
    this.kept = new Float32Array(this.half)
    for (let phase = 0; rate !== to && phase < this.up; phase++) {
      const f = new Float32Array(this.half * 2)
      let sum = 0
      for (let i = 0; i < f.length; i++) {
        const t = i - this.half + 1 - phase / this.up, x = Math.PI * t * narrow
        f[i] = Math.abs(t) >= this.half ? 0 : (x ? Math.sin(x) / x : 1) * (0.5 + 0.5 * Math.cos(Math.PI * t / this.half))
        sum += f[i]!
      }
      this.filters.push(f.map((v) => v / sum))
    }
  }

  push(block: Float32Array): Float32Array {
    this.taken += block.length
    return this.rate === this.to ? block : this.make(block, Infinity)
  }
  /** What the filter still held back. */
  end(): Float32Array {
    return this.rate === this.to ? new Float32Array(0) : this.make(new Float32Array(this.half + 1), Math.round(this.taken * this.to / this.rate))
  }

  private make(block: Float32Array, limit: number): Float32Array {
    const { half, up, down, filters } = this, src = new Float32Array(this.kept.length + block.length)
    src.set(this.kept)
    src.set(block, this.kept.length)
    // the last source sample that the next one needs has to be there
    const last = Math.floor(((this.from + src.length - half - 1) * up + up - 1) / down)
    const out = new Float32Array(Math.max(0, Math.min(last + 1, limit) - this.made))
    for (let i = 0; i < out.length; i++) {
      const at = (this.made + i) * down, whole = Math.floor(at / up), f = filters[at - whole * up]!, s = whole - half + 1 - this.from
      let v = 0
      for (let k = 0; k < f.length; k++) v += f[k]! * src[s + k]!
      out[i] = v
    }
    this.made += out.length
    const next = Math.floor(this.made * down / up) - half + 1 - this.from
    this.kept = src.slice(Math.max(0, next))
    this.from += Math.max(0, next)
    return out
  }
}
