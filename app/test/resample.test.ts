import { describe, expect, it } from 'vitest'
import { Resampler } from '@app/decode/resample'

const tone = (rate: number, hz: number, seconds = 1): Float32Array => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => 0.5 * Math.sin(2 * Math.PI * hz * i / rate))
function run(from: number, sound: Float32Array, block = sound.length): Float32Array {
  const r = new Resampler(from, 16_000), out: number[] = []
  for (let i = 0; i < sound.length; i += block) out.push(...r.push(sound.subarray(i, i + block)))
  return Float32Array.from([...out, ...r.end()])
}
const worst = (a: Float32Array, b: Float32Array, edge = 100): number => Math.max(...a.slice(edge, -edge).map((v, i) => Math.abs(v - b[i + edge]!)))

describe('changing the rate of sound', () => {
  it('keeps length, pitch, place and loudness', () => {
    for (const rate of [8000, 11_025, 22_050, 32_000, 44_100, 48_000, 96_000]) {
      const out = run(rate, tone(rate, 440))
      expect(out.length).toBe(16_000)
      expect(worst(out, tone(16_000, 440))).toBeLessThan(0.005)
    }
  })
  it('gives the same in blocks of any size', () => {
    const sound = tone(44_100, 700, 0.3), whole = run(44_100, sound)
    for (const block of [1, 7, 1024]) expect(worst(run(44_100, sound, block), whole, 0)).toBeLessThan(1e-6)
  })
  it('leaves out what the new rate cannot hold', () => {
    expect(Math.max(...run(48_000, tone(48_000, 11_000)).slice(200, -200).map(Math.abs))).toBeLessThan(0.005)
  })
  it('hands sound of the right rate on as it is', () => {
    const sound = tone(16_000, 440)
    expect(run(16_000, sound)).toEqual(sound)
  })
})
