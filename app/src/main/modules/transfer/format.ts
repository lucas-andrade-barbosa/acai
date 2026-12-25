/** The shape of our own export: `acai.json` inside the zip. Read back with validation, because it is a file from outside. */
import { z } from 'zod'
import type { Doc } from '@shared/types'

export const EXPORT_FORMAT = 'acai-export'
export const MANIFEST = 'acai.json'

const doc = z.custom<Doc>((v) => typeof v === 'object' && v !== null && (v as Doc).type === 'doc').nullable().catch(null)
const person = z.object({ name: z.string().max(500), email: z.string().max(500).nullable().catch(null), isMe: z.boolean().catch(false) })
const time = z.number().finite().nullable().catch(null)
const meta = z.record(z.string(), z.unknown()).catch({})

export const exportedFolder = z.object({
  id: z.string(), parentId: z.string().nullable().catch(null), name: z.string().min(1), icon: z.string().nullable().catch(null),
  description: z.string().catch(''), instructions: z.string().catch(''), pinned: z.boolean().catch(false),
})
export const exportedTag = z.object({ id: z.string(), name: z.string().min(1), color: z.string().nullable().catch(null) })

export const exportedNote = z.object({
  id: z.string().min(1).max(100), title: z.string(), titleSource: z.enum(['user', 'event', 'ai', 'none']).catch('user'),
  createdAt: z.number().finite(), updatedAt: z.number().finite().catch(0), startedAt: time, endedAt: time, eventId: z.string().nullable().catch(null),
  source: z.string().catch('import'), status: z.string().catch('idle'), summaryLanguage: z.string().nullable().catch(null), templateId: z.string().nullable().catch(null),
  userDoc: doc, aiDoc: doc, meta,
  folderIds: z.array(z.string()).catch([]), tagIds: z.array(z.string()).catch([]), people: z.array(person).max(500).catch([]),
  segments: z.array(z.object({
    id: z.string().max(100), source: z.enum(['mic', 'system', 'import']).catch('import'), speaker: z.string().nullable().catch(null),
    startMs: z.number().finite(), endMs: z.number().finite(), text: z.string(), redacted: z.boolean().catch(false), hidden: z.boolean().catch(false),
  })).catch([]),
  attachments: z.array(z.object({
    id: z.string().regex(/^[\w-]{1,100}$/), kind: z.enum(['image', 'file', 'audio', 'snapshot']).catch('file'), name: z.string(), mime: z.string(),
    file: z.string(), createdAt: z.number().catch(0), meta,
  })).catch([]),
  tasks: z.array(z.object({
    id: z.string().max(100), title: z.string(), owner: person.nullable().catch(null), dueAt: time, status: z.enum(['open', 'done', 'dismissed']).catch('open'),
    segmentId: z.string().nullable().catch(null), external: meta, kept: z.string().max(100).catch(''), createdAt: z.number().catch(0), updatedAt: z.number().catch(0),
  })).catch([]),
  versions: z.array(z.object({
    id: z.string().max(100), templateId: z.string().nullable().catch(null), doc: z.string(), text: z.string(), model: z.string().nullable().catch(null), createdAt: z.number(),
  })).catch([]),
})

export const exportedLibrary = z.object({
  format: z.literal(EXPORT_FORMAT), version: z.literal(1),
  folders: z.array(exportedFolder).catch([]), tags: z.array(exportedTag).catch([]),
  /** where each note is in the export; each record is read and validated on its own, so a damaged one is alone */
  notes: z.array(z.object({ record: z.string(), markdown: z.string().catch(''), files: z.array(z.string()).catch([]) })),
})
export type ExportedNote = z.infer<typeof exportedNote>
export type ExportedLibrary = z.infer<typeof exportedLibrary>
