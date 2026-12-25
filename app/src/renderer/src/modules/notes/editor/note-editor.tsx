import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getSchema, type Editor } from '@tiptap/core'
import { type Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { EditorContent, useEditor } from '@tiptap/react'
import { attachmentsContract, attachmentUrl, MAX_ATTACHMENT_BYTES } from '@shared/contracts/attachments'
import { notesContract, type DocField, type NoteDetail } from '@shared/contracts/notes'
import type { Doc, DocNode } from '@shared/types'
import { client, useEvent } from '../../../core/api'
import { useT } from '../../../core/i18n'
import { mainKey } from '../../../core/platform'
import { toast, toastError } from '../../../ui'
import { follow, insertBlocks } from './changes'
import { noteExtensions } from './extensions'
import { focusText } from './focus'
import { ImageViewer } from './image-viewer'
import { openLink } from './links'
import type { LinkListView } from './link-list'
import { MentionMenu, NoteLinkMenu } from './link-menu'
import { readable } from './readable'
import type { SlashView } from './slash'
import { SlashMenu, type SlashMenuHandle } from './slash-menu'
import { origin, Sync } from './sync'
import { ImageGrip } from './image-size'
import { Toolbar } from './toolbar'

const files = client(attachmentsContract)
const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))
const isImage = (f: File) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(f.type)

/** One of a note's two documents. It saves itself, and shows changes that arrive from elsewhere (the model, another window). */
export function NoteEditor({ note, field, editable, label, placeholder, onEditor, onSaveState }: {
  note: NoteDetail; field: DocField; editable: boolean; label: string; placeholder: string; onEditor: (e: Editor | null) => void; onSaveState: (s: 'saved' | 'failed') => void
}) {
  const { t, lang } = useT()
  const id = note.id
  const [slash, setSlash] = useState<SlashView | null>(null)
  const [linking, setLinking] = useState<LinkListView | null>(null)
  const [mentioning, setMentioning] = useState<LinkListView | null>(null)
  const [viewing, setViewing] = useState<{ src: string; alt: string } | null>(null)
  const [scope, setScope] = useState<HTMLDivElement | null>(null)
  const menu = useRef<SlashMenuHandle>(null), linkMenu = useRef<SlashMenuHandle>(null), mentionMenu = useRef<SlashMenuHandle>(null)
  const picker = useRef<HTMLInputElement>(null)
  const stored = useMemo(() => readable(schema, note[field]), [note, field])
  const [sync] = useState(() => Sync.open(schema, note, field))
  const { save } = sync
  // the newest text of this window, saved or not, comes before what the note was opened with
  const content = useMemo(() => (sync.text?.toJSON() as Doc | undefined) ?? stored.doc, [sync, lang]) // eslint-disable-line react-hooks/exhaustive-deps
  const [locked, setLocked] = useState(!save.pending && stored.locked)
  const canEdit = editable && !locked
  const live = useRef<Editor | null>(null)

  const insertImages = useCallback(async (list: File[], at?: number) => {
    const editor = live.current
    if (!editor?.isEditable) return
    const { from, to } = editor.state.selection
    // an image already there is kept: the new ones go after it
    const place = follow(editor, at !== undefined ? { from: at, to: at } : 'node' in editor.state.selection ? { from: to, to } : { from, to })
    const nodes: DocNode[] = []
    for (const f of list) {
      if (f.size > MAX_ATTACHMENT_BYTES) { toast(t('error.attachment_too_big'), { tone: 'error' }); continue }
      try {
        const a = await files.add({ noteId: id, name: f.name || 'image.png', mime: f.type, data: new Uint8Array(await f.arrayBuffer()) })
        nodes.push({ type: 'image', attrs: { src: attachmentUrl(a.id), alt: a.name } })
      } catch (e) { toastError(e) }
    }
    const now = place.now()
    place.stop()
    if (!nodes.length || editor.isDestroyed) return
    editor.commands.command(({ tr, state }) => { insertBlocks(tr, now, nodes.map((n) => state.schema.nodeFromJSON(n))); return true })
    // the person may have gone on to something else while the files were stored
    if (!document.activeElement || document.activeElement === document.body) focusText(editor)
  }, [id, lang]) // eslint-disable-line react-hooks/exhaustive-deps
  const pickImage = useCallback(() => picker.current?.click(), [])
  const closeSlash = useCallback(() => setSlash(null), [])

  const view = (node: PMNode) => { if (node.type.name !== 'image') return false; setViewing({ src: String(node.attrs.src), alt: String(node.attrs.alt ?? '') }); return true }

  const editor = useEditor({
    extensions: noteExtensions({ placeholder, taskLabel: t('editor.task'), slash: { show: setSlash, key: (e) => menu.current?.key(e) ?? false, image: pickImage }, noteLink: { show: setLinking, key: (e) => linkMenu.current?.key(e) ?? false }, mention: { show: setMentioning, key: (e) => mentionMenu.current?.key(e) ?? false } }),
    content, editable: canEdit,
    editorProps: {
      attributes: { class: 'prose-note selectable min-h-40 pb-24', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, spellcheck: 'true' },
      handlePaste: (_v, e) => {
        const images = [...e.clipboardData?.files ?? []].filter(isImage)
        if (!images.length || e.clipboardData?.getData('text/plain')) return false
        void insertImages(images)
        return true
      },
      // a file with nothing for the text in it goes to the note's files. The editor would look for the text by moving the keyboard
      // to a hidden field for a moment, and taking it back would close a menu opened meanwhile
      handleDOMEvents: { paste: (_v, e) => {
        const data = e.clipboardData
        return !!data?.files.length && ![...data.files].some(isImage) && !['text/plain', 'text/html', 'text/uri-list'].some((type) => data.getData(type))
      } },
      handleDrop: (view, e, _slice, moved) => {
        const images = moved ? [] : [...e.dataTransfer?.files ?? []].filter(isImage)
        if (!images.length) return false
        e.preventDefault()
        void insertImages(images, view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos)
        return true
      },
      handleClick: (view, _pos, e) => {
        const link = (e.target as HTMLElement).closest('a')
        const href = link?.getAttribute('href') ?? ''
        // links into the app are references to follow; a web address in text being written needs Ctrl, or Cmd on a Mac
        if (!link || (view.editable && !mainKey(e) && !href.startsWith('acai:'))) return false
        openLink(href)
        return true
      },
      handleDoubleClickOn: (_v, _p, node) => view(node),
      handleKeyDown: (v, e) => e.key === 'Enter' && !mainKey(e) && !e.shiftKey && !e.altKey && v.state.selection instanceof NodeSelection && view(v.state.selection.node),
      // text that cannot be edited has no caret, so its images are reached with Tab
      decorations: (state) => {
        if (live.current?.isEditable ?? canEdit) return null
        const images: Decoration[] = []
        state.doc.descendants((n, pos) => { if (n.type.name === 'image') images.push(Decoration.node(pos, pos + n.nodeSize, { tabindex: '0', role: 'button' })) })
        return DecorationSet.create(state.doc, images)
      },
    },
    onUpdate: ({ editor }) => {
      if (!editor.isEditable) return
      sync.change(editor.state.doc)
    },
    immediatelyRender: true, shouldRerenderOnTransaction: false,
  }, [id, field, lang])

  useEffect(() => {
    live.current = editor
    sync.attach(editor)
    sync.onLocked = setLocked
    onEditor(editor)
    return () => { live.current = null; sync.attach(null); onEditor(null) }
  }, [editor, sync, onEditor])
  useEffect(() => {
    if (editor.isEditable === canEdit) return
    editor.setEditable(canEdit, false)
    // nothing else tells those who show what can be done with the text, as the find bar
    editor.view.dispatch(editor.state.tr)
  }, [editor, canEdit])
  useEffect(() => {
    save.onState = onSaveState
    if (save.failed) onSaveState('failed')
    return () => { save.onState = () => {}; void save.flush() }
  }, [save, onSaveState])
  useEvent(notesContract, 'docChanged', (change) => {
    if (change.id !== id || change.field !== field || change.origin === origin) return
    sync.pull().catch(() => {})
  })

  return (
    <div ref={setScope} className="relative" onKeyDown={(e) => {
      const image = e.target as HTMLElement
      if (canEdit || image.tagName !== 'IMG' || (e.key !== 'Enter' && e.key !== ' ')) return
      e.preventDefault()
      setViewing({ src: image.getAttribute('src')!, alt: image.getAttribute('alt') ?? '' })
    }}>
      {locked && <p role="status" className="mb-4 rounded-xl bg-fill px-4 py-2 text-[13px]">{t('notes.locked')}</p>}
      <EditorContent editor={editor} />
      <Toolbar editor={editor} note={note} field={field} scope={scope} />
      <ImageGrip editor={editor} scope={scope} />
      {slash && <SlashMenu ref={menu} view={slash} note={note} text={editor.view.dom} onImage={pickImage} onClose={closeSlash} />}
      {linking && <NoteLinkMenu ref={linkMenu} view={linking} noteId={id} text={editor.view.dom} />}
      {mentioning && <MentionMenu ref={mentionMenu} view={mentioning} here={note.people} text={editor.view.dom} />}
      <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" multiple hidden onChange={(e) => { void insertImages([...e.target.files ?? []].filter(isImage)); e.target.value = '' }} />
      {viewing && <ImageViewer {...viewing} onClose={() => setViewing(null)} />}
    </div>
  )
}
