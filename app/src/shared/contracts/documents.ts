import { z } from 'zod'
import { defineContract, method } from '../contract'
import type { NoteDetail } from './notes'

/** what of a note goes into a copy, a file or a printed page */
export const partsSchema = z.object({ userNotes: z.boolean(), aiNotes: z.boolean(), people: z.boolean(), transcript: z.boolean() })
export type Parts = z.infer<typeof partsSchema>
export const FORMATS = ['docx', 'pdf', 'md', 'txt', 'vtt', 'srt'] as const
export type Format = (typeof FORMATS)[number]

/** `files` of `total` were written; fewer means it was stopped, `failed` says why it broke off, `silent` had no transcript */
export interface Exported { files: number; total: number; path: string; failed?: string; silent?: number }
export interface VersionInfo { id: string; savedAt: number; words: number; /** the first words, to recognise it by */ start: string; current: boolean }

const id = z.object({ id: z.string() })
/** more than this at once is refused with a sentence */
export const MOST_AT_ONCE = 500
const many = z.object({ ids: z.array(z.string()).min(1) })
export const documentsContract = defineContract('documents', {
  copy: method(z.object({ id: z.string(), as: z.enum(['markdown', 'rich']), parts: partsSchema })).returns<void>(),
  /** asks where to save: a file for one note, a folder for several. Null when the person gives up. */
  export: method(many.extend({ format: z.enum(FORMATS), parts: partsSchema })).returns<Exported | null>(),
  /** the export of several notes ends after the one being written */
  stopExport: method(z.void()).returns<void>(),
  /** whether there is a transcript to make subtitles from */
  info: method(id).returns<{ transcript: boolean }>(),
  /** opens the system's print window; false when the person gives up */
  print: method(z.object({ id: z.string(), parts: partsSchema })).returns<boolean>(),
  /** shows an exported file in its folder; only files exported since the app started */
  reveal: method(z.object({ path: z.string() })).returns<void>(),
  /** earlier states of the person's own notes, newest first */
  versions: method(id).returns<VersionInfo[]>(),
  versionHtml: method(z.object({ id: z.string(), versionId: z.string() })).returns<string>(),
  restoreVersion: method(z.object({ id: z.string(), versionId: z.string() })).returns<void>(),
  duplicate: method(id).returns<NoteDetail>(),
  /** joins notes into a new one, in the order they happened, and moves the originals to the trash */
  merge: method(z.object({ ids: z.array(z.string()).min(2).max(20) })).returns<NoteDetail>(),
}, {} as { versionsChanged: { noteId: string }; exportProgress: { done: number; total: number } })
