import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import { Fragment, type Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Step, type StepMap } from '@tiptap/pm/transform'

/** Something that came from elsewhere. */
interface Range { from: number; to: number }
/** An undo after which words were put back: the text and the ranges before it, and where the copies are now. */
interface Undone { before: Node; ranges: Range[]; copies: Range[] }
interface State {
  ranges: Range[]
  /** what the last undo or redo took away, and where it was */
  lost: { at: number; before: Node; range: Range }[]
  /** the ranges as they were before that undo or redo */
  had: Range[]
  undone: Undone[]
  /** the last change was an undo or a redo, which may have written again what had been put back */
  replayed: boolean
}
type Meta = 'arrived' | { ranges: Range[]; undone: Undone[] }
const key = new PluginKey<State>('elsewhere')

/** Where ranges are after some steps, without the parts that were taken out; ranges taken out as a whole are left out. */
const moved = (ranges: Range[], maps: readonly StepMap[]): Range[] => maps.reduce((all, map) => all.map((r) => {
  let from = map.map(r.from, 1), to = map.map(r.to, -1)
  map.forEach((a, b, start, end) => { if (a <= r.from && r.from < b) from = end; if (a < r.to && r.to <= b) to = start })
  return { from, to }
}).filter((r) => r.from < r.to), ranges)
/** What a transaction put in, where it is afterwards. */
function added(tr: Transaction): Range[] {
  const out: Range[] = []
  tr.mapping.maps.forEach((map, i) => map.forEach((_a, _b, from, to) => out.push(...moved([{ from, to }], tr.mapping.maps.slice(i + 1)))))
  return out.filter((r) => tr.doc.textBetween(r.from, r.to, '\n', (n) => JSON.stringify(n.toJSON())).trim())
}
/** Ranges that touch become one, so a word that arrives letter by letter is one range. */
function joined(ranges: Range[]): Range[] {
  const out: Range[] = []
  for (const r of [...ranges].sort((a, b) => a.from - b.from)) { const last = out.at(-1); if (last && r.from <= last.to) last.to = Math.max(last.to, r.to); else out.push({ ...r }) }
  return out
}

/** Changes made elsewhere, as one transaction that undo leaves alone. */
export function fromElsewhere(tr: Transaction, steps: Step[]): Transaction {
  for (const step of steps) tr.step(Step.fromJSON(tr.doc.type.schema, step.toJSON()))
  return tr.setMeta(key, 'arrived').setMeta('addToHistory', false).setMeta('preventUpdate', true)
}

/** True for what `fromElsewhere` made, and for what this file does after it. */
export const isFromElsewhere = (tr: Transaction): boolean => tr.getMeta(key) !== undefined

/** Puts back what an undo took away though it was written elsewhere; null when there is nothing to do. */
export function putBack(state: EditorState): Transaction | null {
  const { lost, had, undone, replayed } = key.getState(state)!
  if (!lost.length) return replayed ? takeOut(state) : null
  const tr = state.tr, put: { range: Range; step: number }[] = []
  for (const { at, before, range } of lost) {
    let pos = tr.mapping.map(at, -1)
    const content = before.slice(range.from, range.to).content
    const line = !!content.firstChild?.isInline, $pos = tr.doc.resolve(pos)
    const whole = line ? ($pos.parent.inlineContent ? content : Fragment.from(state.schema.nodes.paragraph!.create(null, content))) : blocks(before, range)
    if (!line || !$pos.parent.inlineContent) pos = $pos.depth ? $pos.after(1) : pos
    const size = tr.doc.content.size
    tr.insert(pos, whole)
    // what did not go in as it is, is never taken out again
    if (tr.doc.content.size - size === whole.size) put.push({ range: { from: pos, to: pos + whole.size }, step: tr.steps.length })
  }
  const copies = put.flatMap(({ range, step }) => moved([range], tr.mapping.maps.slice(step)))
  const ranges = joined([...moved(key.getState(state)!.ranges, tr.mapping.maps), ...copies])
  return tr.setMeta(key, { ranges, undone: [...undone, { before: lost[0]!.before, ranges: had, copies }] } satisfies Meta).setMeta('addToHistory', false)
}
/**
 * Redo writes again what undo took away, so what had been put back is there twice. The copies are taken out only when what is left
 * is exactly the text from before that undo. Otherwise everything stays: a word twice does no harm, a letter lost does.
 */
function takeOut(state: EditorState): Transaction | null {
  const { undone } = key.getState(state)!, last = undone.at(-1)
  if (!last) return null
  const tr = state.tr
  for (const { from, to } of [...last.copies].sort((a, b) => b.from - a.from)) tr.delete(from, to)
  if (!tr.docChanged || !tr.doc.eq(last.before)) return null
  return tr.setMeta(key, { ranges: last.ranges, undone: undone.slice(0, -1) } satisfies Meta).setMeta('addToHistory', false)
}
/** The lines and images of a stretch, each on its own, for what was cut out of the middle of some blocks. */
function blocks(doc: Node, { from, to }: Range): Fragment {
  const out: Node[] = []
  doc.nodesBetween(from, to, (n, pos) => {
    if (n.isTextblock) { const part = n.cut(Math.max(0, from - pos - 1), Math.min(n.content.size, to - pos - 1)); if (part.content.size) out.push(part) } else if (n.isBlock && n.isLeaf) out.push(n)
  })
  return Fragment.from(out)
}

/**
 * Remembers what came from elsewhere. Undoing a sentence typed here would also take away a word someone else wrote in the middle
 * of it, so that word is put back where the sentence was.
 */
export const Elsewhere = Extension.create({
  name: 'elsewhere',
  addProseMirrorPlugins: () => [new Plugin<State>({
    key,
    state: {
      init: () => ({ ranges: [], lost: [], had: [], undone: [], replayed: false }),
      apply(tr, state) {
        const meta = tr.getMeta(key) as Meta | undefined
        if (!tr.docChanged) return state
        const { maps } = tr.mapping, kept = moved(state.ranges, maps)
        const none = { lost: [], had: [], replayed: false }
        // text from before an undo cannot come back once something arrived from elsewhere
        if (meta === 'arrived') return { ...none, ranges: joined([...kept, ...added(tr)]), undone: [] }
        if (meta) return { ...none, ...meta }
        const undone = state.undone.map((u) => ({ ...u, copies: moved(u.copies, maps) }))
        if (!isHistoryTransaction(tr)) {
          const lost = state.lost.map((l) => ({ ...l, at: tr.mapping.map(l.at, -1) }))
          // typing ends what could be redone; what the editor adds on its own after an undo or redo does not
          return { ...state, ranges: kept, lost, undone: tr.getMeta('appendedTransaction') ? undone : [] }
        }
        return {
          ranges: kept,
          lost: state.ranges.filter((r) => !moved([r], maps).length).map((range) => ({ at: tr.mapping.map(range.from, -1), before: tr.before, range })),
          had: state.ranges, undone, replayed: true,
        }
      },
    },
    // a transaction of its own: one appended to an undo would leave the places of the undos before it wrong
    view: () => ({ update: (view) => { const tr = putBack(view.state); if (tr) view.dispatch(tr) } }),
  })],
})
