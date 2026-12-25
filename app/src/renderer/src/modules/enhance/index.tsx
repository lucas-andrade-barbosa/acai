import { NotebookPen } from 'lucide-react'
import { defineUi } from '../../core/module'
import { NotesControl } from './control'
import './enhance.css'
import { NotesSettings } from './settings'
import { useSlashTemplates } from './slash'
import { strings } from './strings'

export default defineUi({
  id: 'enhance',
  settings: [{ id: 'ai-notes', label: 'enhance.settings', icon: NotebookPen, order: 11, group: 'app', component: NotesSettings }],
  useSlashEntries: useSlashTemplates,
  slots: { noteHeader: { order: 20, component: NotesControl } },
  strings,
})
