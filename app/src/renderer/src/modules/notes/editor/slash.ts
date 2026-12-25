import { Extension, type Editor, type Range } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import Suggestion from '@tiptap/suggestion'
import { AtSign, Code, Heading1, Heading2, Heading3, Image as ImageIcon, Link2, List, ListChecks, ListOrdered, Minus, Quote, Table as TableIcon, type LucideIcon } from 'lucide-react'
import { fold } from '@shared/text'

/** `label` is for what another feature adds; the editor's own are named by `editor.<id>` */
export interface SlashItem { id: string; label?: string; icon: LucideIcon; words: string; run(editor: Editor): void }
export interface SlashView { query: string; rect: DOMRect | null; pick(item: SlashItem): void }
export interface SlashHandlers {
  /** null when the menu closes */
  show(view: SlashView | null): void
  key(e: KeyboardEvent): boolean
  image(): void
}

/** `words` holds search terms in both languages; the visible label is the translation of `editor.<id>`. */
export const slashItems = (handlers: Pick<SlashHandlers, 'image'>): SlashItem[] => [
  { id: 'h1', icon: Heading1, words: 'titulo grande heading title 1 h1', run: (e) => e.chain().focus().setNode('heading', { level: 1 }).run() },
  { id: 'h2', icon: Heading2, words: 'titulo medio heading 2 h2 subtitulo', run: (e) => e.chain().focus().setNode('heading', { level: 2 }).run() },
  { id: 'h3', icon: Heading3, words: 'titulo pequeno heading 3 h3', run: (e) => e.chain().focus().setNode('heading', { level: 3 }).run() },
  { id: 'bullets', icon: List, words: 'lista marcadores bullet list', run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: 'numbers', icon: ListOrdered, words: 'lista numerada numbered ordered list', run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: 'tasks', icon: ListChecks, words: 'tarefas checklist afazer todo task', run: (e) => e.chain().focus().toggleTaskList().run() },
  { id: 'table', icon: TableIcon, words: 'tabela grade table grid', run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: 'image', icon: ImageIcon, words: 'imagem foto image picture', run: () => handlers.image() },
  { id: 'noteLink', icon: Link2, words: 'link ligar nota note reference', run: (e) => e.chain().focus().command(({ tr }) => { tr.insertText('[['); return true }).run() },
  { id: 'mention', icon: AtSign, words: 'pessoa mencionar arroba @ person people mention', run: (e) => e.chain().focus().command(({ tr }) => { tr.insertText('@'); return true }).run() },
  { id: 'quote', icon: Quote, words: 'citacao quote', run: (e) => e.chain().focus().toggleBlockquote().run() },
  { id: 'code', icon: Code, words: 'codigo code block', run: (e) => e.chain().focus().toggleCodeBlock().run() },
  { id: 'rule', icon: Minus, words: 'linha divisor separador divider rule line', run: (e) => e.chain().focus().setHorizontalRule().run() },
]
export const matchSlash = (items: SlashItem[], query: string, label: (item: SlashItem) => string): SlashItem[] => {
  const q = fold(query.trim())
  return q ? items.filter((i) => `${fold(label(i))} ${i.words}`.split(' ').some((w) => w.startsWith(q)) || fold(label(i)).includes(q)) : items
}

export const Slash = Extension.create<{ handlers: SlashHandlers | null }>({
  name: 'slash',
  addOptions: () => ({ handlers: null }),
  addProseMirrorPlugins() {
    const h = this.options.handlers
    if (!h) return []
    return [Suggestion<SlashItem, SlashItem>({
      editor: this.editor, pluginKey: new PluginKey('slash'), char: '/', allowSpaces: false,
      allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
      items: () => [],
      command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashItem }) => { editor.chain().focus().deleteRange(range).run(); props.run(editor) },
      render: () => {
        const view = (p: { query: string; clientRect?: (() => DOMRect | null) | null; command: (i: SlashItem) => void }): SlashView => ({ query: p.query, rect: p.clientRect?.() ?? null, pick: p.command })
        return {
          onStart: (p) => h.show(view(p)), onUpdate: (p) => h.show(view(p)), onExit: () => h.show(null),
          onKeyDown: ({ event }) => h.key(event),
        }
      },
    })]
  },
})
