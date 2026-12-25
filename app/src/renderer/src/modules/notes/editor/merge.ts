import { Fragment, Slice, type Node, type NodeType } from '@tiptap/pm/model'
import { Transform, type Step } from '@tiptap/pm/transform'

/** One stretch of a document replaced by another; `b` is where the new stretch is in the other document. */
interface Change { from: number; to: number; slice: Slice; size: number; b: number; /** only the kind or a property of the block that starts at `from` changes, such as a task being ticked */ block?: Node }

/** Makes one change, or none when it does not fit. */
function make(tr: Transform, { from, to, slice, size, block }: Change): boolean {
  try {
    const one = new Transform(tr.doc)
    if (block) one.setNodeMarkup(from, block.type, block.attrs)
    // `replace` leaves out what does not fit, and nothing may be left out
    else if (one.replace(from, to, slice).doc.content.size !== tr.doc.content.size - (to - from) + size) return false
    for (const step of one.steps) tr.step(step)
    return true
  } catch { return false }
}
/** Makes changes given in order, the last one first, so the places of the others stay right. Null when one does not fit. */
function makeAll(doc: Node, changes: Change[]): Transform | null {
  const tr = new Transform(doc)
  return changes.reduceRight((ok, c) => ok && make(tr, c), true) ? tr : null
}

// ---- what changed between two documents

/** The items two rows have in common, in order (Myers). Rows that differ in very many places only match at their ends. */
function common(n: number, m: number, same: (i: number, j: number) => boolean): [number, number][] {
  const start: [number, number][] = [], end: [number, number][] = [], middle: [number, number][] = []
  while (start.length < Math.min(n, m) && same(start.length, start.length)) start.push([start.length, start.length])
  const s = start.length
  while (end.length < Math.min(n, m) - s && same(n - 1 - end.length, m - 1 - end.length)) end.push([n - 1 - end.length, m - 1 - end.length])
  const N = n - s - end.length, M = m - s - end.length
  const steps: Map<number, number>[] = []
  let far = new Map([[1, 0]])
  search: for (let d = 0; N && M && d <= Math.min(N + M, 500); d++) {
    steps.push(far)
    const next = new Map<number, number>()
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (far.get(k - 1) ?? -1) < (far.get(k + 1) ?? -1)) ? far.get(k + 1)! : far.get(k - 1)! + 1
      while (x < N && x - k < M && same(s + x, s + x - k)) x++
      next.set(k, x)
      if (x < N || x - k < M) continue
      for (let y = M; d >= 0 && (x > 0 || y > 0); d--) {
        const before = steps[d]!, at = x - y
        const from = at === -d || (at !== d && (before.get(at - 1) ?? -1) < (before.get(at + 1) ?? -1)) ? at + 1 : at - 1
        const px = d ? before.get(from)! : 0, py = d ? px - from : 0
        while (x > px && y > py) middle.push([s + --x, s + --y])
        x = px; y = py
      }
      break search
    }
    far = next
  }
  return [...start, ...middle.reverse(), ...end.reverse()]
}
/** Calls `found` for each stretch between common items. */
function gaps(n: number, m: number, pairs: [number, number][], found: (i: number, iEnd: number, j: number, jEnd: number) => void): void {
  let i = 0, j = 0
  for (const [x, y] of [...pairs, [n, m] as const]) { if (x > i || y > j) found(i, x, j, y); i = x + 1; j = y + 1 }
}

const starts = (sizes: number[]): number[] => { let pos = 0; return [0, ...sizes.map((s) => (pos += s))] }
/** The words of a line, each with the spaces after it. Anything that is not text is one item. */
const words = (line: Node): Node[] => line.content.content.flatMap((n) => (n.isText ? (n.text!.match(/\s+|\S+\s*/g) ?? []).map((w) => (n.type.schema.text(w, n.marks))) : [n]))
/** The smallest stretch that differs, as places in `a` and `b`. */
function stretch(a: Fragment, b: Fragment): { from: number; to: number; toB: number } {
  const from = a.findDiffStart(b) ?? 0
  const end = a.findDiffEnd(b) ?? { a: from, b: from }
  const overlap = Math.max(0, from - Math.min(end.a, end.b))
  return { from, to: end.a + overlap, toB: end.b + overlap }
}
/** The words and images of a stretch, whatever the blocks around them. */
const says = (f: Fragment): string => { let t = ''; f.descendants((n) => { t += n.isText ? n.text! : n.isLeaf ? JSON.stringify(n.toJSON()) : '' }); return t }
const isList = (t: NodeType) => t.name === 'bulletList' || t.name === 'orderedList'
/** Whether one block can become the other without its content being taken out: a task ticked, a line made a heading, bullets made numbers. */
const kin = (a: Node, b: Node): boolean => !a.isLeaf && !b.isLeaf && (a.type === b.type || (a.isTextblock && b.isTextblock && !a.type.spec.code && !b.type.spec.code) || (isList(a.type) && isList(b.type)))
/** How much of the text of two blocks of the same kind is alike, from 0 to 1. */
function likeness(a: Node, b: Node): number {
  if (!kin(a, b)) return 0
  const x = a.textBetween(0, a.content.size, ' '), y = b.textBetween(0, b.content.size, ' '), least = Math.min(x.trim().length, y.trim().length)
  if (!least) return 0.5 // an empty line that was written in, or a line that was emptied
  let ends = 0, tail = 0
  while (ends < least && x[ends] === y[ends]) ends++
  while (tail < least - ends && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++
  const left = new Map<string, number>()
  for (const w of x.match(/\S+/g) ?? []) left.set(w, (left.get(w) ?? 0) + 1)
  let shared = 0
  for (const w of y.match(/\S+/g) ?? []) if (left.get(w)) { left.set(w, left.get(w)! - 1); shared += w.length }
  return Math.max(ends + tail, shared) / least
}
/** Which blocks of two short rows are the same block written differently. */
function alike(a: Node[], b: Node[]): [number, number][] {
  // a list or a table is compared inside, item by item
  if (a.length === 1 && b.length === 1 && !a[0]!.isTextblock && kin(a[0]!, b[0]!)) return [[0, 0]]
  if (a.length * b.length > 2500) return []
  const like = a.map((x) => b.map((y) => { const l = likeness(x, y); return l >= (x.isTextblock ? 0.5 : 0.25) ? l : 0 }))
  const best = Array.from({ length: a.length + 1 }, () => Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, like[i]![j]! ? like[i]![j]! + best[i + 1]![j + 1]! : 0)
  const out: [number, number][] = []
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (like[i]![j]! && best[i]![j] === like[i]![j]! + best[i + 1]![j + 1]!) out.push([i++, j++])
    else if (best[i]![j] === best[i + 1]![j]) i++
    else j++
  }
  return out
}

/** Every place where the content of `a`, which starts at `at`, has to change to become the content of `b`, which starts at `atB`. */
function diff(a: Node, b: Node, at: number, atB: number, out: Change[]): void {
  const add = (from: number, to: number, fromB: number, toB: number) => { out.push({ from: at + from, to: at + to, slice: b.slice(fromB, toB), size: toB - fromB, b: atB + fromB }) }
  const line = a.isTextblock
  const as = line ? words(a) : a.content.content, bs = line ? words(b) : b.content.content
  const pa = starts(as.map((n) => n.nodeSize)), pb = starts(bs.map((n) => n.nodeSize))
  gaps(as.length, bs.length, common(as.length, bs.length, (i, j) => as[i]!.eq(bs[j]!)), (i, iEnd, j, jEnd) => {
    const s = stretch(a.content.cut(pa[i]!, pa[iEnd]), b.content.cut(pb[j]!, pb[jEnd]))
    // a line split in two, or two lines joined, with no word changed
    const cut = i < iEnd && j < jEnd && (s.from === s.to || s.from === s.toB) && !says(a.slice(pa[i]! + s.from, pa[i]! + s.to).content) && !says(b.slice(pb[j]! + s.from, pb[j]! + s.toB).content)
    // letters put in or taken out are found inside a word; a word written anew changes as a whole
    if (line && s.from < s.to && s.from < s.toB) { add(pa[i]!, pa[iEnd]!, pb[j]!, pb[jEnd]!); return }
    if (line || cut) { add(pa[i]! + s.from, pa[i]! + s.to, pb[j]! + s.from, pb[j]! + s.toB); return }
    let x = i, y = j
    for (const [p, q] of [...alike(as.slice(i, iEnd), bs.slice(j, jEnd)), [iEnd - i, jEnd - j] as const]) {
      const nx = i + p, ny = j + q
      // block by block, so that a block written in here does not keep the others from changing
      if (x === nx) { if (y < ny) add(pa[x]!, pa[x]!, pb[y]!, pb[ny]!) }
      else for (let k = x; k < nx; k++) add(pa[k]!, pa[k + 1]!, pb[k === x ? y : ny]!, pb[ny]!)
      if (nx < iEnd) {
        const from = at + pa[nx]!, to = atB + pb[ny]!
        if (!as[nx]!.sameMarkup(bs[ny]!)) out.push({ from, to: from + 1, slice: Slice.empty, size: 1, b: to, block: bs[ny]! })
        diff(as[nx]!, bs[ny]!, from + 1, to + 1, out)
      }
      x = nx + 1; y = ny + 1
    }
  })
}

/** What has to change in `a` to make it `b`, in order. Empty when they are equal. */
function differences(a: Node, b: Node): Change[] {
  const out: Change[] = []
  diff(a, b, 0, 0, out)
  if (makeAll(a, out)?.doc.eq(b)) return out
  const s = stretch(a.content, b.content)
  const one: Change = { from: s.from, to: s.to, slice: b.slice(s.from, s.toB), size: s.toB - s.from, b: s.from }
  return makeAll(a, [one])?.doc.eq(b) ? [one] : [{ from: 0, to: a.content.size, slice: b.slice(0, b.content.size), size: b.content.size, b: 0 }]
}
/** The steps that make `a` into `b`. */
export const stepsTo = (a: Node, b: Node): Step[] => makeAll(a, differences(a, b))!.steps

// ---- joining

/** The words and images of a stretch, and how many times each is there. */
function count(f: Fragment): Map<string, number> {
  const out = new Map<string, number>(), add = (w: string) => out.set(w, (out.get(w) ?? 0) + 1)
  let line = ''
  const end = () => { for (const w of line.match(/\S+/g) ?? []) add(w); line = '' }
  f.descendants((n) => { if (n.isText) line += n.text!; else { if (n.isBlock) end(); else line += ' '; if (n.isLeaf && n.type.name !== 'hardBreak') add(JSON.stringify(n.toJSON())) } })
  end()
  return out
}
/** Whether `now` has something written that is in none of the others. */
const written = (now: Fragment, ...others: Fragment[]): boolean => { const had = others.map(count); return [...count(now)].some(([w, n]) => had.every((h) => n > (h.get(w) ?? 0))) }

/** Puts a copy of the block of `theirs` at `pos` next to the place `at`: as another item in a list, in the same cell of a table, or else on its own. */
function putBeside(tr: Transform, at: number, theirs: Node, pos: number): boolean {
  const $their = theirs.resolve(pos), $at = tr.doc.resolve(at)
  // the block alone, then inside the item, the list or the quote it was in
  const copies = [{ node: theirs.nodeAt(pos)!, inside: $their.parent.type }]
  for (let d = $their.depth; d > 0; d--) {
    const around = $their.node(d), node = copies.at(-1)!.node
    if (around.type.spec.tableRole || !around.type.validContent(Fragment.from(node))) break
    copies.push({ node: around.copy(Fragment.from(node)), inside: $their.node(d - 1).type })
  }
  for (let d = $at.depth; d >= 0; d--) {
    const type = $at.node(d).type
    if (d && (type.isTextblock || /Item$/.test(type.name) || type.spec.tableRole === 'row' || type.spec.tableRole === 'table')) continue
    const place = d === $at.depth ? at : $at.after(d + 1)
    for (const { node } of d ? copies.filter((c) => c.inside === type) : copies.slice().reverse()) if (make(tr, { from: place, to: place, slice: new Slice(Fragment.from(node), 0, 0), size: node.nodeSize, b: pos })) return true
  }
  return false
}

/**
 * The steps that give `ours` what changed from `base` to `theirs`. Nothing written on either side is ever left out: where a change
 * of theirs has no place in `ours`, because both changed the same words or its block is gone, their version of the block is put beside.
 */
export function bring(base: Node, ours: Node, theirs: Node): Step[] {
  if (ours.eq(theirs)) return []
  const own = differences(base, ours), tr = new Transform(ours)
  /** Where a change goes in `ours`. Changes of ours at the same place are in `met`, and then `to` is where the last one ends. */
  const place = (c: Change): { from: number; to: number; met: Fragment[] } => {
    let by = 0, after = -1
    const met: Fragment[] = []
    for (const o of own) {
      if (c.to <= o.from) break
      by += o.size - (o.to - o.from)
      if (c.from < o.to) { after = o.to + by; met.push(o.slice.content) }
    }
    return met.length ? { from: after, to: after, met } : { from: c.from + by, to: c.to + by, met }
  }
  const beside = new Set<number>()
  for (const c of differences(base, theirs).reverse()) {
    const at = place(c), before = base.slice(c.from, c.to).content
    if (!at.met.length && make(tr, { ...c, from: at.from, to: at.to })) continue
    if (c.block || !written(c.slice.content, before, ...at.met)) continue
    // whole blocks written anew come in before the ones of ours
    const start = place({ ...c, to: c.from })
    if (!c.slice.openStart && !c.slice.openEnd && c.slice.content.firstChild?.isBlock && !start.met.length && make(tr, { ...c, from: start.from, to: start.from })) continue
    const blocks: number[] = []
    theirs.nodesBetween(c.b, c.b + c.size, (n, pos) => { if (n.isTextblock || (n.isBlock && n.isLeaf)) blocks.push(pos) })
    const fresh = blocks.length > 1 ? blocks.filter((pos) => written(Fragment.from(theirs.nodeAt(pos)!), before)) : blocks
    for (const pos of (fresh.length ? fresh : blocks).reverse()) if (!beside.has(pos) && putBeside(tr, at.to, theirs, pos)) beside.add(pos)
  }
  return tr.steps
}

/** `ours` with their changes in it. */
export const merge = (base: Node, ours: Node, theirs: Node): Node => bring(base, ours, theirs).reduce((doc, step) => step.apply(doc).doc!, ours)
