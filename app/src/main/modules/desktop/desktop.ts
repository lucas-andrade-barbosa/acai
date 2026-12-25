import { z } from 'zod'
import { appContract } from '@shared/contracts/app'
import { desktopContract } from '@shared/contracts/desktop'
import type { Id } from '@shared/types'
import { mainLang, type MainLang } from '../../core/lang'
import { deadline } from '../../core/lifecycle'
import type { CloseAction } from '../../core/window'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import type { RecordingState } from '../../services'
import { appMenu, contextMenu, trayMenu, type ContextActions, type ContextInfo, type Item } from './menus'
import { strings } from './strings'

/** The things the rest of the app does "from outside a page": tray, notifications, shortcuts and links all go through here. */
export interface DesktopService {
  /** brings the window up, on `path` when given */
  show(path?: string): void
  newNote(): void
  /** the note of a calendar event, created on first use */
  openEvent(eventId: Id): Id | null
  /** starts recording into the note of `eventId`, or of the meeting happening now, or a new note */
  record(eventId?: Id): Promise<void>
  /** stops while recording or paused, starts otherwise */
  toggleRecording(): Promise<void>
  recordingState(): RecordingState | null
  quit(): Promise<void>
  lang(): MainLang
}
declare module '../../core/module' { interface Services { desktop: DesktopService } }

/** Everything that needs Electron, so the module can run in tests. */
export interface DesktopPorts {
  locale(): string
  tray(state: { menu: Item[]; tooltip: string; recording: boolean }): void
  /** whether the tray icon can be seen now; without this, it always can */
  trayShown?(): boolean
  /** only after the person changed one of the two settings */
  loginItem(open: boolean, hidden: boolean, changed: 'open' | 'hidden'): void
  appMenu(menu: Item[]): void
  spellLanguages(languages: string[]): void
  contextMenu(build: (info: ContextInfo, actions: ContextActions) => Item[]): void
  confirm(options: { title: string; detail: string; confirm: string; cancel: string }): Promise<boolean>
  /** says what closing the main window does; `ask` runs when it answers 'ask' */
  closing(action: () => CloseAction, ask: () => void): void
  show(): void
  quit(): void
  dev: boolean
  dispose(): void
}

export function desktopModule(createPorts: (ctx: Ctx) => DesktopPorts): MainModule {
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let ports: DesktopPorts
  let refresh = (): void => {}
  let begin = (): void => {}
  return defineModule({
    id: 'desktop',
    settings: {
      'desktop.closeToTray': z.boolean().default(true),
      'desktop.openAtLogin': z.boolean().default(false),
      /** when started with the computer, stay in the tray */
      'desktop.startHidden': z.boolean().default(true),
    },
    setup(ctx) {
      ports = createPorts(ctx)
      /** another feature may be missing or broken: everything here still has to work */
      const maybe = <K extends keyof Services>(name: K): Services[K] | null => { try { return ctx.use(name) } catch { return null } }
      const lang = (): MainLang => mainLang(ctx.settings.get('app.language'), ports.locale())
      // a broken feature must not take the tray or the way out with it
      const attempt = <T>(what: string, work: () => T, otherwise: T): T => { try { return work() } catch (e) { ctx.log.error(`${what} failed`, e); return otherwise } }
      const recordingState = (): RecordingState | null => attempt('recording state', () => maybe('recording')?.state().state ?? null, null)
      const busy = (): boolean => !['idle', null].includes(recordingState())

      /** hours of sound may be half read, and nothing of it is kept */
      const reading = () => attempt('reading again', () => maybe('again')?.running() ?? null, null)

      const show = (path?: string): void => {
        ports.show()
        if (path) ctx.broadcast(appContract, 'navigate', { path })
      }
      const locked = (): boolean => (maybe('privacy' as keyof Services) as { locked(): boolean } | null)?.locked() ?? false
      /** while the app is locked, nothing outside its window opens or makes a note: the window comes up, locked */
      const refused = (): boolean => {
        if (!locked()) return false
        show()
        return true
      }
      const noteForEvent = (eventId: Id): Id | null => {
        const row = ctx.db.get<{ id: string }>('SELECT id FROM notes WHERE event_id = :eventId AND trashed_at IS NULL ORDER BY created_at DESC LIMIT 1', { eventId })
        if (row) return row.id
        const event = maybe('calendar')?.event(eventId)
        return maybe('notes')?.create(event ? { title: event.title, titleSource: 'event', eventId } : { eventId }).id ?? null
      }
      const openEvent = (eventId: Id): Id | null => {
        if (refused()) return null
        const id = noteForEvent(eventId)
        if (id) show(`/note/${id}`)
        return id
      }
      const newNote = (): void => {
        if (refused()) return
        const note = maybe('notes')?.create()
        if (note) show(`/note/${note.id}`)
      }
      let starting = false
      const record = async (eventId?: Id): Promise<void> => {
        const recording = maybe('recording')
        if (!recording || starting || recording.state().state !== 'idle' || refused()) return
        starting = true
        try {
          const event = eventId ?? maybe('calendar')?.current()?.id
          const noteId = event ? noteForEvent(event) : maybe('notes')?.create().id ?? null
          if (!noteId) return
          show(`/note/${noteId}`)
          await recording.start(noteId)
        } finally { starting = false; refresh() }
      }
      const toggleRecording = async (): Promise<void> => {
        const state = recordingState()
        if (state === 'recording' || state === 'paused') await maybe('recording')!.stop('user')
        else if (state === 'idle') await record()
        refresh()
      }
      let asking = false
      const quit = async (): Promise<void> => {
        const recorded = busy(), job = reading()
        if (recorded || job) {
          if (asking) return
          asking = true
          try {
            const s = strings(lang())
            const detail = [recorded && s.quitDetail, job && s.againDetail.replace('{note}', () => (locked() || !job.title ? s.againNote : `“${job.title}”`)), job?.charges && s.againPaid].filter(Boolean).join(' ')
            if (!await ports.confirm({ detail, ...(recorded ? { title: s.quitTitle, confirm: s.quitConfirm, cancel: s.cancel } : { title: s.againTitle, confirm: s.againConfirm, cancel: s.againCancel }) })) return
            // whatever happens to the recording, also if it never answers, the person asked to leave
            if (recorded) await deadline(Promise.resolve().then(() => maybe('recording')?.stop('quit'))).catch((e) => ctx.log.error('stopping the recording before quitting failed', e))
          } finally { asking = false }
        }
        ports.quit()
      }
      const run = (what: string, work: () => unknown) => () => {
        void Promise.resolve().then(work).then(() => refresh()).catch((e) => ctx.log.error(`${what} failed`, e))
      }

      refresh = () => {
        // features may still report while the app closes; the tray must not come back
        if (stopped) return
        const now = Date.now()
        const state = recordingState()
        const s = strings(lang())
        const recording = state === 'recording' || state === 'paused'
        ports.tray({
          recording, tooltip: state === 'recording' ? s.recording : state === 'paused' ? s.paused : 'Açaí',
          menu: trayMenu({
            lang: lang(), now, recording: state, events: attempt('calendar', () => maybe('calendar')?.upcoming({ from: now, to: now + 2 * 86_400_000 }) ?? [], []),
            hideTitles: locked(),
            ...(maybe('notices') ? { notices: { until: attempt('notices', () => maybe('notices')!.pausedUntil(), null) } } : {}),
            updates: !!maybe('updates'),
          }, {
            open: () => show(), newNote: run('new note', newNote), event: (id) => run('open event', () => openEvent(id))(),
            record: run('record', () => record()), pause: run('pause', () => maybe('recording')?.pause()), resume: run('resume', () => maybe('recording')?.resume()),
            stop: run('stop', () => maybe('recording')?.stop('user')), settings: () => show('/settings'), quit: run('quit', quit),
            pauseNotices: (until) => run('pause notices', () => maybe('notices')?.pause(until))(), resumeNotices: run('resume notices', () => maybe('notices')?.pause(null)),
            // the About page says what was found, also that nothing has been published yet
            checkUpdates: run('check for updates', () => { if (refused()) return; show('/settings/about'); return maybe('updates')?.check() }),
          }),
        })
      }
      const applyLanguage = (): void => {
        ports.appMenu(appMenu(lang(), ports.dev, { newNote: run('new note', newNote), settings: () => show('/settings'), quit: run('quit', quit) }))
        ports.spellLanguages([lang(), lang() === 'pt-BR' ? 'en-US' : 'pt-BR'].map((l) => (l === 'en' ? 'en-US' : l)))
      }
      const trayShown = (): boolean => attempt('looking for the tray', () => ports.trayShown?.() ?? true, true)
      const applyLogin = (changed: 'open' | 'hidden'): void => ports.loginItem(ctx.settings.get('desktop.openAtLogin'), ctx.settings.get('desktop.startHidden'), changed)

      // with close-to-tray off, or no tray to come back from, closing means quitting, so during a recording it asks instead of hiding the app for good
      ports.closing(() => (ctx.settings.get<boolean>('desktop.closeToTray') && trayShown() ? 'hide' : busy() || reading() ? 'ask' : 'close'), run('quit', quit))
      ports.contextMenu((info, actions) => contextMenu(lang(), info, actions))
      ctx.provide('desktop', { show, newNote, openEvent, record, toggleRecording, recordingState, quit, lang })
      ctx.handle(desktopContract, { quit, tray: () => ({ shown: trayShown() }) })

      for (const event of ['recording.started', 'recording.paused', 'recording.stopped', 'calendar.synced', 'note.status'] as const) ctx.bus.on(event, () => refresh())
      ctx.bus.on('privacy.lockChanged', () => refresh())
      ctx.bus.on('setting.changed', ({ key }) => {
        if (key === 'app.language') applyLanguage()
        if (key === 'desktop.openAtLogin') applyLogin('open')
        if (key === 'desktop.startHidden') applyLogin('hidden')
        if (key === 'app.language' || key === 'notifications.pausedUntil' || key.startsWith('desktop.')) refresh()
      })
      begin = () => {
        // the login item is left as it is: the person may have switched it off outside the app
        applyLanguage(); refresh()
        timer = setInterval(refresh, 30_000)
      }
    },
    // after every module is set up, so the services it reaches exist
    start() { begin() },
    stop() { stopped = true; clearInterval(timer); ports?.dispose() },
  })
}
