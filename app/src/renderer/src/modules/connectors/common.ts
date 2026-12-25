import { create } from 'zustand'
import { connectorsContract, type Cause, type Destination, type Text } from '@shared/contracts/connectors'
import { appContract } from '@shared/contracts/app'
import { AppError } from '@shared/contract'
import { oauthContract } from '@shared/contracts/oauth'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { toastError } from '../../ui'
import { flushAll } from '../notes/autosave'
import { say } from './reason'

export const connectors = client(connectorsContract)
export const app = client(appContract)
export const oauth = client(oauthContract)

/**
 * A message that goes in place of the note: one written apart from it, such as in the chat, for the person to look at, change
 * and send, or the note's follow-up message, which is changed in the note. `where` is a kind of service or the id of one.
 */
export type Message = { followUp: true } | { where: string; to: string[]; title: string; text: string; lines: string[] }
/** The note whose share dialog is open, where it should point when that was asked for, and the message that goes instead of the note. */
export const useShare = create<{ noteId: string | null; destination: Destination | null; message: Message | null }>(() => ({ noteId: null, destination: null, message: null }))
export const shareNote = (noteId: string, destination: Destination | null = null, message: Message | null = null): void => useShare.setState({ noteId, destination, message })
export const closeShare = (): void => useShare.setState({ noteId: null, destination: null, message: null })

/** A provider's own words, in the person's language. */
export function useText(): (text: Text) => string {
  const { lang } = useT()
  return (text) => (lang === 'pt-BR' ? text.pt : text.en)
}

export function useCatalog() {
  const query = useQuery('connectors.catalog', () => connectors.catalog())
  useEvent(connectorsContract, 'changed', query.reload)
  return query
}

/** An error code in the person's words, or what the service said; then why it stopped, when that is another matter. */
export function useReason(): (code: string | null, message: string | null, cause?: Cause | null) => string {
  const { t } = useT()
  return (code, message, cause) => [say(t, code, message), cause ? say(t, cause.code, cause.message) : ''].filter(Boolean).join(' ')
}

/** What was just typed in a note is stored before its text is read for sending; none is shown while it cannot be. */
export async function saveTyped(): Promise<void> {
  if (!await flushAll()) throw new AppError('note_unsaved', 'What was typed in the note could not be saved yet.')
}

export const open = (url: string): void => { app.openExternal({ url }).catch(toastError) }
