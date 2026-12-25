import { Server, Share2, Users } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { go, useRouter } from '../../core/router'
import { cx } from '../../ui'
import { ShareChip, ShareDialog } from './dialog'
import { ServerSettings } from './settings'
import { SharedList, SharedScreen } from './shared'
import { openShare, useServer } from './state'
import { strings } from './strings'

/** Only with a signed-in server, so without one the sidebar is as before. */
function SidebarLink() {
  const { t } = useT()
  const server = useServer()
  const on = useRouter((s) => s.path.startsWith('/shared'))
  if (!server?.user) return null
  return <button type="button" aria-current={on ? 'page' : undefined} onClick={() => go('/shared')} className={cx('flex h-7 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] hover:bg-fill hover:text-ink', on ? 'bg-fill text-ink' : 'text-ink-2')}><Users size={15} aria-hidden /><span className="truncate">{t('share.sidebar')}</span></button>
}

export default defineUi({
  id: 'share',
  strings,
  routes: [{ path: '/shared', component: SharedList }, { path: '/shared/:id', component: SharedScreen }],
  settings: [{ id: 'server', label: 'share.settings', icon: Server, order: 10, group: 'team', component: ServerSettings }],
  noteActions: [{ id: 'share', label: 'share.action', icon: Share2, order: 10, when: (n) => !n.trashedAt, run: (n) => openShare(n.id) }],
  slots: {
    sidebar: { order: 10, component: SidebarLink },
    noteHeader: { order: 50, component: ({ note }: { note: NoteDetail }) => <ShareChip noteId={note.id} /> },
    overlay: { order: 50, component: ShareDialog },
  },
})
