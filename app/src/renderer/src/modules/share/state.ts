import { useEffect } from 'react'
import { create } from 'zustand'
import { appContract } from '@shared/contracts/app'
import { shareContract, type ServerStatus } from '@shared/contracts/share'
import { client, subscribe } from '../../core/api'
import { toast, toastError } from '../../ui'
import { t } from '../../core/i18n'

export const share = client(shareContract)
const app = client(appContract)

const useStore = create<{ status: ServerStatus | null; dialog: string | null }>(() => ({ status: null, dialog: null }))
let watching = false

/** Who is signed in to which server, kept current. */
export function useServer(): ServerStatus | null {
  useEffect(() => {
    if (watching) return
    watching = true
    const load = () => void share.status().then((status) => useStore.setState({ status })).catch(toastError)
    load()
    subscribe(shareContract, 'changed', load)
  }, [])
  return useStore((s) => s.status)
}
/** For places that cannot use a hook, such as deciding whether a menu entry shows. */
export const signedIn = (): boolean => !!useStore.getState().status?.user
/** A result that already carries the new state, applied without waiting for the event. */
export const setServer = (status: ServerStatus): void => useStore.setState({ status })

export const openShare = (noteId: string): void => useStore.setState({ dialog: noteId })
export const closeShare = (): void => useStore.setState({ dialog: null })
export const useShareDialog = (): string | null => useStore((s) => s.dialog)

export async function copyLink(url: string): Promise<void> {
  try { await app.copy({ text: url }); toast(t('common.copied')) } catch (e) { toastError(e) }
}
export const openExternal = (url: string): void => { app.openExternal({ url }).catch(toastError) }
