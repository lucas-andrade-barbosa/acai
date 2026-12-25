import { AppError } from '@shared/contract'
import { RATE, type AudioSource, type Heard, type Recogniser, type Side } from './ports'

/** An invented conversation, so the app can be tried and tested with no microphone and no model. */
export const SCRIPT: { side: Side; ms: number; text: string }[] = [
  { side: 'mic', ms: 1200, text: 'Bom dia, pessoal. Vamos começar pela proposta do novo site.' },
  { side: 'system', ms: 1400, text: 'Bom dia! O orçamento ficou em doze mil reais, com entrega em março.' },
  { side: 'mic', ms: 1000, text: 'Ótimo. Quem cuida da revisão dos textos?' },
  { side: 'system', ms: 1200, text: 'A Marina revisa os textos até sexta-feira.' },
  { side: 'system', ms: 1200, text: 'E eu envio o contrato amanhã de manhã.' },
  { side: 'mic', ms: 1200, text: 'Combinado. Na próxima semana a gente fecha o cronograma.' },
]
const GAP = 200
const LOOP = SCRIPT.reduce((total, l) => total + l.ms + GAP, 0)
const starts = SCRIPT.map((_, i) => SCRIPT.slice(0, i).reduce((t, l) => t + l.ms + GAP, 0))
const speaking = (side: Side, ms: number): boolean => SCRIPT.some((l, i) => l.side === side && ms % LOOP >= starts[i]! && ms % LOOP < starts[i]! + l.ms)

const STEP = 100

/** Hums while the script says that side is talking. `manual` leaves the clock to the test. */
export class FakeSource implements AudioSource {
  private position = 0
  private on: Parameters<AudioSource['open']>[0] | null = null
  private opened = 0
  /** for tests: why no device can be opened */
  refuses: string | null = null
  constructor(private manual = false) {}

  async open(on: Parameters<AudioSource['open']>[0]) {
    if (this.refuses) throw new AppError(this.refuses, 'The test says no.')
    this.on = on
    this.opened = this.position
    const timer = this.manual ? undefined : setInterval(() => this.advance(STEP), STEP)
    return { close: async () => { clearInterval(timer); this.on = null } }
  }
  advance(ms: number): void {
    for (let done = 0; done < ms && this.on; done += STEP) {
      for (const side of ['mic', 'system'] as const) {
        const loud = speaking(side, this.position) ? 9000 : 40
        this.on.frame({ side, atMs: this.position - this.opened, pcm: Int16Array.from({ length: RATE * STEP / 1000 }, (_, i) => Math.round(loud * Math.sin(i / 6))) })
      }
      this.position += STEP
    }
  }
  report(side: Side, code: string | null): void { this.on?.problem(side, code) }
  end(code: string): void { this.on?.ended(code) }
}

/** Says the script's words as the matching amount of sound goes by. */
export class FakeRecogniser implements Recogniser {
  /** `room`: two people take turns at the microphone */
  constructor(private room = false) {}
  async open(on: Parameters<Recogniser['open']>[0]) {
    const heardMs = { mic: 0, system: 0 }
    const open = new Map<Side, Heard & { line: number }>()
    let utterance = 0
    const finish = (side: Side) => { const h = open.get(side); if (h) { open.delete(side); on.heard({ ...h, final: true }) } }
    return {
      push: (side: Side, pcm: Int16Array, startMs: number) => {
        const ms = pcm.length * 1000 / RATE, now = heardMs[side] % LOOP
        heardMs[side] += ms
        const line = SCRIPT.findIndex((l, i) => l.side === side && now >= starts[i]! && now < starts[i]! + l.ms)
        const current = open.get(side)
        if (current && current.line !== line) finish(side)
        if (line < 0) return
        const { text, ms: length } = SCRIPT[line]!
        const words = text.split(' ')
        const said = words.slice(0, Math.max(1, Math.ceil(words.length * (now - starts[line]! + ms) / length))).join(' ')
        const h = { line, side, key: open.get(side)?.key ?? `u${++utterance}`, startMs: open.get(side)?.startMs ?? startMs, endMs: startMs + ms, text: said, final: false, ...(side === 'mic' && this.room ? { speaker: String(SCRIPT.slice(0, line).filter((l) => l.side === 'mic').length % 2) } : {}) }
        if (h.text !== open.get(side)?.text) on.heard(h)
        open.set(side, h)
      },
      flush: async () => { finish('mic'); finish('system') },
      close: async () => { open.clear() },
    }
  }
}
