import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { notificationsContract } from '@shared/contracts/notifications'
import type { CalendarEvent } from '@shared/types'
import { defineModule, type MainModule } from '@main/core/module'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { keeper } from '@main/modules/notifications/keep'
import { isQuiet } from '@main/core/quiet-hours'
import { isMeeting, notificationsModule, type Notice } from '@main/modules/notifications/notifications'
import { testHost } from './helpers'

const at = (h: number, m = 0): number => new Date(2026, 2, 10, h, m).getTime()
const event = (id: string, startsAt: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, title: 'Revisão', startsAt, endsAt: startsAt + 3_600_000, accountId: 'a', calendarId: 'c', allDay: false, location: null, joinUrl: 'https://meet.example/x', description: '', seriesId: null, status: 'confirmed', attendees: [], ...extra,
})

let t: ReturnType<typeof testHost>

function setup(extra: MainModule[] = []) {
  const shown: Notice[] = []
  const opened: string[] = []
  let now = at(9, 59)
  const state = { recording: 'idle', locked: false, screenLocked: false, noteId: null as string | null, inFront: false }
  let events: CalendarEvent[] = []
  const desktop = { show: vi.fn(), openEvent: vi.fn(() => null), record: vi.fn(async () => {}) }
  const others = defineModule({
    id: 'others',
    settings: { 'app.language': z.string().default('pt-BR') },
    setup(ctx) {
      ctx.provide('calendar', { upcoming: () => events, event: () => null, current: () => null })
      ctx.provide('desktop', desktop as never)
      if (!extra.length) ctx.provide('recording', { state: () => ({ state: state.recording, noteId: state.noteId, startedAt: null }) } as never)
      ctx.provide('privacy' as never, { locked: () => state.locked } as never)
    },
  })
  t = testHost([notificationsModule(() => ({ show: (n) => { shown.push(n); return true }, openUrl: (u) => { opened.push(u) }, screenLocked: () => state.screenLocked, inFront: () => state.inFront, locale: () => 'pt-BR', now: () => now })), others, notes, ...extra])
  const sync = () => t.host.ctx('test').bus.emit('calendar.synced', { accountId: 'a' })
  return { shown, opened, desktop, sync, state, bus: t.host.bus, set: (e: CalendarEvent[]) => { events = e }, clock: (ms: number) => { now = ms } }
}

describe('notification rules', () => {
  it('knows quiet hours that cross midnight', () => {
    expect(isQuiet(at(23), '22:00', '07:00')).toBe(true)
    expect(isQuiet(at(6, 59), '22:00', '07:00')).toBe(true)
    expect(isQuiet(at(7), '22:00', '07:00')).toBe(false)
    expect(isQuiet(at(12, 30), '12:00', '13:00')).toBe(true)
  })
  it('reminds only of meetings with a link or other people', () => {
    expect(isMeeting(event('a', 0))).toBe(true)
    expect(isMeeting(event('b', 0, { joinUrl: null }))).toBe(false)
    expect(isMeeting(event('c', 0, { allDay: true }))).toBe(false)
    expect(isMeeting(event('d', 0, { attendees: [{ name: null, email: 'eu@example.com', self: true, organizer: false, response: 'declined' }] }))).toBe(false)
  })
})

describe('notifications', () => {
  afterEach(() => t.dispose())
  it('waits while a backup is being restored, then reminds', async () => {
    const n = setup()
    vi.useFakeTimers()
    try {
      await t.host.start()
      n.set([event('soon', at(10))])
      const hold = t.host.db.hold(new Error('restoring'))
      // the timer has nobody to catch what it throws
      expect(() => vi.advanceTimersByTime(20_000)).not.toThrow()
      expect(n.shown).toHaveLength(0)
      hold.release()
      vi.advanceTimersByTime(20_000)
      expect(n.shown).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
  it('reminds once, shortly before the start, and records on request', async () => {
    const n = setup()
    n.set([event('soon', at(10)), event('later', at(11)), event('long-ago', at(9, 30))])
    n.sync()
    n.sync()
    expect(n.shown).toHaveLength(1)
    expect(n.shown[0]).toMatchObject({ title: 'Revisão', body: 'Começa em 1 minuto' })
    n.shown[0]!.actions[0]!.run()
    await vi.waitFor(() => expect(n.desktop.record).toHaveBeenCalledWith('soon'))
    expect(n.opened).toEqual(['https://meet.example/x'])
  })
  it('reminds again when the meeting is moved, and never in quiet hours', () => {
    const n = setup()
    n.set([event('soon', at(10))]); n.sync()
    n.clock(at(10, 59)); n.set([event('soon', at(11))]); n.sync()
    expect(n.shown).toHaveLength(2)
    t.host.settings.set('notifications.quiet', true)
    t.host.settings.set('notifications.quietFrom', '11:00')
    t.host.settings.set('notifications.quietTo', '13:00')
    n.clock(at(11, 59)); n.set([event('other', at(12))]); n.sync()
    expect(n.shown).toHaveLength(2)
  })
  it('tells that someone asked to stop transcribing, without the note’s title', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create({ title: 'Assunto reservado' })
    n.bus.emit('stopLink.asked', { noteId: note.id })
    expect(n.shown.map((s) => s.title)).toEqual(['Alguém pediu para parar de transcrever'])
    expect(JSON.stringify(n.shown)).not.toContain('reservado')
  })
  it('tells about ready notes and recordings that stopped by themselves', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create({ title: 'Kickoff' })
    n.bus.emit('note.enhanced', { id: note.id })
    // the person's own doing: pressing stop or "Finish", trashing the note, quitting, erasing everything
    for (const reason of ['user', 'trashed', 'interrupted', 'quit', 'erase']) n.bus.emit('recording.stopped', { noteId: note.id, reason })
    expect(n.shown).toHaveLength(1)
    n.bus.emit('recording.stopped', { noteId: note.id, reason: 'silence' })
    expect(n.shown.map((x) => [x.title, x.body])).toEqual([['Notas prontas', 'Kickoff'], ['A gravação parou', 'Kickoff']])
    for (const reason of ['call-ended', 'sleep', 'error']) n.bus.emit('recording.stopped', { noteId: note.id, reason })
    expect(n.shown).toHaveLength(5)
    t.host.settings.set('notifications.notesReady', false)
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown).toHaveLength(5)
  })
  it('tells about an automation that could not send, without the note, and not in quiet hours', () => {
    const n = setup()
    const fail = () => n.bus.emit('automation.failed', { id: 'r1', name: 'Para o CRM', recording: false })
    fail()
    expect(n.shown.map((x) => [x.title, x.body])).toEqual([['Uma automação não conseguiu enviar', 'Para o CRM. Abra o Açaí para ver o motivo.']])
    n.shown[0]!.click()
    n.state.locked = true
    fail()
    expect(n.shown[1]!.body).toBe('Abra o Açaí para ver o motivo.')
    t.host.settings.set('notifications.quiet', true)
    n.clock(at(23))
    fail()
    t.host.settings.set('notifications.quiet', false)
    t.host.settings.set('notifications.automationFailed', false)
    fail()
    expect(n.shown).toHaveLength(2)
  })
  it('says nothing when the person ends a real recording, by stopping it or trashing its note', async () => {
    const n = setup([recording])
    await t.host.start()
    const use = t.host.ctx('test').use
    const stopped: string[] = []
    n.bus.on('recording.stopped', ({ reason }) => { stopped.push(reason) })
    const first = use('notes').create()
    await use('recording').start(first.id)
    await use('recording').stop('user')
    const second = use('notes').create()
    await use('recording').start(second.id)
    use('notes').trash([second.id])
    await vi.waitFor(() => expect(stopped).toEqual(['user', 'trashed']))
    expect(n.shown).toEqual([])
  })
  it('looks again by itself every few seconds', async () => {
    vi.useFakeTimers()
    try {
      const n = setup()
      await t.host.start()
      n.set([event('soon', at(10))])
      vi.advanceTimersByTime(20_000)
      expect(n.shown).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
  it('says only that another meeting is due while one is being recorded, and nothing about that one', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create({ eventId: 'now' })
    n.state.recording = 'recording'
    n.state.noteId = note.id
    n.set([event('now', at(10)), event('next', at(10), { title: 'Demissões' })]); n.sync()
    expect(n.shown.map((x) => [x.title, x.actions.map((a) => a.label)])).toEqual([['Reunião', ['Abrir a nota']]])
  })
  it('holds everything back while paused, and speaks again afterwards', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create()
    const notices = t.host.ctx('test').use('notices')
    notices.pause(at(11))
    expect(notices.pausedUntil()).toBe(at(11))
    n.set([event('soon', at(10, 30))]); n.clock(at(10, 29)); n.sync()
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown).toHaveLength(0)
    n.clock(at(11))
    expect(notices.pausedUntil()).toBeNull()
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown).toHaveLength(1)
    notices.pause(at(12))
    notices.pause(null)
    expect(notices.pausedUntil()).toBeNull()
  })
  it('lets what concerns a recording through a pause, and through quiet hours without a sound', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create()
    t.host.ctx('test').use('notices').pause(at(11))
    for (const reason of ['silence', 'call-ended', 'sleep', 'error']) n.bus.emit('recording.stopped', { noteId: note.id, reason })
    n.bus.emit('recording.problem', { noteId: note.id, side: 'mic' })
    const untold = () => { n.bus.emit('automation.failed', { id: 'r1', name: 'Aviso no canal', recording: true }); n.bus.emit('automation.failed', { id: 'r2', name: 'Para o CRM', recording: false }) }
    expect(n.shown.map((x) => x.silent)).toEqual([false, false, false, false, false])
    untold()
    expect(n.shown.splice(5).map((x) => [x.body, x.silent])).toEqual([['Aviso no canal. Abra o Açaí para ver o motivo.', false]])
    t.host.settings.set('notifications.quiet', true)
    t.host.settings.set('notifications.quietFrom', '09:00'); t.host.settings.set('notifications.quietTo', '12:00')
    n.bus.emit('recording.stopped', { noteId: note.id, reason: 'silence' })
    n.bus.emit('recording.problem', { noteId: note.id, side: 'system' })
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown.slice(5).map((x) => [x.title, x.silent])).toEqual([['A gravação parou', true], ['O som do computador não está sendo gravado', true]])
    untold()
    expect(n.shown.slice(7).map((x) => [x.body, x.silent])).toEqual([['Aviso no canal. Abra o Açaí para ver o motivo.', true]])
    t.host.settings.set('notifications.automationFailed', false)
    untold()
    expect(n.shown).toHaveLength(8)
  })
  it('tells of lost sound only when the window is not in front, and once while it comes and goes', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create()
    const problem = (side: 'mic' | 'system') => n.bus.emit('recording.problem', { noteId: note.id, side })
    n.state.inFront = true
    problem('mic')
    expect(n.shown).toHaveLength(0)
    n.state.inFront = false
    problem('mic'); problem('mic'); n.clock(at(10, 3)); problem('mic')
    expect(n.shown.map((x) => x.title)).toEqual(['O microfone não está sendo gravado'])
    problem('system'); n.clock(at(10, 10)); problem('mic')
    expect(n.shown).toHaveLength(3)
  })
  it('drops a pause that no pause could have set, so it does not come back later', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create()
    const notices = t.host.ctx('test').use('notices')
    t.host.settings.set('notifications.pausedUntil', at(10) + 40 * 3_600_000)
    expect(notices.pausedUntil()).toBeNull()
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown).toHaveLength(1)
    n.sync()
    expect(t.host.settings.get('notifications.pausedUntil')).toBeNull()
  })
  it('says at once that a meeting about to start will not be announced, unless it already was', () => {
    const n = setup()
    const notices = t.host.ctx('test').use('notices')
    n.set([event('far', at(10, 30)), event('soon', at(10, 9), { title: 'Demissões' })])
    notices.pause(at(11))
    expect(n.shown.map((x) => `${x.title}: ${x.body}`)).toEqual(['Avisos pausados: Uma reunião começa em 10 minutos e não vai ser avisada.'])
    notices.pause(null)
    n.set([event('next', at(10))]); n.sync()
    notices.pause(at(11))
    expect(n.shown).toHaveLength(2)
  })
  it('keeps titles off the lock screen of the computer', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create({ title: 'Salários' })
    n.state.screenLocked = true
    n.set([event('soon', at(10), { title: 'Demissões' })]); n.sync()
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown.map((x) => `${x.title} ${x.body}`).join(' ')).not.toMatch(/Salários|Demissões/)
    expect(n.shown).toHaveLength(2)
  })
  it('keeps titles off the screen while the app is locked', () => {
    const n = setup()
    const note = t.host.ctx('test').use('notes').create({ title: 'Salários' })
    n.state.locked = true
    n.set([event('soon', at(10), { title: 'Demissões' })]); n.sync()
    n.bus.emit('note.enhanced', { id: note.id })
    expect(n.shown.map((x) => `${x.title} ${x.body}`).join(' ')).not.toMatch(/Salários|Demissões/)
    expect(n.shown).toHaveLength(2)
  })
  it('never opens a join link that is not a web address', async () => {
    const n = setup()
    n.set([event('soon', at(10), { joinUrl: 'file:///c:/x.exe' })]); n.sync()
    n.shown[0]!.actions[0]!.run()
    await vi.waitFor(() => expect(n.desktop.record).toHaveBeenCalled())
    expect(n.opened).toEqual([])
  })
  it('can be tried from settings', async () => {
    setup()
    expect(await t.client(notificationsContract).test()).toEqual({ shown: true })
  })
})

describe('shown toasts', () => {
  it('are held while they can still be clicked, up to a limit', () => {
    const alive = keeper<string>(2)
    alive.add('a')
    alive.closed('a', 'timedOut')
    expect(alive.has('a')).toBe(true)
    alive.closed('a', 'userCanceled')
    expect(alive.has('a')).toBe(false)
    alive.add('b'); alive.add('c'); alive.add('d')
    expect([alive.has('b'), alive.has('c'), alive.has('d')]).toEqual([false, true, true])
    alive.used('c')
    expect(alive.has('c')).toBe(false)
  })
})
