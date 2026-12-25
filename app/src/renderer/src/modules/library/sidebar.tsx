import { useState, type DragEvent, type ReactNode } from 'react'
import { MessageCircle, ChevronRight, FolderInput, FolderPlus, MoreHorizontal, Pencil, Pin, PinOff, Plus, SquarePen, Trash2 } from 'lucide-react'
import type { Folder } from '@shared/types'
import { useT } from '../../core/i18n'
import { go, useRouter } from '../../core/router'
import { useSetting } from '../../core/settings'
import { cx, IconButton, Menu, toastError, type MenuEntry } from '../../ui'
import { Dot, folderIcon } from './icons'
import { DRAG_NOTES } from './note-list'
import { addToFolder, deleteFolder, deleteTag, newNote, notes, openDialog, tree, useLibrary } from './state'

const DRAG_FOLDER = 'application/x-acai-folder'
const row = 'flex h-7 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[13px] text-ink-2 hover:bg-fill hover:text-ink'

export function folderMenu(t: (k: string) => string, f: Folder): (MenuEntry | '-')[] {
  return [
    { label: t('notes.new'), icon: SquarePen, run: () => void newNote(f.id) },
    { label: t('library.newInside'), icon: FolderPlus, run: () => openDialog({ kind: 'folder', parentId: f.id }) },
    { label: t('library.ask.folder'), icon: MessageCircle, run: () => go(`/chat?folder=${f.id}`) },
    { label: t(f.pinned ? 'library.unpin' : 'library.pin'), icon: f.pinned ? PinOff : Pin, run: () => { notes.saveFolder({ id: f.id, name: f.name, pinned: !f.pinned }).catch(toastError) } },
    { label: t('library.move'), icon: FolderInput, run: () => openDialog({ kind: 'move-folder', folder: f }) },
    { label: t('common.edit'), icon: Pencil, run: () => openDialog({ kind: 'folder', folder: f }) },
    '-', { label: t('library.deleteFolder'), icon: Trash2, danger: true, run: () => void deleteFolder(f) },
  ]
}

function Group({ id, label, action, children }: { id: string; label: string; action?: ReactNode; children: ReactNode }) {
  const [closed, setClosed] = useSetting<string[]>('library.closed')
  const open = !closed.includes(id)
  return (
    <section aria-label={label} className="mb-3">
      <div className="group flex h-7 items-center pr-1">
        <button type="button" aria-expanded={open} onClick={() => setClosed(open ? [...closed, id] : closed.filter((x) => x !== id))} className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-md px-2 text-left text-[11px] font-medium text-ink-3 hover:text-ink"><span className="truncate">{label}</span><ChevronRight size={11} aria-hidden className={cx('shrink-0 transition-transform', open && 'rotate-90')} /></button>{action}
      </div>
      {open && children}
    </section>
  )
}

/** Favourites, folders, tags and the trash. Notes can be dropped on a folder, and folders inside each other. */
export function LibrarySidebar() {
  const { t } = useT()
  const path = useRouter((s) => s.path.split('?')[0]!)
  const { folders, tags, favorites, ready } = useLibrary()
  const [folded, setFolded] = useSetting<string[]>('library.foldedFolders')
  if (!ready) return null
  const hidden = new Set<string>()
  const shown = tree(folders).filter(({ folder: f }) => { const hide = f.parentId !== null && (hidden.has(f.parentId) || folded.includes(f.parentId)); if (hide) hidden.add(f.id); return !hide })
  return (
    <>
      {favorites.length > 0 && <Group id="favorites" label={t('library.favorites')}><ul>{favorites.map((n) => <li key={n.id}><button type="button" aria-current={path === `/note/${n.id}` ? 'page' : undefined} onClick={() => go(`/note/${n.id}`)} className={cx(row, 'w-full', path === `/note/${n.id}` && 'bg-fill text-ink')}><span className="truncate">{n.title || t('common.untitled')}</span></button></li>)}</ul></Group>}
      <Group id="folders" label={t('library.folders')} action={<IconButton icon={Plus} size={14} label={t('library.newFolder')} className="!size-6" onClick={() => openDialog({ kind: 'folder' })} />}>
        {!folders.length && <p className="px-2 py-1 text-[12px] text-ink-3">{t('library.folders.empty')}</p>}
        <ul>{shown.map(({ folder: f, depth, children }) => <FolderRow key={f.id} folder={f} depth={depth} open={children ? !folded.includes(f.id) : null} current={path === `/folder/${f.id}`} onFold={() => setFolded(folded.includes(f.id) ? folded.filter((x) => x !== f.id) : [...folded, f.id])} />)}</ul>
      </Group>
      {tags.length > 0 && <Group id="tags" label={t('library.tags')}><ul>{tags.map((x) => (
        <li key={x.id} className="group flex items-center"><button type="button" aria-current={path === `/tag/${x.id}` ? 'page' : undefined} onClick={() => go(`/tag/${x.id}`)} className={cx(row, path === `/tag/${x.id}` && 'bg-fill text-ink')}><Dot tag={x} /><span className="truncate">{x.name}</span></button>
          <Menu trigger={<button type="button" aria-label={t('library.optionsOf', { name: x.name })} className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-fill data-[popup-open]:opacity-100"><MoreHorizontal size={14} aria-hidden /></button>}
            items={[{ label: t('common.edit'), icon: Pencil, run: () => openDialog({ kind: 'tag', tag: x }) }, '-', { label: t('library.deleteTag'), icon: Trash2, danger: true, run: () => void deleteTag(x) }]} /></li>
      ))}</ul></Group>}
      <button type="button" aria-current={path === '/trash' ? 'page' : undefined} onClick={() => go('/trash')} className={cx(row, 'w-full', path === '/trash' && 'bg-fill text-ink')}><Trash2 size={15} aria-hidden />{t('library.trashPage')}</button>
    </>
  )
}

function FolderRow({ folder: f, depth, open, current, onFold }: { folder: Folder; depth: number; open: boolean | null; current: boolean; onFold: () => void }) {
  const { t } = useT()
  const [over, setOver] = useState(false)
  const Icon = folderIcon(f.icon)
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_NOTES) || e.dataTransfer.types.includes(DRAG_FOLDER)
  const drop = (e: DragEvent) => {
    e.preventDefault(); setOver(false)
    const ids = e.dataTransfer.getData(DRAG_NOTES), moved = e.dataTransfer.getData(DRAG_FOLDER)
    if (ids) void addToFolder(JSON.parse(ids) as string[], f)
    else if (moved && moved !== f.id) { const m = useLibrary.getState().folders.find((x) => x.id === moved); if (m) notes.saveFolder({ id: m.id, name: m.name, parentId: f.id }).catch(toastError) }
  }
  return (
    <li className={cx('group flex items-center rounded-lg', over && 'bg-accent-soft')} draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_FOLDER, f.id); e.dataTransfer.effectAllowed = 'move' }}
      onDragOver={(e) => { if (accepts(e)) { e.preventDefault(); setOver(true) } }} onDragLeave={() => setOver(false)} onDrop={drop} style={{ paddingLeft: depth * 12 }}>
      <button type="button" aria-current={current ? 'page' : undefined} onClick={() => go(`/folder/${f.id}`)} onKeyDown={(e) => { if ((e.key === 'ArrowRight' && open === false) || (e.key === 'ArrowLeft' && open)) { e.preventDefault(); onFold() } }} className={cx(row, current && 'bg-fill text-ink')}>
        <Icon size={15} className="shrink-0" aria-hidden /><span className="truncate">{f.name}</span>{f.pinned && <Pin size={10} className="shrink-0 text-ink-3" aria-label={t('library.pinned')} />}
      </button>
      {open !== null && <button type="button" aria-expanded={open} aria-label={t(open ? 'library.fold' : 'library.unfold', { name: f.name })} onClick={onFold} className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-fill hover:text-ink"><ChevronRight size={13} aria-hidden className={cx('transition-transform', open && 'rotate-90')} /></button>}
      <Menu trigger={<button type="button" aria-label={t('library.optionsOf', { name: f.name })} className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-fill data-[popup-open]:opacity-100"><MoreHorizontal size={14} aria-hidden /></button>} items={folderMenu(t, f)} />
    </li>
  )
}
