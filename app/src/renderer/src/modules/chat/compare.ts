import { common } from '@shared/common'
import type { Doc } from '@shared/types'
import { rowsOf, type Row } from './rows'

/** A stretch of a line: in both texts, only in the old one, or only in the new one. `marks` is what it is written in. */
export interface Part { kind: 'same' | 'old' | 'new'; text: string; marks: string[] }
/** `mixed` is a line written differently, with the words that changed; the others are whole lines. `loses` and `gains` name what changes in its form. */
export interface Line { kind: 'same' | 'old' | 'new' | 'mixed'; parts: Part[]; loses: string[]; gains: string[] }

/** more pairs of words than this in lines written differently, and the lines are shown as taken out and put in, so a long text does not hold the window */
const PAIRS = 2_000_000

type Piece = { text: string; marks: string[] }
const pieces = (r: Row): Piece[] => [...(r.sign ? [{ text: r.sign, marks: [] }] : []), ...(r.number ? [{ text: r.number, marks: [] }] : []), ...r.words]
function push(parts: Part[], kind: Part['kind'], p: Piece): void {
  // a break that goes or comes is nothing to see without a sign
  const text = kind === 'same' ? p.text : p.text.replace(/\n/g, '↵\n'), last = parts.at(-1)
  if (last?.kind === kind && last.marks.join('\0') === p.marks.join('\0')) last.text += text; else parts.push({ kind, text, marks: p.marks })
}
const all = (kind: Part['kind'], r: Row): Line => { const parts: Part[] = []; for (const p of pieces(r)) push(parts, kind, p); return { kind, parts, loses: [], gains: [] } }

function between(a: Row, b: Row): Line {
  // the number of an item follows from those before it, so another number alone is no change of this line
  const x = pieces(a.number && b.number ? { ...a, number: b.number } : a), y = pieces(b), parts: Part[] = [], id = (p: Piece) => `${p.text}\0${p.marks.join('\0')}`
  let i = 0, j = 0
  for (const [p, q] of [...common(x.map(id), y.map(id)), [x.length, y.length] as const]) {
    for (const w of x.slice(i, p)) push(parts, 'old', w)
    for (const w of y.slice(j, q)) push(parts, 'new', w)
    if (p < x.length) push(parts, 'same', x[p]!)
    i = p + 1; j = q + 1
  }
  const loses = [...a.forms].filter((f) => !b.forms.has(f)), gains = [...b.forms].filter((f) => !a.forms.has(f))
  // something that has no name here: it is said all the same
  if (!loses.length && !gains.length && parts.every((p) => p.kind === 'same')) gains.push('other')
  return { kind: 'mixed', parts, loses, gains }
}

const solid = (r: Row): string[] => r.words.map((w) => w.text).filter((w) => w.trim())
/** Whether two lines are one line written differently: at least half of the words of the shorter one are in both. */
function alike(a: Row, b: Row): boolean {
  const x = solid(a), y = solid(b), both = common(x, y)
  return x.join(' ') === y.join(' ') || (both.length * 2 >= Math.max(1, Math.min(x.length, y.length)) && both.some(([i]) => /[\p{L}\p{N}]{2,}/u.test(x[i]!)))
}

/** How many of the lists, items and quotes of two lines are the same ones. */
const shared = (a: Row, b: Row): number => { let n = 0; while (a.path[n] && a.path[n] === b.path[n]) n++; return n }
const kinds = (r: Row, n: number): string => r.path.slice(0, n).map((p) => p.type).join()

/**
 * What changes from one document to another, line by line, as it is read. The documents are compared and not their text, so
 * when every line is `same` nothing changes, and whatever changes is in some line.
 */
export function compare(before: Doc | null, after: Doc | null): Line[] {
  const a = rowsOf(before), b = rowsOf(after), out: Line[] = []
  let i = 0, j = 0, last: [number, number] | null = null
  /** Two lines that were in one item, list or quote and are not any more, or the other way round, when no line between them shows why. */
  const apart = (p: number, q: number): string[] => {
    const was = last && shared(a[last[0]]!, a[p]!), is = last && shared(b[last[1]]!, b[q]!), [x, y] = last ?? [0, 0]
    last = [p, q]
    if (was === null || is === null || was === is) return []
    const [between, end, n] = was > is ? [b.slice(y + 1, q), b[q]!, was] : [a.slice(x + 1, p), a[p]!, is]
    return between.some((r) => kinds(r, n) !== kinds(end, n)) ? [] : [was > is ? 'apart' : 'joined']
  }
  for (const [p, q] of [...common(a.map((r) => r.id), b.map((r) => r.id)), [a.length, b.length] as const]) {
    const size = (rows: Row[]) => rows.reduce((n, r) => n + r.words.length, 0)
    const few = (p - i) * (q - j) === 1 || size(a.slice(i, p)) * size(b.slice(j, q)) <= PAIRS
    while (i < p || j < q) {
      const at = i < p && few ? b.slice(j, q).findIndex((r) => alike(a[i]!, r)) : -1
      if (i < p && at < 0) { out.push(all('old', a[i++]!)); continue }
      for (const r of i < p ? b.slice(j, j + at) : b.slice(j, q)) { out.push(all('new', r)); j++ }
      if (i >= p) continue
      const line = between(a[i]!, b[j]!)
      line.gains.push(...apart(i++, j++))
      out.push(line)
    }
    if (p < a.length) {
      const line = all('same', b[q]!), form = apart(p, q)
      out.push(form.length ? { ...line, kind: 'mixed', gains: form } : line)
    }
    i = p + 1; j = q + 1
  }
  return out
}

/** Long stretches that stay as they were are left out, but for the lines beside a change. */
export function shorten(lines: Line[], beside = 2): (Line | { kind: 'skipped'; n: number })[] {
  const near = lines.map((_, i) => lines.slice(Math.max(0, i - beside), i + beside + 1).some((l) => l.kind !== 'same'))
  const out: (Line | { kind: 'skipped'; n: number })[] = []
  for (let i = 0; i < lines.length;) {
    let end = i
    while (end < lines.length && !near[end]) end++
    // one or two lines take no more room than saying that they are there
    if (end - i > 2) { out.push({ kind: 'skipped', n: end - i }); i = end } else out.push(lines[i++]!)
  }
  return out
}
