import { z } from 'zod'
import { addressKind } from '@shared/calendar-address'
import { calendarContract } from '@shared/contracts/calendar'
import { formatFor } from '@shared/zoned'
import { defineModule, type MainModule } from '../../core/module'
import { realHttp } from '../../lib/http'
import { locked } from '../../lock'
import { fakeFeeds } from './fake'
import { Calendar, MIGRATIONS, type CalendarDeps } from './service'

const SYNC_EVERY = 5 * 60_000

async function openInBrowser(url: string): Promise<void> {
  const { shell } = await import('electron')
  await shell.openExternal(url)
}

async function readClipboard(): Promise<string> {
  const { clipboard } = await import('electron')
  return clipboard.readText()
}

/** A factory, so tests can answer for the network, the browser, the clipboard and the clock. */
export function calendarModule(deps: Partial<CalendarDeps> & { clipboard?: () => Promise<string> } = {}): MainModule {
  let calendar: Calendar | undefined
  let timer: NodeJS.Timeout | undefined
  const now = deps.now ?? Date.now
  return defineModule({
    id: 'calendar',
    migrations: MIGRATIONS,
    settings: {
      'calendar.showWithoutPeople': z.boolean().default(true),
      'calendar.linkRecordings': z.boolean().default(true),
      // a repeating meeting's note goes to the folders of the last one
      'calendar.fileSeries': z.boolean().default(true),
      // the invitation to connect a calendar, on the home screen until it is closed
      'calendar.homeHint': z.boolean().default(true),
      // new events start with the notice for participants in the description
      'calendar.notice': z.boolean().default(false),
      // working hours, for finding free times; an empty zone is this computer's
      'calendar.freeDays': z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
      'calendar.freeFrom': z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('09:00'),
      'calendar.freeTo': z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('18:00'),
      'calendar.freeZone': z.string().max(80).refine((z) => !z || !!formatFor(z), 'not a time zone').default(''),
      'calendar.freeGap': z.number().int().min(0).max(480).default(30),
      'calendar.freeLength': z.number().int().min(5).max(480).default(30),
    },
    setup(ctx) {
      // demo runs never reach the network: only the invented addresses of fake.ts answer
      const http = deps.http ?? (ctx.fake ? fakeFeeds(now) : realHttp)
      // nor the computer's clipboard: an end-to-end test puts its own text here
      const clipboard = deps.clipboard ?? (ctx.fake ? async () => (globalThis as { acaiClipboard?: string }).acaiClipboard ?? '' : readClipboard)
      const service = (calendar = new Calendar(ctx, { http, open: deps.open ?? openInBrowser, now, signInMs: deps.signInMs }, () => ctx.broadcast(calendarContract, 'changed', null)))
      ctx.provide('calendar', service)
      ctx.provide('freeTimes', service)
      ctx.bus.on('recording.started', ({ noteId }) => service.onRecording(noteId))
      ctx.bus.on('setting.changed', ({ key }) => { if (key.startsWith('calendar.')) ctx.broadcast(calendarContract, 'changed', null) })
      ctx.bus.on('library.restored', () => { ctx.broadcast(calendarContract, 'changed', null); return service.sync() })
      ctx.handle(calendarContract, {
        accounts: () => service.accounts(),
        addLink: ({ url, name }) => service.addLink(url, name),
        clipboardAddress: async () => {
          // the window behind the lock screen is still there, and may still ask
          if (locked(ctx)) return { kind: null, url: null }
          const text = (await clipboard()).trim()
          const kind = addressKind(text)
          return { kind, url: kind === 'ics' ? text : null }
        },
        nextEvent: ({ id }) => service.nextEvent(id),
        tryLink: ({ url }) => service.tryLink(url),
        addFile: ({ name, content }) => service.addFile(name, content),
        connect: ({ kind, write, accountId }) => service.connect(kind, write, accountId),
        reopenSignIn: () => service.reopenSignIn(),
        createEvent: (event) => service.createEvent(event),
        ownEvent: ({ eventId }) => service.ownEvent(eventId),
        updateEvent: ({ eventId, version, changes, tellGuests }) => service.updateEvent(eventId, version, changes, tellGuests),
        deleteEvent: ({ eventId, version, tellGuests }) => service.deleteEvent(eventId, version, tellGuests),
        unconfirmed: () => service.unconfirmed(),
        dismissUnconfirmed: ({ requestId }) => service.dismissUnconfirmed(requestId),
        cancelConnect: () => service.cancelConnect(),
        remove: ({ id }) => service.remove(id),
        setCalendarVisible: ({ accountId, calendarId, visible }) => service.setCalendarVisible(accountId, calendarId, visible),
        sync: () => service.sync(),
        setOwnAddress: ({ accountId, address }) => service.setOwnAddress(accountId, address),
        upcoming: ({ days, limit }) => service.upcoming({ from: now(), to: now() + days * 86_400_000 }).slice(0, limit),
        event: ({ id }) => service.event(id),
        freeTimes: (o) => service.freeTimes(o),
        openNote: ({ eventId }) => service.openNote(eventId),
        link: ({ noteId, eventId }) => service.link(noteId, eventId),
        undoFiling: ({ noteId, folderIds }) => service.undoFiling(noteId, folderIds),
        suggestions: ({ noteId }) => service.suggestions(noteId),
      })
    },
    start() {
      // not awaited: a slow calendar must not hold the app's start
      void calendar?.sync()
      timer = setInterval(() => void calendar?.sync(), SYNC_EVERY)
    },
    busy: () => (calendar?.busy() ? 'calendar_sending' : null),
    stop() {
      calendar?.cancelConnect()
      clearInterval(timer)
    },
  })
}

export default calendarModule()
