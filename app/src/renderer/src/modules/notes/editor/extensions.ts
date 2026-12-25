import { Extension, type AnyExtension } from '@tiptap/core'
import Code from '@tiptap/extension-code'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Placeholder from '@tiptap/extension-placeholder'
import { TableKit } from '@tiptap/extension-table'
import { Plugin } from '@tiptap/pm/state'
import { DOMSerializer, Fragment, Slice, type Schema } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import { markdownToDoc } from '@shared/doc'
import { Elsewhere } from './elsewhere'
import { Find } from './find'
import { Highlight } from './highlight'
import { NoteImage } from './image-size'
import type { LinkListHandlers } from './link-list'
import { Mention } from './mention'
import { NoteLink } from './note-link'
import { Slash, type SlashHandlers } from './slash'

/** Code may also be bold or a link: models and pasted Markdown write it that way. */
const InlineCode = Code.extend({ excludes: '' })

const LOOKS_LIKE_MARKDOWN = /^(#{1,6} |[-*+] |\d+[.)] |> |```|\|.+\|$)|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:/m

/** Pasted plain text that is Markdown becomes formatted text. */
const PasteMarkdown = Extension.create({
  name: 'pasteMarkdown',
  addProseMirrorPlugins() {
    return [new Plugin({ props: {
      clipboardTextParser: (text, $context, plain, view) => {
        if (plain || $context.parent.type.spec.code || !LOOKS_LIKE_MARKDOWN.test(text)) return null as unknown as Slice
        const schema: Schema = view.state.schema
        const nodes = (markdownToDoc(text, { breaks: true }).content ?? []).map((n) => schema.nodeFromJSON(n))
        const only = nodes.length === 1 && nodes[0]!.type.name === 'paragraph'
        return only ? new Slice(Fragment.from(nodes), 1, 1) : new Slice(Fragment.from(nodes), 0, 0)
      },
    } })]
  },
})

/** Links into the app (`acai:`) that were copied, by the name they have in the clipboard. */
const copied = new Map<string, string>()
const mine = crypto.randomUUID()
/** Links into the app stay in the app: what is copied carries a name that means something only when pasted back in this window. */
const CopyLinks = Extension.create({
  name: 'copyLinks',
  addProseMirrorPlugins() {
    const { nodes, marks } = DOMSerializer.fromSchema(this.editor.schema)
    return [new Plugin({ props: {
      clipboardSerializer: new DOMSerializer(nodes, { ...marks, link: (mark, inline) => {
        const href = String(mark.attrs.href)
        if (!/^acai:/i.test(href)) return marks.link!(mark, inline)
        const name = [...copied].find(([, to]) => to === href)?.[0] ?? `${mine}-${copied.size}`
        copied.set(name, href)
        return ['a', { 'data-link': name }, 0]
      } }),
      transformPastedHTML: (html) => html.replace(/data-link="([\w-]+)"/g, (all, name: string) => { const href = copied.get(name); return href ? `href="${href.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"` : all }),
    } })]
  },
})

export function noteExtensions(o: { placeholder: string; taskLabel: string; slash: SlashHandlers; noteLink?: LinkListHandlers; mention?: LinkListHandlers; linkAttributes?: Record<string, string> }): AnyExtension[] {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      code: false,
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https', protocols: ['http', 'https', 'mailto', 'acai'], isAllowedUri: (url) => /^(https?:|mailto:|acai:)/i.test(url) || /^[\w-]+(\.[\w-]+)+/.test(url), HTMLAttributes: { target: null, rel: null } },
      dropcursor: { color: 'var(--accent)', width: 2 },
    }),
    InlineCode, Highlight, TaskList,
    TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => `${o.taskLabel}: ${node.textContent}` } }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 60 } }),
    NoteImage,
    Placeholder.configure({ placeholder: o.placeholder }),
    PasteMarkdown, CopyLinks, Elsewhere, Find, Slash.configure({ handlers: o.slash }), NoteLink.configure({ handlers: o.noteLink ?? null }), Mention.configure({ handlers: o.mention ?? null }),
  ]
}
