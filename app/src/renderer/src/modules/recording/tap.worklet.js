/** Turns up to two inputs (0: microphone, 1: computer) into 100 ms blocks of 16-bit samples that share one clock. */
const BLOCK = 1600
class Tap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.at = 0
    this.fill = 0
    this.next()
  }
  next() { this.pcm = [new Int16Array(BLOCK), new Int16Array(BLOCK)]; this.live = [false, false] }
  process(inputs) {
    const size = 128
    for (const side of [0, 1]) {
      const channel = inputs[side]?.[0]
      if (!channel) continue
      this.live[side] = true
      for (let i = 0; i < size; i++) this.pcm[side][this.fill + i] = Math.max(-1, Math.min(1, channel[i])) * 32767
    }
    this.fill += size
    if (this.fill > BLOCK - size) {
      // blocks end on a whole number of 128-sample steps
      const block = this.pcm.map((p, side) => (this.live[side] ? p.slice(0, this.fill) : null))
      this.port.postMessage({ block, atMs: this.at / 16 }, block.filter(Boolean).map((p) => p.buffer))
      this.at += this.fill
      this.fill = 0
      this.next()
    }
    return true
  }
}
registerProcessor('acai-tap', Tap)
