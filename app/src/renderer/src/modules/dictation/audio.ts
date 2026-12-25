/** Records the microphone and turns the recording into the 16 kHz mono 16-bit samples that transcription takes. */
import { SAMPLE_RATE } from '@shared/contracts/dictation'

export interface Recording {
  /** ends the recording, releases the microphone and returns the samples */
  stop(): Promise<Int16Array>
  /** releases the microphone and throws the recording away */
  cancel(): void
}

/** Mixes the channels down to one and scales to 16-bit. */
export function toPcm(channels: Float32Array[]): Int16Array {
  const out = new Int16Array(channels[0]?.length ?? 0)
  for (let i = 0; i < out.length; i++) {
    let sum = 0
    for (const channel of channels) sum += channel[i]!
    const value = Math.max(-1, Math.min(1, sum / channels.length))
    out[i] = Math.round(value < 0 ? value * 0x8000 : value * 0x7fff)
  }
  return out
}

/** A mono 16-bit WAV file around some samples. */
export function wav(samples: Int16Array, rate: number): ArrayBuffer {
  const bytes = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(bytes)
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE')
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, samples.length * 2, true)
  samples.forEach((s, i) => view.setInt16(44 + i * 2, s, true))
  return bytes
}

/** Decodes any audio the browser knows, resampled to 16 kHz. Offline: no sound device is opened. */
async function decode(data: ArrayBuffer): Promise<Int16Array> {
  if (!data.byteLength) return new Int16Array()
  const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(data)
  return toPcm(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)))
}

/** Stands in for a microphone in demo and test runs: a second of a generated tone, through the same conversion. */
function generated(): Recording {
  const rate = 48_000
  const tone = Int16Array.from({ length: rate }, (_, i) => Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000))
  return { stop: () => decode(wav(tone, rate)), cancel: () => {} }
}

/** The microphone the person chose for recording, or the system's when that one is not there. */
export async function openMicrophone(id: string): Promise<MediaStream> {
  const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  if (id === 'default') return navigator.mediaDevices.getUserMedia({ audio })
  try { return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: id } } }) } catch (e) {
    const name = (e as { name?: string }).name
    if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw e
    return navigator.mediaDevices.getUserMedia({ audio })
  }
}

async function microphone(id: string): Promise<Recording> {
  const stream = await openMicrophone(id)
  const release = () => { for (const track of stream.getTracks()) track.stop() }
  try {
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
    const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })
    recorder.start(1000)
    const end = async () => {
      if (recorder.state !== 'inactive') { recorder.stop(); await stopped }
      release()
    }
    return {
      async stop() { await end(); return decode(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer()) },
      cancel: () => { void end() },
    }
  } catch (e) { release(); throw e }
}

export const record = (fake: boolean, device: string): Promise<Recording> => (fake ? Promise.resolve(generated()) : microphone(device))

export function failureOf(e: unknown): 'no_microphone' | 'microphone_denied' | 'recorder_failed' {
  const name = (e as { name?: string }).name
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'microphone_denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no_microphone'
  return 'recorder_failed'
}
