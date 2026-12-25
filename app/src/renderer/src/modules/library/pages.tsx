import { FolderPlus, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { useT } from '../../core/i18n'
import { slots } from '../../core/registry'
import { go } from '../../core/router'
import { Boundary, Button, Empty, IconButton, Menu, Page, Spinner } from '../../ui'
import { Dot, folderIcon } from './icons'
import { NoteList } from './note-list'
import { folderMenu } from './sidebar'
import { deleteTag, emptyTrash, lineage, newNote, openDialog, useLibrary } from './state'

export function Home() {
  const { t } = useT()
  return (
    <Page title={t('notes.home')} actions={<Button variant="primary" icon={Plus} onClick={() => void newNote()}>{t('notes.new')}</Button>}>
      {slots('home').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}
      <NoteList filter={{}} empty={{ title: t('notes.empty'), body: t('notes.empty.body') }} />
    </Page>
  )
}

export function FolderPage({ params }: { params: Record<string, string> }) {
  const { t } = useT()
  const { folders, ready } = useLibrary()
  const folder = folders.find((f) => f.id === params.id)
  if (!folder) return ready ? <Empty icon={FolderPlus} title={t('error.folder_not_found')} /> : <div className="p-8"><Spinner /></div>
  const Icon = folderIcon(folder.icon)
  const above = lineage(folders, folder.id).slice(0, -1), inside = folders.filter((f) => f.parentId === folder.id)
  return (
    <Page>
      {above.length > 0 && <nav aria-label={t('library.breadcrumb')} className="mb-1 flex flex-wrap items-center gap-1 text-[12px] text-ink-3">{above.map((f) => <span key={f.id}><button type="button" onClick={() => go(`/folder/${f.id}`)} className="rounded px-1 hover:bg-fill hover:text-ink">{f.name}</button> /</span>)}</nav>}
      <header className="mb-5">
        <div className="flex items-center gap-3">
          <Icon size={22} className="shrink-0 text-ink-2" aria-hidden /><h1 className="min-w-0 flex-1 truncate font-serif text-[25px]/8 font-medium">{folder.name}</h1>
          <Menu align="end" trigger={<button type="button" aria-label={t('library.optionsOf', { name: folder.name })} className="inline-flex size-7 items-center justify-center rounded-lg text-ink-2 hover:bg-fill"><MoreHorizontal size={16} aria-hidden /></button>} items={folderMenu(t, folder)} />
          <Button variant="primary" icon={Plus} onClick={() => void newNote(folder.id)}>{t('notes.new')}</Button>
        </div>
        {folder.description && <p className="selectable mt-2 text-[13px] whitespace-pre-wrap text-ink-2">{folder.description}</p>}
        {inside.length > 0 && <ul aria-label={t('library.subfolders')} className="mt-4 flex flex-wrap gap-2">{inside.map((f) => { const I = folderIcon(f.icon); return <li key={f.id}><button type="button" onClick={() => go(`/folder/${f.id}`)} className="flex h-9 max-w-64 items-center gap-2 rounded-xl border border-line bg-raised px-3 text-[13px] hover:bg-fill"><I size={15} className="shrink-0 text-ink-2" aria-hidden /><span className="truncate">{f.name}</span></button></li> })}</ul>}
      </header>
      <NoteList key={folder.id} filter={{ folderId: folder.id }} folder={folder} empty={{ title: t('library.folderEmpty'), body: t('library.folderEmpty.body') }} />
    </Page>
  )
}

export function TagPage({ params }: { params: Record<string, string> }) {
  const { t } = useT()
  const { tags, ready } = useLibrary()
  const tag = tags.find((x) => x.id === params.id)
  if (!tag) return ready ? <Empty icon={Trash2} title={t('library.tagGone')} /> : <div className="p-8"><Spinner /></div>
  return (
    <Page>
      <header className="mb-5 flex items-center gap-3"><Dot tag={tag} /><h1 className="min-w-0 flex-1 truncate font-serif text-[25px]/8 font-medium">{tag.name}</h1>
        <IconButton icon={Pencil} label={t('library.editTag')} onClick={() => openDialog({ kind: 'tag', tag })} /><IconButton icon={Trash2} label={t('library.deleteTag')} onClick={() => void deleteTag(tag)} /></header>
      <NoteList key={tag.id} filter={{ tagId: tag.id }} empty={{ title: t('library.tagEmpty') }} />
    </Page>
  )
}

export function TrashPage() {
  const { t } = useT()
  return (
    <Page title={t('library.trashPage')} actions={<Button variant="danger" icon={Trash2} onClick={() => void emptyTrash()}>{t('library.emptyTrash')}</Button>}>
      <p className="mb-5 text-[13px] text-ink-2">{t('library.trash.hint')}</p>
      <NoteList filter={{ trashed: true }} empty={{ title: t('library.trashEmpty') }} />
    </Page>
  )
}
