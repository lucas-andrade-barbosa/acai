import { Extension } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { fold } from '@shared/text'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface FindState { query: string; /** capitals and accents count */ exact: boolean; matches: { from: number; to: number }[]; current: number; marks: DecorationSet }
const key = new PluginKey<FindState>('find')
const none: FindState = { query: '', exact: false, matches: [], current: 0, marks: DecorationSet.empty }

const MARK = /\p{M}/u
/** Text as it is compared, with the place each character has in the original: an accent may be a character of its own after its letter. */
function letters(text: string, exact: boolean): { text: string; at: number[] } {
  let out = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (!exact && MARK.test(text[i]!)) continue
    for (const c of exact ? text[i]!.normalize('NFD') : fold(text[i]!)) { out += c; at.push(i) }
  }
  return { text: out, at }
}

export function findIn(doc: Node, query: string, exact = false): { from: number; to: number }[] {
  const q = letters(query, exact).text
  if (!q.trim()) return []
  const out: { from: number; to: number }[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    // marks split text into pieces; other inline nodes count as one character each
    const own = node.textBetween(0, node.content.size, undefined, '\ufffc'), { text, at } = letters(own, exact)
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
      // with accents that count, a letter is not found without its accent
      if (exact && MARK.test(text[i + q.length] ?? '')) continue
      let end = at[i + q.length - 1]! + 1
      while (end < own.length && MARK.test(own[end]!)) end++
      out.push({ from: pos + 1 + at[i]!, to: pos + 1 + end })
    }
    return false
  })
  return out
}
/** `current` when the last match was replaced: there is no next one, and starting again is for the person to say. */
export const END = -1
function build(state: EditorState | { doc: Node }, query: string, exact: boolean, choose: (matches: FindState['matches']) => number): FindState {
  const matches = findIn(state.doc, query, exact), at = choose(matches)
  if (!matches.length) return { ...none, query, exact, current: at === END ? END : 0 }
  return { query, exact, matches, current: at, marks: DecorationSet.create(state.doc, matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === at ? 'find-hit find-hit-current' : 'find-hit' }))) }
}
/** After a change the current match is the same words wherever they are now, or the first after them if they are gone; never one already passed. */
function follow(tr: Transaction, old: FindState): FindState {
  const was = old.matches[old.current]
  if (!was) return build(tr, old.query, old.exact, (m) => (old.current === END && old.matches.length ? END : m.length ? 0 : old.current))
  const from = tr.mapping.map(was.from, 1)
  return build(tr, old.query, old.exact, (m) => m.findIndex((x) => x.from >= from))
}

/** Writes over the matches from the last to the first, so the places of those still to come do not move. The text keeps its bold, links and the like. */
export function replaceIn(tr: Transaction, matches: { from: number; to: number }[], text: string): Transaction {
  // the marks of the first letter, also a link that ends with the match, and not those waiting for what the person types next
  for (const { from, to } of matches.toReversed()) if (text) tr.replaceWith(from, to, tr.doc.type.schema.text(text, tr.doc.resolve(from).nodeAfter?.marks)); else tr.delete(from, to)
  return tr
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    find: {
      find: (query: string, exact?: boolean) => ReturnType; findStep: (by: 1 | -1) => ReturnType
      /** goes to the first match at a place or after it */
      findFrom: (at: number) => ReturnType
      /** replaces the current match and goes to the next, or stops after the last */
      replaceMatch: (text: string) => ReturnType
      /** replaces every match as one step that can be undone */
      replaceMatches: (text: string) => ReturnType
    }
  }
}

/** Looks for words, with one of the matches as the current one. */
export const lookFor = (tr: Transaction, query: string, current: number, exact = false): Transaction => tr.setMeta(key, { query, exact, current })
export const findPlugin = (): Plugin<FindState> => new Plugin<FindState>({
  key,
  state: {
    init: () => none,
    apply: (tr, old) => {
      const set = tr.getMeta(key) as { query: string; exact: boolean; current: number } | undefined
      if (set) return build(tr, set.query, set.exact, () => set.current)
      return tr.docChanged && old.query ? follow(tr, old) : old
    },
  },
  // after a change, Tiptap looks for new web addresses by comparing its steps with each other: seconds when thousands of matches are replaced or undone
  filterTransaction: (tr) => { if (tr.steps.length > 100) tr.setMeta('preventAutolink', true); return true },
  props: { decorations: (state) => key.getState(state)?.marks },
})

export const Find = Extension.create({
  name: 'find',
  addCommands() {
    const show = (current: number, tr: Transaction, query: string, exact: boolean) => lookFor(tr, query, current, exact)
    return {
      find: (query, exact = false) => ({ tr, dispatch }) => { if (dispatch) show(0, tr, query, exact); return true },
      findStep: (by) => ({ tr, state, dispatch }) => {
        const s = key.getState(state) ?? none
        const n = s.matches.length
        if (dispatch && n) show(s.current === END ? (by > 0 ? 0 : n - 1) : (s.current + by + n) % n, tr, s.query, s.exact)
        return s.matches.length > 0
      },
      findFrom: (at) => ({ tr, state, dispatch }) => {
        const s = key.getState(state) ?? none, next = s.matches.findIndex((m) => m.from >= at)
        if (dispatch && next >= 0) show(next, tr, s.query, s.exact)
        return next >= 0
      },
      replaceMatch: (text) => ({ tr, state, dispatch, editor }) => {
        const s = key.getState(state) ?? none, match = s.matches[s.current]
        if (!match || !editor.isEditable) return false
        if (!dispatch) return true
        replaceIn(closeHistory(tr), [match], text)
        // the new text may have the words too: it is not the next one, and neither is what was passed before it
        show(findIn(tr.doc, s.query, s.exact).findIndex((m) => m.from >= match.from + text.length), tr, s.query, s.exact)
        return true
      },
      replaceMatches: (text) => ({ tr, state, dispatch, editor }) => {
        const s = key.getState(state) ?? none
        if (!s.matches.length || !editor.isEditable) return false
        if (dispatch) show(END, replaceIn(closeHistory(tr), s.matches, text), s.query, s.exact)
        return true
      },
    }
  },
  addProseMirrorPlugins() {
    return [findPlugin()]
  },
})
export const findState = (state: EditorState): FindState => key.getState(state) ?? none
