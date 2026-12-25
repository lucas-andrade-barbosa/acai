import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id, Template } from '../types'

const note = z.object({ noteId: z.string() })

/** What a rule looks at. `words` are matched with the title of the calendar event or of the note; commas separate alternatives. */
const ruleWhen = z.discriminatedUnion('is', [
  z.object({ is: z.literal('words'), words: z.string().trim().min(1).max(200) }),
  z.object({ is: z.literal('series'), seriesId: z.string(), /** as it was when the rule was made */ title: z.string() }),
  z.object({ is: z.literal('who'), who: z.enum(['alone', 'company', 'outside']) }),
])
/** The template for a type of meeting; null when the AI chooses the sections. They are kept, in order, in the setting `enhance.rules`. */
export const templateRule = z.object({ id: z.string(), templateId: z.string().nullable(), when: ruleWhen })
export type TemplateRule = z.infer<typeof templateRule>
export interface RepeatingMeeting { seriesId: string; title: string; startsAt: number }

/**
 * Why a template was chosen. `note`: it is what the notes already there were written with, and nothing more is known or the
 * reason no longer holds. `gone`: the template of these notes was deleted, or stayed in the copy of the app they came from.
 */
export type TemplateSource = { by: 'person' } | { by: 'folder'; folderId: Id; folder: string } | { by: 'rule'; rule: TemplateRule } | { by: 'usual' } | { by: 'note' } | { by: 'gone' }
/** `templateId` is null when the AI chooses the sections. `next`: the notes there now were not written with it, the next ones will be. */
export interface TemplateChoice { templateId: Id | null; from: TemplateSource; next?: boolean }
/** in place of a template: the folder goes with the usual one, whatever the folders around it say */
export const USUAL_TEMPLATE = 'usual'

/** A template that seems to fit a note nobody chose one for, with what it goes by. It is only ever offered. */
export interface TemplateSuggestion { templateId: Id; why: 'title' | 'oneToOne' | 'team' | 'outsideNew' | 'outsideKnown' }
export interface EnhanceState {
  /** `reading`: going through a long meeting in parts; `writing`: the text is arriving */
  phase: 'idle' | 'reading' | 'writing'
  part: { at: number; of: number } | null
  /** why the last attempt failed; the text is under `error.<code>` */
  error: string | null
  /** there is a transcript or there are notes to work from */
  material: boolean
  /** something was said after these notes were written */
  outdated: boolean
  /** why the notes do not cover everything: the model ran out of `room`, or it found nothing to note in a part */
  cut: 'room' | 'empty' | null
  /** the template the notes were written with, or will be, and why */
  template: TemplateChoice
  suggestion: TemplateSuggestion | null
  /** how many earlier versions can be brought back */
  versions: number
}
export interface NoteVersion { id: Id; createdAt: number; templateName: string | null; model: string | null; markdown: string }

export const templateInput = z.object({
  id: z.string().optional(), name: z.string().trim().min(1).max(80), context: z.string().max(4000).default(''),
  sections: z.array(z.object({ title: z.string().trim().min(1).max(120), instructions: z.string().max(2000).default('') })).max(20).default([]),
  enabled: z.boolean().default(true),
  /** both stay as they are when left out */
  style: z.object({ length: z.enum(['short', 'full']).optional(), shape: z.literal('text').optional(), tone: z.enum(['formal', 'plain']).optional(), language: z.string().max(20).optional() }).optional(),
  favorite: z.boolean().optional(),
})
export type TemplateInput = z.input<typeof templateInput>

export const enhanceContract = defineContract('enhance', {
  state: method(note).returns<EnhanceState>(),
  /** starts writing and returns; progress arrives as `changed`. `again`: with the instructions of the last attempt, when it failed */
  run: method(note.extend({ templateId: z.string().nullable().optional(), instructions: z.string().max(4000).optional(), language: z.string().max(20).nullable().optional(), again: z.boolean().optional() })).returns<void>(),
  /** stops and brings back what was there before */
  stop: method(note).returns<void>(),
  versions: method(note).returns<NoteVersion[]>(),
  /** picks the template for the next writing of a note, and writes nothing; null lets the AI choose the sections */
  choose: method(note.extend({ templateId: z.string().nullable() })).returns<void>(),
  /** swaps the current notes for a version, the newest one when `versionId` is left out; the current notes become a version */
  restore: method(note.extend({ versionId: z.string().optional() })).returns<void>(),

  /** the person does not want a suggestion for this note */
  dismissSuggestion: method(note).returns<void>(),

  templates: method(noInput).returns<Template[]>(),
  saveTemplate: method(templateInput).returns<Template>(),
  /** puts a template right before or after another; favourites still come first in the list */
  placeTemplate: method(z.object({ id: z.string(), beside: z.string(), where: z.enum(['before', 'after']) })).returns<void>(),
  /** what each folder itself says about new notes, by folder: a template or `USUAL_TEMPLATE`; folders that say nothing are left out */
  folderTemplates: method(noInput).returns<Record<Id, Id>>(),
  /** what notes in a folder get, counting the folders around it; null for no folder */
  templateIn: method(z.object({ folderId: z.string().nullable() })).returns<TemplateChoice>(),
  /** a template, `USUAL_TEMPLATE`, or null to go with the folders around it */
  setFolderTemplate: method(z.object({ folderId: z.string(), templateId: z.string().nullable() })).returns<void>(),
  /** what a rule can be about: the meetings that repeat in the calendars, and the person's company when it is known */
  /** `address`: whether an e-mail address of the person's company is known, by which others are recognised */
  ruleSubjects: method(noInput).returns<{ repeating: RepeatingMeeting[]; company: { name: string | null; address: boolean } }>(),
  /** deletes the person's own template; one that came with the app goes back to how it was */
  deleteTemplate: method(z.object({ id: z.string() })).returns<void>(),
}, {} as { changed: { noteId: Id; state: EnhanceState }; templatesChanged: null })
