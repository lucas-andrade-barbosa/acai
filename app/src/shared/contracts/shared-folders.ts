/** Shared folders that stay in step between members, and comments on shared notes. Needs the optional server. */
import { z } from 'zod'
import type { Comment, FolderPerson, FolderRole, FolderVisibility, Mention } from '../../../../server/src/protocol'
import { defineContract, method, noInput } from '../contract'

export type { Comment, FolderPerson, FolderRole, FolderVisibility }

export interface SharedFolder {
  /** the folder on the server */
  id: string
  /** the folder on this computer that mirrors it */
  folderId: string
  workspaceId: string
  name: string
  role: FolderRole
  visibility: FolderVisibility
  owner: string
  /** while a change is not confirmed, this and `visibility` show whichever of before and after lets more people in */
  people: FolderPerson[]
  /** what the server has not confirmed yet; it is sent again until it is */
  pending: 'create' | 'change' | 'stop' | null
  /** what was asked for, while it is not confirmed */
  wanted: { visibility: FolderVisibility; people: FolderPerson[] } | null
  /** notes on this computer that were taken out and may still be in the folder on the server */
  leaving: string[]
  /** notes put back by a backup that the server has other words for, or none: they go nowhere until edited or sent */
  held: string[]
  /** shared through a server or account this app is not signed in to now: still shared; stopping it waits until that account is back */
  away: boolean
}
export interface SyncStatus {
  /** when everything was last brought up to date */
  lastSync: number | null
  /** the error code of the last attempt, when it failed */
  error: string | null
}
/** Comments on one note. `shared` is false when nobody else can see the note, so there is nowhere to comment. */
export interface Discussion { shared: boolean; comments: Comment[] }
export interface MentionView extends Mention { /** the note on this computer, when there is one */ noteId: string | null }

/** A note on this computer, or a link someone shared with me. */
const subject = z.union([z.object({ noteId: z.string() }), z.object({ shareId: z.string().max(128) })])
export type Subject = z.infer<typeof subject>
const people = z.array(z.object({ email: z.string().max(254), role: z.enum(['editor', 'viewer']) })).max(500)
const visibility = z.enum(['members', 'workspace'])
const commentId = z.string().max(128)

export const sharedFoldersContract = defineContract('sharedFolders', {
  folders: method(noInput).returns<SharedFolder[]>(),
  share: method(z.object({ folderId: z.string(), workspaceId: z.string(), visibility, people })).returns<SharedFolder>(),
  update: method(z.object({ id: z.string(), visibility, people })).returns<SharedFolder>(),
  /** stops sharing for everyone; the folder and its notes stay on this computer */
  stop: method(z.object({ id: z.string() })).returns<void>(),
  /** takes me out of someone else's folder, removing the copies I received */
  leave: method(z.object({ id: z.string() })).returns<void>(),
  sync: method(noInput).returns<SyncStatus>(),
  /** sends the notes a backup put back, as they are */
  sendHeld: method(z.object({ id: z.string() })).returns<SyncStatus>(),

  comments: method(subject).returns<Discussion>(),
  /** `id` is made with the text, so that sending it again never posts twice */
  addComment: method(z.object({ to: subject, body: z.string().trim().min(1).max(4000), id: z.uuid() })).returns<Discussion>(),
  resolveComment: method(z.object({ to: subject, id: commentId, resolved: z.boolean() })).returns<Discussion>(),
  deleteComment: method(z.object({ to: subject, id: commentId })).returns<Discussion>(),
  mentions: method(noInput).returns<MentionView[]>(),
  readMentions: method(noInput).returns<void>(),
}, {} as { changed: null })
