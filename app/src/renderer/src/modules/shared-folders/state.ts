import { create } from 'zustand'
import { notesContract } from '@shared/contracts/notes'
import { sharedFoldersContract } from '@shared/contracts/shared-folders'
import { client, useEvent } from '../../core/api'
import { useQuery, type Query } from '../../core/query'
import type { SharedFolder } from '@shared/contracts/shared-folders'
import { useServer } from '../share/state'

export const sharedFolders = client(sharedFoldersContract)

/** The shared folders, as of the last sync. */
export function useFolders(): Query<SharedFolder[]> {
  const server = useServer()
  // asked for also when signed out: what is still shared has to show
  const q = useQuery(server ? `shared-folders:${server.user?.id ?? ''}` : null, () => sharedFolders.folders())
  useEvent(sharedFoldersContract, 'changed', q.reload)
  useEvent(notesContract, 'changed', q.reload)
  return q
}

/** One dialog at a time: sharing a folder, choosing a note's folders, or its comments. */
export type DialogState = { kind: 'share'; folder?: SharedFolder } | { kind: 'place'; noteId: string } | { kind: 'comments'; noteId: string } | null
export const useDialog = create<{ dialog: DialogState }>(() => ({ dialog: null }))
export const openDialog = (dialog: DialogState): void => useDialog.setState({ dialog })
export const closeDialog = (): void => useDialog.setState({ dialog: null })
