/** A link by which someone in the conversation asks to stop transcribing. Only for a person signed in to an Açaí server. */
import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

export interface StopLinkState {
  /** signed in to a server, so a link can be made */
  able: boolean
  /** the note whose recording the link belongs to */
  noteId: string | null
  url: string | null
  /** why a request would not be heard now: no answer, signed in as someone else or not at all, or the server turned the question down; or one was heard and the recording could not be paused */
  unheard: 'offline' | 'account' | 'refused' | 'pause' | null
  /** someone asked, and the person has not decided yet */
  asked: boolean
}

export const stopLinkContract = defineContract('stoplink', {
  state: method(noInput).returns<StopLinkState>(),
  /** a link for the recording going on; the same one if there is one */
  make: method(noInput).returns<{ url: string }>(),
  answer: method(z.object({ what: z.enum(['stop', 'continue']) })).returns<void>(),
  /** takes the link of this recording away */
  remove: method(noInput).returns<void>(),
  /** the link for a notice being copied; `missing` when one should be in it and could not be had */
  forNotice: method(z.object({ noteId: z.string().max(128) })).returns<{ url: string | null; missing: boolean }>(),
}, {} as { changed: StopLinkState })
