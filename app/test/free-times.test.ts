import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatContract } from '@shared/contracts/chat'
import { notesContract } from '@shared/contracts/notes'
import { recipesContract } from '@shared/contracts/recipes'
import { markdownToDoc } from '@shared/doc'
import aiModule from '@main/modules/ai'
import chatModule from '@main/modules/chat'
import libraryModule from '@main/modules/library'
import { defineModule } from '@main/core/module'
import { fakeAiServer } from './fakes/ai-server'
import { calendarContract } from '@shared/contracts/calendar'
import { NOTICE, freeSlots, slotsText, suggested, type Busy, type WorkingHours } from '@shared/free-times'
import { zonedToEpoch } from '@shared/zoned'
import { calendarModule } from '@main/modules/calendar'
import { readIcs } from '@main/modules/calendar/ics'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { testHost } from './helpers'

const at = (zone: string, month: number, day: number, hour: number, minute = 0, year = 2026) => zonedToEpoch(year, month, day, hour, minute, 0, zone)
const SP = 'America/Sao_Paulo', NY = 'America/New_York', LISBON = 'Europe/Lisbon'
const hours = (more: Partial<WorkingHours> = {}): WorkingHours => ({ days: [0, 1, 2, 3, 4, 5, 6], from: '09:00', to: '12:00', zone: SP, gap: 30, length: 60, ...more })
const clock = (slots: { startsAt: number }[], zone = SP) => slots.map((s) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(s.startsAt))
const busy = (startsAt: number, endsAt: number, tentative = false): Busy => ({ startsAt, endsAt, tentative })

describe('free slots', () => {
  it('keeps the working hours on the clock across a summer time change', () => {
    // New York goes forward on 8 March 2026
    const slots = freeSlots([], new Map(), hours({ zone: NY, to: '10:00' }), at(NY, 3, 7, 0), 3)
    expect(clock(slots, NY)).toEqual(['07, 09:00', '08, 09:00', '09, 09:00'])
    expect(slots[1]!.startsAt - slots[0]!.startsAt).toBe(23 * 3_600_000)
  })

  it('takes away what overlapping calendars and an event over midnight fill', () => {
    const now = at(SP, 5, 4, 0)
    const taken = [busy(at(SP, 5, 4, 9, 30), at(SP, 5, 4, 10, 30)), busy(at(SP, 5, 4, 10), at(SP, 5, 4, 11)), busy(at(SP, 5, 4, 23), at(SP, 5, 5, 10))]
    expect(clock(freeSlots(taken, new Map(), hours({ length: 30 }), now, 2))).toEqual(['04, 09:00', '04, 11:00', '04, 11:30', '05, 10:00', '05, 10:30', '05, 11:00', '05, 11:30'])
  })

  it('never offers the past, keeps tentative times marked and skips a stretch shorter than asked', () => {
    const now = at(SP, 5, 4, 10, 7)
    const slots = freeSlots([busy(at(SP, 5, 4, 11), at(SP, 5, 4, 11, 30), true)], new Map(), hours({ length: 30 }), now, 1)
    expect(clock(slots)).toEqual(['04, 10:30', '04, 11:00', '04, 11:30'])
    expect(slots.map((s) => s.tentative)).toEqual([false, true, false])
    expect(freeSlots([busy(at(SP, 5, 4, 9, 45), at(SP, 5, 4, 12))], new Map(), hours({ length: 30, gap: 60 }), at(SP, 5, 4, 0), 1)).toEqual([])
  })

  it('keeps the same times as the clock moves, dropping only what has passed', () => {
    const taken = [busy(at(SP, 5, 4, 9), at(SP, 5, 4, 9, 10))]
    const seen = (hour: number, minute: number) => clock(freeSlots(taken, new Map(), hours({ length: 30 }), at(SP, 5, 4, hour, minute), 1))
    expect(seen(8, 0)).toEqual(['04, 09:15', '04, 09:45', '04, 10:15', '04, 10:45', '04, 11:15'])
    expect(seen(10, 1)).toEqual(['04, 10:15', '04, 10:45', '04, 11:15'])
    expect(seen(10, 22)).toEqual(['04, 10:45', '04, 11:15'])
  })

  it('does not tick a time that is about to pass', () => {
    const now = at(SP, 5, 4, 8, 55)
    const slots = freeSlots([], new Map(), hours({ length: 30 }), now, 1)
    expect(clock(slots)[0]).toBe('04, 09:00')
    expect(suggested(slots, SP, now + NOTICE).map((s) => clock([{ startsAt: s }])[0])).toEqual(['04, 10:00', '04, 10:30'])
  })

  it('skips a day taken from end to end, and days that are not worked', () => {
    const slots = freeSlots([], new Map([['2026-5-5', { tentative: false }]]), hours({ days: [1, 2, 3], to: '10:00' }), at(SP, 5, 4, 0), 7)
    expect(clock(slots)).toEqual(['04, 09:00', '06, 09:00'])
  })

  it('writes the times in two zones, with the guest’s day when it differs', () => {
    const slot = { startsAt: at(SP, 5, 4, 21), endsAt: at(SP, 5, 4, 22) }
    const text = slotsText([slot], { lang: 'en', zone: SP, guestZone: LISBON })
    expect(text).toContain(`(${SP})`)
    expect(text).toContain(`(${LISBON})`)
    expect(text).toMatch(/Monday.*4.*\(GMT-3\): 09:00 PM-10:00 PM \[Tuesday, 01:00 AM-02:00 AM GMT\+1\]/s)
    expect(slotsText([slot], { lang: 'pt-BR', zone: SP })).toContain('21:00-22:00')
    expect(slotsText([], { lang: 'pt-BR', zone: SP })).toBe('')
  })
})

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '')
const NOW = at(SP, 5, 4, 8)
const vevent = (uid: string, start: number, end: number, ...more: string[]) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`, `SUMMARY:Segredo ${uid}`, ...more, 'END:VEVENT']
const ics = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//t//t//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n')

describe('free times from the calendars', () => {
  let t: ReturnType<typeof testHost>
  let feed = ''
  let held: Promise<void> | null = null
  beforeEach(() => {
    held = null
    t = testHost([notesModule, oauthModule, calendarModule({ now: () => NOW, http: async () => { await held; return new Response(feed) } })])
    t.host.settings.set('calendar.freeZone', SP)
    t.host.settings.set('calendar.freeTo', '12:00')
    t.host.settings.set('calendar.freeLength', 60)
  })
  afterEach(() => t.dispose())
  const api = () => t.client(calendarContract)
  const add = (name = 'agenda') => api().addLink({ url: `webcal://exemplo.com.br/${name}.ics` })
  const today = async () => clock((await api().freeTimes({})).slots).filter((s) => s.startsWith('04'))

  it('offers nothing without a calendar, rather than every hour', async () => {
    expect(await api().freeTimes({})).toMatchObject({ status: 'no_calendar', slots: [] })
    feed = ics()
    const { id } = await add()
    expect((await api().freeTimes({})).status).toBe('ok')
    const [calendar] = (await api().accounts())[0]!.calendars
    await api().setCalendarVisible({ accountId: id, calendarId: calendar!.id, visible: false })
    expect(await api().freeTimes({})).toMatchObject({ status: 'no_calendar', slots: [] })
  })

  it('warns about a calendar just switched on until it has been read', async () => {
    feed = ics()
    const { id } = await add()
    const [calendar] = (await api().accounts())[0]!.calendars
    const show = (visible: boolean) => api().setCalendarVisible({ accountId: id, calendarId: calendar!.id, visible })
    feed = ics()
    await add()
    await show(false)
    let release = () => {}
    held = new Promise((done) => { release = done })
    const reading = show(true)
    expect((await api().freeTimes({})).stale).toHaveLength(1)
    release()
    await reading
    expect((await api().freeTimes({})).stale).toEqual([])
  })

  it('leaves out busy time of every shown calendar, not what is marked free or declined, and tells no names', async () => {
    feed = ics(
      vevent('busy', at(SP, 5, 4, 9), at(SP, 5, 4, 10)),
      vevent('free', at(SP, 5, 4, 10), at(SP, 5, 4, 11), 'TRANSP:TRANSPARENT'),
      vevent('cancelled', at(SP, 5, 4, 11), at(SP, 5, 4, 12), 'STATUS:CANCELLED'),
    )
    await add()
    feed = ics(vevent('other', at(SP, 5, 4, 11), at(SP, 5, 4, 12), 'STATUS:TENTATIVE'))
    await add('outra')
    const found = await api().freeTimes({})
    expect(await today()).toEqual(['04, 10:00', '04, 11:00'])
    expect(found.slots.filter((s) => clock([s])[0]!.startsWith('04')).map((s) => s.tentative)).toEqual([false, true])
    expect(JSON.stringify(found)).not.toContain('Segredo')
  })

  it('skips a day with an all-day event that fills it, and not one marked free', async () => {
    const day = (d: string, ...more: string[]) => ['BEGIN:VEVENT', `UID:d${d}`, 'DTSTAMP:20260101T000000Z', `DTSTART;VALUE=DATE:202605${d}`, `DTEND;VALUE=DATE:202605${String(+d + 1).padStart(2, '0')}`, 'SUMMARY:Segredo', ...more, 'END:VEVENT']
    feed = ics(day('05'), day('06', 'TRANSP:TRANSPARENT'))
    await add()
    const days = new Set(clock((await api().freeTimes({})).slots).map((s) => s.slice(0, 2)))
    expect([days.has('04'), days.has('05'), days.has('06')]).toEqual([true, false, true])
  })

  it('counts from the end of what already ended today', async () => {
    feed = ics(vevent('early', at(SP, 5, 4, 6), at(SP, 5, 4, 7, 10)))
    await add()
    t.host.settings.set('calendar.freeFrom', '07:00')
    expect((await today())[0]).toBe('04, 08:15')
  })

  it('keeps time set aside without listing it as a meeting', () => {
    const [free] = readIcs(ics(vevent('x', NOW, NOW + 3_600_000, 'X-MICROSOFT-CDO-BUSYSTATUS:FREE')), NOW - 1, NOW + 7_200_000).events
    expect(free!.free).toBe(true)
  })

  it('refuses a zone that does not exist', () => {
    expect(() => t.host.settings.set('calendar.freeZone', 'Nowhere/City')).toThrow()
  })
})

describe('the chat tool', () => {
  it('gives the model free times and never the names of what fills the rest', async () => {
    const server = await fakeAiServer((seen) => (JSON.stringify(seen.body).includes('"role":"tool"') ? { text: 'Pronto.' } : { calls: [{ name: 'free_times', input: { minutes: 60, days: 1, guest_zone: LISBON } }] }))
    const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
    const t = testHost([notesModule, libraryModule, aiModule, chatModule, language, oauthModule,
      calendarModule({ now: () => NOW, http: async () => new Response(ics(vevent('busy', at(SP, 5, 4, 9), at(SP, 5, 4, 10)))) })])
    await t.host.start()
    t.host.settings.set('ai.urls', { custom: server.url })
    t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
    t.host.settings.set('ai.localWindow', 100_000)
    t.host.settings.set('calendar.freeZone', SP)
    t.host.settings.set('calendar.freeTo', '12:00')
    t.host.settings.set('calendar.freeFrom', '08:00')
    await t.client(calendarContract).addLink({ url: 'webcal://exemplo.com.br/agenda.ics' })
    const chat = t.client(chatContract)
    const { threadId } = await chat.send({ text: 'Quando estou livre?', scope: { kind: 'all' } })
    await vi.waitFor(async () => expect((await chat.get({ id: threadId })).busy).toBe(false), { timeout: 8000 })
    const all = server.seen.map((r) => JSON.stringify(r.body)).join()
    expect(all).toContain('10:00-11:00')
    expect(all).toContain(LISBON)
    expect(all).not.toContain('Segredo')
    // it is 08:00: a time starting now is on the screen, not told as free
    expect(all).not.toContain('08:00-09:00')

    // a recipe that runs by itself after a meeting is not given the tool
    const made = await t.client(recipesContract).save({ name: 'Riscos', prompt: 'Liste os riscos.', model: 'custom/big' })
    t.host.settings.set('recipes.after', [made.id])
    const { id } = await t.client(notesContract).create({ title: 'Obra' })
    await t.client(notesContract).setUserDoc({ id, doc: markdownToDoc('- telhado') })
    const asked = server.seen.length
    for (const event of ['recording.stopped', 'recording.settled'] as const) t.host.bus.emit(event, { noteId: id, reason: 'user' })
    await vi.waitFor(() => expect(server.seen.length).toBeGreaterThan(asked), { timeout: 8000 })
    expect(JSON.stringify(server.seen[asked]!.body)).not.toContain('free_times')
    await t.dispose()
    await server.close()
  })
})
