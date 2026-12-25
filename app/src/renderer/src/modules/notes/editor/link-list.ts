import type { Editor, Range } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import Suggestion from '@tiptap/suggestion'

/** Something in the app a text can lead to, under the words it has there. */
export interface Linked { href: string; text: string }
export interface LinkListView {
  query: string; rect: DOMRect | null; pick(to: Linked): void
  /** closes the list and gives the text a key that was held for it */
  passOn(key: 'Enter' | 'Tab'): void
}
export interface LinkListHandlers {
  /** null when the list closes */
  show(view: LinkListView | null): void
  key(e: KeyboardEvent): boolean
}
const LONGEST = 80

/** Puts a link over `range`, ready to go on writing after it. */
function put(editor: Editor, range: Range, to: Linked): void {
  editor.chain().focus().command(({ tr, state }) => {
    const link = state.schema.marks.link!
    const around = link.removeFromSet(state.doc.resolve(range.from).marks())
    tr.replaceWith(range.from, range.to, state.schema.text(to.text, link.create({ href: to.href }).addToSet(around)))
    // what is typed next is not part of the link
    tr.setStoredMarks(around)
    return true
  }).run()
}

/**
 * A list that opens when `char` is typed, to put a link where it was. `name` tells the lists apart; `not` finds, in what was typed
 * from `char` on, that no link is meant; `after` says whether `char` may come after that character.
 */
export function linkList(editor: Editor, h: LinkListHandlers, { name, char, not, after = () => true }: { name: string; char: string; not: RegExp; after?: (before: string) => boolean }): Plugin[] {
  const list = new PluginKey<{ active: boolean; range: Range }>(name)
  /** Where the person closed the list with Escape, as long as that `char` is there; and whether the last step was typing, not only moving the caret. */
  const memory = new PluginKey<{ closed: number[]; typed: boolean }>(`${name}Memory`)
  /** `char` at `range` starts a link: typed now, not in code, not closed before, and followed at once by what is searched for. */
  const starts = (state: EditorState, range: Range, isActive: boolean): boolean => {
    const { closed, typed } = memory.getState(state)!
    const text = state.doc.textBetween(range.from, range.to), code = state.schema.marks.code, $from = state.doc.resolve(range.from)
    return (isActive || typed) && !closed.includes(range.from) && !not.test(text) && text.length <= LONGEST
      && after($from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc').slice(-1))
      && !$from.parent.type.spec.code && !(code && state.doc.rangeHasMark(range.from, range.to, code))
  }
  // before the list, which asks it
  const remember = new Plugin<{ closed: number[]; typed: boolean }>({ key: memory, state: {
    init: () => ({ closed: [], typed: false }),
    apply: (tr, was, old) => {
      const open = list.getState(old)
      const closed = (tr.getMeta(list) as { exit?: boolean } | undefined)?.exit && open?.active ? [...was.closed, open.range.from] : was.closed
      const now = tr.docChanged ? closed.flatMap((at) => { const to = tr.mapping.mapResult(at, 1); return !to.deleted && tr.doc.textBetween(to.pos, Math.min(to.pos + char.length, tr.doc.content.size)) === char ? [to.pos] : [] }) : closed
      return { closed: now, typed: tr.docChanged }
    },
  } })
  return [remember, Suggestion<Linked, Linked>({
    editor, pluginKey: list, char, allowSpaces: true, allowedPrefixes: null,
    allow: ({ state, range, isActive }) => starts(state, range, !!isActive),
    items: () => [],
    command: ({ editor, range, props }) => put(editor, range, props),
    render: () => {
      const passOn = (key: 'Enter' | 'Tab') => { editor.view.dispatch(editor.state.tr.setMeta(list, { exit: true })); editor.commands.keyboardShortcut(key) }
      const view = (p: { query: string; clientRect?: (() => DOMRect | null) | null; command: (n: Linked) => void }): LinkListView => ({ query: p.query, rect: p.clientRect?.() ?? null, pick: p.command, passOn })
      return { onStart: (p) => h.show(view(p)), onUpdate: (p) => h.show(view(p)), onExit: () => h.show(null), onKeyDown: ({ event }) => h.key(event) }
    },
  })]
}
