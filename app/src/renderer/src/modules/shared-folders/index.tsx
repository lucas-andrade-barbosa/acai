import { FolderInput, FolderSync, MessageSquare, Users } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { sharedFoldersContract, type SharedFolder } from '@shared/contracts/shared-folders'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { go, useRouter } from '../../core/router'
import { Chip, cx } from '../../ui'
import { signedIn, useServer } from '../share/state'
import { SharedFoldersDialog } from './dialogs'
import { SharedFoldersScreen } from './page'
import { openDialog, sharedFolders, useDialog, useFolders } from './state'
import { strings } from './strings'

function SidebarLink() {
  const { t } = useT()
  const server = useServer()
  const on = useRouter((s) => s.path.startsWith('/team-folders'))
  const folders = useFolders()
  if (!server?.user && !folders.data?.length) return null
  return <button type="button" aria-current={on ? 'page' : undefined} onClick={() => go('/team-folders')} className={cx('flex h-7 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] hover:bg-fill hover:text-ink', on ? 'bg-fill text-ink' : 'text-ink-2')}><FolderSync size={15} aria-hidden /><span className="truncate">{t('sharedFolders.sidebar')}</span></button>
}

/** Under the note's title: which shared folders it is in, and what was said about it. */
function NoteChips({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const server = useServer()
  const folders = useFolders()
  const open = useDialog((s) => s.dialog?.kind === 'comments')
  const comments = useQuery(server?.user ? `note-comments:${note.id}:${open}:${note.folderIds.join()}` : null, () => sharedFolders.comments({ noteId: note.id }))
  useEvent(sharedFoldersContract, 'changed', comments.reload)
  const inside = folders.data?.filter((f) => note.folderIds.includes(f.folderId) || f.leaving.includes(note.id)) ?? []
  /** anything about this note's place in the folder that is not settled is part of the label */
  const label = (f: SharedFolder): string => {
    const state = f.away ? 'away' : f.pending === 'stop' ? 'stop' : f.leaving.includes(note.id) ? 'leaving' : f.pending ? 'unconfirmed' : null
    return state ? t(`sharedFolders.chip.${state}`, { name: f.name }) : f.name
  }
  return (
    <>
      {inside.map((f) => <Chip key={f.id} icon={Users} onClick={() => go('/team-folders')}>{label(f)}</Chip>)}
      {comments.data?.shared && <Chip icon={MessageSquare} onClick={() => openDialog({ kind: 'comments', noteId: note.id })}>{t('sharedFolders.comments.count', { n: comments.data.comments.filter((c) => !c.resolved).length })}</Chip>}
    </>
  )
}

export default defineUi({
  id: 'sharedFolders',
  strings,
  routes: [{ path: '/team-folders', component: SharedFoldersScreen }],
  noteActions: [{ id: 'sharedFolders.place', label: 'sharedFolders.place', icon: FolderInput, order: 11, when: (n) => !n.trashedAt && signedIn(), run: (n) => openDialog({ kind: 'place', noteId: n.id }) }],
  slots: {
    sidebar: { order: 11, component: SidebarLink },
    noteHeader: { order: 51, component: NoteChips },
    overlay: { order: 51, component: SharedFoldersDialog },
  },
})
