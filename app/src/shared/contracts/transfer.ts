import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** The columns an imported spreadsheet can feed. */
export const CSV_FIELDS = ['title', 'date', 'attendees', 'notes', 'summary', 'transcript', 'folder', 'tags'] as const
export type CsvField = (typeof CSV_FIELDS)[number]
/** which column (from 0) holds each field; null means "do not import" */
export type CsvMapping = Record<CsvField, number | null>
export type DateOrder = 'dmy' | 'mdy'
export type TransferLang = 'pt-BR' | 'en'

export type SkipReason = 'duplicate' | 'exists' | 'empty' | 'gone'
export type FailReason = 'unreadable' | 'too_big' | 'no_transcript' | 'bad_csv' | 'bad_zip' | 'bad_export' | 'export_alone' | 'remote' | 'internal'

export interface CsvPreview {
  key: string; name: string; headers: string[]; rows: number; sample: string[][]
  mapping: CsvMapping
  /** null when no date is written as numbers with slashes, so there is nothing to choose */
  dateOrder: DateOrder | null
  /** whether this file looks like a list of meetings; the person can change it */
  include: boolean
}
export interface ImportPreview {
  token: string
  counts: { markdown: number; text: number; subtitles: number; acai: number; ignored: number }
  csv: CsvPreview[]
  failed: { name: string; reason: FailReason }[]
}
export interface ImportResult {
  /** set when a `granolaImport` ended early: 'user', or the code of what made it stop */
  stopped?: string
  /** notes that are here without their transcript, which the service would not give */
  noTranscript?: string[]
  /** notes that were here and got their transcript now */
  completed?: number
  imported: number
  skipped: { name: string; reason: SkipReason }[]
  failed: { name: string; reason: FailReason }[]
}
/** A note in the other service, as listed to be chosen. */
export interface RemoteRow {
  id: string; title: string; createdAt: number; owner: string
  /** this very note was brought before */
  imported: boolean
  /** it was, without its transcript, which can be asked for again */
  incomplete: boolean
  /** a note with this title, of about that day, is here: it may be the same, brought by another way */
  similar: boolean
}
export interface RemoteList { notes: RemoteRow[]; /** there are more than were listed */ truncated: boolean }
export interface ExportResult { path: string; notes: number; attachments: number; missing: number }
export interface BackupResult { path: string; bytes: number }
export const RETURNS = ['notes', 'transcripts', 'chats', 'people', 'companies', 'dictations', 'audio'] as const
export interface BackupPreview { token: string; name: string; createdAt: number; notes: number; audio: boolean
  /** what it holds that is no longer here, deleted for good since: whole notes, notes whose transcript lines come back, chats, people, companies and audio files */
  returns: Record<(typeof RETURNS)[number], number>
  /** bytes the copy made before restoring takes at most */
  copyBytes: number
}
export interface RestoreResult { notes: number; safetyCopy: string }
export interface TransferProgress { op: 'import' | 'export' | 'backup' | 'restore'; done: number; total: number }

const lang = z.enum(['pt-BR', 'en'])
const column = z.number().int().min(0).nullable()
const mapping = z.object(Object.fromEntries(CSV_FIELDS.map((f) => [f, column])) as Record<CsvField, typeof column>)
const token = z.object({ token: z.string() })

/** Paths never come from the window: the person picks them in the system's own dialogs, opened by main. */
export const transferContract = defineContract('transfer', {
  /** opens the file or folder dialog and reads what was chosen; null when the person gave up */
  pickImport: method(z.object({ kind: z.enum(['files', 'folder']) })).returns<ImportPreview | null>(),
  runImport: method(z.object({
    token: z.string(),
    csv: z.record(z.string(), z.object({ include: z.boolean(), mapping, dateOrder: z.enum(['dmy', 'mdy']) })).default({}),
  })).returns<ImportResult>(),
  dropImport: method(token).returns<void>(),
  /** makes a note of a transcript the window holds, such as one pasted in the chat; `made` is false when it already was one. `name` is what the file is called, empty when it has no name */
  importTranscript: method(z.object({ name: z.string().max(255), text: z.string().min(1).max(8_000_000), /** when the file was last changed */ at: z.number().int().positive().optional() })).returns<{ noteId: string; made: boolean }>(),
  /** whether a key of Granola's public API is kept here; the key itself never goes back to the window */
  granolaStatus: method(noInput).returns<{ saved: boolean }>(),
  /** the notes the key can read; a `key` given is kept, encrypted, once it has worked */
  /** `before`: the notes older than that time, for what one list does not hold */
  granolaList: method(z.object({ key: z.string().trim().min(1).max(400).optional(), before: z.iso.datetime().optional() })).returns<RemoteList>(),
  granolaForget: method(noInput).returns<void>(),
  granolaImport: method(z.object({ ids: z.array(z.string().regex(/^not_[a-z0-9]{14}$/i)).min(1).max(30_000), lang })).returns<ImportResult>(),
  /** ends a `granolaImport` at once; the notes already in stay */
  granolaStop: method(noInput).returns<void>(),
  /** every note, or one folder with its subfolders, to a zip the person chooses; the sound of the recordings only when asked for */
  exportAll: method(z.object({ folderId: z.string().nullable(), lang, audio: z.boolean().default(false) })).returns<ExportResult | null>(),
  backup: method(z.object({ audio: z.boolean() })).returns<BackupResult | null>(),
  pickBackup: method(noInput).returns<BackupPreview | null>(),
  /** the copy made before the last restore, to be restored like any backup; null when there is none */
  pickSafetyCopy: method(noInput).returns<BackupPreview | null>(),
  restore: method(token).returns<RestoreResult>(),
  /** true while a restore runs: the window shows it and takes no input */
  restoring: method(noInput).returns<boolean>(),
  /** the copies made before restores, and the space they take */
  safetyCopies: method(noInput).returns<{ count: number; bytes: number }>(),
  /** where automatic backups go; null when the person gave up */
  chooseBackupDir: method(noInput).returns<string | null>(),
}, {} as { progress: TransferProgress; restoring: { active: boolean } })
