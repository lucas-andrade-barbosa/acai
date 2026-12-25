import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id } from '../types'

export interface ImportJob {
  /** the note it goes to */
  noteId: Id; name: string
  /** `gaps`: all is written down but a few stretches the service did not take */
  state: 'waiting' | 'reading' | 'writing' | 'failed' | 'gaps'
  /** 0 to 1, while words are written down */
  done: number
  /** some of its words are in the note already */
  kept: boolean
  /** why it failed, or what it waits for while it is writing; the text is under `error.<code>` */
  code: string | null
}
const job = z.object({ noteId: z.string() })
/** the service the person was told gets the sound, null when they were told of none */
const told = z.string().max(500).nullable()

/** Audio and video files that become notes. */
export const importsContract = defineContract('imports', {
  list: method(noInput).returns<ImportJob[]>(),
  /** asks for files; answers with the new notes, none when the person cancels */
  choose: method(z.object({ told })).returns<Id[]>(),
  /** also the answer to `import_ask`: another service would get the sound than the one the person was told */
  retry: method(job.extend({ told })).returns<void>(),
  /** stops it and puts the note in the trash; a note with nothing left to stop only leaves the list */
  cancel: method(job).returns<void>(),
}, {} as { changed: ImportJob[]; /** a restore put another library in place of the one these files were going to */ interrupted: { names: string[] } })

/** The hidden page that turns a file into plain sound. Only main talks to it. */
export const decodeContract = defineContract('decode', {
  size: method(noInput).returns<number>(),
  read: method(z.object({ start: z.number().int().min(0), end: z.number().int().min(0) })).returns<Uint8Array>(),
  /** `at` counts samples from the start; 0 begins again */
  sound: method(z.object({ at: z.number().int().min(0), pcm: z.instanceof(Int16Array) })).returns<void>(),
}, {} as Record<never, never>)
