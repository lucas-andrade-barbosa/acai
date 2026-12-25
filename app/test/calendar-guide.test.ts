/** What the guide asks of the main process: the clipboard, trying an address, adding it once, and the next event. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { calendarContract } from '@shared/contracts/calendar'
import { defineModule } from '@main/core/module'
import { calendarModule } from '@main/modules/calendar'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import peopleModule from '@main/modules/people'
import { testHost } from './helpers'

const NOW = Date.parse('2026-03-10T12:00:00Z')
const feed = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', 'X-WR-CALNAME:Trabalho', 'BEGIN:VEVENT', 'UID:day', 'DTSTAMP:20260101T000000Z', 'SUMMARY:Feriado', 'DTSTART;VALUE=DATE:20260312', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
const ADDRESS = 'https://calendar.google.com/calendar/ical/pessoa/private-x/basic.ics'

let t: ReturnType<typeof testHost>
let copied = ''
let reads = 0
let locked = false
beforeEach(() => {
  copied = ''; reads = 0; locked = false
  const privacy = defineModule({ id: 'privacy', setup: (ctx) => ctx.provide('privacy' as never, { locked: () => locked } as never) })
  t = testHost([notesModule, peopleModule, oauthModule, privacy, calendarModule({
    now: () => NOW,
    clipboard: async () => { reads++; return copied },
    http: async (url) => (url.includes('/private-') ? new Response(feed) : new Response('', { status: 404 })),
  })])
})
afterEach(() => t.dispose())
const api = () => t.client(calendarContract)

describe('clipboardAddress', () => {
  it('gives back the text of an address only, and the kind alone of anything that shows a calendar', async () => {
    for (const [text, kind, url] of [
      [`  ${ADDRESS}\n`, 'ics', ADDRESS],
      ['https://calendar.google.com/calendar/embed?src=pessoa', 'embed', null],
      ['<iframe src="https://calendar.google.com/calendar/embed?src=pessoa" width="800"></iframe>', 'embed', null],
      ['https://calendar.google.com/calendar/r/settings', 'page', null],
      ['uma senha', null, null],
    ] as const) {
      copied = text
      expect(await api().clipboardAddress()).toEqual({ kind, url })
    }
  })
  it('does not read while the app is locked', async () => {
    copied = ADDRESS; locked = true
    expect(await api().clipboardAddress()).toEqual({ kind: null, url: null })
    expect(reads).toBe(0)
  })
})

describe('tryLink, addLink and nextEvent', () => {
  it('tries an address without keeping anything', async () => {
    await api().tryLink({ url: ADDRESS })
    await expect(api().tryLink({ url: 'https://calendar.google.com/calendar/ical/pessoa/public/basic.ics' })).rejects.toThrow(/404/)
    expect(await api().accounts()).toEqual([])
  })
  it('adds an address once, however often it is asked, and tells its next event', async () => {
    const [a, b] = await Promise.all([api().addLink({ url: ADDRESS }), api().addLink({ url: ADDRESS.replace('https:', 'webcal:') })])
    expect(b.id).toBe(a.id)
    expect((await api().addLink({ url: ADDRESS })).id).toBe(a.id)
    expect(await api().accounts()).toHaveLength(1)
    expect(await api().nextEvent({ id: a!.id })).toMatchObject({ read: true, event: { title: 'Feriado', allDay: true } })
  })
})
