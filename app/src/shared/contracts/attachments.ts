import { z } from 'zod'
import { defineContract, method } from '../contract'
import type { Attachment } from '../types'

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
/** where the interface loads a stored file from */
export const attachmentUrl = (id: string): string => `acai-file://attachment/${id}`

export const attachmentsContract = defineContract('attachments', {
  list: method(z.object({ noteId: z.string() })).returns<Attachment[]>(),
  add: method(z.object({ noteId: z.string(), name: z.string().max(255), mime: z.string().max(120), data: z.instanceof(Uint8Array), /** kept as a file even when it is an image */ asFile: z.boolean().optional() })).returns<Attachment>(),
  remove: method(z.object({ id: z.string() })).returns<void>(),
  /** opens a copy in the program Windows uses for it. A kind of file not known as harmless is only opened with `sure`; without it the answer has `asks`. */
  open: method(z.object({ id: z.string(), sure: z.boolean().optional() })).returns<{ opened: boolean; /** its ending, such as `.exe`; empty when it has none */ asks?: string }>(),
  /** asks where to save a copy; false when the person cancels */
  saveCopy: method(z.object({ id: z.string() })).returns<boolean>(),
}, {} as { changed: { noteId: string } })
