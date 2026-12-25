import { Extension } from '@tiptap/core'
import { linkList, type LinkListHandlers } from './link-list'

/** Text for a selection that is handed to somebody else: addresses in the app become `#1`, `#2`, and `restore` puts them back in the answer. */
export function hideAddresses(markdown: string): { markdown: string; restore(answer: string): string } {
  const hidden: string[] = []
  return {
    markdown: markdown.replace(/\]\((acai:[^)\s]*)\)/gi, (_all, address: string) => { if (!hidden.includes(address)) hidden.push(address); return `](#${hidden.indexOf(address) + 1})` }),
    restore: (answer) => answer.replace(/\]\(#(\d+)\)/g, (all, n: string) => (hidden[Number(n) - 1] ? `](${hidden[Number(n) - 1]})` : all)),
  }
}

/** Typing `[[` offers the other notes. */
export const NoteLink = Extension.create<{ handlers: LinkListHandlers | null }>({
  name: 'noteLink',
  addOptions: () => ({ handlers: null }),
  addProseMirrorPlugins() { return this.options.handlers ? linkList(this.editor, this.options.handlers, { name: 'noteLink', char: '[[', not: /^\[\[\s|\]/ }) : [] },
})
