import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { calendarContract } from '@shared/contracts/calendar'
import { peopleContract } from '@shared/contracts/people'
import { defineModule } from '@main/core/module'
import { calendarModule } from '@main/modules/calendar'
import { readIcs, zonedToEpoch } from '@main/modules/calendar/ics'
import { findJoinUrl, htmlToText } from '@main/modules/calendar/links'
import { desktopModule } from '@main/modules/desktop/desktop'
import type { Item } from '@main/modules/desktop/menus'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import peopleModule from '@main/modules/people'
import { testHost } from './helpers'

const NOW = Date.parse('2026-03-10T12:00:00Z')
const HOUR = 3_600_000, DAY = 24 * HOUR

/** An invented feed: a weekly series in São Paulo with one moved, one cancelled and one excluded occurrence. */
const vcal = (body: string, name = 'ana@exemplo.com.br') => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', `X-WR-CALNAME:${name}`, body, 'END:VCALENDAR'].join('\r\n')
const event = (lines: string[]) => ['BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'].join('\r\n')
const FEED = vcal([
  event(['UID:weekly', 'SUMMARY:Revisão semanal', 'DTSTART;TZID=America/Sao_Paulo:20260302T100000', 'DTEND;TZID=America/Sao_Paulo:20260302T103000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=6',
    'EXDATE;TZID=America/Sao_Paulo:20260316T100000', 'ORGANIZER;CN=Bia:mailto:bia@cliente.com.br', 'ATTENDEE;CN=Ana;PARTSTAT=ACCEPTED:mailto:ana@exemplo.com.br',
    'ATTENDEE;CUTYPE=RESOURCE:mailto:sala@exemplo.com.br', 'LOCATION:https://zoom.us/j/123456']),
  event(['UID:weekly', 'RECURRENCE-ID;TZID=America/Sao_Paulo:20260323T100000', 'SUMMARY:Revisão (nova hora)', 'DTSTART;TZID=America/Sao_Paulo:20260324T150000', 'DTEND;TZID=America/Sao_Paulo:20260324T153000']),
  event(['UID:weekly', 'RECURRENCE-ID;TZID=America/Sao_Paulo:20260330T100000', 'STATUS:CANCELLED', 'SUMMARY:Revisão semanal', 'DTSTART;TZID=America/Sao_Paulo:20260330T100000']),
  event(['UID:once', 'SUMMARY:Proposta', 'DTSTART:20260311T130000Z', 'DURATION:PT1H', 'DESCRIPTION:Entrar: https://meet.google.com/abc-defg-hij.']),
  event(['UID:day', 'SUMMARY:Feriado', 'DTSTART;VALUE=DATE:20260312']),
].join('\r\n'))

describe('calendar feeds', () => {
  it('expands a series in its own time zone, with exclusions, moves and cancellations', () => {
    const events = readIcs(FEED, Date.parse('2026-03-01T00:00:00Z'), Date.parse('2026-05-01T00:00:00Z')).events.filter((e) => e.seriesId === 'weekly')
    expect(events.map((e) => [new Date(e.startsAt).toISOString(), e.status, e.title])).toEqual([
      ['2026-03-02T13:00:00.000Z', 'confirmed', 'Revisão semanal'],
      ['2026-03-09T13:00:00.000Z', 'confirmed', 'Revisão semanal'],
      ['2026-03-24T18:00:00.000Z', 'confirmed', 'Revisão (nova hora)'],
      ['2026-03-30T13:00:00.000Z', 'cancelled', 'Revisão semanal'],
      ['2026-04-06T13:00:00.000Z', 'confirmed', 'Revisão semanal'],
    ])
    expect(events[0]!.attendees).toEqual([
      { name: 'Bia', email: 'bia@cliente.com.br', self: false, organizer: true, response: null },
      { name: 'Ana', email: 'ana@exemplo.com.br', self: true, organizer: false, response: 'accepted' },
    ])
    expect(events[0]!.joinUrl).toBe('https://zoom.us/j/123456')
    // a moved occurrence keeps the identity of the place it came from
    expect(events[2]!.key).toBe(`weekly/${Date.parse('2026-03-23T13:00:00Z')}`)
  })
  it('reads durations, all-day events and join links in descriptions', () => {
    const events = readIcs(FEED, Date.parse('2026-03-11T00:00:00Z'), Date.parse('2026-03-14T00:00:00Z')).events
    const once = events.find((e) => e.key === 'once')!
    expect([once.endsAt - once.startsAt, once.joinUrl]).toEqual([HOUR, 'https://meet.google.com/abc-defg-hij'])
    const day = events.find((e) => e.key === 'day')!
    expect([day.allDay, new Date(day.startsAt).getDate(), day.endsAt - day.startsAt]).toEqual([true, 12, DAY])
  })
  it('keeps the wall-clock hour across a clock change', () => {
    const feed = readIcs(vcal(event(['UID:ny', 'SUMMARY:x', 'DTSTART;TZID=America/New_York:20260302T090000', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;COUNT=2'])), 0, Date.parse('2027-01-01'))
    expect(feed.events.map((e) => new Date(e.startsAt).toISOString())).toEqual(['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z'])
    expect(new Date(zonedToEpoch(2026, 7, 1, 9, 0, 0, 'Europe/Lisbon')).toISOString()).toBe('2026-07-01T08:00:00.000Z')
  })
  it('refuses what is not a calendar', () => {
    expect(() => readIcs('<html>', 0, 1)).toThrowError(/not a calendar/i)
  })
  it('finds the join link wherever it is', () => {
    expect(findJoinUrl(null, 'Sala 3', 'ver https://exemplo.com.br/ata e https://teams.microsoft.com/l/meetup-join/19%3ax/0')).toBe('https://teams.microsoft.com/l/meetup-join/19%3ax/0')
    expect(findJoinUrl('https://br01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fzoom.us%2Fj%2F99&data=1')).toBe('https://zoom.us/j/99')
    expect(findJoinUrl('https://exemplo.com.br/zoom.us/j/1')).toBeNull()
    expect(htmlToText('<p>Olá &amp; bem-vindo</p><a href="https://zoom.us/j/1">entrar</a>')).toBe('Olá & bem-vindo\nentrar https://zoom.us/j/1')
  })
})

describe('calendar', () => {
  let t: ReturnType<typeof testHost>
  let feed = FEED
  let now = NOW
  const requests: string[] = []
  beforeEach(() => {
    feed = FEED
    now = NOW
    requests.length = 0
    t = testHost([notesModule, oauthModule, calendarModule({ now: () => now, http: async (url) => { requests.push(url); return new Response(feed) } })])
  })
  afterEach(() => t.dispose())
  const api = () => t.client(calendarContract)
  const add = () => api().addLink({ url: 'webcal://exemplo.com.br/agenda.ics' })

  it('adds a private address, keeps it secret and lists what is coming', async () => {
    const account = await add()
    expect(account).toMatchObject({ kind: 'ics', name: 'ana@exemplo.com.br', error: null })
    expect(requests[0]).toBe('https://exemplo.com.br/agenda.ics')
    expect(JSON.stringify(t.host.db.all('SELECT * FROM calendar_accounts'))).not.toContain('agenda.ics')
    expect((await api().upcoming({ days: 3 })).map((e) => e.title)).toEqual(['Proposta', 'Feriado'])
  })

  it('drops what arrives in the middle of a restore, and reads again after it', async () => {
    const { id } = await add()
    const before = JSON.stringify([await api().accounts(), await api().upcoming({ days: 3 })])
    requests.length = 0
    now += 60_000
    // the service was already answering when the restore began
    const reading = api().sync()
    const hold = t.host.db.hold(new Error('restoring'))
    await reading
    hold.release()
    expect(requests).toHaveLength(1)
    expect(JSON.stringify([await api().accounts(), await api().upcoming({ days: 3 })])).toBe(before)
    // and the calendar is read again once it is over
    t.host.bus.emit('library.restored', {})
    await expect.poll(async () => (await api().accounts()).find((a) => a.id === id)!.lastSyncAt).toBe(now)
  })

  it('hides a calendar the person turns off', async () => {
    const account = await add()
    await api().setCalendarVisible({ accountId: account.id, calendarId: 'main', visible: false })
    expect(await api().upcoming({})).toEqual([])
    await t.host.ctx('test').use('calendar')
    expect((await api().accounts())[0]!.calendars[0]!.visible).toBe(false)
  })

  it('creates one note per event, with its title and people, in the folder of the series', async () => {
    await add()
    const notes = t.host.ctx('test').use('notes')
    // the person is known by their address
    notes.setPeople(notes.create({}).id, [{ name: 'Ana', email: 'ana@exemplo.com.br', isMe: true }])
    now = Date.parse('2026-03-02T12:50:00Z')
    const [first] = await api().upcoming({ days: 1 })
    const { noteId } = await api().openNote({ eventId: first!.id })
    expect((await api().openNote({ eventId: first!.id })).noteId).toBe(noteId)
    const note = notes.get(noteId)
    expect([note.title, note.titleSource, note.eventId]).toEqual(['Revisão semanal', 'event', first!.id])
    expect(note.people.map((p) => [p.email, p.isMe])).toEqual([['ana@exemplo.com.br', true], ['bia@cliente.com.br', false]])
    const folder = notes.saveFolder({ name: 'Clientes' })
    notes.addToFolder([noteId], folder.id)
    now = Date.parse('2026-03-09T12:50:00Z')
    const [second] = await api().upcoming({ days: 1 })
    const { noteId: next } = await api().openNote({ eventId: second!.id })
    expect(notes.get(next).folderIds).toEqual([folder.id])
    // several folders keep their order, as the first one can choose the template
    const more = Array.from({ length: 8 }, (_, i) => notes.saveFolder({ name: `Pasta ${i}` }).id)
    for (const id of more) notes.addToFolder([next], id)
    now = Date.parse('2026-03-16T12:50:00Z')
    const third = (await api().upcoming({ days: 14 })).find((e) => e.seriesId === second!.seriesId && e.id !== second!.id)
    const { noteId: last } = await api().openNote({ eventId: third!.id })
    expect(t.host.db.all<{ id: string }>('SELECT folder_id AS id FROM note_folders WHERE note_id = :last ORDER BY rowid', { last }).map((r) => r.id)).toEqual([folder.id, ...more])
  })

  it('does not take a calendar’s owner for the person', async () => {
    await add()
    now = Date.parse('2026-03-02T12:50:00Z')
    const [first] = await api().upcoming({ days: 1 })
    const { noteId } = await api().openNote({ eventId: first!.id })
    expect(t.host.ctx('test').use('notes').get(noteId).people.map((p) => p.isMe)).toEqual([false, false])
  })

  it('lets the person mark a calendar as theirs, so what they declined stays away', async () => {
    feed = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Calendar', 'BEGIN:VEVENT', 'UID:no', 'SUMMARY:Recusada', 'DTSTART:20260302T130000Z', 'DURATION:PT1H',
      'ATTENDEE;PARTSTAT=DECLINED:mailto:ana@empresa.exemplo.com.br', 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:caio@cliente.com.br', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    now = Date.parse('2026-03-02T12:00:00Z')
    const { id, ownAddress } = await add()
    expect(ownAddress).toBeNull()
    expect(await api().upcoming({ days: 1 })).toHaveLength(1)
    await api().setOwnAddress({ accountId: id, address: ' Ana@Empresa.exemplo.com.br ' })
    expect((await api().accounts())[0]!.ownAddress).toBe('ana@empresa.exemplo.com.br')
    expect(await api().upcoming({ days: 1 })).toEqual([])
    await expect(api().setOwnAddress({ accountId: id, address: 'ana' })).rejects.toMatchObject({ code: 'calendar_bad_address' })
    await api().setOwnAddress({ accountId: id, address: '' })
    expect(await api().upcoming({ days: 1 })).toHaveLength(1)
  })

  it('an address typed for one calendar does not decide about another, and a mistyped one leaves nothing behind', async () => {
    const calendar = (name: string, declined: string, uid: string) => ['BEGIN:VCALENDAR', 'VERSION:2.0', `X-WR-CALNAME:${name}`, 'BEGIN:VEVENT', `UID:${uid}`, `SUMMARY:${uid}`, 'DTSTART:20260302T130000Z', 'DURATION:PT1H',
      `ATTENDEE;PARTSTAT=${declined}:mailto:ana@exemplo.com.br`, 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:bia@cliente.com.br', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    now = Date.parse('2026-03-02T12:00:00Z')
    await api().addFile({ name: 'a.ics', content: calendar('ana@exemplo.com.br', 'DECLINED', 'recusada') })
    const other = await api().addFile({ name: 'b.ics', content: calendar('bia@cliente.com.br', 'ACCEPTED', 'aceita') })
    const titles = async () => (await api().upcoming({ days: 1 })).map((e) => e.title)
    expect(await titles()).toEqual(['aceita'])
    await api().setOwnAddress({ accountId: other.id, address: 'bia@cliente.com.br' })
    expect(await titles()).toEqual(['aceita'])
    const [event] = await api().upcoming({ days: 1 })
    const { noteId } = await api().openNote({ eventId: event!.id })
    const me = () => t.host.ctx('test').use('notes').get(noteId).people.filter((p) => p.isMe).map((p) => p.email)
    expect(me()).toEqual(['bia@cliente.com.br'])
    await api().setOwnAddress({ accountId: other.id, address: '' })
    expect(me()).toEqual([])
    expect(await titles()).toEqual(['aceita'])
    // removing the calendar takes the mark back too
    await api().setOwnAddress({ accountId: other.id, address: 'bia@cliente.com.br' })
    t.host.ctx('test').use('notes').setPeople(noteId, [{ name: 'Bia', email: 'bia@cliente.com.br', isMe: true }])
    await api().remove({ id: other.id })
    expect(me()).toEqual([])
  })

  it('someone marked as "me" by hand stays so when a calendar\'s address changes or the calendar goes', async () => {
    const own = testHost([notesModule, peopleModule, calendarModule({ now: () => now })])
    try {
      const calendar = own.client(calendarContract), people = own.client(peopleContract)
      const { id } = await calendar.addFile({ name: 'agenda.ics', content: FEED })
      const ana = await people.create({ name: 'Ana', email: 'ana@exemplo.com.br' }), bia = await people.create({ name: 'Bia', email: 'bia@cliente.com.br' })
      const me = async () => (await people.list({})).items.filter((p) => p.isMe).map((p) => p.id)
      await people.setMe({ id: ana.id })
      await calendar.setOwnAddress({ accountId: id, address: 'ana@exemplo.com.br' })
      await calendar.setOwnAddress({ accountId: id, address: 'ana@casa.exemplo.com.br' })
      expect(await me()).toEqual([ana.id])
      await calendar.setOwnAddress({ accountId: id, address: 'ana@exemplo.com.br' })
      await calendar.remove({ id })
      expect(await me()).toEqual([ana.id])
      await people.setMe({ id: bia.id })
      expect(await me()).toEqual([bia.id])
    } finally { await own.dispose() }
  })

  it('leaves a note the person unlinked alone when recording starts', async () => {
    await add()
    const notes = t.host.ctx('test').use('notes')
    now = Date.parse('2026-03-11T12:55:00Z')
    const note = notes.create({})
    t.host.bus.emit('recording.started', { noteId: note.id })
    await api().link({ noteId: note.id, eventId: null })
    t.host.bus.emit('recording.started', { noteId: note.id })
    expect(notes.get(note.id).eventId).toBeNull()
  })

  it('swaps the people when the note moves to another event, unless the person changed them', async () => {
    const guest = (uid: string, at: string, email: string) => event([`UID:${uid}`, `SUMMARY:${uid}`, `DTSTART:${at}`, 'DURATION:PT1H', `ATTENDEE:mailto:${email}`])
    feed = vcal([guest('um', '20260311T130000Z', 'um@cliente.com.br'), guest('dois', '20260311T160000Z', 'dois@cliente.com.br')].join('\r\n'))
    await add()
    const notes = t.host.ctx('test').use('notes')
    const [one, two] = await api().upcoming({ days: 3 })
    const { noteId } = await api().openNote({ eventId: one!.id })
    await api().link({ noteId, eventId: two!.id })
    expect(notes.get(noteId).people.map((p) => p.email)).toEqual(['dois@cliente.com.br'])
    notes.setPeople(noteId, [{ name: 'Outra', email: 'outra@cliente.com.br' }])
    await api().link({ noteId, eventId: one!.id })
    expect(notes.get(noteId).people.map((p) => p.email)).toEqual(['outra@cliente.com.br'])
  })

  it('gives a new recording the meeting going on, and only then', async () => {
    await add()
    const notes = t.host.ctx('test').use('notes')
    now = Date.parse('2026-03-11T12:55:00Z')
    const note = notes.create({})
    t.host.bus.emit('recording.started', { noteId: note.id })
    expect(notes.get(note.id)).toMatchObject({ title: 'Proposta', titleSource: 'event' })
    now = Date.parse('2026-03-11T18:00:00Z')
    const later = notes.create({})
    t.host.bus.emit('recording.started', { noteId: later.id })
    expect(notes.get(later.id).eventId).toBeNull()
  })

  it('gives a recording the event that starts within 15 minutes, but not one that is on for another a while away', async () => {
    feed = vcal([event(['UID:um', 'SUMMARY:Agora', 'DTSTART:20260311T120000Z', 'DURATION:PT1H']), event(['UID:dois', 'SUMMARY:Depois', 'DTSTART:20260311T130000Z', 'DURATION:PT1H'])].join('\r\n'))
    await add()
    const notes = t.host.ctx('test').use('notes')
    const during = (at: string) => { now = Date.parse(at); const { id } = notes.create({}); t.host.bus.emit('recording.started', { noteId: id }); const { eventId, title } = notes.get(id); if (eventId) notes.trash([id]); return title }
    expect(during('2026-03-11T11:44:30Z')).toBe('')
    expect(during('2026-03-11T11:45:00Z')).toBe('Agora')
    // one is on and the other is still 14 minutes away
    now = Date.parse('2026-03-11T12:46:00Z')
    expect(t.host.ctx('test').use('calendar').current()?.title).toBe('Agora')
    // near its start the next one counts more, as before
    now = Date.parse('2026-03-11T12:55:00Z')
    expect(t.host.ctx('test').use('calendar').current()?.title).toBe('Depois')
  })
  it('gives a recording the event that ended up to 5 minutes ago before one that is still more than 10 minutes away', async () => {
    feed = vcal([event(['UID:um', 'SUMMARY:Atrasada', 'DTSTART:20260311T120000Z', 'DURATION:PT30M']), event(['UID:dois', 'SUMMARY:Seguinte', 'DTSTART:20260311T124700Z', 'DURATION:PT1H'])].join('\r\n'))
    await add()
    const at = (time: string) => t.host.ctx('test').use('calendar').current(Date.parse(`2026-03-11T${time}Z`))?.title
    expect(['12:33:00', '12:34:59', '12:36:00', '12:37:00'].map(at)).toEqual(['Atrasada', 'Atrasada', 'Seguinte', 'Seguinte'])
  })
  it('takes a note out of the folders its event had put it in when that event is removed or changed, and leaves those the person chose', async () => {
    feed = FEED.replace('END:VCALENDAR', event(['UID:outra', 'SUMMARY:Outra série', 'DTSTART:20260303T130000Z', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;COUNT=3']) + '\r\nEND:VCALENDAR')
    await add()
    const notes = t.host.ctx('test').use('notes'), folders = (id: string) => notes.get(id).folderIds
    const [clients, team, mine] = ['Clientes', 'Equipe', 'Minha'].map((name) => notes.saveFolder({ name }).id) as [string, string, string]
    now = Date.parse('2026-03-02T12:00:00Z')
    const all = await api().upcoming({ days: 14 }), of = (title: string) => all.filter((e) => e.title === title)
    const [weekly, other] = [of('Revisão semanal'), of('Outra série')]
    const first = (await api().openNote({ eventId: weekly[0]!.id })).noteId
    notes.addToFolder([first], clients)
    notes.addToFolder([(await api().openNote({ eventId: other[0]!.id })).noteId], team)
    // a recording that joins the wrong meeting by itself
    now = Date.parse('2026-03-09T12:46:00Z')
    const record = () => { const { id } = notes.create({}); t.host.bus.emit('recording.started', { noteId: id }); return id }
    const removed = record()
    expect([notes.get(removed).title, folders(removed)]).toEqual(['Revisão semanal', [clients]])
    notes.addToFolder([removed], mine)
    await api().link({ noteId: removed, eventId: null })
    expect(folders(removed)).toEqual([mine])
    // changed to an event without a series, and to one of another series
    const once = record()
    await api().link({ noteId: once, eventId: of('Proposta')[0]!.id })
    expect([notes.get(once).title, folders(once)]).toEqual(['Proposta', []])
    const moved = record()
    await api().link({ noteId: moved, eventId: other[1]!.id })
    expect(folders(moved)).toEqual([team])
    // the event's own note, opened from the calendar, is no different
    await api().link({ noteId: moved, eventId: null })
    notes.trash([moved])
    const { noteId: opened } = await api().openNote({ eventId: weekly[1]!.id })
    expect(folders(opened)).toEqual([clients])
    // taken out and put back by the person: now it is their choice, also when it was there before the event
    notes.removeFromFolder([opened], clients); notes.addToFolder([opened], clients)
    await api().link({ noteId: opened, eventId: null })
    expect(folders(opened)).toEqual([clients])
    const before = notes.create({ folderId: clients }).id
    await api().link({ noteId: before, eventId: weekly[1]!.id })
    await api().link({ noteId: before, eventId: null })
    expect(folders(before)).toEqual([clients])
  })
  it('puts a note linked later where the series goes, and leaves the folders the person chose', async () => {
    await add()
    const notes = t.host.ctx('test').use('notes')
    now = Date.parse('2026-03-02T12:50:00Z')
    const first = (await api().upcoming({ days: 1 }))[0]!
    const { noteId } = await api().openNote({ eventId: first.id })
    const [clients, second, mine] = ['Clientes', 'Semanais', 'Minha'].map((name) => notes.saveFolder({ name }).id) as [string, string, string]
    notes.addToFolder([noteId], clients); notes.addToFolder([noteId], second)
    now = Date.parse('2026-03-09T12:50:00Z')
    const next = (await api().upcoming({ days: 1 })).find((e) => e.seriesId === first.seriesId)!
    const [late, placed] = [notes.create({}).id, notes.create({}).id] as const
    notes.addToFolder([placed], mine)
    await api().link({ noteId: late, eventId: next.id })
    expect(notes.get(late).folderIds).toEqual([clients, second])
    // moved out by the person: linking the same event again does not put it back
    notes.removeFromFolder([late], clients); notes.removeFromFolder([late], second)
    await api().link({ noteId: late, eventId: next.id })
    expect(notes.get(late).folderIds).toEqual([])
    await api().link({ noteId: late, eventId: null })
    await api().link({ noteId: placed, eventId: next.id })
    expect(notes.get(placed).folderIds).toEqual([mine])
  })

  it('keeps an event a note points to when the calendar drops it', async () => {
    await add()
    const [first] = await api().upcoming({ days: 2 })
    const { noteId } = await api().openNote({ eventId: first!.id })
    feed = vcal(event(['UID:other', 'SUMMARY:Outra', 'DTSTART:20260311T150000Z', 'DURATION:PT1H']))
    await api().sync()
    expect(await api().event({ id: first!.id })).toMatchObject({ status: 'cancelled', noteId })
    expect((await api().upcoming({})).map((e) => e.title)).toEqual(['Outra'])
  })

  it('does not read the calendars while a backup is restored', async () => {
    await add()
    const before = requests.length
    const hold = t.host.db.hold(new Error('restoring'))
    await api().sync()
    expect(requests).toHaveLength(before)
    hold.release()
    await api().sync()
    expect(requests.length).toBeGreaterThan(before)
  })

  it('reports a calendar that stops answering and keeps what it had', async () => {
    await add()
    feed = 'nothing here'
    await api().sync()
    expect((await api().accounts())[0]!.error).toBe('calendar_not_ics')
    expect((await api().upcoming({})).length).toBeGreaterThan(0)
    await api().remove({ id: (await api().accounts())[0]!.id })
    expect(await api().upcoming({})).toEqual([])
  })

  it('invents a calendar for demo runs when connecting a service', async () => {
    now = Date.now()
    const account = await api().connect({ kind: 'google' })
    expect(account.calendars.map((c) => c.visible)).toEqual([false, true])
    const titles = (await api().upcoming({ days: 7 })).map((e) => e.title)
    expect(titles[0]).toBe('Kickoff do projeto Aurora')
    expect(titles).not.toContain('Reunião cancelada')
  })
})

describe('recording again between two meetings', () => {
  let t: ReturnType<typeof testHost>
  let tray: Item[] = []
  let started: string[] = []
  // one meeting ended at 12:30 and has its note, the next is at 12:45: it is 12:33
  beforeEach(async () => {
    const now = Date.parse('2026-03-11T12:33:00Z')
    started = []
    const feed = vcal([event(['UID:um', 'SUMMARY:Anterior', 'DTSTART:20260311T120000Z', 'DURATION:PT30M']), event(['UID:dois', 'SUMMARY:Seguinte', 'DTSTART:20260311T124500Z', 'DURATION:PT1H'])].join('\r\n'))
    const desktop = desktopModule(() => ({
      locale: () => 'pt-BR', tray: (s) => { tray = s.menu }, loginItem: () => {}, appMenu: () => {}, spellLanguages: () => {}, contextMenu: () => {},
      confirm: async () => true, closing: () => {}, show: () => {}, quit: () => {}, dev: false, dispose: () => {},
    }))
    const recording = defineModule({
      id: 'recording',
      setup(ctx) {
        let state: 'idle' | 'recording' = 'idle'
        ctx.provide('recording', {
          busy: () => false, state: () => ({ state, noteId: null, startedAt: null }),
          start: async (noteId) => { state = 'recording'; started.push(noteId); ctx.bus.emit('recording.started', { noteId }) },
          pause: async () => {}, resume: async () => {}, stop: async () => { state = 'idle' },
          segments: () => [], quietMs: () => null, holdWhile: () => undefined, goOn: () => undefined, undoable: () => new Set<string>(),
        })
      },
    })
    const appSettings = defineModule({ id: 'app', settings: { 'app.language': z.string().default('system') }, setup() {} })
    t = testHost([desktop, appSettings, notesModule, oauthModule, recording, calendarModule({ now: () => now, http: async () => new Response(feed) })])
    await t.host.start()
    await t.client(calendarContract).addLink({ url: 'webcal://exemplo.com.br/agenda.ics' })
    const before = t.host.db.get<{ id: string }>(`SELECT id FROM events WHERE title = 'Anterior'`)!
    await t.client(calendarContract).openNote({ eventId: before.id })
  })
  afterEach(() => t.dispose())
  const recorded = () => t.host.ctx('test').use('notes').get(started[0]!).title

  it('joins the next meeting from a recording started without one', async () => {
    const { id } = t.host.ctx('test').use('notes').create({})
    t.host.bus.emit('recording.started', { noteId: id })
    expect(t.host.ctx('test').use('notes').get(id).title).toBe('Seguinte')
  })

  it('joins the next meeting from the tray', async () => {
    tray.find((i) => i.label === 'Iniciar gravação')!.click!()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    expect(recorded()).toBe('Seguinte')
  })

  it('joins the next meeting from the shortcut', async () => {
    await t.host.ctx('test').use('desktop').toggleRecording()
    expect(recorded()).toBe('Seguinte')
  })
})
