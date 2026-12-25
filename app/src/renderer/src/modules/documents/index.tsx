import { ClipboardType, Copy, CopyPlus, FileDown, History, Merge, Printer } from 'lucide-react'
import { defineUi } from '../../core/module'
import { matchPath, useRouter } from '../../core/router'
import { ExportDialog } from './export-dialog'
import { HistoryDialog } from './history'
import { copyNote, duplicateNote, mergeNotes, openDialog, useDialog } from './state'
import { strings } from './strings'

function Dialogs() {
  const dialog = useDialog((s) => s.dialog)
  const close = () => openDialog(null)
  switch (dialog?.kind) {
    case 'export': return <ExportDialog ids={dialog.ids} onClose={close} />
    case 'print': return <ExportDialog ids={[dialog.id]} print onClose={close} />
    case 'history': return <HistoryDialog id={dialog.id} onClose={close} />
    default: return null
  }
}

/** What can be done with one note, from its menu and from the command palette. */
const actions = [
  { id: 'documents.copyRich', icon: ClipboardType, order: 40, run: (id: string) => void copyNote(id, 'rich') },
  { id: 'documents.copyMarkdown', icon: Copy, order: 41, run: (id: string) => void copyNote(id, 'markdown') },
  { id: 'documents.export', icon: FileDown, order: 42, shortcut: 'Ctrl+Shift+E', run: (id: string) => openDialog({ kind: 'export', ids: [id] }) },
  { id: 'documents.print', icon: Printer, order: 43, shortcut: 'Ctrl+P', run: (id: string) => openDialog({ kind: 'print', id }) },
  { id: 'documents.duplicate', icon: CopyPlus, order: 44, run: (id: string) => void duplicateNote(id) },
  { id: 'documents.history', icon: History, order: 45, run: (id: string) => openDialog({ kind: 'history', id }) },
]
const noteAt = (path: string): string | undefined => matchPath('/note/:id', path)?.id

export default defineUi({
  id: 'documents',
  strings,
  noteActions: actions.map(({ id, icon, order, run }) => ({ id, label: id, icon, order, when: (n) => !n.trashedAt, run: (n) => run(n.id) })),
  commands: actions.map(({ id, icon, shortcut, run }) => ({ id, label: id, icon, ...(shortcut ? { shortcut } : {}), when: (path) => !!noteAt(path), run: () => run(noteAt(useRouter.getState().path)!) })),
  bulkActions: [
    { id: 'documents.export', label: 'documents.export', icon: FileDown, order: 10, run: (ids) => openDialog({ kind: 'export', ids }) },
    { id: 'documents.merge', label: 'documents.merge', icon: Merge, order: 20, when: (ids) => ids.length > 1 && ids.length <= 20, run: (ids) => void mergeNotes(ids) },
  ],
  slots: { overlay: { order: 20, component: Dialogs } },
})
