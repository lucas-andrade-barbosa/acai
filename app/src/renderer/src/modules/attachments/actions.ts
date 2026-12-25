import { create } from 'zustand'
import { attachmentsContract, MAX_ATTACHMENT_BYTES } from '@shared/contracts/attachments'
import type { Attachment } from '@shared/types'
import { client } from '../../core/api'
import { t } from '../../core/i18n'
import { confirm, toast, toastError } from '../../ui'

export const files = client(attachmentsContract)
/** how many files are on their way to each note, and the note the file window was opened for */
export const useAdding = create<{ count: Record<string, number>; pickFor: string | null }>(() => ({ count: {}, pickFor: null }))
const adding = (noteId: string, by: number): void => useAdding.setState((s) => ({ count: { ...s.count, [noteId]: (s.count[noteId] ?? 0) + by } }))
const say = (text: string, name: string): void => toast(t(text, { name }), { tone: 'error' })

/** Images the editor puts in the text. */
const isPicture = (f: File): boolean => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(f.type)
/** What of a drop or a paste is attached, and which of it are folders. This can only be asked while the event is being handled. */
export function taken(data: DataTransfer | null, at: { paste: boolean; inText: boolean; /** the editor took the images */ used: boolean }): { list: File[]; folders: Set<File> } {
  // text copied together with its picture, as Office does, is pasted as text
  if (!data || (at.paste && data.getData('text/plain'))) return { list: [], folders: new Set() }
  const all = [...data.files], entries = [...data.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry())
  return { list: all.filter((f) => !isPicture(f) || (!at.inText && !at.used)), folders: new Set(all.filter((_f, i) => entries[i]?.isDirectory)) }
}

export async function attach(noteId: string, list: File[], folders: ReadonlySet<File> = new Set()): Promise<void> {
  adding(noteId, list.length)
  for (const f of list) {
    try {
      if (folders.has(f)) { say('error.attachment_folder', f.name); continue }
      if (f.size > MAX_ATTACHMENT_BYTES) { say('error.attachment_too_big.named', f.name); continue }
      const data = await f.arrayBuffer().catch((e: unknown) => { say((e as Error).name === 'NotFoundError' ? 'error.attachment_gone' : 'error.attachment_unreadable', f.name); return null })
      if (data) await files.add({ noteId, name: f.name, mime: f.type || 'application/octet-stream', data: new Uint8Array(data), asFile: true })
    } catch (e) { if ((e as { code?: string }).code === 'disk_full') say('error.disk_full.named', f.name); else toastError(e) } finally { adding(noteId, -1) }
  }
}
export async function open(file: Attachment): Promise<void> {
  try {
    const { asks } = await files.open({ id: file.id })
    if (asks === undefined) return
    const body = [t(asks ? 'attachments.asks.kind' : 'attachments.asks.noKind', { ending: asks }), t('attachments.asks.body')].join(' ')
    if (await confirm({ title: t('attachments.asks', { name: file.name }), body, confirm: t('attachments.asks.yes'), danger: true })) await files.open({ id: file.id, sure: true })
  } catch (e) { toastError(e) }
}
/** Whether it was deleted. */
export async function remove(file: Attachment): Promise<boolean> {
  if (!await confirm({ title: t('attachments.remove.ask', { name: file.name }), body: t('attachments.remove.body'), confirm: t('common.delete'), danger: true })) return false
  return files.remove({ id: file.id }).then(() => true, (e) => { toastError(e); return false })
}

/**
 * Gives the focus that was on something now gone to `find()`. The question about it may still be closing: it then hands the focus to
 * whatever had it some time before, which is not where the person was. A person who went elsewhere without a question is left alone.
 */
export function passFocus(find: () => HTMLElement | null | undefined, waited = 0): void {
  const now = document.activeElement
  if (now?.closest('[role=alertdialog]') && waited < 40) setTimeout(() => passFocus(find, waited + 1), 25)
  else if (waited || !now || now === document.body) find()?.focus()
}
