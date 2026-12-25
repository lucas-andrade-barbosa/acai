/** The optional server: connecting to it, and sharing a note by link. */
import { z } from 'zod'
import type { LinkQuestions, Member, SharedItem, SharedNote, UserRef, Visibility, WorkspaceRef } from '../../../../server/src/protocol'
import { defineContract, method, noInput } from '../contract'

export type { LinkQuestions, Member, SharedItem, SharedNote, UserRef, Visibility, WorkspaceRef }

export interface ServerStatus {
  url: string | null
  /** null when not signed in */
  user: UserRef | null
  workspaces: WorkspaceRef[]
  /** the server can email magic links */
  email: boolean
  /** false when the last attempt to reach the server failed */
  reachable: boolean
}

/** Which notes are shared: the AI summary, or what the person wrote. Chosen by them, and never changed for them. */
export type ShareSource = 'ai' | 'mine'

export interface ShareAccess {
  visibility: Visibility
  transcript: boolean
  expiresAt: number | null
  people: string[]
}

/**
 * A note's link. The access in it is the most the link may give right now: when an answer from the server is
 * missing, that is the more open of what it had and what was asked for since. `wanted` is what the person chose.
 */
export interface NoteShare extends ShareAccess {
  noteId: string
  id: string
  /** the account that made the link, by email, and its server */
  account: string
  server: string
  workspaceId: string
  /** empty until the server has answered */
  url: string
  wanted: ShareAccess
  /** the notes chosen; null when another program made the link and did not say */
  source: ShareSource | null
  /** the notes it may be showing: both, while a change from one to the other is not confirmed */
  parts: ShareSource[]
  /** the server has answered, and the answer matches what was asked */
  confirmed: boolean
  /** revoked here, but the server has not heard yet: the link may still open */
  pendingRemoval: boolean
  /** the shared copy is behind the note */
  stale: boolean
  /** the chosen notes are gone from the note: others still read the last version sent, until the person says what to do */
  held: boolean
  /** a backup was restored, or another computer changed the link: the page may show newer text than this note, and nothing goes there until the person edits it or says so */
  older: boolean
  /** why it is `older`: a program outside the app changed the note, and the page still shows the text from before */
  byProgram: boolean
  /** nobody is signed in who can change this link, so it stays as it is */
  signedOut: boolean
  /** what the page shows came from another computer, in whole or in the parts below: this one's goes there once it is edited here */
  elsewhere: boolean
  /** the server was put back to an earlier copy: what the page shows waits for the person, and no other computer is to blame */
  serverBack: boolean
  /** an edit made here took the place of one another computer had sent, before this one knew of it */
  replaced: boolean
  /** the parts of the page that are not as they are here, and stay so until the person edits them or sends what is here */
  differs: ('text' | 'title' | 'transcript')[]
  /** the page lost its transcript: lines were taken out both here and on another computer, that one took it off, or the server was put back to a copy that showed what was gone */
  transcriptOff: 'here' | 'there' | 'server' | null
  /** the server was put back to a copy with lines taken out here, and they are off the page again */
  linesRemoved: boolean
  /** the same for a text or title personal data was taken out of here: the clean one went to the page again */
  cleanedAgain: boolean
  /** more links of the same note: another account's, or one still to be removed */
  others: OtherLink[]
  /** the most open of all the note's links */
  open: Visibility
}
export interface OtherLink { id: string; account: string; server: string; visibility: Visibility; pendingRemoval: boolean; /** only its own account can change it */ signedOut: boolean }
/** A link of a note that is not on this computer. */
export interface LooseLink { id: string; title: string; account: string; server: string; visibility: Visibility; url: string; pendingRemoval: boolean }

export type ShareLabel = Visibility | `maybe.${Visibility}` | `other.${Visibility}` | 'held' | 'signedOut' | 'removing' | 'removingSignedOut'
/** What the note's header says about its links, in one label. It never says less than what may be open. */
export function shareLabel(s: NoteShare): ShareLabel {
  if (s.open !== s.visibility || (s.pendingRemoval && s.others.some((o) => !o.pendingRemoval))) return `other.${s.open}`
  if (s.signedOut) return s.pendingRemoval ? 'removingSignedOut' : 'signedOut'
  return s.pendingRemoval ? 'removing' : s.held ? 'held' : s.confirmed ? s.visibility : `maybe.${s.visibility}`
}

const id = z.object({ noteId: z.string() })
const password = z.string().min(1).max(200)

export const shareContract = defineContract('share', {
  status: method(noInput).returns<ServerStatus>(),
  connect: method(z.object({ url: z.string().min(1).max(500) })).returns<ServerStatus>(),
  disconnect: method(noInput).returns<ServerStatus>(),
  signIn: method(z.object({ email: z.string().min(3).max(254), password })).returns<ServerStatus>(),
  magicLink: method(z.object({ email: z.string().min(3).max(254) })).returns<void>(),
  /** a sign-in or invitation link, or the code in it */
  useLink: method(z.object({ link: z.string().min(10).max(1000), name: z.string().max(100).optional(), password: z.string().max(200).optional() })).returns<ServerStatus>(),
  signOut: method(noInput).returns<ServerStatus>(),

  members: method(z.object({ workspaceId: z.string() })).returns<Member[]>(),
  get: method(id).returns<NoteShare | null>(),
  save: method(z.object({
    noteId: z.string(), workspaceId: z.string(), visibility: z.enum(['private', 'workspace', 'public']),
    transcript: z.boolean().default(false), source: z.enum(['ai', 'mine']).optional(), expiresInDays: z.union([z.number().int().min(1).max(3650), z.literal('keep')]).nullable().default(null),
    people: z.array(z.string().max(254)).max(200).default([]),
    /** the note's text goes too, over whatever the page shows; without it, a page that may be newer keeps its text */
    text: z.boolean().default(false),
  })).returns<NoteShare | null>(),
  remove: method(id).returns<NoteShare | null>(),
  /** a link of this note that had ended was open again after the server was put back, and has been ended once more */
  endedAgain: method(id).returns<boolean>(),
  /** who may ask an AI service about the note on its page; null when there is no link, or the server offers no such thing for it. Fails when that cannot be known. */
  questions: method(z.object({ noteId: z.string(), linkId: z.string() })).returns<LinkQuestions | null>(),
  /** `linkId` and `agreed` are the link and the service the person was shown: neither may have become another */
  setQuestions: method(z.object({ noteId: z.string(), linkId: z.string(), who: z.enum(['none', 'readers', 'anyone']), agreed: z.string().max(600) })).returns<LinkQuestions | null>(),
  /** who outside the workspace was invited to read this note's link; null when the server could not be asked */
  guests: method(z.object({ noteId: z.string(), workspaceId: z.string() })).returns<{ email: string; paused: boolean }[] | null>(),
  /** gives their access back to those left without it when an expired link was renewed */
  resumeGuests: method(z.object({ noteId: z.string(), workspaceId: z.string() })).returns<void>(),
  /** links asked to stop that the server has not removed yet */
  waiting: method(noInput).returns<number>(),
  /** links whose note is not on this computer, and stopping one of them */
  loose: method(noInput).returns<LooseLink[]>(),
  stopLink: method(z.object({ id: z.string().max(200) })).returns<void>(),
  sharedWithMe: method(noInput).returns<SharedItem[]>(),
  shared: method(z.object({ id: z.string().max(128) })).returns<SharedNote>(),
}, {} as { changed: null; shareChanged: { noteId: string }; removalWaiting: { signedOut: boolean }; /** a change asked for earlier was turned down */ refused: { code: string } })
