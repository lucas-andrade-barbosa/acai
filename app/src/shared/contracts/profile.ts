import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** The limits of what the person may write about themselves. */
export const PROFILE_MAX = { name: 80, role: 80, company: 80, work: 600, words: 100, word: 60, meaning: 120, people: 40, person: 80, about: 120 } as const

/** Someone the person works with, and who they are in a few words. */
export interface Colleague { name: string; about: string }
/** What the person wrote about themselves, for programs they let read it. */
export interface ProfileFacts { name: string; role: string; company: string; work: string; people: Colleague[]; words: { word: string; meaning: string }[] }

export interface ProfilePreview {
  /** exactly what goes with the requests that write notes and answer questions; empty when nothing was written */
  text: string
  /** the words of this page for the transcription; each engine takes as many as fit, from the first (see `fitWords`) */
  words: string[]
}
/** What could be written on the page and is not there yet. A field with nothing new is empty. */
export interface ProfileProposal {
  name: string; role: string; company: string; work: string; words: string[]
  /** people who are not on the page yet, and what words of the page or of `words` mean */
  people: Colleague[]; meanings: { word: string; meaning: string }[]
  /** the app has the person's name, from this page or from People; without it, the role and company may be somebody else's */
  known: boolean
}
/** Whether a field is offered ticked: never over what the person wrote, never the name, and what says who they are only when that is known. */
export const startsTicked = (field: 'name' | 'role' | 'company' | 'work' | 'words' | 'people', now: string, known: boolean): boolean =>
  !now.trim() && field !== 'name' && (known || (field !== 'role' && field !== 'company' && field !== 'people'))

export const profileContract = defineContract('profile', {
  preview: method(noInput).returns<ProfilePreview>(),
  /** the notes a proposal would be made from, newest first. Nothing is sent. */
  material: method(noInput).returns<{ notes: { id: string; title: string }[] }>(),
  /**
   * Sends the person's part of those notes, and of no other, to `model`, the one the page named (`<provider>/<model>`, or
   * empty in a demo), and answers with what could be written on the page. Writes nothing.
   */
  propose: method(z.object({ model: z.string().max(300), notes: z.array(z.string().max(100)).max(100) })).returns<ProfileProposal>(),
  stop: method(noInput).returns<void>(),
}, {} as Record<never, never>)
