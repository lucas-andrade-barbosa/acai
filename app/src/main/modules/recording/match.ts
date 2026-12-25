import type { Id, SegmentSource } from '@shared/types'
import { newId } from '../../core/db'
import type { SavedLine } from './store'

/** How a transcript read again from the kept sound takes the place of the one there is. Nothing here touches the database. */

export interface Span { startMs: number; endMs: number }
/** What an engine understood. `speaker` tells voices apart within one `part`, and says nothing about other parts. */
export interface Read extends Span { text: string; speaker?: string; part: number }

/** the times of a line are a little off: this much around redacted words is not read either */
const SEALED = 250
const REMOVED = 100
/** a line this far from another, in silence, is taken for the same voice, and may go on with its words */
const NEAR = 2000

const length = (s: Span): number => Math.max(0, s.endMs - s.startMs)
export const shared = (a: Span, b: Span): number => Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs))
const wider = (s: Span, by: number): Span => ({ startMs: s.startMs - by, endMs: s.endMs + by })
/** The same time without overlaps, in order. */
export function union(spans: Span[]): Span[] {
  const out: Span[] = []
  for (const s of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    const last = out.at(-1)
    if (last && s.startMs <= last.endMs) last.endMs = Math.max(last.endMs, s.endMs)
    else if (length(s)) out.push({ startMs: s.startMs, endMs: s.endMs })
  }
  return out
}
/** The first of these spans (in order, not overlapping) that ends after `ms`. */
function after(spans: Span[], ms: number): number {
  let low = 0, high = spans.length
  while (low < high) { const mid = (low + high) >> 1; if (spans[mid]!.endMs > ms) high = mid; else low = mid + 1 }
  return low
}
const within = (s: Span, spans: Span[]): Span[] => {
  const out: Span[] = []
  for (let i = after(spans, s.startMs); i < spans.length && spans[i]!.startMs < s.endMs; i++) out.push({ startMs: Math.max(s.startMs, spans[i]!.startMs), endMs: Math.min(s.endMs, spans[i]!.endMs) })
  return out
}
/** how much of `s` lies in `spans`, which are in order and do not overlap */
export const inside = (s: Span, spans: Span[]): number => within(s, spans).reduce((ms, x) => ms + length(x), 0)
/** What two such lists have in common. */
export const both = (a: Span[], b: Span[]): Span[] => a.flatMap((x) => within(x, b))
/** What is left of `spans` without `holes`. */
export function minus(spans: Span[], holes: Span[]): Span[] {
  const out: Span[] = [], cut = union(holes)
  for (const s of union(spans)) {
    let from = s.startMs
    for (const h of within(s, cut)) { if (h.startMs > from) out.push({ startMs: from, endMs: h.startMs }); from = h.endMs }
    if (s.endMs > from) out.push({ startMs: from, endMs: s.endMs })
  }
  return out
}
/** Finds the lines said during a time without looking at all of them. */
function finder(lines: SavedLine[]): (s: Span) => SavedLine[] {
  const sorted = [...lines].sort((a, b) => a.startMs - b.startMs), ends: number[] = []
  for (const l of sorted) ends.push(Math.max(ends.at(-1) ?? -Infinity, l.endMs))
  return (s) => {
    let low = 0, high = sorted.length
    while (low < high) { const mid = (low + high) >> 1; if (sorted[mid]!.startMs < s.endMs) low = mid + 1; else high = mid }
    const out: SavedLine[] = []
    for (let i = low - 1; i >= 0 && ends[i]! > s.startMs; i--) if (sorted[i]!.endMs > s.startMs) out.push(sorted[i]!)
    return out.reverse()
  }
}

/** When something was said that must not come back. A hidden line that repeats it is the same words once more. */
export function secrets(old: SavedLine[], removed: Span[]): Span[] {
  const known = union([...removed, ...old.filter((l) => l.redacted)])
  return union([...known, ...old.filter((l) => l.hidden && inside(l, known) > length(l) / 2)])
}
/** The lines with something in them that `change` takes out, also when only two in a row have it together: an engine may divide a number between them. */
export function holding<T extends Span & { text: string; hidden?: boolean }>(lines: T[], change: (text: string) => string): T[] {
  const out = new Set(lines.filter((l) => change(l.text) !== l.text))
  // what is hidden only repeats somebody, and may stand between the two
  const seen = lines.filter((l) => !l.hidden).sort((a, b) => a.startMs - b.startMs)
  for (const [i, b] of seen.entries()) {
    const a = seen[i - 1]
    if (a && b.startMs - a.endMs < NEAR && change(`${a.text} ${b.text}`) !== `${change(a.text)} ${change(b.text)}`) out.add(a).add(b)
  }
  return [...out]
}
/** Takes out whatever has a part of `secret` in it, however small, and with it the time it stood for: there the lines that are now stay. */
export function sieve<T extends Span>(read: T[], covered: Span[], secret: Span[]): { read: T[]; gone: T[]; covered: Span[] } {
  const gone = read.filter((r) => inside(r, secret) > 0), out = new Set(gone)
  return gone.length ? { read: read.filter((r) => !out.has(r)), gone, covered: minus(covered, gone) } : { read, gone, covered }
}

/**
 * What stays as it is, and what is silenced before anything is read: redacted words, words the person deleted, and lines whose sound
 * was not all kept, which would otherwise come twice. Silenced words reach no service and cannot come back.
 */
export function plan(old: SavedLine[], covered: Span[], removed: Span[]): { stays: SavedLine[]; quiet: Span[] } {
  const heard = union(covered), stays = new Set(old.filter((l) => l.redacted))
  let quiet = union([...[...stays].map((l) => wider(l, SEALED)), ...secrets(old, removed).map((s) => wider(s, REMOVED))])
  for (;;) {
    const lost = both(heard, quiet)
    const more = old.filter((l) => !stays.has(l) && length(l) - inside(l, heard) + inside(l, lost) > Math.max(300, length(l) / 10))
    if (!more.length) return { stays: old.filter((l) => stays.has(l)), quiet }
    for (const l of more) stays.add(l)
    // what is hidden only repeats somebody whose words are still wanted
    quiet = union([...quiet, ...more.filter((l) => !l.hidden)])
  }
}

/** What was understood, and for which time it stands. In `silenced` nothing could be heard, so nothing said there is in it. */
export interface Fresh<T extends Span> { read: T[]; covered: Span[]; silenced: Span[] }
/**
 * Decides, for lines that are there and others that should take their place, which of both count. Nothing that was deleted or redacted
 * since comes in, not as a part of a longer line either; where a line is left out for that, the ones that are there stay, and nothing is said twice.
 */
export function fit<T extends Span>(old: SavedLine[], fresh: Fresh<T>, removed: Span[]): { stays: SavedLine[]; read: T[]; /** left out for what is in them */ cut: number } {
  const first = sieve(fresh.read, fresh.covered, minus(secrets(old, removed), fresh.silenced))
  let { read, covered } = first
  for (;;) {
    const { stays, quiet } = plan(old, covered, removed), said = minus(stays.filter((l) => !l.hidden), fresh.silenced)
    const twice = new Set(read.filter((r) => inside(r, said) > Math.max(500, length(r) / 4)))
    if (!twice.size) return { stays, read: read.filter((r) => inside(r, quiet) <= length(r) / 2), cut: first.gone.length }
    read = read.filter((r) => !twice.has(r))
    covered = minus(covered, [...twice])
  }
}

/** Where the words of lines that are no longer there went: the line that says most of what each said. */
export function moves(from: SavedLine[], to: SavedLine[]): { from: Id; to: Id }[] {
  const here = new Set(to.map((l) => l.id)), at = finder(to.filter((l) => !l.hidden))
  return from.filter((l) => !here.has(l.id)).flatMap((l) => {
    const best = at(l).reduce<SavedLine | null>((a, b) => (a && shared(a, l) >= shared(b, l) ? a : b), null)
    return best ? [{ from: l.id, to: best.id }] : []
  })
}

/** Who said something: a voice of the transcript there is. */
interface Who { source: SegmentSource; voice: string | null; speaker: string | null; speakerId: Id | null }
interface Names {
  /** for the voices that nobody spoke with before */
  key: string
  /** the highest number a voice of this note has */
  voices: number
  /** the name a person gave to a voice */
  named(source: SegmentSource, voice: string): string | null
  /** what a voice is called without one */
  label(voice: string): string | null
}
const idOf = (l: SavedLine): string => `${l.source}|${l.voice ?? `was:${l.speaker ?? ''}`}`

/**
 * The transcript as it would be. Voices and names pass to the lines said at the same time, and so do the ids, so that links to a line
 * still lead to its words. What stays is added unchanged.
 */
export function merge(noteId: Id, old: SavedLine[], stays: SavedLine[], reads: Read[], names: Names): SavedLine[] {
  const kept = new Set(stays), base = old.filter((l) => !kept.has(l) && !l.hidden)
  const said = reads.filter((r) => r.text.trim() && length(r)), at = finder(base)
  const known = new Map<string, Who>()
  for (const l of base) if (!known.has(idOf(l))) known.set(idOf(l), { source: l.source, voice: l.voice ?? null, speakerId: l.speakerId, speaker: l.voice ? names.named(l.source, l.voice) ?? names.label(l.voice) : l.speaker })
  const near = said.map((r) => at(r).map((line) => ({ line, ms: shared(r, line) })).sort((a, b) => b.ms - a.ms))

  const voices = whose(said, near, known, names)
  const ids = sameIds(near)
  const out = said.map((r, i): SavedLine => {
    const best = near[i]![0]
    const close = (): SavedLine | undefined => {
      const gap = (l: SavedLine): number => Math.max(l.startMs - r.endMs, r.startMs - l.endMs)
      return at(wider(r, NEAR)).reduce<SavedLine | undefined>((a, b) => (a && gap(a) <= gap(b) ? a : b), undefined)
    }
    const like = r.speaker === undefined ? best?.line ?? close() : undefined
    const who = r.speaker !== undefined ? voices.get(group(r))! : like ? known.get(idOf(like))! : { source: 'import' as const, voice: `r:${names.key}`, speaker: null, speakerId: null }
    // a name given to one line alone
    const own = best?.line.named && best.ms >= length(r) / 2 ? best.line : null
    return {
      id: ids.get(i) ?? newId(), noteId, source: who.source, voice: who.voice, speaker: own ? own.speaker : who.speaker, speakerId: own ? own.speakerId : who.speakerId, named: !!own,
      startMs: Math.round(r.startMs), endMs: Math.round(r.endMs), text: r.text.trim(), final: true, redacted: false, hidden: false,
    }
  })
  return [...out, ...stays].sort((a, b) => a.startMs - b.startMs)
}

const group = (r: Read): string => `${r.part}|${r.speaker}`
type Near = { line: SavedLine; ms: number }[]

/** Finds out which known voice each new one is. Two voices of the same time are never one, and one voice may have a new number in each part. */
function whose(said: Read[], near: Near[], known: Map<string, Who>, names: Names): Map<string, Who> {
  const groups = new Map<string, Span & { total: number; by: Map<string, number>; sides: Map<SegmentSource, number> }>()
  said.forEach((r, i) => {
    if (r.speaker === undefined) return
    const g = groups.get(group(r)) ?? { startMs: r.startMs, endMs: r.endMs, total: 0, by: new Map<string, number>(), sides: new Map<SegmentSource, number>() }
    groups.set(group(r), g)
    g.startMs = Math.min(g.startMs, r.startMs)
    g.endMs = Math.max(g.endMs, r.endMs)
    for (const { line, ms } of near[i]!) {
      g.total += ms
      g.by.set(idOf(line), (g.by.get(idOf(line)) ?? 0) + ms)
      g.sides.set(line.source, (g.sides.get(line.source) ?? 0) + ms)
    }
  })
  // half of what it says at least: a word that crosses somebody else's does not make it theirs
  const pairs = [...groups].flatMap(([key, g]) => [...g.by].filter(([, ms]) => ms >= g.total / 2).map(([id, ms]) => ({ key, g, id, ms }))).sort((a, b) => b.ms - a.ms)
  // "the others" as a whole, whom nobody could tell apart: now that somebody can, each gets a number
  const crowd = new Set([...known].filter(([id, w]) => w.source !== 'mic' && w.voice?.startsWith('r:') && !w.speaker
    && pairs.some((a) => a.id === id && pairs.some((b) => b.id === id && b !== a && shared(a.g, b.g) > 0))).map(([id]) => id))
  const out = new Map<string, Who>(), taken = new Map<string, Span[]>()
  for (const { key, g, id } of pairs) {
    const others = taken.get(id) ?? []
    if (out.has(key) || crowd.has(id) || others.some((o) => shared(o, g) > 0)) continue
    out.set(key, known.get(id)!)
    taken.set(id, [...others, g])
  }
  let n = names.voices
  for (const [key, g] of groups) {
    if (out.has(key)) continue
    const voice = `n:${++n}:${names.key}`, source = [...g.sides].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'system'
    out.set(key, { source, voice, speaker: names.label(voice), speakerId: null })
  }
  return out
}

/** Each old id goes to the one new line that says most of it. */
function sameIds(near: Near[]): Map<number, Id> {
  const out = new Map<number, Id>(), used = new Set<Id>()
  for (const { i, line } of near.flatMap((list, i) => list.map((x) => ({ i, ...x }))).sort((a, b) => b.ms - a.ms)) {
    if (out.has(i) || used.has(line.id)) continue
    out.set(i, line.id)
    used.add(line.id)
  }
  return out
}
