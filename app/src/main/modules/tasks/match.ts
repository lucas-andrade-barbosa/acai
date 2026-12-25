/** Tells which checkbox is which task when a note's text changes. Nothing here reads or writes the database. */
import { createHash } from 'node:crypto'
import { oneLine } from '@shared/boxes'
import { fold } from '@shared/text'

/** The same words, whatever their case, are the same mark. It is kept instead of the words, which are in the note and the task already. */
export const markOf = (text: string): string => createHash('sha256').update(oneLine(text).toLowerCase()).digest('hex').slice(0, 16)

/**
 * For each checkbox now, the place of the one it was before, or -1 when it is new. The same words come first, wherever
 * they went; then, with `place`, a line with other words in the same place is that line reworded.
 */
export function pair(before: string[], now: string[], place = true): number[] {
  const places = new Map<string, number[]>()
  before.forEach((m, i) => places.set(m, [...(places.get(m) ?? []), i]))
  const out = now.map((m) => places.get(m)?.shift() ?? -1)
  if (!place) return out
  const used = new Set(out)
  let last = -1
  out.forEach((p, i) => {
    if (p < 0 && last + 1 < before.length && !used.has(last + 1)) { out[i] = last + 1; used.add(last + 1) }
    if (out[i]! >= 0) last = out[i]!
  })
  return out
}

/** `Ana: send the proposal` -> who, and what is left. */
export function whoSays(text: string): { who: string; rest: string } | null {
  const m = /^([^:\n]{1,60}):\s+(?=\S)/.exec(text)
  return m ? { who: m[1]!.trim(), rest: text.slice(m[0].length) } : null
}

/** words that say nothing about which task it is */
const SMALL = new Set('para com por dos das que uma pra pro nos nas aos the and for with from del los las und der die das les des'.split(' '))
const NOT = /(?<![\p{L}])(nao|not|never|nunca|sem|without|don't|dont)(?![\p{L}])/u
interface Parts { who: string | null; verb: string; about: Set<string>; all: Set<string>; exact: string[]; not: boolean }
function partsOf(text: string): Parts {
  const said = whoSays(text), rest = said?.rest ?? text
  const written = rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean), [verb = '', ...others] = written.map(fold)
  return {
    who: said && fold(said.who), verb, all: new Set([verb, ...others]), not: NOT.test(fold(rest)),
    about: new Set(others.filter((w) => (w.length > 2 && !SMALL.has(w)) || /\d/.test(w))),
    // names and numbers: what tells apart two tasks that are otherwise worded alike
    exact: written.filter((w, i) => /\d/.test(w) || (i > 0 && /^\p{Lu}/u.test(w))).map(fold),
  }
}
const within = (a: Set<string>, b: Set<string>): boolean => [...a].every((w) => b.has(w))
const samePerson = (a: string, b: string): boolean => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)
const agree = (a: Parts, b: Parts): boolean => a.not === b.not && a.exact.every((w) => b.all.has(w)) && b.exact.every((w) => a.all.has(w))
function share(a: Parts, b: Parts): number {
  const both = [...a.about].filter((w) => b.about.has(w)).length
  return both ? (both + (a.verb === b.verb ? 0.5 : 0)) / (a.about.size + b.about.size - both + 0.5) : 0
}

/**
 * How surely two differently worded tasks are the same one, from 0 (not surely) to 1. What the person did moves along with
 * it, so in doubt it is 0: same person, names and numbers, and about the same things. Only tasks from the same line of the
 * conversation may also differ in the verb or in detail. `given`: the person chose who does it, so another name is expected.
 */
export const sameTask = (a: string, b: string, how: Known): number => same(partsOf(a), partsOf(b), how)
interface Known { line: boolean; given: boolean }
function same(x: Parts, y: Parts, { line, given }: Known): number {
  const person = x.who === null || y.who === null ? x.who === y.who : samePerson(x.who, y.who)
  if (!agree(x, y) || !(person || (line && given))) return 0
  const equal = x.about.size > 0 && x.about.size === y.about.size && within(x.about, y.about)
  const more = Math.min(x.about.size, y.about.size) > 1 && (within(x.about, y.about) || within(y.about, x.about))
  return (line ? equal || more : equal && x.verb === y.verb) ? share(x, y) : 0
}
/** The same for what the model repeats, with more detail, from the person's own notes. */
export function retells(told: string, own: string): number {
  const x = partsOf(told), y = partsOf(own)
  return agree(x, y) && (y.who === null || (x.who !== null && samePerson(x.who, y.who))) && y.about.size > 0 && within(y.about, x.about) && x.all.has(y.verb) ? share(x, y) : 0
}
/** Whether every word of a task is still in a text. */
export const stillSaid = (task: string, text: string): boolean => {
  const { about, verb } = partsOf(task), words = new Set(fold(text).split(/[^\p{L}\p{N}]+/u))
  return about.size > 0 && within(about, words) && words.has(verb)
}

/** The pairs that are the best of both sides. Where two are as good as each other, neither is taken. */
export function best<A, B>(found: { a: A; b: B; like: number }[]): [A, B][] {
  type Top = { like: number; alone: boolean }
  const as = new Map<A, Top>(), bs = new Map<B, Top>()
  const see = <K>(of: Map<K, Top>, key: K, like: number): void => {
    const top = of.get(key)
    if (!top || like > top.like) of.set(key, { like, alone: true })
    else if (like === top.like) top.alone = false
  }
  const first = (top: Top, like: number): boolean => top.alone && top.like === like
  for (const { a, b, like } of found) { see(as, a, like); see(bs, b, like) }
  return found.filter((c) => c.like > 0 && first(as.get(c.a)!, c.like) && first(bs.get(c.b)!, c.like)).map((c) => [c.a, c.b])
}
/** Pairs texts that say the same task, by their places; those that are null are left out. A note can have hundreds, so only two that share a word are compared. */
export function closest(now: (string | null)[], old: (string | null)[], how: (a: number, b: number) => Known): [number, number][] {
  const were = old.map((t) => (t === null ? null : partsOf(t))), saying = new Map<string, number[]>()
  were.forEach((y, b) => y?.about.forEach((w) => { const there = saying.get(w); if (there) there.push(b); else saying.set(w, [b]) }))
  return best(now.flatMap((text, a) => {
    if (text === null) return []
    const x = partsOf(text)
    return [...new Set([...x.about].flatMap((w) => saying.get(w) ?? []))].map((b) => ({ a, b, like: same(x, were[b]!, how(a, b)) })).filter((c) => c.like > 0)
  }))
}
