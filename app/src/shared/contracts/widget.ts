import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id, Segment } from '../types'

/** only a small icon, with a panel that opens beside it, or the whole bar */
export type WidgetLook = 'icon' | 'bar'
/** the panel beside the icon: `peek` while the pointer is at one of the two, `pinned` until the person closes it */
export type WidgetPanel = 'closed' | 'peek' | 'pinned'

/** what the panel has of a long meeting: the newest lines */
export const PANEL_LINES = 300

export interface WidgetView {
  state: 'idle' | 'starting' | 'recording' | 'paused' | 'stopping'
  noteId: Id | null
  /** empty when the note has none, or while the app is locked */
  title: string
  startedAt: number | null
  /** the person opened it from settings, with nothing being recorded */
  preview: boolean
  /** the line for a quick note is open */
  writing: boolean
  /** what was typed there and not saved, for the window that goes on with it */
  draft: string
  look: WidgetLook
  panel: WidgetPanel
  /** the app is locked: nothing that was said is shown */
  locked: boolean
}

export const widgetContract = defineContract('widget', {
  view: method(noInput).returns<WidgetView>(),
  pause: method(noInput).returns<void>(),
  resume: method(noInput).returns<void>(),
  stop: method(noInput).returns<void>(),
  /** adds a line to the end of the person's notes, stamped with the recording time */
  note: method(z.object({ text: z.string().trim().min(1).max(2000), atMs: z.number().int().min(0) })).returns<void>(),
  /** what is being typed and not yet saved, kept so that a recording ending does not lose it; empty forgets it */
  draft: method(z.object({ text: z.string().max(2000), atMs: z.number().int().min(0) })).returns<void>(),
  openNote: method(noInput).returns<void>(),
  /** the window only takes the keyboard while the person is typing in it */
  typing: method(z.object({ on: z.boolean() })).returns<void>(),
  /** the pointer came to rest on the icon, or took hold of it; from there the main process watches where it goes */
  hover: method(z.object({ on: z.boolean() })).returns<void>(),
  panel: method(z.object({ to: z.enum(['closed', 'peek', 'pinned']) })).returns<void>(),
  /** the latest lines of the note being recorded, for the open panel; none while the app is locked */
  lines: method(noInput).returns<Segment[]>(),
  /** chooses the bar or the icon, from now on */
  look: method(z.object({ look: z.enum(['bar', 'icon']) })).returns<void>(),
  /** moves the window by this much from where the pointer took hold of it; `done` lets go */
  drag: method(z.object({ dx: z.number().int(), dy: z.number().int(), done: z.boolean() })).returns<void>(),
  /** hides it until the next recording */
  dismiss: method(noInput).returns<void>(),
  preview: method(noInput).returns<void>(),
}, {} as { changed: WidgetView })
