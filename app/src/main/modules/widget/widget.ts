import { z } from 'zod'
import { AppError } from '@shared/contract'
import { PANEL_LINES, widgetContract, type WidgetLook, type WidgetPanel, type WidgetView } from '@shared/contracts/widget'
import { readable } from '@shared/transcript'
import type { Id } from '@shared/types'
import type { Rect, Size } from '../../core/bounds'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { locked as appLocked } from '../../lock'

export interface Point { x: number; y: number }
export interface WidgetPorts {
  /** shows the bar or the icon without taking the focus, creating the window or changing its size when needed */
  open(options: {
    look: WidgetLook; position: Point | null; iconPosition: Point | null; hidden: boolean; moved(look: WidgetLook, p: Point): void
    /** whether the panel's window may be told of this event */
    panelHears(channel: string): boolean
  }): void
  /** shows the panel beside the icon, where there is room for it, or hides it */
  panel(show: boolean): void
  close(): void
  /** the bar gets taller; the bar or the panel can take the keyboard, while typing a note */
  typing(on: boolean): void
  /** keeps both windows out of screenshots and screen sharing */
  protect(on: boolean): void
  drag(by: { dx: number; dy: number; done: boolean }): void
  /** what the pointer is over. A page only hears of the pointer inside its own window, and a quick one can leave without a word */
  pointed(): 'icon' | 'panel' | null
}

/** How long the pointer rests on the icon before the panel opens: passing over it opens nothing. */
export const OPEN_MS = 150
/** How long the panel stays after the pointer has left both: enough to cross from one to the other. */
export const CLOSE_MS = 400
/** After a note is written, the panel stays a little to say so. */
export const NOTED_MS = 1500
const TICK_MS = 50

export const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`
}

/** What taking the keyboard needs from the bar's window. */
export interface KeyboardWindow {
  setFocusable(on: boolean): void
  blur(): void
  focus(): void
  hide(): void
  showInactive(): void
  isFocused(): boolean
  isVisible(): boolean
  once(event: 'show', listener: () => void): unknown
  removeListener(event: 'show', listener: () => void): unknown
}

/** Gives the keyboard to the bar for writing, and takes it back. `quiet` runs never take it from whoever is using the computer. */
export function barKeyboard(quiet = false): (bar: KeyboardWindow, on: boolean) => void {
  let waiting: (() => void) | null = null
  return (bar, on) => {
    // a focus still waiting for a hidden bar would otherwise take the keyboard at some later show
    if (waiting) bar.removeListener('show', waiting)
    waiting = null
    bar.setFocusable(on)
    if (!on) {
      bar.blur()
      // Windows may leave the keyboard with a window that only asks to give it up; hiding it hands it back
      if (bar.isFocused()) { bar.hide(); bar.showInactive() }
      return
    }
    // a bar that was hidden is still loading when the shortcut brings it back
    if (quiet) return
    if (bar.isVisible()) return bar.focus()
    waiting = () => bar.focus()
    bar.once('show', waiting)
  }
}

/** How long a page may take to draw before its window is no longer kept unseen for it. */
export const DRAWN_MS = 1000
/** What showing a window that was hidden needs from it. */
export interface HiddenWindow { isDestroyed(): boolean; setOpacity(to: number): void; showInactive(): void }
/**
 * Shows a window only once its page has drawn again. A hidden window stops drawing, and Windows shows it first as it was last
 * seen: with the words of before, also after the app was locked. `late` is what to do about a page that does not answer.
 */
export function unveil(): { show(win: HiddenWindow, drawn: () => Promise<unknown>, late: () => void): void; stop(): void } {
  let turn = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  // hidden or shown again meanwhile: what this one waited for is no longer what is on the screen
  const stop = () => { turn++; clearTimeout(timer) }
  return {
    stop,
    show(win, drawn, late) {
      stop()
      const mine = turn
      const once = (then: () => void) => () => { if (mine === turn) { stop(); if (!win.isDestroyed()) then() } }
      win.setOpacity(0)
      win.showInactive()
      timer = setTimeout(once(late), DRAWN_MS)
      drawn().then(once(() => win.setOpacity(1)), once(late))
    },
  }
}

/** Where the bar's top goes as it grows for a note and shrinks back: the edge that stayed put stays put. */
export function typingTop(y: number, from: number, to: number, bottomOfScreen: number, grewUp: boolean): { top: number; grewUp: boolean } {
  // decided as it grows, and remembered for the way back
  const up = to > from ? y + to > bottomOfScreen : grewUp
  return { top: up ? y + from - to : y, grewUp: up }
}

/** Moves a window by as little as brings all of it onto the nearest screen. */
export function inside(r: Rect, areas: Rect[]): Rect {
  const off = (a: Rect): number => Math.max(a.x - r.x, r.x + r.width - a.x - a.width, 0) + Math.max(a.y - r.y, r.y + r.height - a.y - a.height, 0)
  const area = [...areas].sort((a, b) => off(a) - off(b))[0]!
  return { ...r, x: Math.round(Math.max(area.x, Math.min(r.x, area.x + area.width - r.width))), y: Math.round(Math.max(area.y, Math.min(r.y, area.y + area.height - r.height))) }
}

/** All of it divisible by four, as is where it opens: a whole number of dots also at 125, 150 and 175%, where Windows makes a window larger for each part of a dot. */
export const PANEL: Size = { width: 292, height: 340 }
/** between the icon and the panel, and between the panel and the edge of the screen */
const GAP = 8
/** Where the panel opens: beside the icon, on the side with room, all of it on the icon's screen and never over the icon. */
export function beside(icon: Rect, size: Size, areas: Rect[]): Rect {
  const at = inside(icon, areas)
  const screen = areas.find((a) => at.x >= a.x && at.x < a.x + a.width && at.y >= a.y && at.y < a.y + a.height)!
  const onFour = (r: Rect): Rect => ({ ...r, x: Math.floor(r.x / 4) * 4, y: Math.floor(r.y / 4) * 4 })
  const area = { x: screen.x + GAP, y: screen.y + GAP, width: screen.width - 2 * GAP, height: screen.height - 2 * GAP }
  const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height)
  const left = at.x - area.x - GAP, right = area.x + area.width - at.x - at.width - GAP
  if (Math.max(left, right) >= width) {
    const x = left >= right ? at.x - GAP - width : at.x + at.width + GAP
    return onFour(inside({ x, y: at.y + (at.height - height) / 2, width, height }, [area]))
  }
  // a narrow screen: above or below, as tall as there is room for
  const above = at.y - area.y - GAP, below = area.y + area.height - at.y - at.height - GAP
  const tall = Math.min(height, Math.max(above, below))
  return onFour(inside({ x: at.x + (at.width - width) / 2, y: above >= below ? at.y - GAP - tall : at.y + at.height + GAP, width, height: tall }, [area]))
}

export function widgetModule(createPorts: (ctx: Ctx) => WidgetPorts): MainModule {
  let ports: WidgetPorts | undefined
  let rescueLast = (): void => {}
  let offer = (): void => {}
  let rest = (): void => {}
  return defineModule({
    id: 'widget',
    settings: {
      'widget.enabled': z.boolean().default(true),
      'widget.look': z.enum(['bar', 'icon']).default('icon'),
      'widget.hideFromSharing': z.boolean().default(true),
      'widget.position': z.object({ x: z.number().int(), y: z.number().int() }).nullable().default(null),
      'widget.iconPosition': z.object({ x: z.number().int(), y: z.number().int() }).nullable().default(null),
    },
    setup(ctx) {
      const bar = createPorts(ctx)
      ports = bar
      const maybe = <K extends keyof Services>(name: K): Services[K] | null => { try { return ctx.use(name) } catch { return null } }
      let dismissed = false
      let previewing = false
      let writing = false
      let panel: WidgetPanel = 'closed'
      let dragging = false
      /** closed or moved with the pointer still on the icon: it has to leave before the panel opens by itself again */
      let shut = false
      let watch: ReturnType<typeof setInterval> | undefined
      /** how long the pointer has been on the icon, and how long away from both */
      let resting = 0, away = 0
      /** typed in the bar and not yet saved; the bar's window can vanish at any moment, so it waits here */
      let pending: { noteId: Id; text: string; atMs: number } | null = null

      const look = (): WidgetLook => ctx.settings.get('widget.look')
      const locked = (): boolean => appLocked(ctx)
      const view = (): WidgetView => {
        const now = maybe('recording')?.state() ?? { state: 'idle' as const, noteId: null, startedAt: null }
        let title = ''
        if (now.noteId && !locked()) { try { title = maybe('notes')?.get(now.noteId).title ?? '' } catch { /* deleted while recording */ } }
        return { ...now, title, preview: previewing && now.state === 'idle', writing, look: look(), panel, locked: locked(), draft: writing && pending && !locked() ? pending.text : '' }
      }
      const tell = () => ctx.broadcast(widgetContract, 'changed', view())
      const open = () => bar.open({
        look: look(), position: ctx.settings.get('widget.position'), iconPosition: ctx.settings.get('widget.iconPosition'), hidden: ctx.settings.get('widget.hideFromSharing'),
        moved: (what, p) => { if (ctx.db.writable) ctx.settings.set(what === 'bar' ? 'widget.position' : 'widget.iconPosition', p) },
        // the words go to the panel only while it shows them
        panelHears: (channel) => /^(app|widget):/.test(channel) || channel === 'recording:levels' || channel === 'recording:changed'
          || (channel.startsWith('recording:line') && panel !== 'closed' && !locked()),
      })
      rest = () => { clearInterval(watch); watch = undefined }
      const turn = (to: WidgetPanel): void => {
        const was = panel
        panel = to
        away = 0
        // told first, so that the panel does not show for a moment what it had when it was last open
        tell()
        if ((was === 'closed') !== (to === 'closed')) bar.panel(to !== 'closed')
        if (to === 'pinned') rest()
        else if (to === 'peek') follow()
      }
      /** Watches the pointer while that decides something. A pinned panel, or an icon nobody is at, needs no watching. */
      const follow = (): void => {
        if (watch) return
        watch = setInterval(() => {
          if (dragging) return
          const at = bar.pointed()
          if (panel === 'closed') {
            if (at !== 'icon') { shut = false; resting = 0; return rest() }
            resting += TICK_MS
            if (!shut && resting >= OPEN_MS) { resting = 0; turn('peek') }
          } else if (panel === 'pinned') rest()
          else {
            away = writing || at ? Math.min(away, 0) : away + TICK_MS
            if (away >= CLOSE_MS) { rest(); turn('closed') }
          }
        }, TICK_MS)
      }
      const sync = () => {
        const state = view().state
        const wanted = previewing || (ctx.settings.get<boolean>('widget.enabled') && !dismissed && (state === 'recording' || state === 'paused'))
        if (!wanted) { writing = false; bar.close() }
        if (!wanted || look() === 'bar') { panel = 'closed'; dragging = false; shut = false; rest() }
        if (wanted) open()
        tell()
      }
      const recording = () => {
        const service = maybe('recording')
        if (!service) throw new AppError('no_recording', 'Recording is not available.')
        return service
      }
      const current = (): Id => {
        const id = maybe('recording')?.state().noteId
        if (!id) throw new AppError('not_recording', 'Nothing is being recorded.')
        return id
      }

      /** adds a line to the end of the person's notes, stamped with the recording time */
      const append = (id: Id, text: string, atMs: number): void => {
        const notes = ctx.use('notes')
        const content = [...(notes.get(id).userDoc?.content ?? [])]
        // the editor leaves an empty paragraph at the end; the new line takes its place
        if (content.at(-1)?.type === 'paragraph' && !content.at(-1)?.content?.length) content.pop()
        content.push({ type: 'paragraph', content: [{ type: 'text', text: `[${clock(atMs)}] ${text}` }] })
        notes.update(id, { userDoc: { type: 'doc', content } })
      }
      /** saves the unfinished line, when there is one for `noteId` */
      const rescue = (noteId: Id): void => {
        const draft = pending
        if (draft?.noteId !== noteId) return
        pending = null
        try { append(noteId, draft.text, draft.atMs) } catch (e) { ctx.log.error('a quick note was not saved', e) }
      }
      rescueLast = () => { if (pending) rescue(pending.noteId) }

      const typing = (on: boolean): void => {
        if (on === writing) return
        writing = on
        away = 0
        // written on the icon's panel, which opens for it
        if (on && look() === 'icon' && panel === 'closed') turn('peek')
        bar.typing(on)
        tell()
      }
      /** the bar never takes the keyboard by itself, so writing a note without the mouse starts with a shortcut */
      const write = (): void => {
        const { state } = view()
        // while the app is locked there is no line to write in
        if ((state !== 'recording' && state !== 'paused') || !ctx.settings.get<boolean>('widget.enabled') || locked()) return
        dismissed = false
        sync()
        typing(true)
      }
      offer = () => maybe('shortcuts')?.add({ id: 'quickNote', label: 'widget.shortcut', keys: 'Ctrl+Alt+F11', run: write })

      // also sent when a pause ends, so it does not bring a hidden bar back
      ctx.bus.on('recording.started', () => { previewing = false; sync() })
      ctx.bus.on('recording.paused', sync)
      // an open bar drops or regains the note's title
      ctx.bus.on('privacy.lockChanged', () => tell())
      ctx.bus.on('recording.stopped', ({ noteId, reason }) => {
        if (reason !== 'erase') rescue(noteId)
        // finishing an interrupted note announces a stop while another one is being recorded
        if (view().state === 'idle') { dismissed = false; previewing = false; pending = null }
        sync()
      })
      ctx.bus.on('note.updated', ({ id, fields }) => { if (fields.includes('title') && maybe('recording')?.state().noteId === id) tell() })
      ctx.bus.on('setting.changed', ({ key, value }) => {
        if (key === 'widget.enabled') { if (!value) previewing = false; dismissed = false; sync() }
        if (key === 'widget.look') {
          // a line being written goes on in the other of the two
          const going = writing
          typing(false)
          sync()
          typing(going)
        }
        if (key === 'widget.hideFromSharing') bar.protect(value as boolean)
      })

      ctx.handle(widgetContract, {
        view,
        // pausing and resuming announce themselves on the bus; asking again here keeps the bar right even if they do not
        pause: async () => { await recording().pause(); sync() },
        resume: async () => { await recording().resume(); sync() },
        stop: async () => { previewing = false; await maybe('recording')?.stop('user'); sync() },
        note: ({ text, atMs }) => { append(current(), text, atMs); pending = null; typing(false); away = CLOSE_MS - NOTED_MS },
        draft: ({ text, atMs }) => {
          const noteId = maybe('recording')?.state().noteId
          pending = noteId && text.trim() ? { noteId, text: text.trim(), atMs } : null
        },
        openNote: () => { const id = current(); maybe('desktop')?.show(`/note/${id}`) },
        typing: ({ on }) => { if (!on || !locked()) typing(on) },
        hover: ({ on }) => {
          if (panel !== 'closed' || look() !== 'icon') return
          resting = 0
          // pressing it may be the start of a drag, which opens nothing
          if (on) follow()
          else rest()
        },
        panel: ({ to }) => {
          if (look() !== 'icon' || !(previewing || maybe('recording')?.state().noteId)) return
          if (to === 'closed') {
            if (writing) typing(false)
            shut = true
            turn('closed')
            follow()
          } else turn(to)
        },
        lines: () => {
          const noteId = maybe('recording')?.state().noteId
          return noteId && panel !== 'closed' && !locked() ? readable(recording().segments(noteId)).slice(-PANEL_LINES) : []
        },
        look: ({ look }) => { ctx.settings.set('widget.look', look) },
        drag: (by) => {
          // the panel is out of the way while the icon moves, and comes back beside it if it was kept open
          if (!dragging) { dragging = true; if (panel !== 'closed') bar.panel(false) }
          bar.drag(by)
          if (!by.done) return
          dragging = false
          if (look() !== 'icon') return
          if (panel === 'pinned' || writing) return bar.panel(true)
          shut = true
          if (panel === 'peek') turn('closed')
          follow()
        },
        dismiss: () => {
          const noteId = maybe('recording')?.state().noteId
          if (noteId) rescue(noteId)
          dismissed = true; previewing = false; sync()
        },
        preview: () => { previewing = true; sync() },
      })
    },
    start() { offer() },
    // Windows can end the app without the recording being stopped first
    stop() { rest(); rescueLast(); ports?.close() },
  })
}
