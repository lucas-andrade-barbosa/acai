import { useState } from 'react'
import type { Editor } from '@tiptap/core'
import { useEditorState } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { Bold, Check, ChevronDown, Code, ExternalLink, Heading1, Heading2, Heading3, Highlighter, Italic, Link2, List, ListChecks, ListOrdered, Pilcrow, Quote, Strikethrough, Table as TableIcon, Trash2, Underline, Unlink, User } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { personAt } from '@shared/mentions'
import { hideAddresses } from './note-link'
import type { DocNode } from '@shared/types'
import { useT } from '../../../core/i18n'
import { keyLabel } from '../../../core/platform'
import { selectionActions } from '../../../core/registry'
import { IconButton, Input, Menu } from '../../../ui'
import { follow, replaceWithDoc } from './changes'
import { focusText } from './focus'
import { ImageSizes, pickedImage } from './image-size'
import { openLink } from './links'

const Bar = 'flex items-center gap-0.5 rounded-xl border border-line bg-elevated p-1 shadow-pop'

/** Floats near the selection: formatting for selected text, the address inside a link, rows and columns inside a table. */
export function Toolbar({ editor, note, field, scope }: { editor: Editor; note: NoteDetail; field: 'userDoc' | 'aiDoc'; scope: HTMLElement | null }) {
  const { t } = useT()
  const [linking, setLinking] = useState(false)
  const s = useEditorState({ editor, selector: ({ editor: e }) => ({
    empty: e.state.selection.empty, bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'), highlight: e.isActive('highlight'), image: !!pickedImage(e.state), code: e.isActive('code'),
    link: e.isActive('link') ? String(e.getAttributes('link').href ?? '') : null, table: e.isActive('table'), editable: e.isEditable,
    block: ([1, 2, 3] as const).find((level) => e.isActive('heading', { level })) ?? (e.isActive('bulletList') ? 'bullets' : e.isActive('orderedList') ? 'numbers' : e.isActive('taskList') ? 'tasks' : e.isActive('blockquote') ? 'quote' : 'text'),
  }) })
  const mode = s.image ? 'image' : linking ? 'link-edit' : !s.empty ? 'format' : s.link ? 'link' : s.table ? 'table' : null
  const block = (id: string, icon: typeof List, run: () => void) => ({ label: t(`editor.${id}`), icon, run, checked: s.block === id || `h${s.block}` === id })
  const c = () => editor.chain().focus()
  return (
    <BubbleMenu editor={editor} updateDelay={60} appendTo={() => scope ?? document.body} options={{ placement: 'top', offset: 8, flip: true, shift: { padding: 8 }, onHide: () => setLinking(false) }}
      shouldShow={({ editor: e, state, element }) => {
        if (!e.isEditable || (!e.view.hasFocus() && !element.contains(document.activeElement))) return false
        return state.selection.empty ? e.isActive('link') || e.isActive('table') : !!pickedImage(state) || (!e.isActive('image') && !e.isActive('codeBlock'))
      }}>
      {mode === 'image' ? <div className={Bar} role="toolbar" aria-label={t('editor.image')}><ImageSizes editor={editor} /></div> : mode === 'link-edit' ? <LinkForm start={s.link ?? ''} onDone={(href) => {
        setLinking(false)
        if (href === null) c().run()
        else if (!href) c().extendMarkRange('link').unsetLink().run()
        else c().extendMarkRange('link').setLink({ href }).run()
      }} /> : mode === 'link' && personAt(s.link) ? (
        <div className={Bar} role="toolbar" aria-label={t('editor.mentioned')}>
          <button type="button" className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] text-ink-2 hover:bg-fill" onClick={() => openLink(s.link!)}><User size={14} aria-hidden />{t('editor.openPerson')}</button>
          <IconButton icon={Unlink} label={t('editor.unmention')} onClick={() => c().extendMarkRange('link').unsetLink().run()} />
        </div>
      ) : mode === 'link' ? (
        <div className={Bar} role="toolbar" aria-label={t('editor.link')}>
          <button type="button" className="max-w-64 truncate px-2 text-[12px] text-accent underline" onClick={() => openLink(s.link!)}>{s.link}</button>
          <IconButton icon={ExternalLink} label={t('editor.openLink')} onClick={() => openLink(s.link!)} />
          <IconButton icon={Link2} label={t('editor.editLink')} onClick={() => setLinking(true)} />
          <IconButton icon={Unlink} label={t('editor.unlink')} onClick={() => c().extendMarkRange('link').unsetLink().run()} />
        </div>
      ) : mode === 'table' ? (
        <div className={Bar} role="toolbar" aria-label={t('editor.table')}>
          <Menu trigger={<button type="button" className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] text-ink-2 hover:bg-fill"><TableIcon size={14} aria-hidden />{t('editor.table')}<ChevronDown size={12} aria-hidden /></button>} items={[
            { label: t('editor.rowAbove'), run: () => c().addRowBefore().run() }, { label: t('editor.rowBelow'), run: () => c().addRowAfter().run() },
            { label: t('editor.columnBefore'), run: () => c().addColumnBefore().run() }, { label: t('editor.columnAfter'), run: () => c().addColumnAfter().run() }, '-',
            { label: t('editor.headerRow'), run: () => c().toggleHeaderRow().run() }, '-',
            { label: t('editor.deleteRow'), run: () => c().deleteRow().run() }, { label: t('editor.deleteColumn'), run: () => c().deleteColumn().run() },
            { label: t('editor.deleteTable'), icon: Trash2, danger: true, run: () => c().deleteTable().run() },
          ]} />
        </div>
      ) : (
        <div className={Bar} role="toolbar" aria-label={t('editor.format')}>
          <Menu trigger={<button type="button" aria-label={t('editor.blockType')} className="flex h-7 items-center gap-1 rounded-lg px-2 text-[12px] text-ink-2 hover:bg-fill">{t(typeof s.block === 'number' ? `editor.h${s.block}` : `editor.${s.block}`)}<ChevronDown size={12} aria-hidden /></button>} items={[
            block('text', Pilcrow, () => c().clearNodes().run()), block('h1', Heading1, () => c().toggleHeading({ level: 1 }).run()), block('h2', Heading2, () => c().toggleHeading({ level: 2 }).run()), block('h3', Heading3, () => c().toggleHeading({ level: 3 }).run()),
            block('bullets', List, () => c().toggleBulletList().run()), block('numbers', ListOrdered, () => c().toggleOrderedList().run()), block('tasks', ListChecks, () => c().toggleTaskList().run()), block('quote', Quote, () => c().toggleBlockquote().run()),
          ]} />
          <IconButton icon={Bold} label={`${t('editor.bold')} (${keyLabel('Ctrl+B')})`} active={s.bold} onClick={() => c().toggleBold().run()} />
          <IconButton icon={Italic} label={`${t('editor.italic')} (${keyLabel('Ctrl+I')})`} active={s.italic} onClick={() => c().toggleItalic().run()} />
          <IconButton icon={Underline} label={`${t('editor.underline')} (${keyLabel('Ctrl+U')})`} active={s.underline} onClick={() => c().toggleUnderline().run()} />
          <IconButton icon={Strikethrough} label={`${t('editor.strike')} (${keyLabel('Ctrl+Shift+S')})`} active={s.strike} onClick={() => c().toggleStrike().run()} />
          <IconButton icon={Highlighter} label={`${t('editor.highlight')} (${keyLabel('Ctrl+Shift+H')})`} active={s.highlight} onClick={() => c().toggleHighlight().run()} />
          <IconButton icon={Code} label={`${t('editor.inlineCode')} (${keyLabel('Ctrl+E')})`} active={s.code} onClick={() => c().toggleCode().run()} />
          <IconButton icon={Link2} label={t('editor.link')} active={!!s.link} onClick={() => setLinking(true)} />
          {selectionActions.filter((a) => a.when?.(note) ?? true).map((a) => <IconButton key={a.id} icon={a.icon} label={t(a.label)} onClick={() => {
            const { from, to } = editor.state.selection, place = follow(editor, { from, to })
            const picked = hideAddresses(docToMarkdown({ type: 'doc', content: editor.state.doc.slice(from, to).content.toJSON() as DocNode[] }))
            a.run({ note, field, markdown: picked.markdown, replace: (md) => {
              if (editor.isDestroyed) return
              const now = place.now()
              place.stop()
              editor.commands.command(({ tr }) => { replaceWithDoc(tr, now, markdownToDoc(picked.restore(md))); return true })
              focusText(editor)
            } })
          }} />)}
        </div>
      )}
    </BubbleMenu>
  )
}

function LinkForm({ start, onDone }: { start: string; onDone: (href: string | null) => void }) {
  const { t } = useT()
  const [value, setValue] = useState(start)
  const submit = () => { const v = value.trim(); onDone(!v || /^(https?:|mailto:|acai:)/i.test(v) ? v : v.includes('@') && !v.includes('/') ? `mailto:${v}` : `https://${v}`) }
  return (
    <form className={Bar} onSubmit={(e) => { e.preventDefault(); submit() }} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(null) } }}>
      <Input autoFocus aria-label={t('editor.linkAddress')} placeholder="https://" value={value} onChange={(e) => setValue(e.target.value)} className="!h-7 !w-64" />
      <IconButton icon={Check} label={t('common.save')} type="submit" />
    </form>
  )
}
