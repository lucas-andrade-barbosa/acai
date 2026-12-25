import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Doc, Folder, Note, NoteSummary, PersonRef, Tag } from '../types'

const id = z.object({ id: z.string() })
/** the most notes one request may name; the screens send more in batches */
export const MOST_IDS = 500
const ids = z.object({ ids: z.array(z.string()).min(1).max(MOST_IDS) })
export const docSchema = z.custom<Doc>((v) => typeof v === 'object' && v !== null && (v as Doc).type === 'doc')

export type DocField = 'userDoc' | 'aiDoc'
export interface NoteDetail extends Note { folderIds: string[]; tagIds: string[]; people: PersonRef[]; /** how many times each document was stored since the app started; see `restoresBefore` */ revs?: Record<DocField, number> }
/** Revisions jump by this much when a backup takes the place of the library, so a text made before that is told apart from one made after. */
export const RESTORE_STEP = 1_000_000_000
/** How many restores there had been when a revision was given. */
export const restoresBefore = (rev: number): number => Math.floor(rev / RESTORE_STEP)

export const notesContract = defineContract('notes', {
  /** newest first; `before` and `beforeId` are the createdAt and id of the last row already loaded */
  list: method(z.object({
    folderId: z.string().optional(), tagId: z.string().optional(), personId: z.string().optional(), companyId: z.string().optional(),
    trashed: z.boolean().default(false), before: z.number().optional(), beforeId: z.string().optional(), limit: z.number().int().min(1).max(200).default(60),
  })).returns<NoteSummary[]>(),
  /** in the order asked for; missing notes are left out */
  summaries: method(z.object({ ids: z.array(z.string()).max(MOST_IDS) })).returns<NoteSummary[]>(),
  get: method(id).returns<NoteDetail>(),
  create: method(z.object({ title: z.string().optional(), eventId: z.string().optional(), folderId: z.string().optional() })).returns<NoteDetail>(),
  /** `seen` is a revision of the note's text: a title typed before a restore fails with `doc_restored` instead of replacing the restored one. */
  setTitle: method(z.object({ id: z.string(), title: z.string().max(500), seen: z.number().optional() })).returns<void>(),
  /**
   * Puts text that a restore left unsaved into a note of its own: both are stored in one step, so there is never a copy without its
   * text. `copy` is the note an earlier call made, used again while it exists.
   */
  recover: method(z.object({ copy: z.string().optional(), title: z.string().max(500), userDoc: docSchema.optional(), aiDoc: docSchema.optional() })).returns<{ id: string }>(),
  /**
   * `origin` names the editor that made the change, so it can tell its own saves from someone else's. `seen` is the revision the change
   * was made from: when the document has changed since, nothing is stored and the call fails with `stale_doc`, or with `doc_restored` when a backup was restored since. Returns the new revision.
   */
  setUserDoc: method(z.object({ id: z.string(), doc: docSchema, origin: z.string().optional(), seen: z.number().optional() })).returns<number>(),
  setAiDoc: method(z.object({ id: z.string(), doc: docSchema, origin: z.string().optional(), seen: z.number().optional() })).returns<number>(),
  /** what the person's own notes were before changes they accepted, newest first */
  ownVersions: method(id).returns<{ id: string; createdAt: number; markdown: string }[]>(),
  /** swaps the person's own notes for a version; the notes of now become one */
  restoreOwn: method(z.object({ id: z.string(), versionId: z.string() })).returns<void>(),
  /** a window says it is there, or that it is leaving; quitting waits for the ones that are there */
  window: method(z.object({ open: z.boolean() })).returns<void>(),
  /** a window says when it starts to hold text that is not stored yet, and when all of it is: a page that hangs cannot be asked */
  pending: method(z.object({ unsaved: z.boolean() })).returns<void>(),
  /** a window's answer to `flush`; `waiting` when it could not save and is asking the person what to do */
  flushed: method(z.object({ waiting: z.boolean() })).returns<void>(),
  trash: method(ids).returns<void>(),
  restore: method(ids).returns<void>(),
  /** permanent; only notes already in the trash */
  destroy: method(ids).returns<void>(),
  /** permanent; returns how many notes were deleted */
  emptyTrash: method(noInput).returns<number>(),
  /** newest favourite first */
  favorites: method(noInput).returns<NoteSummary[]>(),
  setFavorite: method(ids.extend({ on: z.boolean() })).returns<void>(),
  /** a person's `id` tells apart two with the same name */
  setPeople: method(z.object({ id: z.string(), people: z.array(z.object({ id: z.string().optional(), name: z.string(), email: z.email().nullable() })) })).returns<PersonRef[]>(),

  folders: method(noInput).returns<Folder[]>(),
  saveFolder: method(z.object({
    id: z.string().optional(), name: z.string().trim().min(1).max(120), parentId: z.string().nullable().optional(), icon: z.string().nullable().optional(),
    description: z.string().max(2000).optional(), instructions: z.string().max(8000).optional(), pinned: z.boolean().optional(),
  })).returns<Folder>(),
  deleteFolder: method(id).returns<void>(),
  /** `added` leaves out the notes that were already there */
  addToFolder: method(z.object({ ids: z.array(z.string()).min(1), folderId: z.string() })).returns<{ added: string[] }>(),
  /** `removed` leaves out the notes that were not in the folder itself, such as those of its subfolders */
  removeFromFolder: method(z.object({ ids: z.array(z.string()).min(1), folderId: z.string() })).returns<{ removed: string[] }>(),

  tags: method(noInput).returns<Tag[]>(),
  saveTag: method(z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(60), color: z.string().nullable().optional() })).returns<Tag>(),
  deleteTag: method(id).returns<void>(),
  /** puts a tag on several notes, or takes it off */
  tagNotes: method(ids.extend({ tagId: z.string(), on: z.boolean() })).returns<void>(),
  setTags: method(z.object({ id: z.string(), tagIds: z.array(z.string()) })).returns<void>(),
}, {} as {
  changed: { ids: string[] }; foldersChanged: null; tagsChanged: null; favoritesChanged: null
  docChanged: { id: string; field: DocField; origin: string | null }
  /** the app is about to quit: save what is still being typed */
  flush: null
  /** the computer is about to shut down, which may still be called off: save, and go on */
  save: null
})
