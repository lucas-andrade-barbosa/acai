/**
 * The shapes the server and the desktop app exchange. Types only: the app imports them with `import type`,
 * so nothing here reaches either bundle.
 */
export type Role = 'owner' | 'admin' | 'member' | 'viewer'

export interface ServerInfo { app: 'acai'; version: string; /** can send email: magic links and invitations */ email: boolean }
export interface UserRef { id: string; email: string; name: string }
export interface WorkspaceRef { id: string; name: string; role: Role }
export interface Me { user: UserRef; workspaces: WorkspaceRef[] }
export interface SignedIn extends Me { token: string }
export interface Member extends UserRef { role: Role; joinedAt: number }
/** A set of people of one workspace; `people` are user ids. */
export interface Group { id: string; name: string; people: string[] }
export interface Invite { id: string; email: string; role: Role; createdAt: number; expiresAt: number }
/** `link` is null when the invitation went by email: then only its recipient holds it */
export interface InviteCreated { id: string; link: string | null }
export interface AuditEntry { id: number; actor: string; action: string; target: string; ip: string; at: number }
export interface ApiError { error: { code: string; message?: string } }

/** The same shape the app's editor stores. */
export type Doc = { type: 'doc'; content?: DocNode[] }
export interface DocNode { type: string; attrs?: Record<string, unknown> | undefined; content?: DocNode[]; text?: string; marks?: { type: string; attrs?: Record<string, unknown> | undefined }[] }

export type Visibility = 'private' | 'workspace' | 'public'
export interface TranscriptLine { speaker: string | null; startMs: number; text: string }

/** What a workspace allows. Tightening a rule applies to what is already shared. */
export interface Policy {
  publicLinks: boolean
  transcripts: boolean
  /** longest a link may live, in days; null for no limit */
  maxExpiryDays: number | null
  /** shares untouched for this many days are deleted; null keeps them */
  retentionDays: number | null
}

export interface ShareContent { title: string; doc: Doc; transcript: TranscriptLine[] | null; meetingAt: number | null; timeZone: string | null }
/**
 * Requests can arrive twice, late or out of order. A change that names its `revision` counts only when it follows
 * `base`, the revision its sender last saw; anything else is refused with `share_changed`. Repeating one is harmless.
 */
export interface ShareStamp { revision: number; base: number; /** the sender's own mark for this state, given back as it came */ hash: string }
export interface ShareInput extends Partial<ShareContent>, Partial<ShareStamp> {
  noteId: string
  title: string
  doc: Doc
  visibility: Visibility
  expiresAt?: number | null
  /** members, by email, who may read a private share */
  people?: string[]
}
export interface Share {
  id: string; workspaceId: string; noteId: string; title: string; visibility: Visibility; url: string
  hasTranscript: boolean; expiresAt: number | null; createdAt: number; updatedAt: number; people: string[]
  revision: number; hash: string
}
/** Who may ask an AI service about a shared note on its page. */
export type Askers = 'none' | 'readers' | 'anyone'
/** What the person who shared a note decides about questions, and what they are told before they do. */
export interface LinkQuestions {
  who: Askers
  /** `anyone` is there only while the link is public; a viewer has only `none` and the present one */
  choices: Askers[]
  /** the name of the service the text goes to, and what identifies it in what the sharer agrees to */
  service: string
  agreed: string
  /** they had said yes to another service, so questions stopped */
  changed: boolean
  /** the service is off for now: `who` holds again if it comes back, and can only be closed meanwhile */
  off: boolean
  /** the workspace, whose key pays */
  workspace: string
  /** the link shows the transcript, so it goes too */
  transcript: boolean
  limits: { person: number; link: number }
}
export interface SharedItem { id: string; workspaceId: string; title: string; owner: string; updatedAt: number; url: string }
export interface SharedNote extends SharedItem, Omit<ShareContent, 'title'> {}

/** `members`: only the people added. `workspace`: a space everyone in the workspace can work in. */
export type FolderVisibility = 'members' | 'workspace'
export type FolderRole = 'owner' | 'editor' | 'viewer'
export interface FolderPerson { email: string; role: 'editor' | 'viewer' }
export interface TeamFolder {
  /** grows with every change its owner makes */
  rev: number
  id: string; workspaceId: string; name: string; visibility: FolderVisibility; role: FolderRole; owner: string; people: FolderPerson[]
}
export interface FolderNoteContent { title: string; userDoc: Doc | null; aiDoc: Doc | null; meetingAt: number | null; timeZone: string | null }
/** `version` grows by one with every change; an edit names the version it started from */
export interface FolderNoteState { id: string; version: number; deleted: boolean; mine: boolean; updatedBy: string; updatedAt: number }
export interface FolderNote extends FolderNoteState, FolderNoteContent {}

export interface Comment { id: string; author: string; mine: boolean; body: string; createdAt: number; resolved: boolean; canDelete: boolean }
export interface Mention { commentId: string; author: string; title: string; body: string; createdAt: number; url: string; read: boolean }

export type OfferKind = 'template' | 'recipe'
export type OfferAudience = 'workspace' | 'groups'
/** The words of a note template or a chat recipe, as they go from one person to another. The name goes beside them. */
export interface TemplateText { context: string; sections: { title: string; instructions: string }[]; style: { length?: 'short' | 'full' | undefined; shape?: 'text' | undefined; tone?: 'formal' | 'plain' | undefined; language?: string | undefined } }
export interface RecipeText { description: string; prompt: string; scope: 'any' | 'note' | 'folder' | 'library' }
export interface Offer {
  id: string; workspaceId: string; kind: OfferKind; name: string; owner: string; audience: OfferAudience
  /** `version` grows when the words change, `revision` also when who sees them does */
  version: number; revision: number; createdAt: number; updatedAt: number
  mine: boolean
  /** by this person: their own, or as an administrator */
  removable: boolean
  // the rest only in one's own: the id of the text in the app that offers it, and the groups chosen
  itemId?: string; groups?: string[]; /** the sender's own mark for these words, given back as it came */ mark?: string
}
/** `ownerEmail` tells who offers it: a name can be anybody's */
export type OfferedText = Offer & { ownerEmail: string } & ({ kind: 'template'; text: TemplateText } | { kind: 'recipe'; text: RecipeText })

/** A link to ask to stop transcribing, as made for the app, and what the app hears when it asks about one. */
export interface StopLink { token: string; url: string }
export interface StopLinkState { askedAt: number | null }
