import type { Editor } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'

/**
 * Moves the keyboard to the text at once. Tiptap's own `focus` command waits for the next frame, and keys pressed before it
 * would still go to wherever the person was.
 */
export function focusText(editor: Editor | null, at?: 'start'): void {
  if (!editor || editor.isDestroyed) return
  if (at) editor.commands.command(({ tr }) => { tr.setSelection(Selection.atStart(tr.doc)); return true })
  editor.view.focus()
}
