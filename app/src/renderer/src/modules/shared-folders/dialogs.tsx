import { useState } from 'react'
import { notesContract } from '@shared/contracts/notes'
import type { FolderPerson, FolderVisibility, SharedFolder } from '@shared/contracts/shared-folders'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Input, Select, Spinner, toast, toastError } from '../../ui'
import { share, useServer } from '../share/state'
import { Comments } from './comments'
import { closeDialog, sharedFolders, useDialog, useFolders } from './state'

const notes = client(notesContract)
const NEW = ''

/** Sharing a folder of this computer, or changing who is in a shared one. */
function ShareFolder({ folder }: { folder: SharedFolder | undefined }) {
  const { t } = useT()
  const server = useServer()
  const shared = useFolders()
  const local = useQuery('folders', () => notes.folders())
  const workspaces = server?.workspaces.filter((w) => w.role !== 'viewer') ?? []
  const [picked, setPicked] = useState<string>(NEW)
  const [name, setName] = useState('')
  const [chosenWorkspace, setWorkspace] = useState(folder?.workspaceId)
  const workspaceId = chosenWorkspace ?? workspaces[0]?.id
  const [visibility, setVisibility] = useState<FolderVisibility>(folder?.wanted?.visibility ?? folder?.visibility ?? 'members')
  const [people, setPeople] = useState<FolderPerson[]>(folder?.wanted?.people ?? folder?.people ?? [])
  const [busy, setBusy] = useState(false)
  const members = useQuery(workspaceId ? `members:${workspaceId}` : null, () => share.members({ workspaceId: workspaceId! }))
  // without the server, the people already in the folder can still be taken out
  const known = members.data ?? (members.error ? (folder?.wanted?.people ?? folder?.people ?? []).map((p) => ({ id: p.email, name: p.email, email: p.email })) : undefined)
  const others = known?.filter((m) => m.id !== server?.user?.id)
  const free = local.data?.filter((f) => !shared.data?.some((s) => !s.away && s.folderId === f.id)) ?? []

  if (!workspaceId) return <p className="text-[13px] text-ink-2">{t('share.noWorkspace')}</p>

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      const saved = folder ? await sharedFolders.update({ id: folder.id, visibility, people })
        : await sharedFolders.share({ folderId: picked === NEW ? (await notes.saveFolder({ name })).id : picked, workspaceId, visibility, people })
      toast(t(saved.pending ? 'sharedFolders.folder.unconfirmed' : folder ? 'sharedFolders.folder.saved' : 'sharedFolders.folder.created'))
      closeDialog()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const setRole = (email: string, role: FolderPerson['role'] | 'none'): void =>
    setPeople([...people.filter((p) => p.email !== email), ...(role === 'none' ? [] : [{ email, role }])])

  return (
    <div className="space-y-4">
      {!folder && (
        <div className="space-y-2">
          <Select label={t('sharedFolders.folder.pick')} className="w-full" value={picked} onChange={setPicked} options={[{ value: NEW, label: t('sharedFolders.folder.new') }, ...free.map((f) => ({ value: f.id, label: f.name }))]} />
          {picked === NEW && <Input aria-label={t('sharedFolders.folder.name')} placeholder={t('sharedFolders.folder.name')} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}
        </div>
      )}
      {!folder && workspaces.length > 1 && <Select label={t('share.workspace')} className="w-full" value={workspaceId} onChange={(v) => { setWorkspace(v); setPeople([]) }} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />}
      <Select label={t('sharedFolders.folder.who')} className="w-full" value={visibility} onChange={setVisibility} options={[{ value: 'members', label: t('sharedFolders.folder.who.members') }, { value: 'workspace', label: t('sharedFolders.folder.who.workspace') }]} />
      <p className="text-[12px] text-ink-2">{t(`sharedFolders.folder.who.${visibility}.hint`)}</p>
      <fieldset className="max-h-48 overflow-y-auto rounded-lg border border-line px-3 py-2">
        <legend className="px-1 text-[12px] font-medium text-ink-2">{t('share.people')}</legend>
        {members.loading ? <Spinner /> : !others?.length ? <p className="text-[12px] text-ink-3">{t('share.people.none')}</p> : others.map((m) => (
          <div key={m.id} className="flex min-h-9 items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[13px]">{m.name} {m.name !== m.email && <span className="text-ink-3">{m.email}</span>}</span>
            <Select label={t('sharedFolders.folder.role', { name: m.name })} className="shrink-0" value={people.find((p) => p.email === m.email)?.role ?? 'none'} onChange={(v) => setRole(m.email, v)}
              options={[{ value: 'none', label: t(visibility === 'workspace' ? 'sharedFolders.role.default' : 'sharedFolders.role.none') }, { value: 'editor', label: t('sharedFolders.role.editor') }, { value: 'viewer', label: t('sharedFolders.role.viewer') }]} />
          </div>
        ))}
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={closeDialog}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy || (!folder && picked === NEW && !name.trim())} onClick={() => void save()}>{t(folder ? 'common.save' : 'sharedFolders.folder.share')}</Button>
      </div>
    </div>
  )
}

/** Which shared folders a note is in. */
function PlaceNote({ noteId }: { noteId: string }) {
  const { t } = useT()
  const shared = useFolders()
  const note = useQuery(`note-folders:${noteId}`, () => notes.get({ id: noteId }))
  useEvent(notesContract, 'changed', note.reload)
  const writable = shared.data?.filter((f) => f.role !== 'viewer' && !f.away && f.pending !== 'stop')
  if (!writable || !note.data) return <Spinner />
  if (!writable.length) return <p className="text-[13px] text-ink-2">{t('sharedFolders.place.none')}</p>
  const toggle = async (folderId: string, on: boolean): Promise<void> => {
    try {
      await (on ? notes.addToFolder : notes.removeFromFolder)({ ids: [noteId], folderId })
      note.reload()
      await sharedFolders.sync()
    } catch (e) { toastError(e) }
  }
  return (
    <div>
      {writable.map((f) => (
        <label key={f.id} className="flex h-9 items-center gap-2.5 text-[13px]">
          <input type="checkbox" checked={note.data!.folderIds.includes(f.folderId)} onChange={(e) => void toggle(f.folderId, e.target.checked)} />
          <span className="truncate">{f.name}</span>
        </label>
      ))}
    </div>
  )
}

export function SharedFoldersDialog() {
  const { t } = useT()
  const dialog = useDialog((s) => s.dialog)
  if (!dialog) return null
  const title = dialog.kind === 'share' ? t(dialog.folder ? 'sharedFolders.folder.manage' : 'sharedFolders.folder.share') : t(dialog.kind === 'place' ? 'sharedFolders.place' : 'sharedFolders.comments')
  return (
    <Dialog open onClose={closeDialog} title={title} width={dialog.kind === 'place' ? 400 : 520} {...(dialog.kind === 'place' ? { description: t('sharedFolders.place.about') } : {})}>
      {dialog.kind === 'share' ? <ShareFolder key={dialog.folder?.id ?? 'new'} folder={dialog.folder} />
        : dialog.kind === 'place' ? <PlaceNote key={dialog.noteId} noteId={dialog.noteId} />
          : <Comments key={dialog.noteId} to={{ noteId: dialog.noteId }} />}
    </Dialog>
  )
}
