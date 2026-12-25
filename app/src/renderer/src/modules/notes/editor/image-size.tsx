import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { useEditorState } from '@tiptap/react'
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { imageWidth, NARROWEST } from '@shared/doc'
import { useT } from '../../../core/i18n'
import { cx } from '../../../ui'


/** The width shown while the person drags, before it is part of the note. */
const trying = new PluginKey<{ at: number; width: number } | null>('imageSize')

/** Only images stored with the app are accepted, so pasted pages cannot make the note load anything from the web. */
export const NoteImage = Image.extend({
  parseHTML: () => [{ tag: 'img[src^="acai-file:"]' }],
  addAttributes() {
    return {
      ...this.parent?.(),
      width: { default: null, parseHTML: (el: HTMLElement) => imageWidth(el.getAttribute('width')), renderHTML: (a: Record<string, unknown>) => { const w = imageWidth(a.width); return w ? { width: w } : {} } },
      // the height always follows the width
      height: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
    }
  },
  addProseMirrorPlugins() {
    return [new Plugin<{ at: number; width: number } | null>({
      key: trying,
      state: { init: () => null, apply: (tr, was) => { const now = tr.getMeta(trying) as { at: number; width: number } | null | undefined; return now !== undefined ? now : tr.docChanged ? null : was } },
      props: { decorations: (state) => {
        const now = trying.getState(state), node = now && state.doc.nodeAt(now.at)
        return now && node ? DecorationSet.create(state.doc, [Decoration.node(now.at, now.at + node.nodeSize, { style: `width: ${now.width}px` })]) : null
      } },
    })]
  },
}).configure({ inline: false, allowBase64: false })

/** The image that is selected by itself, and where it is. */
export const pickedImage = (state: EditorState): { at: number; width: number | null } | null =>
  state.selection instanceof NodeSelection && state.selection.node.type.name === 'image' ? { at: state.selection.from, width: imageWidth(state.selection.node.attrs.width) } : null

const element = (editor: Editor, at: number): HTMLImageElement | null => { const el = editor.view.nodeDOM(at); return el instanceof HTMLImageElement ? el : null }
/** The room an image has, which in a list or a quote is less than the whole text. */
const room = (el: HTMLImageElement): number => el.parentElement?.clientWidth ?? el.clientWidth
/** How wide the image is when nobody chose a size. */
const whole = (el: HTMLImageElement): number => Math.min(el.naturalWidth || room(el), room(el))

function setWidth(editor: Editor, at: number, value: number | null): void {
  editor.commands.command(({ tr }) => {
    if (tr.doc.nodeAt(at)?.type.name !== 'image') return false
    tr.setMeta(trying, null).setNodeAttribute(at, 'width', value)
    tr.setSelection(NodeSelection.create(tr.doc, at))
    return true
  })
}

/** Sizes as a part of the whole picture. */
export function ImageSizes({ editor }: { editor: Editor }) {
  const { t } = useT()
  const picked = useEditorState({ editor, selector: ({ editor: e }) => pickedImage(e.state) })
  const el = picked && element(editor, picked.at)
  if (!picked || !el) return null
  return (
    <div role="group" aria-label={t('editor.imageSize')} className="flex items-center gap-0.5">
      {[25, 50, 75, 100].map((part) => {
        const wide = Math.round(whole(el) * part / 100), value = part === 100 ? null : wide, on = picked.width === value
        // a small picture has no use for a part of it that cannot be seen
        return <button key={part} type="button" disabled={part < 100 && wide < NARROWEST} aria-pressed={on} aria-label={t('editor.imageSizeOf', { n: part })} onClick={() => { setWidth(editor, picked.at, value) }}
          className={cx('h-7 rounded-lg px-2 text-[12px] tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-40', on ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-fill hover:text-ink')}>{part}%</button>
      })}
    </div>
  )
}

/** The grip at the right edge of the selected image. The keyboard has the sizes in the bar. */
export function ImageGrip({ editor, scope }: { editor: Editor; scope: HTMLElement | null }) {
  const picked = useEditorState({ editor, selector: ({ editor: e }) => (e.isEditable ? pickedImage(e.state) : null) })
  const at = picked?.at ?? null
  const [box, setBox] = useState<{ left: number; top: number; height: number } | null>(null)
  const drag = useRef<{ x: number; from: number; width: number } | null>(null)
  useEffect(() => {
    if (at === null || !scope) { setBox(null); return }
    let seen: HTMLImageElement | null = null
    const place = () => {
      const el = element(editor, at)
      // a new size makes a new element
      if (el !== seen) { if (seen) watch.unobserve(seen); if (el) watch.observe(el); seen = el }
      if (!el) { setBox(null); return }
      const a = el.getBoundingClientRect(), b = scope.getBoundingClientRect()
      setBox({ left: a.right - b.left, top: a.top - b.top, height: a.height })
    }
    // the image changes size as it loads and is dragged, and moves when the text above it changes
    const watch = new ResizeObserver(place)
    watch.observe(editor.view.dom)
    place()
    editor.on('update', place)
    return () => { watch.disconnect(); editor.off('update', place) }
  }, [editor, at, scope])
  if (!box || at === null) return null
  const show = (value: { at: number; width: number } | null) => editor.view.dispatch(editor.state.tr.setMeta(trying, value).setMeta('addToHistory', false))
  return (
    <div aria-hidden data-image-grip className="absolute z-10 flex w-4 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center" style={box}
      onPointerDown={(e) => {
        const el = element(editor, at)
        if (e.button !== 0 || !el) return
        e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, from: el.clientWidth, width: el.clientWidth }
      }}
      onPointerMove={(e) => {
        const d = drag.current, el = element(editor, at)
        if (!d || !el) return
        d.width = Math.round(Math.min(whole(el), Math.max(Math.min(NARROWEST, d.from), d.from + e.clientX - d.x)))
        show({ at, width: d.width })
      }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (d && d.width !== d.from) setWidth(editor, at, imageWidth(d.width)); else if (d) show(null) }}
      onPointerCancel={() => { drag.current = null; show(null) }}>
      <span className="h-8 max-h-[60%] w-1.5 rounded-full border border-elevated bg-accent" />
    </div>
  )
}
