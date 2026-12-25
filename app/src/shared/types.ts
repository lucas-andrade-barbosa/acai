/** Shared domain records. Times are epoch milliseconds, ids are UUIDs. */
export type Id = string
export type Doc = { type: 'doc'; content?: DocNode[] }
export interface DocNode { type: string; attrs?: Record<string, unknown>; content?: DocNode[]; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[] }

export type NoteStatus = 'idle' | 'recording' | 'paused' | 'processing' | 'ready' | 'failed'
export interface Note {
  id: Id; title: string; titleSource: 'user' | 'event' | 'ai' | 'none'
  createdAt: number; updatedAt: number; startedAt: number | null; endedAt: number | null
  eventId: Id | null
  /** what the person typed */
  userDoc: Doc | null; userText: string
  /** what the model wrote from the transcript and the person's notes */
  aiDoc: Doc | null; aiText: string
  templateId: Id | null; status: NoteStatus; summaryLanguage: string | null
  source: 'live' | 'import' | 'manual' | 'demo'; trashedAt: number | null; meta: Record<string, unknown>
}
export type NoteSummary = Pick<Note, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'startedAt' | 'endedAt' | 'eventId' | 'status' | 'trashedAt' | 'source'> & {
  folderIds: Id[]; tagIds: Id[]; people: PersonRef[]; hasAi: boolean
}
export interface PersonRef { id: Id; name: string; email: string | null; isMe: boolean }
export interface Person extends PersonRef { companyId: Id | null; jobTitle: string | null; linkedin: string | null; about: string }
export interface Company { id: Id; name: string; domain: string | null; about: string }
export interface Folder {
  id: Id; parentId: Id | null; name: string; icon: string | null; description: string; instructions: string
  pinned: boolean; position: number; createdAt: number
}
export interface Tag { id: Id; name: string; color: string | null }

export type SegmentSource = 'mic' | 'system' | 'import'
export interface Segment {
  id: Id; noteId: Id; source: SegmentSource; speakerId: Id | null; speaker: string | null
  /** milliseconds from the start of the recording */
  startMs: number; endMs: number; text: string; final: boolean; redacted: boolean
  /** tells apart who speaks, whatever they are called; null in lines from before voices were told apart, or brought from elsewhere */
  voice?: string | null
  /** the microphone only heard the other side again: kept, but left out until the person brings it back */
  hidden?: boolean
}

export interface CalendarEvent {
  id: Id; accountId: Id; calendarId: string; title: string; startsAt: number; endsAt: number; allDay: boolean
  location: string | null; joinUrl: string | null; description: string; seriesId: string | null; status: 'confirmed' | 'tentative' | 'cancelled'
  attendees: { name: string | null; email: string; self: boolean; organizer: boolean; response: string | null }[]
}

export interface Template {
  id: Id; name: string; icon: string | null; category: string; context: string
  sections: { title: string; instructions: string }[]; builtin: boolean; enabled: boolean; position: number
  style: TemplateStyle; favorite: boolean
}
/** How notes are written; what is left out is as usual, which for the shape is topics. An empty language is the one of the meeting. */
export interface TemplateStyle { length?: 'short' | 'full' | undefined; shape?: 'text' | undefined; tone?: 'formal' | 'plain' | undefined; language?: string | undefined }
/** What a recipe works on: whatever the conversation is about, one note, a chosen folder, or many notes. */
export type RecipeScope = 'any' | 'note' | 'folder' | 'library'
/** `builtin` means "as it came with the app"; `starter`, that it came with the app and may have been changed. */
export interface Recipe { id: Id; name: string; description: string; prompt: string; scope: RecipeScope; folderId: Id | null; model: string; builtin: boolean; starter: boolean }

export type ChatScope = { kind: 'all' } | { kind: 'note'; noteId: Id } | { kind: 'folder'; folderId: Id } | { kind: 'notes'; noteIds: Id[] } | { kind: 'person'; personId: Id } | { kind: 'company'; companyId: Id }
export interface Citation { noteId: Id; segmentId: Id | null; startMs: number | null; quote: string; /** from what the person typed */ own?: boolean }
export interface ChatThread { id: Id; title: string; scope: ChatScope; pinned: boolean; createdAt: number; updatedAt: number }
export interface ChatMessage { id: Id; threadId: Id; role: 'user' | 'assistant'; content: string; citations: Citation[]; model: string | null; createdAt: number; meta: Record<string, unknown> }

export interface Task { id: Id; noteId: Id | null; title: string; ownerId: Id | null; dueAt: number | null; status: 'open' | 'done' | 'dismissed'; segmentId: Id | null; external: Record<string, unknown>; createdAt: number; updatedAt: number }
export interface Attachment { id: Id; noteId: Id; kind: 'image' | 'file' | 'audio' | 'snapshot'; name: string; mime: string; path: string; bytes: number; createdAt: number; meta: Record<string, unknown> }
