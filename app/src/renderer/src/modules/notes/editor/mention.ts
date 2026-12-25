import { Extension } from '@tiptap/core'
import type { Mark, Node } from '@tiptap/pm/model'
import { isHistoryTransaction } from '@tiptap/pm/history'
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import { personAt } from '@shared/mentions'
import { isFromElsewhere } from './elsewhere'
import { linkList, type LinkListHandlers } from './link-list'

/** A mention as it stands in a text: the pieces of one name, whatever is bold in them. */
interface Mention { from: number; to: number; id: string; text: string }
const markOf = (n: Node): Mark | undefined => n.marks.find((m) => m.type.name === 'link' && personAt(m.attrs.href))
export function mentionsIn(doc: Node, from = 0, to = doc.content.size): Mention[] {
  const out: Mention[] = []
  doc.nodesBetween(Math.max(0, from), Math.min(to, doc.content.size), (block, at) => {
    if (!block.isTextblock) return true
    block.forEach((n, offset) => {
      const mark = n.isText && markOf(n), start = at + 1 + offset, last = out.at(-1)
      if (!mark) return
      const id = personAt(mark.attrs.href)!
      if (last?.to === start && last.id === id) { last.to += n.nodeSize; last.text += n.text } else out.push({ from: start, to: start + n.nodeSize, id, text: n.text! })
    })
    return false
  })
  return out
}

/** A mention always shows a person's own name. When the person changes the words of one, what is left is just text; what they write against it is not part of it. */
function onlyNames(trs: readonly Transaction[], old: EditorState, state: EditorState): Transaction | null {
  if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t) || isFromElsewhere(t))) return null
  const start = old.doc.content.findDiffStart(state.doc.content), end = old.doc.content.findDiffEnd(state.doc.content)
  if (start === null || !end) return null
  const map = new Mapping(trs.flatMap((t) => t.mapping.maps)), tr = state.tr
  const link = state.schema.marks.link!
  for (const was of mentionsIn(old.doc, Math.min(start, end.a) - 1, Math.max(start, end.a) + 1)) {
    const from = map.map(was.from, -1), to = map.map(was.to, 1)
    for (const now of mentionsIn(state.doc, from, to)) {
      if (now.id !== was.id || now.text === was.text || now.to <= from || now.from >= to) continue
      const at = now.text.indexOf(was.text)
      if (at < 0) { tr.removeMark(now.from, now.to, link); continue }
      if (at) tr.removeMark(now.from, now.from + at, link)
      if (now.from + at + was.text.length < now.to) tr.removeMark(now.from + at + was.text.length, now.to, link)
    }
  }
  return tr.docChanged ? tr : null
}

export const keepNames = (): Plugin => new Plugin({ appendTransaction: onlyNames })

/** Typing `@` offers the people of the note and the others the app knows. A mention is removed as a whole. */
export const Mention = Extension.create<{ handlers: LinkListHandlers | null }>({
  name: 'mention',
  // before the usual Backspace
  priority: 200,
  addOptions: () => ({ handlers: null }),
  addKeyboardShortcuts() {
    const remove = (side: 'from' | 'to') => (): boolean => {
      const { selection: { empty, $from }, doc } = this.editor.state
      if (!empty || !$from.parent.isTextblock) return false
      const next = mentionsIn(doc, $from.pos, $from.pos).find((m) => m[side] === $from.pos)
      return !!next && this.editor.commands.deleteRange({ from: next.from, to: next.to })
    }
    return { Backspace: remove('to'), Delete: remove('from') }
  },
  addProseMirrorPlugins() {
    return [
      keepNames(),
      // an @ inside a word is an address being typed
      ...(this.options.handlers ? linkList(this.editor, this.options.handlers, { name: 'mention', char: '@', not: /^@\s/, after: (c) => !/[\p{L}\p{N}._%+/-]/u.test(c) }) : []),
    ]
  },
})
