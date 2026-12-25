import { useState } from 'react'
import { History } from 'lucide-react'
import { notesContract } from '@shared/contracts/notes'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, toast } from '../../ui'
import { VersionsDialog } from '../../ui/versions'
import { flushAll } from './autosave'

const notes = client(notesContract)

/** Brings back what the person's own notes were before a change they accepted. Nothing is shown while there is no such version. */
export function OwnVersions({ noteId }: { noteId: string }) {
  const { t } = useT()
  const q = useQuery(`own-versions:${noteId}`, () => notes.ownVersions({ id: noteId }))
  const [open, setOpen] = useState(false)
  useEvent(notesContract, 'changed', ({ ids }) => { if (ids.includes(noteId)) q.reload() })
  if (!q.data?.length && !open) return null
  // what is still being typed becomes part of the version made of the notes of now
  const use = async (versionId: string) => { await flushAll(); await notes.restoreOwn({ id: noteId, versionId }); toast(t('notes.versions.back')) }
  return (
    <>
      <Button size="sm" variant="ghost" icon={History} onClick={() => setOpen(true)}>{t('notes.versions')}</Button>
      {open && <VersionsDialog list={q.data} words={{ title: t('notes.versions'), body: t('notes.versions.body'), use: t('notes.versions.use'), none: t('notes.versions.none') }} onUse={use} onClose={() => setOpen(false)} />}
    </>
  )
}
