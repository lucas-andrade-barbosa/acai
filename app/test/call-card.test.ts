import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { callsModule, CARD_MS, DRAWN_MS, GUARD_MS, LINGER_MS, serviceOf, type CallPorts } from '@main/modules/calls/calls'
import { corner } from '@main/modules/calls/card'
import type { MicUser } from '@main/modules/calls/mic-use'
import { Db } from '@main/core/db'
import { defineModule } from '@main/core/module'
import { callsContract, type CallCardView, type CardButton } from '@shared/contracts/calls'
import type { CalendarEvent } from '@shared/types'
import { testHost } from './helpers'

vi.mock('electron', () => ({}))
vi.mock('@main/core/window', () => ({ quiet: true }))

type Asked = Parameters<CallPorts['ask']>[0]
const TIMES = { everyMs: 3000, calmMs: 5000, restMs: 15_000, slowMs: 300_000, sureMs: 4000, browserMs: 6000, messagesMs: 15_000, againMs: 60_000, awayMs: 180_000, silentMs: 120_000 }

describe('the card about a call', () => {
  let t: ReturnType<typeof testHost>, users: MicUser[], looks: number, asked: Asked[], notes: Set<Asked>, state: 'idle' | 'recording', locked: boolean, paths: (string | undefined)[], copied: string[]
  let whole: boolean, can: boolean, up: boolean, shown: number | null, over: boolean, reader: boolean, resting: boolean, event: Partial<CalendarEvent> | null
  const calls = () => t.client(callsContract)
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const uses = (...apps: string[]) => { users = apps.map((app) => ({ app, since: Date.now() })) }
  const press = (button: CardButton) => calls().cardPressed({ button })
  /** drawn, and in sight for long enough to be pressed */
  const draw = async () => { await calls().cardFits({ height: 150 }); await wait(GUARD_MS) }
  const last = <T>(name: string): T | undefined => t.sent.filter((s) => s.channel === `calls:${name}`).at(-1)?.payload as T | undefined
  /** the card is up and drawn */
  const offered = async (app = 'discord.exe') => { uses(app); for (let i = 0; i < 200 && !up; i++) await wait(100); await draw(); expect([up, shown]).toEqual([true, 150]) }
  const setting = (key: string, value: unknown) => t.host.settings.set(key, value)
  const boot = async (enabled: boolean) => {
    t = testHost([
      defineModule({ id: 'recording', settings: { 'recording.enabled': z.boolean().default(enabled), 'recording.silence': z.number().default(10), 'recording.keepSound': z.boolean().default(false) }, setup(ctx) {
        ctx.provide('recording', { state: () => ({ state, noteId: null, startedAt: null }), quietMs: () => 0, holdWhile() {}, goOn() {}, stop: async () => { state = 'idle'; ctx.bus.emit('recording.stopped', { noteId: 'n', reason: 'user' }) } } as never)
      } }),
      defineModule({ id: 'desktop', setup(ctx) { ctx.provide('desktop', { show: (path?: string) => { paths.push(path) }, record: async () => { state = 'recording'; ctx.bus.emit('recording.started', { noteId: 'n' }) } } as never) } }),
      defineModule({ id: 'privacy', settings: { 'privacy.consentPt': z.string().default('') }, setup(ctx) { ctx.provide('privacy' as never, { locked: () => locked } as never) } }),
      defineModule({ id: 'calendar', setup(ctx) { ctx.provide('calendar', { current: () => event } as never) } }),
      defineModule({ id: 'notifications', settings: { 'notifications.quiet': z.boolean().default(false), 'notifications.quietFrom': z.string().default('13:00'), 'notifications.quietTo': z.string().default('15:00'), 'notifications.pausedUntil': z.number().nullable().default(null) }, setup() {} }),
      callsModule(() => ({
        users: async () => { looks++; return { users, whole } }, ask: (q) => { asked.push(q); notes.add(q); return () => { notes.delete(q) } },
        card: { open: () => { up = can; return can }, fits: (height) => { shown = height }, close: () => { up = false; shown = null }, pointed: () => over },
        reader: () => reader, resting: () => resting, copy: (text) => { copied.push(text) }, locale: () => 'pt-BR', bootedAt: () => 0, now: () => Date.now(), times: TIMES,
      })),
    ], { fake: false })
    await t.host.start()
  }
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 14) })
    users = []; looks = 0; asked = []; notes = new Set(); state = 'idle'; locked = false; paths = []; copied = []; whole = true; can = true; up = false; shown = null; over = false; reader = false; resting = false; event = null
    await boot(true)
  })
  afterEach(async () => { await t.dispose(); vi.useRealTimers() })

  it('comes instead of a notification, is shown once it is drawn, and records on a yes', async () => {
    uses('discord.exe'); await wait(5000)
    expect([up, shown, asked.length]).toEqual([true, null, 0])
    expect(await calls().card()).toEqual({ kind: 'record', app: 'Discord', copies: false })
    await draw()
    expect(shown).toBe(150)
    await press('yes')
    expect([state, up, last('question')]).toEqual(['recording', false, null])
  })
  it('is quick: seconds for a program made for calls, longer where people also dictate or send voice messages', async () => {
    const after = async (app: string) => {
      uses(app)
      const from = Date.now()
      while (!up && Date.now() - from < 60_000) await wait(100)
      const took = Date.now() - from
      await press('no'); users = []; await wait(200_000)
      return took
    }
    expect(await after('zoom.exe')).toBeLessThanOrEqual(4500)
    expect(await after('discord.exe')).toBeLessThanOrEqual(4500)
    const browser = await after('chrome.exe')
    expect(browser).toBeGreaterThan(5900); expect(browser).toBeLessThanOrEqual(6500)
    const messages = await after('5319275a.whatsappdesktop_cv1g1gvanyjgm')
    expect(messages).toBeGreaterThan(14_900); expect(messages).toBeLessThanOrEqual(15_500)
    event = { title: 'Revisão', startsAt: Date.now() - 60_000, endsAt: Date.now() + 1_800_000, joinUrl: 'https://meet.google.com/abc-defg-hij' }
    expect(await after('chrome.exe')).toBeLessThanOrEqual(4500)
  })
  it('does not come for a moment with the microphone, however often', async () => {
    for (let i = 0; i < 20; i++) { uses('zoom.exe'); await wait(3500); users = []; await wait(1500); uses('whatsapp.exe'); await wait(12_000); users = []; await wait(3000); uses('chrome.exe'); await wait(5000); users = []; await wait(3000) }
    expect([up, asked.length, last('question')]).toEqual([false, 0, undefined])
  })
  it('looks only every few seconds while nothing happens, and less during a call', async () => {
    await wait(60_000)
    expect(looks).toBeLessThanOrEqual(21)
    resting = true; looks = 0; await wait(60_000)
    expect(looks).toBeLessThanOrEqual(5)
    resting = false; await wait(15_000)
    await offered(); await press('no'); looks = 0; await wait(60_000)
    expect(looks).toBeLessThanOrEqual(13)
  })
  /** away from the microphone for so long, and back in it for long enough to be asked about; the card is gone again by then, its question is not */
  const mute = async (ms: number, app = 'discord.exe') => { users = []; await wait(ms); uses(app); await wait(40_000) }
  it('a no holds for that call, wherever it is said and however often the person mutes', async () => {
    const no: Record<string, () => unknown> = {
      card: async () => { await draw(); await press('no') },
      window: () => calls().answer({ kind: 'record', app: 'Discord', yes: false }),
      'button of the notification': () => asked.at(-1)!.actions.find((a) => a.label === 'Não')!.run(),
      'notification closed by the person': () => asked.at(-1)!.no(),
    }
    for (const [where, say] of Object.entries(no)) {
      can = !where.includes('notification'); asked = []
      uses('discord.exe'); await wait(5000)
      expect([where, last('question')]).toMatchObject([where, { app: 'Discord' }])
      await say(); await wait(0)
      expect([where, up, last('question')]).toEqual([where, false, null])
      const before = asked.length
      for (let i = 0; i < 15; i++) {
        await mute(i % 2 ? 120_000 : 65_000)
        expect([where, i, up, asked.length, last('question')]).toEqual([where, i, false, before, null])
      }
      // that call is over, and the next one is asked about
      users = []; await wait(190_000)
    }
  })
  it('after a no, asks again once the program was away for three minutes', async () => {
    await offered(); await press('no')
    await mute(170_000); expect(last('question')).toBeNull()
    users = []; await wait(190_000); await offered(); await press('no')
    // the no to this one holds as well
    await mute(120_000); expect(last('question')).toBeNull()
    // and none of them for the call after it, whose question gets no answer
    users = []; await wait(190_000); await offered(); await wait(CARD_MS + 1000); expect(up).toBe(false)
    users = []; await wait(90_000); await offered()
  })
  it('a question that got no answer is asked again for the next call after little more than a minute', async () => {
    await offered(); await wait(CARD_MS + 1000)
    expect(up).toBe(false)
    users = []; await wait(50_000); uses('discord.exe'); await wait(10_000)
    expect(up).toBe(false)
    users = []; await wait(90_000); await offered()
  })
  it('stays while Windows hands over only part of the list, where the program may be missing', async () => {
    await offered()
    whole = false; users = []; await wait(9000)
    expect(up).toBe(true)
    whole = true; await wait(6000)
    expect(up).toBe(false)
  })
  it('a call that is recorded is over only after longer, and takes no other for itself meanwhile', async () => {
    const over: string[] = []
    t.host.bus.on('call.ended', ({ app }) => { over.push(app) })
    await offered(); await press('yes')
    users = []; await wait(100_000); uses('discord.exe'); await wait(60_000)
    expect([over, up, state]).toEqual([[], false, 'recording'])
    users = []; await wait(200_000)
    expect(over).toEqual(['Discord'])
  })
  it('takes no press that was meant for what is under it', async () => {
    uses('discord.exe'); while (!up) await wait(100)
    await calls().cardFits({ height: 150 })
    await press('yes'); await wait(GUARD_MS - 100); await press('yes'); await press('never')
    expect([state, up, t.host.settings.get('calls.silenced')]).toEqual(['idle', true, []])
    await wait(200); await press('never')
    // the second press of a double click is no wish to undo it
    await calls().cardFits({ height: 100 }); await press('undo')
    expect(t.host.settings.get('calls.silenced')).toEqual(['Discord'])
  })
  it('goes as soon as the person hangs up, and comes back for the rest of its time after a moment without the microphone', async () => {
    await offered(); over = true; users = []; await wait(6000)
    expect([up, (await calls().state()).question]).toEqual([false, { kind: 'record', app: 'Discord' }])
    over = false; uses('discord.exe'); await wait(6000)
    expect(up).toBe(true)
    await draw(); await wait(CARD_MS - 5000)
    expect(up).toBe(true)
    await wait(6000)
    expect(up).toBe(false)
    // its time was up: another moment does not bring it again
    users = []; await wait(20_000); uses('discord.exe'); await wait(30_000)
    expect([up, asked.length]).toEqual([false, 0])
    // answered in the window meanwhile
    users = []; await wait(70_000); await offered(); users = []; await wait(6000)
    await calls().answer({ kind: 'record', app: 'Discord', yes: false }); uses('discord.exe'); await wait(30_000)
    expect(up).toBe(false)
  })
  it('goes away by itself, and the question stays in the window', async () => {
    await offered(); await wait(CARD_MS - 1000)
    expect(up).toBe(true)
    await wait(1500)
    expect(up).toBe(false)
    expect((await calls().state()).question).toEqual({ kind: 'record', app: 'Discord' })
    expect(asked).toHaveLength(0)
  })
  it('stays under the pointer, and for a moment after it', async () => {
    await offered(); await wait(CARD_MS - 1000); over = true; await wait(300_000)
    expect(up).toBe(true)
    over = false; await wait(LINGER_MS - 1000)
    expect(up).toBe(true)
    await wait(1500)
    expect(up).toBe(false)
  })
  it('gives its place to a notification when it cannot be made, or is not drawn', async () => {
    can = false; uses('discord.exe'); await wait(5000)
    expect(asked.map((q) => q.title)).toEqual(['Você está em uma chamada no Discord?'])
    asked[0]!.no(); users = []; await wait(200_000)
    can = true; uses('zoom.exe'); await wait(5000)
    expect([up, asked.length]).toEqual([true, 1])
    await wait(DRAWN_MS)
    expect([up, asked.length, notes.size]).toEqual([false, 2, 1])
    // drawn too late: the notification has it
    await draw()
    expect(shown).toBeNull()
    asked[1]!.actions[0]!.run(); await wait(0)
    expect(state).toBe('recording')
  })
  it('comes together with a silent notification for whoever uses a screen reader, and one answer ends both', async () => {
    reader = true; await offered()
    expect([asked.length, asked[0]!.silent, notes.size]).toEqual([1, true, 1])
    await press('no')
    expect([up, notes.size]).toEqual([false, 0])
  })
  it('does not come in the quiet hours or during a pause', async () => {
    setting('notifications.quiet', true); uses('discord.exe'); await wait(20_000)
    expect([up, asked.length, last('question')]).toEqual([false, 0, { kind: 'record', app: 'Discord' }])
    users = []; await wait(200_000)
    setting('notifications.quiet', false); setting('notifications.pausedUntil', Date.now() + 3_600_000)
    uses('discord.exe'); await wait(20_000)
    expect([up, asked.length]).toEqual([false, 0])
  })
  it('silences a program, and undoes it', async () => {
    await offered(); await press('never')
    expect(t.host.settings.get('calls.silenced')).toEqual(['Discord'])
    expect(await calls().card()).toEqual({ kind: 'silenced', app: 'Discord' })
    await draw(); await press('undo')
    expect([up, t.host.settings.get('calls.silenced')]).toEqual([false, []])
    users = []; await wait(200_000); await offered(); await press('never'); await draw(); await wait(LINGER_MS + 1000)
    expect([up, t.host.settings.get('calls.silenced')]).toEqual([false, ['Discord']])
  })
  it('leads to the settings, and copies the notice with the yes when that is wanted', async () => {
    await offered(); await press('settings')
    expect([up, paths]).toEqual([false, ['/settings/audio']])
    expect((await calls().state()).question?.app).toBe('Discord')
    await press('no'); await calls().answer({ kind: 'record', app: 'Discord', yes: false }); users = []; await wait(200_000)
    setting('calls.notice', true); await offered()
    expect(await calls().card()).toMatchObject({ copies: true })
    await press('copy'); await wait(0)
    expect([state, copied.length]).toEqual(['recording', 1])
  })
  it('is away before the recording icon can come, however the recording was started', async () => {
    const card: boolean[] = []
    t.host.bus.on('recording.started', () => { card.push(up) })
    await offered(); await press('yes')
    expect(card).toEqual([false])
    await t.host.ctx('test').use('recording').stop('user'); users = []; await wait(200_000)
    await offered(); await press('never'); await draw()
    t.host.bus.emit('recording.started', { noteId: 'n' })
    expect(up).toBe(false)
  })
  it('goes with its call, and when calls are no longer to be noticed', async () => {
    await offered(); users = []; await calls().cardFits({ height: 160 }); over = true; await wait(200_000)
    expect([up, last('question')]).toEqual([false, null])
    over = false; await offered(); setting('calls.watch', false)
    expect([up, last('question')]).toEqual([false, null])
    const before = looks
    await wait(60_000)
    expect(looks).toBe(before)
  })

  describe('of a meeting', () => {
    beforeEach(() => { event = { title: 'Kickoff', startsAt: Date.now() - 60_000, endsAt: Date.now() + 1_800_000, joinUrl: 'https://meet.google.com/abc-defg-hij' } })
    it('says which, but not while the app is locked', async () => {
      await offered('chrome.exe')
      expect(await calls().card()).toEqual({ kind: 'record', app: 'Chrome', copies: false, meeting: { service: 'Google Meet', title: 'Kickoff' } })
      expect((await calls().state()).question).toEqual({ kind: 'record', app: 'Chrome', meeting: { service: 'Google Meet', title: 'Kickoff' } })
      locked = true; t.host.bus.emit('privacy.lockChanged', { locked: true })
      expect(last<CallCardView>('card')).toMatchObject({ meeting: { service: 'Google Meet', title: '' } })
      expect(last('question')).toMatchObject({ meeting: { title: '' } })
      t.sent.length = 0
      users = []; await wait(200_000); await offered('msedge.exe')
      expect(JSON.stringify(t.sent)).not.toContain('Kickoff')
    })
    it('that follows another in the same program is asked about too, however short the gap', async () => {
      for (const [i, gap] of [10_000, 40_000, 2000].entries()) {
        await offered('chrome.exe'); await press('no')
        // the first one again, after a moment
        users = []; await wait(gap); uses('chrome.exe'); await wait(30_000)
        expect(up).toBe(false)
        users = []; await wait(gap)
        event = { ...event, title: `Seguinte ${i}`, startsAt: Date.now() - 1000, endsAt: Date.now() + 1_800_000 }
        await offered('chrome.exe')
        expect(await calls().card()).toMatchObject({ meeting: { title: `Seguinte ${i}` } })
        await press('no'); users = []; await wait(190_000)
      }
    })
    it('is asked about after a no to the one before it, once the calendar has moved on', async () => {
      await offered('chrome.exe'); await press('no')
      for (let i = 0; i < 15; i++) { await mute(i % 2 ? 120_000 : 65_000, 'chrome.exe'); expect([i, last('question')]).toEqual([i, null]) }
      event = { ...event, title: 'Seguinte', startsAt: Date.now() - 1000, endsAt: Date.now() + 1_800_000 }
      users = []; await wait(5000); await offered('chrome.exe')
      expect(await calls().card()).toMatchObject({ meeting: { title: 'Seguinte' } })
    })
    it('takes the place of an open question about the one before, also when both have the same title', async () => {
      await offered('chrome.exe'); await wait(CARD_MS + 1000)
      event = { ...event, startsAt: Date.now(), title: 'Kickoff 2' }; uses('chrome.exe'); await wait(6000)
      expect((await calls().state()).question).toMatchObject({ meeting: { title: 'Kickoff 2' } })
      await draw(); await press('no')
      event = { ...event, startsAt: Date.now() + 60_000 }; await wait(60_000); expect(up).toBe(false)
      uses('chrome.exe'); await wait(6000)
      expect(up).toBe(true)
    })
    it('does not cut the recording of the one before it', async () => {
      const over: string[] = []
      t.host.bus.on('call.ended', ({ app }) => { over.push(app) })
      await offered('chrome.exe'); await press('yes')
      event = { ...event, title: 'Outra', startsAt: Date.now() }; users = []; await wait(10_000); uses('chrome.exe'); await wait(30_000)
      expect([state, up, last('question'), over]).toEqual(['recording', false, null, []])
    })
    it('never puts its title in a notification', async () => {
      can = false; uses('chrome.exe'); await wait(5000)
      expect(asked[0]!.title).toBe('Você está em uma chamada no Google Meet?')
      expect(JSON.stringify(asked)).not.toContain('Kickoff')
    })
    it('is not guessed for another program, another time or another kind of link', async () => {
      await offered('discord.exe')
      expect(await calls().card()).not.toHaveProperty('meeting')
      await press('no'); users = []; await wait(200_000)
      event = { ...event, startsAt: Date.now() + 1_200_000 }; await offered('chrome.exe')
      expect(await calls().card()).not.toHaveProperty('meeting')
    })
    it('knows the services by their address', () => {
      expect(['https://meet.google.com/a', 'https://teams.live.com/meet/1', 'https://empresa.zoom.us/j/1', 'https://zoom.us.evil.test/j/1', 'https://whereby.com/x', 'nada', null].map((u) => serviceOf(u, 'Chrome'))).toEqual(['Google Meet', 'Microsoft Teams', 'Zoom', null, null, null, null])
      expect([serviceOf('https://zoom.us/j/1', 'Zoom'), serviceOf('https://zoom.us/j/1', 'Discord'), serviceOf('https://meet.google.com/a', 'Zoom')]).toEqual(['Zoom', null, null])
    })
  })

  describe('while recording was never turned on', () => {
    beforeEach(async () => { await t.dispose(); await boot(false) })
    it('asks, and a yes explains and records nothing until the person turns it on', async () => {
      await offered()
      expect(await calls().card()).toMatchObject({ setup: true })
      await press('yes')
      expect([state, up, last('setup'), paths]).toEqual(['idle', false, { app: 'Discord' }, ['/']])
      expect(t.host.settings.get('recording.enabled')).toBe(false)
      setting('recording.enabled', true)
      expect((await calls().state()).question).toEqual({ kind: 'record', app: 'Discord' })
      await calls().answer({ kind: 'record', app: 'Discord', yes: true })
      expect(state).toBe('recording')
    })
    it('waits for the lock first', async () => {
      locked = true; await offered(); await press('yes')
      expect(last('setup')).toBeUndefined()
      locked = false; t.host.bus.emit('privacy.lockChanged', { locked: false }); await wait(0)
      expect([state, last('setup')]).toEqual(['idle', { app: 'Discord' }])
    })
    it('takes a no, copies no notice of a recording that did not begin, and can be told not to ask', async () => {
      setting('calls.notice', true)
      await offered(); await press('copy'); await wait(0)
      expect(copied).toEqual([])
      await calls().answer({ kind: 'record', app: 'Discord', yes: false }); await wait(60_000)
      expect(up).toBe(false)
      users = []; await wait(200_000); setting('calls.whileOff', false); looks = 0
      uses('zoom.exe'); await wait(60_000)
      expect([up, looks]).toEqual([false, 0])
    })
    it('does not ask again once the person tried recording and turned it off', async () => {
      setting('recording.enabled', true); setting('recording.enabled', false)
      expect(t.host.settings.get('calls.whileOff')).toBe(false)
      uses('zoom.exe'); await wait(60_000)
      expect(up).toBe(false)
    })
  })
})

it('whoever had turned recording off before the update is not asked, and nobody else’s choice is changed', () => {
  const stored = (settings: Record<string, string>): string | undefined => {
    const db = new Db(':memory:')
    for (const [key, value] of Object.entries(settings)) db.run('INSERT INTO settings (key, value) VALUES (:key, :value)', { key, value })
    db.migrate(callsModule(() => { throw new Error('not started') }).migrations!)
    const row = db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'calls.whileOff'")
    db.close()
    return row?.value
  }
  expect(stored({ 'recording.enabled': 'false' })).toBe('false')
  expect(stored({ 'recording.enabled': 'false', 'calls.whileOff': 'true' })).toBe('true')
  expect(stored({ 'recording.enabled': 'true' })).toBeUndefined()
  // never chosen, as the first steps leave it
  expect(stored({})).toBeUndefined()
})

it('sits in the top right corner of the screen in use, whole', () => {
  // whole dots at 125%, whatever the page measured
  expect(corner({ x: 0, y: 0, width: 1537, height: 825 }, 344, 151)).toEqual({ x: 1176, y: 16, width: 344, height: 152 })
  expect(corner({ x: 0, y: 0, width: 1920, height: 1040 }, 344, 150)).toEqual({ x: 1560, y: 16, width: 344, height: 152 })
  expect(corner({ x: -1280, y: 200, width: 1280, height: 720 }, 344, 150)).toEqual({ x: -360, y: 216, width: 344, height: 152 })
  expect(corner({ x: 0, y: 0, width: 300, height: 140 }, 344, 150)).toEqual({ x: 0, y: 0, width: 300, height: 140 })
})
it('covers none of the app’s other small windows', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 }, icon = { x: 1868, y: 16, width: 44, height: 72 }
  const over = (a: { x: number; y: number; width: number; height: number }, b: typeof a) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  expect(corner(area, 344, 152, [icon])).toEqual({ x: 1560, y: 96, width: 344, height: 152 })
  // where the icon is unless the person moved it
  expect(corner(area, 344, 152, [{ ...icon, y: 484 }])).toEqual({ x: 1560, y: 16, width: 344, height: 152 })
  for (let y = 0; y <= 968; y += 44) for (let x = 1500; x <= 1876; x += 47) expect(over(corner(area, 344, 190, [{ ...icon, x, y }]), { ...icon, x, y })).toBe(false)
  // on a screen too low for both one above the other
  expect(corner({ x: 0, y: 0, width: 1280, height: 230 }, 344, 152, [{ x: 1228, y: 80, width: 44, height: 72 }])).toEqual({ x: 876, y: 16, width: 344, height: 152 })
})
