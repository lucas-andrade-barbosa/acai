import { Mark, markInputRule } from '@tiptap/core'

declare module '@tiptap/core' { interface Commands<ReturnType> { highlight: { toggleHighlight: () => ReturnType } } }

/** Text the person marked as important. Typing `==text==` makes it, as other note apps do. */
export const Highlight = Mark.create({
  name: 'highlight',
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: () => ['mark', 0],
  addCommands() { return { toggleHighlight: () => ({ commands }) => commands.toggleMark(this.name) } },
  addKeyboardShortcuts() { return { 'Mod-Shift-h': () => this.editor.commands.toggleHighlight() } },
  addInputRules() { return [markInputRule({ find: /(?:^|[^\p{L}\p{N}=])(==(?![\s=])([^=]+)(?<!\s)==)$/u, type: this.type })] },
})
