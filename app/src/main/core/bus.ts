import type { DocField } from '@shared/contracts/notes'
import type { Doc, Id, Note, NoteStatus, Segment } from '@shared/types'

/**
 * In-process events between modules, so features react to each other without importing each other.
 * Add an event here only when a second module needs it.
 */
export interface BusEvents {
  'note.created': { id: Id }
  /** `whole`: another text took the place of the one there, so a line where an old one was says nothing about that one */
  'note.updated': { id: Id; fields: string[]; whole?: boolean }
  /** People a text mentions have another name, or are gone. Nobody edited it: it says the same, and its checkboxes are where they were. */
  'note.mentions': { id: Id; field: DocField; was: Doc; now: Doc }
  /**
   * The person changed what a note says: by typing, by editing its transcript, by putting an earlier version back or by taking a text
   * from the chat. Sent only where such a request from the screen is handled, never where text is stored: what the AI, a rule, a
   * recovery or a sync writes is only `note.updated`. A transcript deleted for its age counts too, by the time the person chose.
   */
  'note.edited': { id: Id; fields: ('title' | DocField | 'transcript')[] }
  /** The person took personal data out of these parts of a note, or undid that. `note.edited` follows. */
  'note.redacted': { id: Id; fields: ('title' | DocField | 'transcript')[]; undone: boolean }
  /** A program outside the app changed what a note says, or had the app write it. Sent in the same step as the change, so nothing can act on the text before this is heard. `before` is the note as it was. */
  'note.byProgram': { id: Id; fields: ('title' | DocField)[]; before: Note }
  'note.trashed': { id: Id }
  /** it came back from the trash */
  'note.restored': { id: Id }
  'note.deleted': { id: Id }
  /** the transcripts of these notes are about to be deleted for their age: the last moment to tell which lines the person had deleted or redacted */
  'transcripts.expiring': { ids: Id[] }
  'note.status': { id: Id; status: NoteStatus }
  /** the model finished writing (or rewriting) the notes */
  'note.enhanced': { id: Id }
  'note.folderAdded': { id: Id; folderId: Id }
  /** comes right after `note.folderAdded` when it was the calendar, not the person, that filed a repeating meeting */
  'note.seriesFiled': { id: Id; folderId: Id }
  'note.tagAdded': { id: Id; tagId: Id }
  /** the server confirmed a link, asked for here, that someone else can open; not said again while it stays so */
  'note.shared': { id: Id }
  /** a send reached its end; `rule` is the automation that asked for it */
  'delivery.finished': { id: Id; status: 'done' | 'failed'; rule: Id | null }
  /** an event that may have arrived was given up, since the note changed: it has to be told anew, under another id */
  'delivery.outdated': { id: Id; rule: Id; noteId: Id }
  /** an automation could not send, for the first time since it last worked */
  /** `recording`: it was to tell people of a recording that is going on */
  'automation.failed': { id: Id; name: string; recording: boolean }
  'recording.started': { noteId: Id }
  'recording.paused': { noteId: Id }
  /** someone in the conversation asked, through the link, to stop transcribing; the recording is already paused */
  'stopLink.asked': { noteId: Id }
  /** nobody spoke for a while: `asking` opens the question whether to go on, and false takes it back */
  'recording.silent': { noteId: Id; asking: boolean; ends: boolean }
  /** one side of the sound stopped being recorded; said once, until it is well again */
  'recording.problem': { noteId: Id; side: 'mic' | 'system' }
  'recording.stopped': { noteId: Id; reason: string }
  /** comes after `recording.stopped`, once the last words of a slow engine are written down or given up on; not when the note is being recorded again */
  'recording.settled': { noteId: Id; reason: string }
  'segment.final': Segment
  /** the model of this computer arrived, is on its way, or is no longer */
  'speech.changed': Record<string, never>
  'call.detected': { app: string; title: string | null }
  'call.ended': { app: string }
  'calendar.synced': { accountId: Id }
  'setting.changed': { key: string; value: unknown }
  /**
   * a backup replaced the library: nothing that was waiting in it back then may act on its own, what a feature keeps in
   * memory is old, and work the backup caught halfway is settled as at a start
   */
  'library.restored': Record<string, never>
  'app.quitting': Record<string, never>
  /** the computer is about to shut down or sign out: `asked` while that may still be called off, `ending` when nothing can stop it */
  'app.sessionEnd': { stage: 'asked' | 'ending' }
  /** the main window of a Mac is being closed to the menu bar: the page may sleep from then on */
  'app.windowHiding': Record<string, never>
  /** the app lock closed or opened: whatever shows titles outside the main window draws again */
  'privacy.lockChanged': { locked: boolean }
}
type Listener<T> = (payload: T) => void | Promise<void>

export class Bus {
  private listeners = new Map<string, Set<Listener<never>>>()
  constructor(private onError: (event: string, e: unknown) => void = (event, e) => console.error(`[bus] ${event}`, e)) {}

  on<K extends keyof BusEvents>(event: K, fn: Listener<BusEvents[K]>): () => void {
    const set = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, set.add(fn as Listener<never>))
    return () => set.delete(fn as Listener<never>)
  }

  /** One listener failing never stops the others or the emitter. */
  emit<K extends keyof BusEvents>(event: K, payload: BusEvents[K]): void {
    for (const fn of this.listeners.get(event) ?? []) {
      try { void Promise.resolve((fn as Listener<BusEvents[K]>)(payload)).catch((e) => this.onError(event, e)) } catch (e) { this.onError(event, e) }
    }
  }
}
