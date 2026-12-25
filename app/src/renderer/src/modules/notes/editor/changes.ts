import type { Editor } from '@tiptap/core'
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import type { Doc } from '@shared/types'

export interface Place { from: number; to: number }

/** Follows a place in the text while the person goes on writing, for work that takes a while (storing a file, asking the model). */
export function follow(editor: Editor, place: Place): { now(): Place; stop(): void } {
  let { from, to } = place
  const on = ({ transaction: tr }: { transaction: Transaction }) => { from = tr.mapping.map(from, 1); to = Math.max(from, tr.mapping.map(to, -1)) }
  editor.on('transaction', on)
  return { now: () => ({ from, to }), stop: () => { editor.off('transaction', on) } }
}

/** Puts blocks at a place, all in one step, and leaves a text cursor after them, so what is typed next never replaces them. */
export function insertBlocks(tr: Transaction, { from, to }: Place, blocks: PMNode[]): Transaction {
  const before = tr.doc.resolve(from)
  const empty = from === to && before.parent.isTextblock && !before.parent.content.size && before.depth > 0
  // an empty line is replaced; anything else is kept and the blocks go in or after it
  if (empty && before.node(before.depth - 1).canReplaceWith(before.index(before.depth - 1), before.indexAfter(before.depth - 1), blocks[0]!.type)) tr.replaceWith(before.before(), before.after(), blocks)
  else tr.replaceRange(from, to, new Slice(Fragment.from(blocks), 0, 0))
  const last = blocks.at(-1)!
  let end = -1
  tr.doc.nodesBetween(0, tr.doc.content.size, (n, pos) => { if (n === last) end = pos + n.nodeSize; return end < 0 })
  if (end < 0) return tr
  if (!tr.doc.resolve(end).nodeAfter?.isTextblock) tr.insert(end, tr.doc.type.schema.nodes.paragraph!.create())
  return tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView()
}

/** Puts a document where a selection was. One paragraph flows into the line it lands in instead of splitting it. */
export function replaceWithDoc(tr: Transaction, { from, to }: Place, doc: Doc): Transaction {
  const nodes = (doc.content ?? []).map((n) => tr.doc.type.schema.nodeFromJSON(n))
  const only = nodes.length === 1 && nodes[0]!.type.name === 'paragraph' ? nodes[0]! : null
  if (only && tr.doc.resolve(from).sameParent(tr.doc.resolve(to))) return tr.replaceWith(from, to, only.content)
  return tr.replaceRange(from, to, only ? new Slice(Fragment.from(only), 1, 1) : new Slice(Fragment.from(nodes), 0, 0))
}
