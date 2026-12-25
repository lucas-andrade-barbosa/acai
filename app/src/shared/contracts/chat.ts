import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { ChatMessage, ChatScope, ChatThread, Doc, Id } from '../types'

/** how many notes the person may pick for one conversation */
export const MOST_NOTES = 100
export const scopeSchema: z.ZodType<ChatScope> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }), z.object({ kind: z.literal('note'), noteId: z.string() }), z.object({ kind: z.literal('folder'), folderId: z.string() }),
  z.object({ kind: z.literal('notes'), noteIds: z.array(z.string()).min(1).max(MOST_NOTES) }), z.object({ kind: z.literal('person'), personId: z.string() }), z.object({ kind: z.literal('company'), companyId: z.string() }),
])

export const MAX_FILES = 5, MAX_FILE_BYTES = 5 * 1024 * 1024
/** all the files of a question together, in characters as they are sent: about 10 MB of pictures */
export const MAX_FILES_CHARS = 14_000_000
export const filesTooBig = (files: { data: string }[]): boolean => files.reduce((n, f) => n + f.data.length, 0) > MAX_FILES_CHARS
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
/** Text files travel as text; pictures as base64. */
const file = z.object({ name: z.string().min(1).max(255), mime: z.string().max(120), data: z.string().max(Math.ceil(MAX_FILE_BYTES * 1.4)) })
export type ChatFile = z.infer<typeof file>
/** PDF and Word files are read on this computer, and only their words go in the question. */
export const DOCUMENT_MIMES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
/** `read` of `pages` were read, of which `blank` have no text, as those that are pictures; a Word file does not say its pages. `cut` when it was too long to be read whole. */
export interface FileText { text: string; pages: number | null; read: number | null; blank: number; cut: boolean }

/** What the app adds to a stored message, in `ChatMessage.meta`. */
/** A tool of an outside server the model wants to use now. It waits for the person, and is kept nowhere. */
export interface OutsideAsk { id: Id; server: string; address: string; tool: string; changes: boolean; sent: { name: string; value: string }[] }
/** What became of a use of an outside server's tool; the text is under `chat.outside.<outcome>` and `chat.outside.why.<why>`. */
export interface OutsideUsed { server: string; tool: string; outcome: 'done' | 'failed' | 'unsure' | 'refused' | 'unsent'; why?: string }
export interface MessageMeta {
  asks?: OutsideAsk[]
  /** the last uses only */
  outside?: OutsideUsed[]
  /** words of an outside server may be in this answer */
  heard?: boolean
  state?: 'writing' | 'stopped'
  /** why there is no complete answer; the text is under `error.<code>` */
  error?: string
  files?: { name: string; mime: string }[]
  /** a recipe was run: the whole request, of which `content` shows only the name, and the model it brought */
  prompt?: string
  /** what of that request the person wrote when running it: only addresses in it count as theirs */
  typed?: string
  model?: string
  /** what the model looked up, for the line shown while it works; gone once the answer ends */
  steps?: { tool: string; text: string }[]
  /** the model was cut off by its length limit */
  cut?: boolean
  /** the answer came without the effort that was chosen: the model does not accept it, or it is not sure that it does not */
  withoutEffort?: 'refused' | 'unsure'
  /** the notes whose text the model was given for this answer, and those it names */
  notes?: Id[]
  /** how many of the notes the question covers the model was given in full; not for a question about one note */
  read?: { full: number; total: number }
  /** names of attached files that did not fit whole, of which the model was given only the start */
  shortened?: string[]
  /** the answer proposes changes to notes; see `changes` */
  changes?: boolean
  /** steps the model asked for that were not done, for the answer to say so; `why` is under `chat.refused.<why>` */
  refused?: { tool: string; why: string; /** whom or what it is about */ text?: string }[]
  /** messages and events filled in for the person, who opens and sends them in their own screens */
  prepared?: Prepared[]
  /** part of the text went away together with the note it came from */
  removed?: boolean
}
/** `text` is Markdown for a message and plain for an event; `lines` are the transcript lines it was written from. */
export type Prepared = { id: Id; title: string; text: string; lines: Id[] } & (
  | { kind: 'message'; noteId: Id; where: 'email' | 'slack' | 'teams'; /** addresses, for an e-mail */ to: string[] }
  | { kind: 'event'; noteId: Id | null; startsAt: number; endsAt: number; guests: string[]; location: string })
export type ChangeField = 'aiDoc' | 'userDoc'
/** A change to a note's text that an answer proposes. The note is as it was until the person accepts. */
export interface NoteChange {
  id: Id; noteId: Id; title: string; field: ChangeField; state: 'open' | 'accepted' | 'refused'
  /** the note's text is no longer the one this was made from (when open) or the one it left (when accepted), so it can be neither accepted nor taken back */
  late: boolean
  /** Markdown without links to sources */
  before: string; after: string
  /** the documents themselves, for all that Markdown does not say */
  old: Doc | null; new: Doc | null
}
/** What `[1]` in an answer points at: `citations[0]`. */
export const citeHref = (n: number): string => `acai:/cite/${n}`

/** how many notes are named before a question; the rest is counted */
export const MOST_NAMED = 200
/** What a question reaches, newest first. `gone` is a folder, person or company that no longer exists, or picked notes of which none is left. */
export interface Reach { gone: boolean; total: number; notes: { id: Id; title: string; at: number }[] }
export interface ScopeChoice { scope: ChatScope; name: string; detail: string }

export const chatContract = defineContract('chat', {
  /** newest first; with `noteId`, only the conversations about that note */
  threads: method(z.object({ noteId: z.string().optional(), query: z.string().max(200).optional(), limit: z.number().int().min(1).max(200).default(60) })).returns<ChatThread[]>(),
  get: method(z.object({ id: z.string() })).returns<{ thread: ChatThread; messages: ChatMessage[]; busy: boolean }>(),
  rename: method(z.object({ id: z.string(), title: z.string().trim().min(1).max(200) })).returns<void>(),
  pin: method(z.object({ id: z.string(), pinned: z.boolean() })).returns<void>(),
  remove: method(z.object({ id: z.string() })).returns<void>(),
  setScope: method(z.object({ id: z.string(), scope: scopeSchema })).returns<void>(),
  /** asks and returns at once; the answer arrives as `message` events */
  send: method(z.object({
    threadId: z.string().optional(), scope: scopeSchema.optional(), text: z.string().trim().min(1).max(50_000), /** what the conversation shows instead, for a saved prompt */ shown: z.string().max(500).optional(), /** with `shown`, what of `text` the person wrote just now */ typed: z.string().max(50_000).optional(),
    model: z.string().max(300).optional(), files: z.array(file).max(MAX_FILES).default([]),
  })).returns<{ threadId: Id }>(),
  stop: method(z.object({ id: z.string() })).returns<void>(),
  /** the words of a PDF or Word file; fails with `chat_file_password`, `_scanned` (pictures only), `_old`, `_slow` or `_broken` */
  readFile: method(z.object({ name: z.string().max(255), data: z.instanceof(Uint8Array).refine((d) => d.length <= MAX_DOCUMENT_BYTES) })).returns<FileText>(),
  /** lets one use of an outside tool go, or not */
  answerAsk: method(z.object({ id: z.string().max(100), allow: z.boolean() })).returns<void>(),
  /** answers the last question again */
  retry: method(z.object({ id: z.string(), model: z.string().max(300).optional() })).returns<void>(),
  /** the changes an answer proposes, in the order they were made */
  changes: method(z.object({ messageId: z.string() })).returns<NoteChange[]>(),
  /** puts a proposed text in its note, or `text` when the person changed it first; fails with `chat_change_late` when the note's text is another by now */
  acceptChange: method(z.object({ id: z.string(), text: z.string().max(400_000).optional() })).returns<void>(),
  refuseChange: method(z.object({ id: z.string() })).returns<void>(),
  /** takes back what was answered to a change; an accepted one leaves the note unless its text changed since */
  reopenChange: method(z.object({ id: z.string() })).returns<void>(),
  /** adds an answer to the end of what the person wrote in a note */
  insert: method(z.object({ messageId: z.string(), noteId: z.string() })).returns<void>(),
  /** takes an answer added to a note out again, and leaves what was written since */
  undoInsert: method(z.object({ messageId: z.string() })).returns<void>(),
  /** notes, folders and people a conversation can be about */
  scopes: method(z.object({ query: z.string().max(200).default('') })).returns<ScopeChoice[]>(),
  /** the notes a question about `scope` would look at now */
  reach: method(z.object({ scope: scopeSchema })).returns<Reach>(),
  /** names for scopes and cited notes; ids that no longer exist are left out */
  names: method(z.object({ scope: scopeSchema.optional(), noteIds: z.array(z.string()).max(200).default([]) })).returns<{ scope: string | null; notes: Record<Id, string> }>(),
}, {} as {
  threadsChanged: null
  /** a message that is new or whose text grew */
  message: ChatMessage
  removed: { threadId: Id; ids: Id[] }
  /** a proposed change was answered */
  changeAnswered: { id: Id }
})

/** The hidden page that reads a document. Only main talks to it. */
export const readerContract = defineContract('reader', { file: method(noInput).returns<{ name: string; data: Uint8Array }>() }, {} as Record<never, never>)
