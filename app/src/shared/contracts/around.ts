/** Before and after a meeting: a brief from the person's own notes, and a follow-up message they check and send themselves. */
import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** a line a statement rests on */
export interface BriefSource { noteId: string; title: string; at: number; href: string }
export interface BriefItem { text: string; sources: BriefSource[] }
export interface Brief { agreed: BriefItem[]; open: BriefItem[]; unanswered: BriefItem[]; createdAt: number; /** the notes did not fit in the model, and it did not see all of them */ partial: boolean }
export interface BriefNote { noteId: string; title: string; at: number; /** added by the person, not found by itself */ byHand: boolean }
/** Someone invited to the meeting, with what this computer already has about them. Nothing is looked up or worked out: each part names where it is from. */
export interface Coming {
  /** the invitation */
  name: string; email: string; organizer: boolean; /** `waiting`: asked and not answered; null: the invitation does not say */ response: 'accepted' | 'declined' | 'tentative' | 'waiting' | null
  /** the People page, when it has this address */
  person: { id: string; name: string; company: string; jobTitle: string; about: string } | null
  /** notes from before the meeting in which they were there: how many, and the newest */
  notes: number
  latest: BriefNote[]
}
export interface BriefState {
  event: { id: string; title: string; startsAt: number } | null
  /** who is coming, those who said no at the end; it stays on this computer */
  coming: Coming[]
  /** the notes the brief was made from, or would be */
  used: BriefNote[]
  writing: boolean
  brief: Brief | null
}
export interface FollowUp { subject: string; body: string; /** when it was written; editing keeps it */ writtenAt: number; edited: boolean; /** the note changed after this was written */ outdated: boolean; /** the note did not fit in the model, which did not see all of it */ partial: boolean }
export interface FollowUpState {
  /** a finished meeting with people from outside */
  eligible: boolean
  writing: boolean
  followUp: FollowUp | null
}
export type AutoKind = 'briefs' | 'followUps'
export interface AroundStatus {
  /** where the text goes now, to show: service, model and address; null when no AI is set up */
  server: string | null
  /** what agreeing to `server` is kept as */
  consent: string | null
  /** on only for the server the person agreed to */
  auto: Record<AutoKind, boolean>
}

const kind = z.enum(['briefs', 'followUps'])

export const aroundContract = defineContract('around', {
  brief: method(z.object({ eventId: z.string() })).returns<BriefState>(),
  prepare: method(z.object({ eventId: z.string() })).returns<BriefState>(),
  /** adds an earlier note to an event's brief by hand, or takes one out of it */
  setNote: method(z.object({ eventId: z.string(), noteId: z.string(), use: z.boolean() })).returns<void>(),
  /** notes that can be added by hand: those sharing someone or their company first */
  candidates: method(z.object({ eventId: z.string(), query: z.string().max(200) })).returns<BriefNote[]>(),
  followUp: method(z.object({ noteId: z.string() })).returns<FollowUpState>(),
  writeFollowUp: method(z.object({ noteId: z.string() })).returns<FollowUpState>(),
  saveFollowUp: method(z.object({ noteId: z.string(), subject: z.string().max(300), body: z.string().max(20_000) })).returns<void>(),
  status: method(noInput).returns<AroundStatus>(),
  /** `consent`: of the server the person was shown when they said yes */
  setAuto: method(z.object({ kind, on: z.boolean(), consent: z.string().max(700) })).returns<void>(),
}, {} as { changed: null })
