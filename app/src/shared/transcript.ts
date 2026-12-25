import type { Segment } from './types'

/** `75_000` -> `1:15`, `3_675_000` -> `1:01:15` */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`
}
/** Reads `90`, `1:30` or `1:01:30` as milliseconds; null when it is not a time. A bare number is minutes. */
export function parseClock(text: string): number | null {
  const parts = text.trim().split(':')
  if (parts.length > 3 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null
  const n = parts.map(Number)
  if (n.length === 1) return n[0]! * 60_000
  return n.reduce((total, p) => total * 60 + p, 0) * 1000
}

export interface Turn { key: string; side: 'me' | 'them'; speakerId: string | null; speaker: string | null; hidden: boolean; startMs: number; lines: Segment[] }

/** Joins lines of the same voice that follow each other, so a conversation reads as turns. Two voices stay apart also when they have the same name. */
export function turns(lines: Segment[], opts: { gapMs?: number; maxMs?: number } = {}): Turn[] {
  const { gapMs = 20_000, maxMs = 90_000 } = opts
  const out: Turn[] = []
  for (const line of [...lines].sort((a, b) => a.startMs - b.startMs)) {
    const last = out.at(-1), before = last?.lines.at(-1)
    const side = line.source === 'mic' ? 'me' : 'them'
    if (last && before && last.side === side && last.speakerId === line.speakerId && last.speaker === line.speaker && (before.voice ?? null) === (line.voice ?? null) && last.hidden === !!line.hidden
      && line.startMs - before.endMs < gapMs && line.startMs - last.startMs < maxMs) last.lines.push(line)
    else out.push({ key: line.id, side, speakerId: line.speakerId, speaker: line.speaker, hidden: !!line.hidden, startMs: line.startMs, lines: [line] })
  }
  return out
}

/** Whether the voice goes by its number, because nobody said its name. */
export const unnamed = (line: Pick<Segment, 'speaker' | 'voice'>): boolean => {
  const n = /^n:(\d+)/.exec(line.voice ?? '')?.[1]
  return !line.speaker || (!!n && [`Pessoa ${n}`, `Person ${n}`].includes(line.speaker))
}

/** Reuses the turns that did not change, so only what is new has to be drawn. */
export function sameTurns(before: Turn[], after: Turn[]): Turn[] {
  const old = new Map(before.map((t) => [t.key, t]))
  return after.map((t) => {
    const o = old.get(t.key)
    return o && o.lines.length === t.lines.length && o.lines.every((l, i) => l === t.lines[i]) ? o : t
  })
}

/** The lines with `news` in place, only the last `most` of them, so that a long meeting does not grow what has to be drawn. */
export function newest(lines: ReadonlyMap<string, Segment>, news: Iterable<Segment>, most: number): ReadonlyMap<string, Segment> {
  const all = new Map(lines)
  for (const l of news) all.set(l.id, l)
  if (all.size <= most) return all
  return new Map([...all.values()].sort((a, b) => a.startMs - b.startMs).slice(-most).map((l) => [l.id, l]))
}

/** What a person reads: never what was redacted, and what is hidden only when they ask to see it. */
export const readable = (lines: Segment[], unhide = false): Segment[] => lines.filter((l) => !l.redacted && (unhide || !l.hidden))
/** Why a line that a link names cannot be opened among the `shown` ones; null when it can. */
export function whyMissing(id: string, shown: Segment[], all: Segment[]): 'hidden' | 'gone' | null {
  const has = (lines: Segment[]) => lines.some((l) => l.id === id)
  return has(shown) ? null : has(all) ? 'hidden' : 'gone'
}

/** The transcript as plain text, one turn per paragraph, without what is hidden or redacted. */
export function transcriptText(lines: Segment[], names: { me: string; them: string }): string {
  return turns(readable(lines)).map((t) => `[${clock(t.startMs)}] ${t.speaker ?? names[t.side]}: ${t.lines.map((l) => l.text).join(' ')}`).join('\n\n')
}

const fold = (c: string): string => c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/** Where `query` appears in `text`, ignoring case and accents. */
export function findAll(text: string, query: string): [start: number, end: number][] {
  const q = fold(query.trim())
  if (!q) return []
  let folded = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) for (const c of fold(text[i]!)) { folded += c; at.push(i) }
  const out: [number, number][] = []
  for (let i = folded.indexOf(q); i >= 0; i = folded.indexOf(q, i + q.length)) out.push([at[i]!, at[i + q.length - 1]! + 1])
  return out
}
