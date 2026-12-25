import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id, Segment, SegmentSource } from '../types'

/** ends that nobody ordered, which the note explains */
export const BY_ITSELF = ['silence', 'call-ended', 'sleep', 'error'] as const
const note = z.object({ noteId: z.string() })

export interface RecordingSnapshot {
  state: 'idle' | 'starting' | 'recording' | 'paused' | 'stopping'
  noteId: Id | null
  startedAt: number | null
  /** recorded time of the whole note, without pauses */
  elapsedMs: number
  /** something the person should know while recording goes on; the text is under `rec.problem.<code>` */
  problem: { code: string; source: 'mic' | 'system' | null } | null
  /** the sound file being written for this recording; null when only the words are kept */
  keeping: Id | null
  /** notes whose recording ended with the app instead of with the person */
  interrupted: Id[]
  /** notes whose recording is over while words of it are still being written down */
  writing: Id[]
}
/** A stretch of recorded sound; its file is an attachment with this id. */
export interface KeptSound { id: Id; /** where it begins in the recorded time of the note */ startMs: number; ms: number }
export interface Levels { /** 0 to 1 */ mic: number; system: number; elapsedMs: number }

export const recordingContract = defineContract('recording', {
  state: method(noInput).returns<RecordingSnapshot>(),
  /** `noteId` in the answer is the note being recorded: not the one asked for when that is the sample */
  start: method(note).returns<{ noteId: Id }>(),
  pause: method(noInput).returns<void>(),
  resume: method(noInput).returns<void>(),
  stop: method(noInput).returns<void>(),
  /** closes an interrupted recording without continuing it */
  finish: method(note).returns<void>(),
  /** when and why the latest recording ended by itself; null when the person ended it */
  ended: method(note).returns<{ at: number; why: (typeof BY_ITSELF)[number] } | null>(),
  /** why a recorded note has no text: nobody was heard, it could not be written down, or its sound is kept until there is a model */
  wordless: method(note).returns<'silence' | 'lost' | 'unread' | null>(),
  transcript: method(note).returns<Segment[]>(),
  /** removes lines, or the whole transcript when `ids` is left out; the token undoes it for a minute */
  removeLines: method(note.extend({ ids: z.array(z.string()).min(1).optional() })).returns<{ removed: number; undo: string }>(),
  /** brings back lines hidden for repeating the other side; all of them when `ids` is left out */
  showHidden: method(note.extend({ ids: z.array(z.string()).min(1).optional() })).returns<void>(),
  /** says who said these lines; with `everywhere`, all that the same voice says in the note, also later; null takes the name away */
  nameVoice: method(note.extend({ ids: z.array(z.string()).min(1), name: z.string().trim().min(1).max(80).nullable(), everywhere: z.boolean() })).returns<void>(),
  /**
   * Names the person gave to voices of that side before, in earlier meetings of the same series or with exactly the same people, the latest
   * first. Voices are not recognised, so these are only to be offered.
   */
  knownNames: method(note.extend({ source: z.enum(['mic', 'system', 'import']) satisfies z.ZodType<SegmentSource> })).returns<string[]>(),
  /** the sound kept with a note, without what is being recorded now */
  sound: method(note).returns<KeptSound[]>(),
  /** all of it, or only these files; what is being recorded is then not kept any more */
  removeSound: method(note.extend({ ids: z.array(z.string()).min(1).optional() })).returns<void>(),
  undoRemove: method(z.object({ undo: z.string() })).returns<void>(),
}, {} as {
  changed: RecordingSnapshot
  levels: Levels
  /** a line that is new or whose words changed */
  line: Segment
  linesRemoved: { noteId: Id; ids: Id[] }
  /** many lines changed at once: read them again */
  linesRestored: { noteId: Id }
  soundChanged: { noteId: Id }
  /** the sound can no longer be kept; the transcript goes on. `full` when the disk has too little room left */
  soundNotKept: { noteId: Id; full: boolean }
  /** the app or the computer was locked: nothing may be heard any more */
  stopPlaying: null
  /** the last words of a recording could not be written down or kept */
  wordsLost: { noteId: Id }
  /** the recording stopped by itself because nothing could be heard any more; the reason is under `error.<code>` */
  soundEnded: { noteId: Id; code: string }
})
