import type { Heard, Recogniser, RecogniserStream } from '../recording/ports'
import { loudness } from '../recording/level'

/** quieter than this, the loudspeaker cannot reach the microphone */
const LOUD = 0.3
/** An echo comes with the original or right after it, never before; the rest is how wrong the times of an engine may be. */
const EARLY_MS = 400, LATE_MS = 800
/** two people often say the same few words at the same time, so fewer than these prove nothing */
const ENOUGH_WORDS = 5
/** the longest that own words wait for the other side to be written down */
const WAIT_MS = 15_000
/** what is remembered of the other side */
const KEEP_MS = 120_000

type Said = Pick<Heard, 'text' | 'startMs' | 'endMs'>
const WORD = /[\p{L}\p{M}\p{N}]+/gu
/** Words, and the signs that change what they mean: "-10%" is not "10%", nor "-R$ 500" "R$ 500", "1,5" "1, 5" or 5' 5". Other punctuation is only a guess of the engine. */
const PART = /[\p{L}\p{M}\p{N}]+|[\p{S}%‰/]|\p{Pd}(?=\s*(?:\p{L}{1,3}\s?)?[\p{N}\p{Sc}])|[.,:](?=\p{N})|(?<=\p{N})['"’”′″]/gu
const partsOf = (text: string): string => (text.normalize('NFC').toLowerCase().match(PART) ?? []).join(' ')

/**
 * Whether a line from the microphone is nothing but the other side again: one or more whole lines of theirs, with the very same words in
 * the same order, at the same moment. Only the ends of a line have known times, so a part of one is never enough: it may have been
 * repeated later. One word more or less can turn the meaning around, so anything else is taken as said by the person.
 */
export function isEcho(mine: Said, theirs: Said[]): boolean {
  const all = partsOf(mine.text)
  if ((all.match(WORD)?.length ?? 0) < ENOUGH_WORDS) return false
  // someone who repeats a sentence to confirm it starts after it was said
  const late = Math.min(LATE_MS, (mine.endMs - mine.startMs) / 2), together = (ms: number): boolean => ms >= -EARLY_MS && ms <= late
  const lines = theirs.map((t) => ({ ...t, parts: partsOf(t.text) })).filter((t) => t.parts).sort((x, y) => x.startMs - y.startMs)
  return lines.some((first, i) => {
    if (!together(mine.startMs - first.startMs)) return false
    let said = ''
    for (const l of lines.slice(i)) {
      said += said ? ` ${l.parts}` : l.parts
      if (said === all) return together(mine.endMs - l.endMs)
      if (!all.startsWith(said)) return false
    }
    return false
  })
}

/**
 * Without headphones the microphone also hears the loudspeaker, and the other side would be written down twice, once as
 * the person's own words. An own line spoken while the other side was heard stays a guess until the words of the other side are known.
 * When it only repeats them it is marked as hidden, never dropped. Everything else passes at once and unchanged.
 */
export class EchoGuard implements Recogniser {
  constructor(private inner: Recogniser, private waitMs = WAIT_MS) {}

  async open(on: Parameters<Recogniser['open']>[0]): Promise<RecogniserStream> {
    /** when the other side could be heard */
    const loud: { from: number; to: number }[] = []
    const theirs: Heard[] = []
    const guesses = new Map<string, Heard>()
    const held = new Map<string, { h: Heard; timer: NodeJS.Timeout }>()
    let readTo = 0

    const heardIn = (from: number, to: number): number => loud.reduce((ms, l) => ms + Math.max(0, Math.min(l.to, to) - Math.max(l.from, from)), 0)
    /** a line can only be an echo if the other side was heard for most of it */
    const covered = (h: Heard): boolean => heardIn(h.startMs - LATE_MS, h.endMs) >= (h.endMs - h.startMs) / 2
    const unread = (h: Heard): boolean => heardIn(Math.max(readTo + 700, h.startMs - 300), h.endMs + 300) > 200
    const near = (h: Heard, all: Iterable<Heard>): Heard[] => [...all].filter((t) => t.endMs > h.startMs - LATE_MS && t.startMs < h.endMs + LATE_MS)
    const told = (h: Heard, all: Iterable<Heard>): void => on.heard(isEcho(h, near(h, all)) ? { ...h, hidden: true } : h)
    const release = (key: string): void => { const w = held.get(key); if (w) { held.delete(key); clearTimeout(w.timer); told(w.h, theirs) } }
    const releaseAll = (): void => { for (const key of [...held.keys()]) release(key) }

    const stream = await this.inner.open({
      problem: on.problem,
      heard: (h) => {
        if (h.side === 'system') {
          on.heard(h)
          if (!h.final) { guesses.set(h.key, h); return }
          guesses.delete(h.key)
          readTo = Math.max(readTo, h.endMs)
          if (h.text.trim()) theirs.push(h)
          while (theirs.length && theirs[0]!.endMs < readTo - KEEP_MS) theirs.shift()
          for (const [key, w] of [...held]) if (!unread(w.h)) release(key)
          return
        }
        if (!h.text.trim() || !covered(h)) { on.heard(h); return }
        if (!h.final) { told(h, [...theirs, ...guesses.values()]); return }
        if (!unread(h)) { told(h, theirs); return }
        // shown and saved meanwhile, so that nothing depends on the wait
        told({ ...h, final: false, whole: true }, [...theirs, ...guesses.values()])
        const before = held.get(h.key)
        if (before) clearTimeout(before.timer)
        held.set(h.key, { h, timer: setTimeout(() => release(h.key), this.waitMs) })
      },
    })
    return {
      push: (side, pcm, startMs) => {
        if (side === 'system' && loudness(pcm) >= LOUD) {
          const to = startMs + pcm.length / 16, last = loud.at(-1)
          if (last && startMs - last.to < 400 && startMs >= last.from) last.to = Math.max(last.to, to)
          else loud.push({ from: startMs, to })
          while (loud.length && loud[0]!.to < to - KEEP_MS * 5) loud.shift()
        }
        stream.push(side, pcm, startMs)
      },
      flush: async () => { try { await stream.flush() } finally { releaseAll() } },
      close: async () => { releaseAll(); await stream.close() },
    }
  }
}
