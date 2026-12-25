import { ALL_FORMATS, AudioSampleSink, CustomSource, Input } from 'mediabunny'
import type { FileBridge } from '../../../preload/decode'
import { Resampler } from './resample'

declare global { interface Window { acaiFile: FileBridge; readSound?: () => Promise<string | null> } }
const file = window.acaiFile

const RATE = 16_000
/** what is sent at a time: a minute */
const BLOCK = RATE * 60
/** a file read in one piece takes ten times its size and more */
const WHOLE_BYTES = 200 * 1024 ** 2
/** times in a file are rounded; only a real hole is filled */
const HOLE_S = 0.05

/** Sends 16 kHz sound of one channel on, a minute at a time. */
class Out {
  private block = new Int16Array(BLOCK)
  private n = 0
  private at = 0
  async push(sound: Float32Array): Promise<void> {
    for (const v of sound) {
      this.block[this.n++] = Math.max(-1, Math.min(1, v)) * 32767
      if (this.n === BLOCK) await this.send()
    }
  }
  async send(): Promise<void> {
    // also when there is nothing: the first one says that reading begins again
    await file.sound(this.at, this.block.slice(0, this.n))
    this.at += this.n
    this.n = 0
  }
}
function mono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!
  const out = new Float32Array(channels[0]!.length)
  for (const c of channels) for (let i = 0; i < out.length; i++) out[i]! += c[i]! / channels.length
  return out
}

/** Files are read in small bites, and each trip to main costs time: this fetches 4 MB at once and keeps the last ones. */
function ahead(size: number, bytes = 4 * 1024 ** 2, keep = 4) {
  const blocks = new Map<number, Promise<Uint8Array>>()
  return async (start: number, end: number): Promise<Uint8Array> => {
    const n = Math.floor(start / bytes), from = n * bytes
    if (end > from + bytes) return file.read(start, end)
    const block = blocks.get(n) ?? file.read(from, Math.min(from + bytes, size))
    blocks.delete(n)
    blocks.set(n, block)
    if (blocks.size > keep) blocks.delete(blocks.keys().next().value!)
    return (await block).slice(start - from, end - from)
  }
}
/** Bit by bit, so that the length of a file does not matter. */
async function inParts(size: number): Promise<void> {
  const input = new Input({ formats: ALL_FORMATS, source: new CustomSource({ getSize: () => size, read: ahead(size) }) })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track || !await track.canDecode()) throw new Error('no sound')
    const out = new Out()
    let to = null as Resampler | null, frames = 0, since = 0
    for await (const s of new AudioSampleSink(track).samples()) {
      try {
        const rate = s.sampleRate
        if (to?.rate !== rate) {
          if (to) { await out.push(to.end()); since += frames / to.rate }
          to = new Resampler(rate, RATE)
          frames = 0
        }
        const channels = Array.from({ length: s.numberOfChannels }, (_, planeIndex) => {
          const c = new Float32Array(s.numberOfFrames)
          s.copyTo(c, { planeIndex, format: 'f32-planar' })
          return c
        })
        // what the file leaves out is silence, and what lies before its start is not meant to be heard
        let hole = Math.round((s.timestamp - since) * rate) - frames
        for (; hole > HOLE_S * rate; hole -= rate) { const quiet = Math.min(hole, rate); await out.push(to.push(new Float32Array(quiet))); frames += quiet }
        const early = hole < -HOLE_S * rate ? Math.min(-hole, s.numberOfFrames) : 0
        await out.push(to.push(mono(channels).subarray(early)))
        frames += s.numberOfFrames - early
      } finally { s.close() }
    }
    if (to) await out.push(to.end())
    await out.send()
  } finally { input.dispose() }
}
/** The browser's own way: it forgives more, but needs all of the file and all of its sound in memory. */
async function whole(size: number): Promise<void> {
  const bytes = await file.read(0, size)
  // converts to the wanted rate on the way; no sound device takes part
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(new Uint8Array(bytes).buffer)
  const out = new Out()
  await out.push(mono(Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i))))
  await out.send()
}

/** Turns the file main holds into sound. Answers with an error code, or null when all went well. */
window.readSound = async () => {
  const size = await file.size()
  try { await inParts(size); return null } catch (e) { console.warn('not read in parts', e) }
  if (size > WHOLE_BYTES) return 'import_unreadable'
  try { await whole(size); return null } catch { return 'import_unreadable' }
}
