import { z } from 'zod'
import { notificationsContract } from '@shared/contracts/notifications'
import { activePause, impossiblePause } from '@shared/pause'
import type { CalendarEvent, Id } from '@shared/types'
import { mainLang } from '../../core/lang'
import { isQuiet } from '../../core/quiet-hours'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { strings } from './strings'

export interface Notice { title: string; body: string; silent?: boolean; actions: { label: string; run(): void }[]; click(): void }
export interface NotificationPorts {
  /** false when the system cannot show notifications */
  show(notice: Notice): boolean
  openUrl(url: string): void
  /** whether the computer is locked, when what is shown can be read by anyone passing */
  screenLocked(): boolean
  /** whether the main window has the keyboard, so the person sees what it says */
  inFront(): boolean
  locale(): string
  now(): number
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

/** The pause the person asks for from the tray. */
export interface NoticesService {
  /** until when nothing is announced, null when nothing is held back */
  pausedUntil(): number | null
  /** null brings the notices back */
  pause(until: number | null): void
}
declare module '../../core/module' { interface Services { notices: NoticesService } }

/** a meeting this close is said to go unannounced when the person pauses */
const ABOUT_TO_START = 15 * 60_000

/** Stops nobody asked for, which the person should hear about. Anything else was their own doing. */
const AUTOMATIC = new Set(['silence', 'call-ended', 'sleep', 'error'])

/** a device that comes and goes is one problem, not one notification each time */
const SAME_PROBLEM = 5 * 60_000

/** How late a reminder may still arrive, after sleep or a slow calendar. */
const LATE = 4 * 60_000

/** A meeting worth a reminder: it has somewhere to join or someone else in it. */
export const isMeeting = (e: CalendarEvent): boolean =>
  !e.allDay && e.status !== 'cancelled' && (!!e.joinUrl || e.attendees.some((a) => !a.self)) && e.attendees.find((a) => a.self)?.response !== 'declined'

export function notificationsModule(createPorts: (ctx: Ctx) => NotificationPorts): MainModule {
  let timer: NodeJS.Timeout | undefined
  let begin = (): void => {}
  return defineModule({
    id: 'notifications',
    migrations: [{ id: 'notifications/001-sent', sql: 'CREATE TABLE notifications_sent (event_id TEXT NOT NULL, starts_at INTEGER NOT NULL, PRIMARY KEY (event_id, starts_at))' }],
    settings: {
      'notifications.meetingStart': z.boolean().default(true),
      'notifications.notesReady': z.boolean().default(true),
      'notifications.recordingStopped': z.boolean().default(true),
      'notifications.automationFailed': z.boolean().default(true),
      'notifications.minutesBefore': z.number().int().min(0).max(30).default(1),
      'notifications.quiet': z.boolean().default(false),
      'notifications.quietFrom': time.default('22:00'),
      'notifications.quietTo': time.default('07:00'),
      'notifications.pausedUntil': z.number().int().nullable().default(null),
    },
    setup(ctx) {
      const ports = createPorts(ctx)
      const maybe = <K extends keyof Services>(name: K): Services[K] | null => { try { return ctx.use(name) } catch { return null } }
      const text = () => strings(mainLang(ctx.settings.get('app.language'), ports.locale()))
      const locked = () => (maybe('privacy' as keyof Services) as { locked(): boolean } | null)?.locked() ?? false
      const pausedUntil = (): number | null => activePause(ctx.settings.get('notifications.pausedUntil'), ports.now())
      const quietNow = () => ctx.settings.get<boolean>('notifications.quiet') && isQuiet(ports.now(), ctx.settings.get('notifications.quietFrom'), ctx.settings.get('notifications.quietTo'))
      /** for what can wait; what concerns a recording in progress comes through a pause, and in quiet hours without a sound */
      const silent = () => pausedUntil() !== null || quietNow()
      const run = (what: string, work: () => unknown) => () => { void Promise.resolve().then(work).catch((e) => ctx.log.error(`${what} failed`, e)) }
      const desktop = () => ctx.use('desktop')
      const hidden = () => locked() || ports.screenLocked()
      /** a note's title, unless it has none, or the app or the computer is locked */
      const titleOf = (id: Id): string | null => { if (hidden()) return null; try { return maybe('notes')?.get(id).title || null } catch { return null } }

      /** during a recording the screen may be shared, so the reminder says no more than that another meeting is due */
      const meetingSoon = (event: CalendarEvent, recording: boolean): boolean => {
        const s = text()
        const mins = Math.ceil((event.startsAt - ports.now()) / 60_000)
        const record = run('join and record', async () => {
          if (event.joinUrl && /^https?:/i.test(event.joinUrl)) ports.openUrl(event.joinUrl)
          await desktop().record(event.id)
        })
        const open = run('open event', () => desktop().openEvent(event.id))
        return ports.show({
          title: recording || hidden() || !event.title ? s.meeting : event.title,
          body: mins > 0 ? s.startsIn(mins) : s.startingNow,
          click: open,
          // nothing else can be recorded while a recording runs
          actions: recording ? [{ label: s.openNote, run: open }] : [{ label: event.joinUrl ? s.joinAndRecord : s.record, run: record }, { label: s.takeNotes, run: open },
            ...(!locked() && maybe('around')?.hasNotes(event.id) ? [{ label: s.prepare, run: run('prepare', () => desktop().show(`/prepare/${encodeURIComponent(event.id)}`)) }] : [])],
        })
      }

      const check = (): void => {
        // a reminder is written down so that it comes once: while a backup is being restored it waits
        if (!ctx.db.writable) return
        // dropped for good, or it would come back to life once the date is near
        if (impossiblePause(ctx.settings.get('notifications.pausedUntil'), ports.now())) ctx.settings.set('notifications.pausedUntil', null)
        if (!ctx.settings.get<boolean>('notifications.meetingStart') || silent()) return
        const running = maybe('recording')?.state()
        const recording = !!running && running.state !== 'idle'
        let recorded: Id | null = null
        if (recording && running.noteId) { try { recorded = maybe('notes')?.get(running.noteId).eventId ?? null } catch { /* deleted while recording */ } }
        const now = ports.now()
        const lead = ctx.settings.get<number>('notifications.minutesBefore') * 60_000
        const events = maybe('calendar')?.upcoming({ from: now - LATE, to: now + lead + 60_000 }) ?? []
        for (const event of events) {
          if (!isMeeting(event) || event.startsAt > now + lead || event.startsAt < now - LATE || event.id === recorded) continue
          const added = ctx.db.run('INSERT OR IGNORE INTO notifications_sent (event_id, starts_at) VALUES (:id, :at)', { id: event.id, at: event.startsAt })
          if (added) meetingSoon(event, recording)
        }
        ctx.db.run('DELETE FROM notifications_sent WHERE starts_at < :old', { old: now - 7 * 86_400_000 })
      }

      /** pausing right before a meeting is easy to do without meaning to lose its reminder */
      const warnOfNext = (): void => {
        if (!ctx.settings.get<boolean>('notifications.meetingStart')) return
        const now = ports.now()
        const next = (maybe('calendar')?.upcoming({ from: now, to: now + ABOUT_TO_START }) ?? [])
          .filter((e) => isMeeting(e) && e.startsAt > now && e.startsAt <= now + ABOUT_TO_START)
          .sort((a, b) => a.startsAt - b.startsAt)
          .find((e) => !ctx.db.get('SELECT 1 FROM notifications_sent WHERE event_id = :id AND starts_at = :at', { id: e.id, at: e.startsAt }))
        if (!next) return
        const s = text()
        const open = run('show', () => desktop().show())
        ports.show({ title: s.pausedTitle, body: s.pausedNext(Math.ceil((next.startsAt - now) / 60_000)), click: open, actions: [{ label: s.openApp, run: open }] })
      }
      ctx.provide('notices', {
        pausedUntil,
        pause: (until) => {
          ctx.settings.set('notifications.pausedUntil', until)
          if (until !== null) warnOfNext()
        },
      })

      ctx.bus.on('note.enhanced', ({ id }) => {
        if (!ctx.settings.get<boolean>('notifications.notesReady') || silent()) return
        const s = text()
        const open = run('open note', () => desktop().show(`/note/${id}`))
        ports.show({ title: s.notesReady, body: titleOf(id) ?? s.meeting, click: open, actions: [{ label: s.openNote, run: open }] })
      })
      /** about a recording: no pause holds it back, and quiet hours only take its sound */
      const aboutRecording = (title: string, noteId: Id): void => {
        const s = text()
        const open = run('open note', () => desktop().show(`/note/${noteId}`))
        ports.show({ title, body: titleOf(noteId) ?? s.meeting, silent: quietNow(), click: open, actions: [{ label: s.openNote, run: open }] })
      }
      ctx.bus.on('recording.stopped', ({ noteId, reason }) => {
        if (AUTOMATIC.has(reason) && ctx.settings.get<boolean>('notifications.recordingStopped')) aboutRecording(text().stopped, noteId)
      })
      // someone is waiting for an answer: nothing holds it back, and the note's title stays out of it
      ctx.bus.on('stopLink.asked', ({ noteId }) => {
        const s = text()
        const open = run('open note', () => desktop().show(`/note/${noteId}`))
        ports.show({ title: s.askedTitle, body: s.askedBody, silent: quietNow(), click: open, actions: [{ label: s.openNote, run: open }] })
      })
      const lost = new Map<string, number>()
      ctx.bus.on('recording.problem', ({ noteId, side }) => {
        // the window says it where the person is looking
        if (ports.inFront()) return
        const key = `${noteId} ${side}`, last = lost.get(key)
        if (last !== undefined && ports.now() - last < SAME_PROBLEM) return
        lost.set(key, ports.now())
        aboutRecording(text()[side === 'mic' ? 'micLost' : 'systemLost'], noteId)
      })
      // the automation's own name at most, never the note's; which note it was is in its history
      ctx.bus.on('automation.failed', ({ name, recording }) => {
        // people in a call may not know: like what is about a recording, no pause holds it back and quiet hours only take its sound
        if (!ctx.settings.get<boolean>('notifications.automationFailed') || (!recording && silent())) return
        const s = text()
        const open = run('open automations', () => desktop().show('/connect?tab=automations'))
        ports.show({ title: s.automationFailed, body: locked() ? s.seeWhy : `${name}. ${s.seeWhy}`, silent: recording && quietNow(), click: open, actions: [{ label: s.openApp, run: open }] })
      })
      ctx.bus.on('calendar.synced', check)

      ctx.handle(notificationsContract, {
        test: () => {
          const s = text()
          const open = run('show', () => desktop().show())
          return { shown: ports.show({ title: s.testTitle, body: s.testBody, click: open, actions: [{ label: s.openApp, run: open }] }) }
        },
      })
      begin = () => { check(); timer = setInterval(check, 20_000) }
    },
    start() { begin() },
    stop() { clearInterval(timer) },
  })
}
