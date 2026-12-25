import { create } from 'zustand'
import { documentsContract, type Parts } from '@shared/contracts/documents'
import { notesContract } from '@shared/contracts/notes'
import { client } from '../../core/api'
import { t } from '../../core/i18n'
import { go } from '../../core/router'
import { confirm, toast, toastError } from '../../ui'

export const documents = client(documentsContract)
const notes = client(notesContract)

export type DocumentsDialog = { kind: 'export'; ids: string[] } | { kind: 'print'; id: string } | { kind: 'history'; id: string }
export const useDialog = create<{ dialog: DocumentsDialog | null }>(() => ({ dialog: null }))
export const openDialog = (dialog: DocumentsDialog | null): void => useDialog.setState({ dialog })

/** What a copy has: the text, without the transcript. */
const COPIED: Parts = { userNotes: true, aiNotes: true, people: true, transcript: false }
export async function copyNote(id: string, as: 'markdown' | 'rich'): Promise<void> {
  try { await documents.copy({ id, as, parts: COPIED }); toast(t('documents.copied')) } catch (e) { toastError(e) }
}
/** With large files a copy takes a while; asking again meanwhile would make a second one. */
let making = false
async function make(job: () => Promise<void>): Promise<void> {
  if (making) return
  making = true
  try { await job() } catch (e) {
    // the message is the name of the file
    if ((e as { code?: string }).code === 'attachment_lost') toast(t('error.attachment_lost.named', { name: (e as Error).message }), { tone: 'error' })
    else toastError(e)
  } finally { making = false }
}
export const duplicateNote = (id: string): Promise<void> => make(async () => { const n = await documents.duplicate({ id }); go(`/note/${n.id}`); toast(t('documents.duplicated')) })
export async function mergeNotes(ids: string[]): Promise<void> {
  if (!(await confirm({ title: t('documents.merge.title', { n: ids.length }), body: t('documents.merge.body'), confirm: t('documents.merge.do') }))) return
  await make(async () => {
    const merged = await documents.merge({ ids })
    go(`/note/${merged.id}`)
    const undo = async () => { await notes.restore({ ids }); await notes.trash({ ids: [merged.id] }); go('/') }
    toast(t('documents.merged', { n: ids.length }), { action: { label: t('common.undo'), run: () => { undo().catch(toastError) } }, ms: 8000 })
  })
}
