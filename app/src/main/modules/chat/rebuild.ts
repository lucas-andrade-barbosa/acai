import { common } from '@shared/common'
import { docToMarkdown } from '@shared/doc'
import { dropSources } from '@shared/sources'
import type { Doc, DocNode } from '@shared/types'
import { inert } from '../../material'

/** more pairs of blocks and lines than this and only the ends are matched line by line */
const MOST = 1_000_000
const LISTS = new Set(['bulletList', 'orderedList', 'taskList'])
const OF_TABLE = new Set(['table', 'tableRow', 'tableCell', 'tableHeader'])
const HOLDS = new Set([...LISTS, ...OF_TABLE, 'listItem', 'taskItem', 'blockquote'])
const IN_LIST: Record<string, string> = { listItem: 'bulletList', taskItem: 'taskList' }

interface Options {
  /** a part of the text that is not a copy of a block, as a document */
  parse: (markdown: string) => Doc
  /** the lines are the text itself, with its empty lines, and not the numbered lines a model was shown */
  exact?: boolean
  /** a document that may know a block `base` has not */
  also?: Doc | null
}

/**
 * The document a text stands for, when that text is `base` with changes. Markdown cannot say all that a document can, so it is
 * not simply read back: each block whose lines are all there is the block `base` has, and only what is between them is read.
 * In a list, a quote or a table that changed, the same goes for each part.
 */
export function rebuild(text: string, base: Doc | null, o: Options): Doc {
  /** a line the way it was shown */
  const seen = (l: string): string => (o.exact ? dropSources(l) : inert(dropSources(l)).replace(/[^\S\n]/g, ' ')).trimEnd()
  const linesOf = (n: DocNode): string[] => {
    const l = docToMarkdown({ type: 'doc', content: [n] }).split('\n').map(seen)
    return l.some(Boolean) ? (o.exact ? l : l.filter(Boolean)) : []
  }
  /** What a block says, in its form; null for one that says nothing. */
  const key = (n: DocNode): string | null => {
    if (n.type === 'tableRow' || n.type === 'tableCell' || n.type === 'tableHeader') return `${n.type === 'tableRow' ? 'row' : 'cell'} ${JSON.stringify((n.content ?? []).map(key))}`
    const l = linesOf(IN_LIST[n.type] ? { type: IN_LIST[n.type]!, content: [n] } : n)
    return l.length ? `${n.type} ${l.join('\n')}` : null
  }

  const lines = text.split('\n'), blocks = base?.content ?? [], kept = new Set<DocNode>()
  const rows = lines.map((l, at) => ({ at, text: seen(l) })).filter((r) => o.exact || r.text)
  const shown = blocks.map(linesOf)
  // three backticks that are text in the note do not open a block of code
  const plain = new Set(blocks.some((b) => b.type === 'codeBlock') ? [] : shown.flat().filter((l) => l.startsWith('```')))
  const code = insideCode(lines.map((l) => (plain.has(seen(l)) ? '' : l)))
  const fits = (i: number, j: number): boolean => {
    const want = shown[i]!, end = j + want.length
    if (end > rows.length || !want.every((l, k) => l === rows[j + k]!.text) || code[rows[j]!.at]) return false
    // an empty line in the middle makes two of a paragraph, a quote or a table; code was shown without its empty lines
    return LISTS.has(blocks[i]!.type) || blocks[i]!.type === 'codeBlock' || rows[end - 1]!.at - rows[j]!.at === want.length - 1
  }
  const found = places(shown.map((l) => l.length), rows.length, fits, (j) => !rows[j]!.text)
  /** Whether the text right beside a block goes on with it, so that it is no longer the block it was. */
  const joined = (i: number, edge: number, step: 1 | -1, next: [number, number] | undefined): boolean => {
    let l = edge + step
    while (rows[l] && !rows[l]!.text) l += step
    if (!rows[l] || (next && l >= next[1] && l < next[1] + shown[next[0]]!.length)) return false
    const { type } = blocks[i]!, line = rows[l]!.text
    if (LISTS.has(type)) return /^\s*([-*+]|\d+[.)])\s/.test(line) || /^\s{2,}\S/.test(line)
    if (Math.abs(rows[l]!.at - rows[edge]!.at) > 1) return false
    return type === 'blockquote' ? /^[>›]/.test(line) : type === 'table' ? line.includes('|') : !!o.exact && type === 'paragraph' && isPlain(line)
  }
  const whole = found.filter(([i, j], k) => !joined(i, j, -1, found[k - 1]) && !joined(i, j + shown[i]!.length - 1, 1, found[k + 1]))

  /** `nodes`, read from a text, with each part that `from` has taken from there. */
  const settle = (nodes: DocNode[], from: DocNode[], byPlace = false): DocNode[] => {
    const a = nodes.map((n, i) => key(n) ?? `\0new ${i}`), b = from.map((n, i) => key(n) ?? `\0old ${i}`), out: DocNode[] = []
    const pairs = byPlace && a.length === b.length ? a.flatMap((k, i): [number, number][] => (k === b[i] ? [[i, i]] : [])) : common(a, b)
    let i = 0, j = 0
    for (const [p, q] of [...pairs, [nodes.length, from.length] as const]) {
      let left = from.slice(j, q)
      for (const n of nodes.slice(i, p)) {
        const at = HOLDS.has(n.type) ? left.findIndex((x) => x.type === n.type || (OF_TABLE.has(n.type) && n.type !== 'table' && n.type !== 'tableRow')) : -1
        if (at < 0) { out.push(n); continue }
        const old = left[at]!, table = OF_TABLE.has(n.type)
        left = left.slice(at + 1)
        // Markdown has no widths of columns, and a first row that is always a heading
        out.push({ ...n, ...(table ? { type: old.type, ...(old.attrs || n.attrs ? { attrs: { ...old.attrs, ...n.attrs } } : {}) } : {}), content: settle(n.content ?? [], old.content ?? [], n.type === 'tableRow') })
      }
      if (q < from.length) {
        out.push(from[q]!); kept.add(from[q]!)
        for (let k = q + 1; k < from.length && b[k]!.startsWith('\0') && !a[p + 1]?.startsWith('\0'); k++) { out.push(from[k]!); kept.add(from[k]!) }
      }
      i = p + 1; j = q + 1
    }
    return out
  }

  const out: DocNode[] = []
  let i = 0, from = 0
  const between = (to: number, until: number): void => {
    const part = lines.slice(from, until)
    if (part.some((l) => l.trim())) out.push(...settle(o.parse(part.join('\n')).content ?? [], blocks.slice(i, to)))
  }
  /** Blocks without text were not shown, so nobody took them out: they stay with the block beside them. */
  const silent = (at: number, step: 1 | -1): DocNode[] => {
    const some: DocNode[] = []
    for (let k = at + step; blocks[k] && !shown[k]!.length && !kept.has(blocks[k]!); k += step) { some.push(blocks[k]!); kept.add(blocks[k]!) }
    return step > 0 ? some : some.reverse()
  }
  for (const [p, j] of whole) {
    between(p, rows[j]!.at)
    out.push(...silent(p, -1), blocks[p]!, ...silent(p, 1))
    kept.add(blocks[p]!)
    i = p + 1; from = rows[j + shown[p]!.length - 1]!.at + 1
  }
  between(blocks.length, lines.length)

  // what is left was moved: each block that is no longer in its place can be taken once
  const free = new Map<string, DocNode[]>(), known = new Set<string>()
  const offer = (n: DocNode, ours: boolean): void => {
    if (kept.has(n)) return
    const k = key(n)
    if (k && (ours || !known.has(k))) { const same = free.get(k); if (same) same.push(n); else free.set(k, [n]) }
    if (n.type !== 'table') n.content?.forEach((c) => offer(c, ours))
  }
  const learn = (n: DocNode): void => { const k = key(n); if (k) known.add(k); n.content?.forEach(learn) }
  blocks.forEach((b) => offer(b, true))
  if (o.also) { blocks.forEach(learn); o.also.content?.forEach((b) => offer(b, false)) }
  const used = (n: DocNode): boolean => kept.has(n) || !!n.content?.some(used)
  const use = (n: DocNode): void => { kept.add(n); n.content?.forEach(use) }
  const move = (n: DocNode): DocNode => {
    if (kept.has(n)) return n
    const known = free.get(key(n) ?? '')?.find((x) => !used(x))
    if (known) { use(known); return known }
    return n.type === 'table' || !HOLDS.has(n.type) || !n.content ? n : { ...n, content: n.content.map(move) }
  }
  const content = out.map(move)
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

/** A line of text and nothing else: no list, heading, quote, table row or line inside an item. */
export const isPlain = (l: string): boolean => /^\S/.test(l) && !/^(#{1,6}\s|[>›]|```|[-*+]\s|\d+[.)]\s|\|)/.test(l) && !/\|/.test(l)

/** Which lines are inside a block of code, or end one. */
function insideCode(lines: string[]): boolean[] {
  let code = false
  return lines.map((l) => { const was = code; if (l.startsWith('```')) code = !code; return was })
}

/** The blocks that are found among the lines, in order and as many lines as can be: `[block, first line]`. `sizes` are their lines. */
function places(sizes: number[], lines: number, fits: (i: number, j: number) => boolean, blank: (j: number) => boolean): [number, number][] {
  const start: [number, number][] = [], end: [number, number][] = [], middle: [number, number][] = []
  let i = 0, j = 0, n = sizes.length, m = lines
  for (; i < n; i++) {
    while (j < m && blank(j)) j++
    if (!sizes[i]) continue
    if (!fits(i, j)) break
    start.push([i, j]); j += sizes[i]!
  }
  for (; n > i; n--) {
    const s = sizes[n - 1]!
    while (m > j && blank(m - 1)) m--
    if (!s) continue
    if (m - s < j || !fits(n - 1, m - s)) break
    end.push([n - 1, m - s]); m -= s
  }
  if (n > i && m > j && (n - i) * (m - j) <= MOST) {
    const w = m - j + 1, best = new Uint32Array((n - i + 1) * w)
    const at = (a: number, b: number): number => best[(a - i) * w + b - j]!
    const take = (a: number, b: number): number => (sizes[a] && b + sizes[a]! <= m && fits(a, b) ? sizes[a]! + at(a + 1, b + sizes[a]!) : 0)
    for (let a = n - 1; a >= i; a--) for (let b = m - 1; b >= j; b--) best[(a - i) * w + b - j] = Math.max(at(a + 1, b), at(a, b + 1), take(a, b))
    for (let a = i, b = j; a < n && b < m;) {
      const t = take(a, b)
      if (t && t === at(a, b)) { middle.push([a, b]); b += sizes[a]!; a++ } else if (at(a + 1, b) === at(a, b)) a++; else b++
    }
  }
  return [...start, ...middle, ...end.reverse()]
}
