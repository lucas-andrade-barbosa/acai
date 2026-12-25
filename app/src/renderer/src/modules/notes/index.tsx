import { t } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { confirm } from '../../ui'
import { guardWindow } from './autosave'
import { NoteScreen } from './note-screen'
import { strings } from './strings'

guardWindow((leaving) => confirm({ title: t('notes.unsaved'), body: t('notes.unsaved.body'), danger: true, confirm: t(`notes.unsaved.leave.${leaving}`), cancel: t(`notes.unsaved.stay.${leaving}`) }))

export default defineUi({ id: 'notes', routes: [{ path: '/note/:id', component: NoteScreen }], strings })
