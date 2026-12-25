/**
 * The services features offer each other. Types only: each is implemented and provided by the module named beside it,
 * and consumers call `ctx.use('ai')` when they need it. Change a signature here only together with its owner.
 */
import type { Delivery, Destination, Held } from '@shared/contracts/connectors'
import type { ProfileFacts } from '@shared/contracts/profile'
import type { RecipeText, TemplateText } from '@shared/contracts/team'
import type { Attachment, CalendarEvent, ChatScope, Citation, Doc, Id, Segment, SegmentSource, Template } from '@shared/types'

// ---- ai (module `ai`)
export interface AiMessage { role: 'system' | 'user' | 'assistant'; content: string; images?: { mime: string; base64: string }[] }
export interface AiTool { name: string; description: string; /** JSON Schema */ input: Record<string, unknown>; run(input: unknown, signal: AbortSignal): Promise<string> }
export interface AiRequest {
  messages: AiMessage[]
  /** `fast` for titles and classification, `smart` for notes and chat; the person's settings choose the real model */
  tier?: 'fast' | 'smart'
  /** overrides the chosen model, as `<provider>/<model>` */
  model?: string
  /** has seconds to answer: a long effort chosen for the tier is not used */
  quick?: boolean
  maxTokens?: number
  tools?: AiTool[]
  signal?: AbortSignal
  onText?(delta: string): void
  onTool?(call: { name: string; input: unknown; state: 'running' | 'done' | 'failed' }): void
  /** what the stand-in answers in demo and test runs, step by step; `results` are the outputs of the tools it just called */
  fake?(turn: { step: number; results: string[] }): { text?: string; calls?: { name: string; input: unknown }[] }
}
export interface AiReply { text: string; model: string; stopped: 'end' | 'length' | 'aborted'; /** the effort that was chosen was left out: the model does not accept it, or the request passed only without it and nothing said why */ withoutEffort?: 'refused' | 'unsure' }
export interface AiService {
  /** false when no provider is set up; features then explain how to connect one */
  ready(): boolean
  /** where a `smart` request goes now, to tell the person and to hold them to what they agreed to; null when nothing is set up. `url` is empty for the stand-in */
  destination(): { provider: string; name: string; model: string; url: string } | null
  /** about how many tokens of material (four characters each) fit in one request, after instructions and answer; and `most`, above which a whole request is refused with `ai_too_long` before it is sent */
  limits(opts?: Pick<AiRequest, 'tier' | 'model'>): { input: number; most: number }
  complete(req: AiRequest): Promise<AiReply>
  /** asks for JSON matching a schema and validates it, retrying once with the validation error */
  json<T>(req: AiRequest & { schema: { parse(v: unknown): T }; jsonSchema: Record<string, unknown>; name: string }): Promise<T>
}

// ---- what the person wrote about themselves (module `profile`)
export interface ProfileService {
  /** facts for the AI, marked as data and not as instructions; empty when nothing was written */
  about(): string
  /** empty when not given */
  name(): string
  /** names and terms for the transcription to expect */
  words(): string[]
  /** the page itself, as the person wrote it: only for programs they let read it (`api.readProfile`) */
  facts(): ProfileFacts
}

// ---- notes writing (module `enhance`)
export interface EnhanceService {
  /** writes the AI notes of a note from its transcript, the person's notes and the template; `by` is the outside program that asked, which is refused while the notes are being written */
  run(noteId: Id, opts?: { templateId?: Id; instructions?: string; by?: string }): Promise<void>
  /** ends the writing under way, and what was there before comes back; with `by`, only one that program asked for */
  stop(noteId: Id, by?: string): Promise<void>
  /** `keep` gets what a writing asked for by a program replaces, in the same step, so that neither happens without the other; `there` is false when what the program got is no longer in the note */
  whenReplaced(keep: (by: string, noteId: Id, before: Doc | null, there: boolean) => void): void
  /** puts a text the person accepted in place of the AI notes; those become a version, as when notes are written again */
  replace(noteId: Id, doc: Doc): void
  templates(): Template[]
  /** true while any note is being written; replacing the database waits for it */
  busy(): boolean
  /** true while the notes of this one are being written */
  writing?(noteId: Id): boolean
}

// ---- what one person can hand to another (modules `enhance` and `chat`)
/** The person's own texts of one kind: templates of notes, or recipes of the chat. */
export interface HandedTexts<T> {
  /** as it is now; null when it is not here, or is one that every app comes with */
  read(id: Id): { name: string; text: T } | null
  /** keeps it as one more of the person's own, chosen nowhere. Always a new one: one that is here with the same words is the person's, and a later `put` would write over it */
  add(name: string, text: T): Id
  /** puts it in place of the words of one that is here; what the person chose about it stays */
  put(id: Id, name: string, text: T): void
  /** whether it is used with nobody asking for it each time */
  runs(id: Id): boolean
}

// ---- action items (module `tasks`)
export interface SaidOfTasks {
  /** deadlines that were said, by the place of the checkbox */
  due: Map<number, number>
  /** the transcript lines behind each address a checkbox links to; none for the person's own notes */
  lines: Map<string, Id[]>
}
export interface TasksService {
  /** for AI notes about to be stored: the same text with what the person did to its tasks. `said` is what the writer knows about them; null for a text from before */
  rewritten(noteId: Id, doc: Doc, said: SaidOfTasks | null): Doc
  /** the tasks of the AI notes that the person changed, in their words. Never one from a line that was removed since */
  decided(noteId: Id): string[]
  /** gives a note made from others their tasks, before it gets its text. `lines` says which line of the new note stands for each old one */
  copy(to: Id, from: { id: Id; lines: Map<Id, Id> }[]): void
}

// ---- recording (module `recording`)
export type RecordingState = 'idle' | 'starting' | 'recording' | 'paused' | 'stopping'
export interface RecordingService {
  state(): { state: RecordingState; noteId: Id | null; startedAt: number | null }
  /** true while recording and while words of a recording that ended are still to be written; restarting or replacing the database waits for it */
  busy(): boolean
  /** the recording of this note is over, but its last words are still to be written; another one may be recorded by now */
  lingers?(noteId: Id): boolean
  /** resolves to the note being recorded, which is a new one when the sample was asked for */
  start(noteId: Id): Promise<Id | void>
  pause(): Promise<void>
  resume(): Promise<void>
  stop(reason: string): Promise<void>
  segments(noteId: Id): Segment[]
  /** the lines the person deleted a moment ago and can still bring back */
  undoable(): ReadonlySet<Id>
  /**
   * Personal data left the lines `ids`: `change` takes it out of those deleted a moment ago and of the note's other transcripts as well,
   * and the kept sound is not read again where it was said. What this returns puts everything back.
   */
  amend?(noteId: Id, change: (text: string) => string, ids: Id[]): () => void
  /** the sound itself is kept, or would be now: also while there is no speech model yet, until the words are written */
  keepsSound?(): boolean
  /** a part of this meeting is only in its sound yet, and is going to be read: `recording.settled` comes after that */
  waitsForWords?(noteId: Id): boolean
  /** for how long neither side was heard; null when that cannot be told: not recording, or something is wrong with the sound */
  quietMs(): number | null
  /** silence never ends a recording while `goesOn` says so, it only makes the app ask; it counts towards an end from then on */
  holdWhile(goesOn: () => boolean): void
  /** the person wants to go on although nobody speaks: silence means nothing any more in this recording */
  goOn(): void
}
/** Speech to text for finished audio. 16 kHz mono 16-bit PCM in. */
/** For long sound: what is read is handed over at once, so that whoever asked can go on from there another time. Times count from the start of the sound. */
export interface SpeechParts {
  /** up to `endMs` all is read; the voices of one part are never those of another */
  read(part: { endMs: number; segments: { startMs: number; endMs: number; text: string; speaker?: string }[] }): void
  /** the service does not take this stretch; reading goes on after it */
  refused(gap: { startMs: number; endMs: number }): void
  /** why it is waiting for the service, null when it goes on */
  waiting(code: string | null): void
}
export interface TranscribeService {
  ready(): boolean
  /** the service that would get the sound now, null when it stays on this computer */
  sendsTo(): string | null
  transcribe(pcm: Int16Array, opts: { language?: string; vocabulary?: string[]; source?: SegmentSource; signal?: AbortSignal; onProgress?(done: number): void; parts?: SpeechParts }):
    Promise<{ language: string | null; segments: { startMs: number; endMs: number; text: string; speaker?: string }[] }>
  /** decodes any common audio or video file to PCM */
  decode(path: string, signal?: AbortSignal): Promise<Int16Array>
}

// ---- library search (module `library`)
export interface LibraryService {
  search(query: string, opts?: { scope?: ChatScope; limit?: number; /** leaves the invented meeting out */ noSample?: boolean }): { noteId: Id; segmentId: Id | null; startMs: number | null; snippet: string; score: number }[]
  /** a note as Markdown for prompts, exports and connectors; `people` adds the names of who attended, never addresses */
  markdown(noteId: Id, parts: { people?: boolean; userNotes?: boolean; aiNotes?: boolean; transcript?: boolean }): string
}

// ---- questions over the library (module `chat`)
export interface AskService {
  ask(question: string, scope: ChatScope, signal?: AbortSignal): Promise<{ text: string; citations: Citation[] }>
  /** true while an answer being written may be reading this note */
  reading?(noteId: Id): boolean
}

// ---- calendar (module `calendar`)
export interface CalendarService {
  upcoming(opts: { from: number; to: number }): CalendarEvent[]
  event(id: Id): CalendarEvent | null
  /** the event a recording that starts now most likely belongs to */
  current(at?: number): CalendarEvent | null
  /** the addresses known to be the person's, in small letters: of every connected account, calendar marked as theirs, and their own entry */
  ownAddresses?(): Set<string>
  /** asks Google to end the access of every connected account, before everything here is deleted. Never fails nor waits long */
  endAccess?(): Promise<void>
}

// ---- around a meeting (module `around`)
export interface AroundService {
  /** the follow-up message of a note as the person left it, for a draft; throws when there is none */
  followUpText(noteId: Id): { subject: string; body: string }
  /** whether there are earlier notes about a calendar event */
  hasNotes(eventId: Id): boolean
}

/** Times with nothing in the calendars (module `calendar`): moments only */
export interface StopLinkService {
  /** the link to put in the notice copied for this recording; null unless the person turned that on and the note is being recorded. Never waits long */
  linkFor(noteId: Id): Promise<string | null>
}
export interface FreeTimesService {
  /** whether any calendar is connected and shown */
  hasCalendar(): boolean
  freeTimes(o: { length?: number; days?: number }): { status: 'ok' | 'no_calendar'; now: number; zone: string; slots: { startsAt: number; endsAt: number; tentative: boolean }[]; stale: string[] }
}

// ---- connectors (module `connectors`)
export interface ConnectorAction { provider: string; action: string; label: string }
export interface ConnectorsService {
  /** `category` as on the Connect page: `mail`, `chat`… */
  connected(): { provider: string; account: string; category: string }[]
  actions(): ConnectorAction[]
  /** for a rule the person set up (`options.rule`) only: anything else is refused, and goes through the share dialog. Retried with backoff, never twice for the same `key` */
  deliver(input: { provider: string; action: string; noteId: Id; options?: Record<string, unknown>; key: string; held?: Held | null; /** ms of quiet before the first try, which `renew` starts again */ wait?: number }): Promise<{ deliveryId: Id }>
  /** tools that connected apps offer to chat */
  tools(): AiTool[]
  /** for automations: says which rules are on and where each sends, asked before anything goes without a preview. With `notice`, that text goes and nothing of the note's does, also while it is being recorded */
  allowRules(rules: (ruleId: Id, noteId: Id) => (Destination & { notice?: string }) | null): void
  /** throws if a rule cannot send to this destination as it is; `place` names what was chosen there, `posts`: a text of its own can be posted there, `events`: it is told of events */
  checkDestination(destination: Destination): { provider: string; account: string; place: string; posts: boolean; events: boolean; updates: boolean }
  delivery(id: Id): Delivery | null
  /** whether there is a transcript that could be sent: redacted lines do not count */
  hasTranscript(noteId: Id): boolean
  /** whether this delivery still waits and will send the note as it is then, with nothing sent before; a first try waits `wait` ms again, up to a limit */
  renew(deliveryId: Id, wait: number): boolean
  /** lets a held delivery go, or makes it wait for something else */
  release(deliveryId: Id, to?: { held?: Held | null; withoutSummary?: boolean; wait?: number }): void
  /** brings what a rule created of a note up to date, after `wait` ms without another change, when what would be sent differs */
  followEdit(ruleId: Id, noteId: Id, wait?: number): void
  /** stops the updates of a rule that are still to go */
  cancelUpdates(ruleId: Id): { cancelled: number; sending: number }
  /** A delivery still waiting is not sent. One on its way cannot be called back, but is not tried again. */
  cancel(deliveryId: Id, why?: string): 'cancelled' | 'sending' | null
}

// ---- tools of servers the person added (module `tool-servers`)
/** One use of a tool, as the person sees it before it is sent: `sent` is all that goes, name by name. */
export interface OutsideCall { server: string; address: string; tool: string; /** it changes something, or does not say */ changes: boolean; sent: { name: string; value: string }[] }
export interface OutsideUse { server: string; tool: string; outcome: 'done' | 'failed' | 'unsure' | 'refused' | 'unsent'; why?: string }
export interface ToolServersService {
  /** What the person allowed, for one answer. Only a chat the person has in front of them can ask, so only it may call this. */
  tools(turn: {
    signal: AbortSignal
    /** something an outside server said is already in what the model reads */
    heard: boolean
    ask(call: OutsideCall): Promise<'yes' | 'no' | 'late'>
    /** something the model read may no longer be shown */
    stale(): boolean
    told(use: OutsideUse): void
  }): AiTool[]
}

// ---- rules that send by themselves (module `automations`)
export interface AutomationsService {
  /** A note was taken back out of these folders: what their rules had not sent yet is not sent. `sent` names the rules whose send had left, or may have. */
  unfiled(noteId: Id, folderIds: Id[]): { sent: string[] }
}

// ---- signing in to Google and Microsoft (module `oauth`)
export interface SignInClient { clientId: string; clientSecret: string | null; /** Microsoft: the directory to sign in to */ tenant: string }
/** Which client the calendar signs in with: the person's own when they set one, or the one this build came with. */
export interface SignInClientsService {
  /** for a new sign-in; null when there is none */
  current(provider: 'google' | 'microsoft'): SignInClient | null
  /** The one an access was given to, which alone can renew it. Null when it is no longer here: the person has to sign in again. */
  issuer(provider: 'google' | 'microsoft', clientId: string | undefined): SignInClient | null
}

// ---- files kept with a note (module `attachments`)
/** Copies of attached files that wait for the note they are for. */
export interface FileCopies {
  /** puts them in the note; called inside the transaction that makes it */
  place(noteId: Id): void
  /** removes them, wherever they are by then */
  drop(): void
}
export interface AttachmentsService { /** copies the files attached to these notes, all or none; images in the text are not among them */ copies(from: Id[]): Promise<FileCopies>; list(noteId: Id): Attachment[]; add(noteId: Id, file: { name: string; mime: string; data: Uint8Array; kind: Attachment['kind']; meta?: Record<string, unknown> }): Attachment; remove(id: Id): void }

declare module './core/module' {
  interface Services {
    ai: AiService; profile: ProfileService; enhance: EnhanceService; recording: RecordingService; transcribe: TranscribeService
    tasks: TasksService; library: LibraryService; ask: AskService; calendar: CalendarService; freeTimes: FreeTimesService; stopLink: StopLinkService; connectors: ConnectorsService; toolServers: ToolServersService; attachments: AttachmentsService; signInClients: SignInClientsService
    automations: AutomationsService; around: AroundService; templateTexts: HandedTexts<TemplateText>; recipeTexts: HandedTexts<RecipeText>
  }
}
