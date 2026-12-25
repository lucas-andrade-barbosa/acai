import { useEffect } from 'react'
import { Plus, X } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { useT } from '../../core/i18n'
import { go } from '../../core/router'
import { Chip, IconButton, toastError } from '../../ui'
import { Dot, folderIcon } from './icons'
import { notes, openDialog, removeFromFolder, useLibrary } from './state'

const chip = 'group inline-flex h-7 max-w-52 items-center gap-1.5 rounded-full border border-line pl-2.5 text-[12px] text-ink-2'
/** A note's folders and tags. */
export function NoteOrganisation({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const { folders, tags } = useLibrary()
  const inFolders = folders.filter((f) => note.folderIds.includes(f.id)), tagged = tags.filter((x) => note.tagIds.includes(x.id))
  const locked = note.trashedAt !== null
  useEffect(() => { useLibrary.setState({ trashed: locked ? note.id : null }) }, [note.id, locked])
  return (
    <>
      {inFolders.map((f) => { const Icon = folderIcon(f.icon); return <span key={f.id} className={chip}><Icon size={13} className="shrink-0" aria-hidden /><button type="button" className="truncate hover:text-ink" onClick={() => go(`/folder/${f.id}`)}>{f.name}</button>{locked ? <span className="w-2" /> : <IconButton icon={X} size={11} className="!size-5 mr-1" label={t('library.removeFrom', { folder: f.name })} onClick={() => void removeFromFolder([note.id], f)} />}</span> })}
      {!locked && !inFolders.length && <Chip icon={Plus} onClick={() => openDialog({ kind: 'add-to-folder', ids: [note.id] })}>{t('library.folder')}</Chip>}
      {tagged.map((x) => <span key={x.id} className={chip}><Dot tag={x} /><button type="button" className="truncate hover:text-ink" onClick={() => go(`/tag/${x.id}`)}>{x.name}</button>{locked ? <span className="w-2" /> : <IconButton icon={X} size={11} className="!size-5 mr-1" label={t('library.untag', { name: x.name })} onClick={() => { notes.tagNotes({ ids: [note.id], tagId: x.id, on: false }).catch(toastError) }} />}</span>)}
      {!locked && !tagged.length && <Chip icon={Plus} onClick={() => openDialog({ kind: 'tags', ids: [note.id] })}>{t('library.tag')}</Chip>}
    </>
  )
}
