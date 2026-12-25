import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { CalendarEvent } from '@shared/types'
import { desktopContract } from '@shared/contracts/desktop'
import { fitBounds, parseBounds } from '@main/core/bounds'
import { defineModule, type MainModule } from '@main/core/module'
import { desktopModule, type DesktopPorts } from '@main/modules/desktop/desktop'
import { adoptLoginItem, startsHidden, writeLoginItem, type AdoptApi } from '@main/modules/desktop/login'
import { appMenu, contextMenu, trayIcon, trayMenu, type ContextInfo, type Item, type TrayActions } from '@main/modules/desktop/menus'
import notes from '@main/modules/notes'
import type { RecordingState } from '@main/services'
import { testHost } from './helpers'

const screen = { x: 0, y: 0, width: 1920, height: 1040 }
const size = { width: 1200, height: 840 }

describe('window bounds', () => {
  it('centres the first window and never exceeds the work area', () => {
    expect(fitBounds(null, [screen], screen, size)).toEqual({ x: 360, y: 100, ...size })
    expect(fitBounds(null, [screen], { x: 0, y: 0, width: 1024, height: 700 }, size)).toEqual({ x: 0, y: 0, width: 1024, height: 700 })
  })
  it('keeps the remembered place, also on a second screen', () => {
    const second = { x: 1920, y: 0, width: 1280, height: 1000 }
    const saved = { x: 2000, y: 50, width: 900, height: 700 }
    expect(fitBounds(saved, [screen, second], screen, size)).toEqual(saved)
  })
  it('brings back a window whose screen is gone or whose title bar is out of reach', () => {
    for (const saved of [{ x: 4000, y: 50, width: 900, height: 700 }, { x: 100, y: -300, width: 900, height: 700 }, { x: 100, y: 1030, width: 900, height: 700 }]) {
      expect(fitBounds(saved, [screen], screen, size)).toEqual({ x: 360, y: 100, ...size })
    }
  })
  it('ignores a damaged state file', () => {
    expect(parseBounds('nonsense')).toBeNull()
    expect(parseBounds('{"x":1,"y":2,"width":"3","height":4}')).toBeNull()
    expect(parseBounds('{"x":1,"y":2,"width":3,"height":4,"maximized":true}')).toEqual({ x: 1, y: 2, width: 3, height: 4, maximized: true })
  })
})

const at = (h: number, m = 0, day = 10): number => new Date(2026, 2, day, h, m).getTime()
const event = (id: string, title: string, startsAt: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, title, startsAt, endsAt: startsAt + 3_600_000, accountId: 'a', calendarId: 'c', allDay: false, location: null, joinUrl: null, description: '', seriesId: null, status: 'confirmed', attendees: [], ...extra,
})
const actions = (): TrayActions => ({ open: vi.fn(), newNote: vi.fn(), event: vi.fn(), record: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), settings: vi.fn(), quit: vi.fn(), pauseNotices: vi.fn(), resumeNotices: vi.fn(), checkUpdates: vi.fn() })
const labels = (items: Item[]) => items.map((i) => i.label ?? '-')

describe('tray menu', () => {
  const events = [
    event('late', 'Amanhã cedo', at(9, 0, 11)), event('now', 'Planejamento & metas', at(9, 30)), event('next', 'Um título de reunião bem comprido que não cabe no menu', at(14)),
    event('done', 'Acabou', at(7)), event('day', 'Feriado', at(0), { allDay: true }), event('no', 'Cancelada', at(16), { status: 'cancelled' }),
  ]
  it('lists the running and next meetings, grouped by day', () => {
    const a = actions()
    const menu = trayMenu({ lang: 'pt-BR', now: at(10), recording: 'idle', events, hideTitles: false }, a)
    expect(labels(menu)).toEqual(['Abrir o Açaí', 'Nova nota', 'Iniciar gravação', '-', 'Agora', '09:30  Planejamento && metas', 'Hoje', '14:00  Um título de reunião bem comprido que n…', 'Amanhã', '09:00  Amanhã cedo', '-', 'Configurações', 'Sair do Açaí'])
    menu[5]!.click!()
    expect(a.event).toHaveBeenCalledWith('now')
  })
  it('shows the controls that fit the recording state', () => {
    const of = (recording: RecordingState | null) => labels(trayMenu({ lang: 'en', now: at(10), recording, events: [], hideTitles: false }, actions()))
    expect(of(null)).toEqual(['Open Açaí', 'New note', '-', 'Settings', 'Quit Açaí'])
    expect(of('recording').slice(2, 4)).toEqual(['Pause recording', 'Stop recording'])
    expect(of('paused').slice(2, 4)).toEqual(['Resume recording', 'Stop recording'])
  })
  it('pauses notices, says until when, and looks for updates', () => {
    const a = actions()
    const of = (until: number | null) => trayMenu({ lang: 'pt-BR', now: at(10), recording: null, events: [], hideTitles: false, notices: { until }, updates: true }, a)
    expect(labels(of(null)).slice(3)).toEqual(['Pausar avisos por uma hora', 'Pausar avisos até amanhã', 'Procurar atualizações', 'Configurações', 'Sair do Açaí'])
    expect(labels(of(at(11))).slice(3, 5)).toEqual(['Avisos pausados até 11:00', 'Voltar a avisar'])
    expect(labels(of(at(7, 0, 11))).slice(3, 4)).toEqual(['Avisos pausados até amanhã, 07:00'])
    vi.useFakeTimers({ now: at(10) })
    of(null)[3]!.click!()
    of(null)[4]!.click!()
    vi.useRealTimers()
    expect(vi.mocked(a.pauseNotices).mock.calls).toEqual([[at(11)], [at(7, 0, 11)]])
  })

  it('means this morning by the end of the pause in the small hours, and names a far end by its date', () => {
    const a = actions()
    const of = (now: number, until: number | null) => trayMenu({ lang: 'pt-BR', now, recording: null, events: [], hideTitles: false, notices: { until } }, a)
    expect(labels(of(at(0, 30), null))[4]).toBe('Pausar avisos até 07:00')
    vi.useFakeTimers({ now: at(0, 30) })
    of(at(0, 30), null)[4]!.click!()
    vi.useRealTimers()
    expect(a.pauseNotices).toHaveBeenCalledWith(at(7))
    expect(labels(of(at(0, 30), at(7)))[3]).toBe('Avisos pausados até 07:00')
    expect(labels(of(at(23, 30), at(0, 30, 12)))[3]).toBe('Avisos pausados até 12/03, 00:30')
  })

  it('keeps titles out while the app is locked', () => {
    const menu = trayMenu({ lang: 'en', now: at(10), recording: 'idle', events: [events[2]!], hideTitles: true }, actions())
    expect(labels(menu)).toContain('02:00 PM  Meeting')
  })
})

describe('context menu', () => {
  const info: ContextInfo = { isEditable: true, selectionText: '', misspelledWord: '', dictionarySuggestions: [], linkURL: '', editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } }
  const act = { replace: vi.fn(), addWord: vi.fn(), copyText: vi.fn() }
  it('offers spelling suggestions before the editing commands', () => {
    const menu = contextMenu('pt-BR', { ...info, misspelledWord: 'reuniao', dictionarySuggestions: ['reunião'] }, act)
    expect(labels(menu).slice(0, 3)).toEqual(['reunião', 'Adicionar ao dicionário', '-'])
    menu[0]!.click!()
    expect(act.replace).toHaveBeenCalledWith('reunião')
  })
  it('is empty on a plain area and only copies on selected text', () => {
    expect(contextMenu('en', { ...info, isEditable: false }, act)).toEqual([])
    expect(labels(contextMenu('en', { ...info, isEditable: false, selectionText: 'x' }, act))).toEqual(['Copy'])
  })
  it('only copies web and mail links', () => {
    expect(contextMenu('en', { ...info, isEditable: false, linkURL: 'file:///c:/x' }, act)).toEqual([])
  })
})

describe('the application menu', () => {
  const click = () => ({ newNote: vi.fn(), settings: vi.fn(), quit: vi.fn() })
  const roles = (items: Item[]) => items.map((i) => i.role ?? i.label ?? '-')
  it('starts with the app\'s own menu on a Mac, which holds Settings and Quit', () => {
    const a = click()
    const menu = appMenu('pt-BR', false, a, 'darwin')
    expect(labels(menu)).toEqual(['Açaí', 'Arquivo', 'Editar', 'Exibir', 'Janela'])
    const own = menu[0]!.submenu!
    expect(roles(own)).toEqual(['about', '-', 'Ajustes…', '-', 'services', '-', 'hide', 'hideOthers', 'unhide', '-', 'Sair do Açaí'])
    expect(own.map((i) => i.accelerator).filter(Boolean)).toEqual(['CmdOrCtrl+,', 'CmdOrCtrl+Q'])
    // Cmd+Q goes through the app's own way out, which asks while something is recorded
    own.at(-1)!.click!()
    expect(a.quit).toHaveBeenCalled()
    expect(roles(menu[1]!.submenu!)).toEqual(['Nova nota', '-', 'close'])
    expect(menu[4]!.role).toBe('window')
    expect(roles(menu[4]!.submenu!)).toEqual(['minimize', 'zoom', '-', 'front'])
    expect(roles(menu[2]!.submenu!)).toEqual(expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']))
  })
  it('stays as it was elsewhere', () => {
    const menu = appMenu('en', false, click(), 'win32')
    expect(labels(menu)).toEqual(['File', 'Edit', 'View', 'Window'])
    expect(roles(menu[0]!.submenu!)).toEqual(['New note', 'Settings', '-', 'close', 'Quit Açaí'])
    expect(roles(menu[3]!.submenu!)).toEqual(['minimize'])
  })
})

describe('the picture beside the clock', () => {
  it('is a template picture on a Mac, another while recording, and each comes with the app', () => {
    expect([trayIcon('darwin', false), trayIcon('darwin', true)]).toEqual(['trayTemplate.png', 'tray-recTemplate.png'])
    expect([trayIcon('win32', false), trayIcon('win32', true)]).toEqual(['tray.png', 'tray-rec.png'])
    for (const platform of ['darwin', 'win32'] as const) for (const recording of [false, true]) {
      for (const name of [trayIcon(platform, recording), trayIcon(platform, recording).replace('.png', '@2x.png')]) expect(existsSync(join(import.meta.dirname, '../resources/icons', name)), name).toBe(true)
    }
  })
})

describe('starting with the computer', () => {
  const launch = (over: { argv?: string[]; platform?: NodeJS.Platform; open?: boolean; hidden?: boolean; atLogin?: boolean } = {}) => startsHidden({
    argv: over.argv ?? ['acai'], platform: over.platform ?? 'darwin', openedAtLogin: () => over.atLogin ?? true,
    setting: (key) => (key === 'desktop.openAtLogin' ? over.open ?? true : over.hidden ?? true),
  })
  it('stays hidden on a Mac only when the system opened the app and the person asked for it', () => {
    expect(launch()).toBe(true)
    expect(launch({ atLogin: false })).toBe(false)
    expect(launch({ open: false })).toBe(false)
    expect(launch({ hidden: false })).toBe(false)
  })
  it('is told by the argument on Windows', () => {
    expect(launch({ platform: 'win32' })).toBe(false)
    expect(launch({ platform: 'win32', argv: ['acai.exe', '--hidden'] })).toBe(true)
  })
  const write = (platform: NodeJS.Platform, open: boolean, hidden: boolean, changed: 'open' | 'hidden', over: { isPackaged?: boolean; fake?: boolean } = {}) => {
    const set = vi.fn()
    writeLoginItem({ isPackaged: over.isPackaged ?? true, get: () => ({}), set }, over.fake ?? false, open, hidden, changed, platform)
    return set.mock.calls.map(([settings]) => settings)
  }
  it('switches the Mac entry on and off, and leaves it alone for the choice of staying hidden', () => {
    expect(write('darwin', true, true, 'open')).toEqual([{ openAtLogin: true }])
    expect(write('darwin', false, true, 'open')).toEqual([{ openAtLogin: false }])
    expect(write('darwin', true, false, 'hidden')).toEqual([])
    expect(write('darwin', true, true, 'open', { isPackaged: false })).toEqual([])
    expect(write('darwin', true, true, 'open', { fake: true })).toEqual([])
  })
  it('writes the argument into the Windows entry', () => {
    expect(write('win32', true, true, 'open')).toEqual([{ openAtLogin: true, enabled: true, args: ['--hidden'] }])
    expect(write('win32', true, false, 'hidden')).toEqual([{ openAtLogin: true, enabled: true, args: [] }])
  })
})

describe('the login entry of an earlier version', () => {
  const exe = 'C:\\Programs\\Acai\\Acai.exe'
  const item = (name: string, over: Partial<{ path: string; args: string[]; scope: string; enabled: boolean }> = {}) => ({ name, path: exe, args: ['--hidden'], scope: 'user', enabled: true, ...over })
  const run = (launchItems: ReturnType<typeof item>[], over: Partial<AdoptApi> = {}, fake = false) => {
    const set = vi.fn()
    adoptLoginItem({ isPackaged: true, exe, get: () => ({ launchItems }), set, ...over }, fake, 'now')
    return set.mock.calls.map(([settings]) => settings)
  }
  it('moves to the current id as it was, also when it was switched off', () => {
    expect(run([item('before', { enabled: false, path: exe.toLowerCase() })])).toEqual([
      { openAtLogin: true, name: 'now', enabled: false, args: ['--hidden'] },
      { openAtLogin: false, name: 'before' },
    ])
  })
  it('is only removed when there is already one under the current id', () => {
    expect(run([item('now'), item('before')])).toEqual([{ openAtLogin: false, name: 'before' }])
  })
  it('leaves alone other programs, other people and test runs', () => {
    expect(run([item('now'), item('other', { path: 'C:\\other.exe' }), item('all', { scope: 'machine' })])).toEqual([])
    expect(run([item('before')], { isPackaged: false })).toEqual([])
    expect(run([item('before')], {}, true)).toEqual([])
  })
})

describe('desktop module', () => {
  let t: ReturnType<typeof testHost>
  afterEach(() => t.dispose())

  function setup(withRecording = true, broken: { stop?: boolean; hang?: boolean; state?: boolean; calendar?: boolean } = {}, privacy?: { locked: boolean }, ...extra: MainModule[]) {
    let state: RecordingState = 'idle'
    let closing: () => string = () => 'close'
    let ask = () => {}
    let answer = true
    const seen = { asked: [] as { title: string; detail: string }[], tray: [] as { menu: Item[]; recording: boolean }[], login: [] as [boolean, boolean, string][], quit: 0, started: [] as string[], stopped: [] as string[] }
    const ports: DesktopPorts = {
      locale: () => 'pt-BR', tray: (s) => { seen.tray.push(s) }, loginItem: (...a) => { seen.login.push(a) },
      appMenu: () => {}, spellLanguages: () => {}, contextMenu: () => {}, confirm: async (q) => { seen.asked.push(q); return answer }, closing: (action, onAsk) => { closing = action; ask = onAsk },
      show: () => {}, quit: () => { seen.quit++ }, dev: false, dispose: () => {},
    }
    const recording = defineModule({
      id: 'recording',
      setup(ctx) {
        ctx.provide('recording', {
          busy: () => false,
          state: () => { if (broken.state) throw new Error('state'); return { state, noteId: null, startedAt: null } },
          start: async (noteId) => { state = 'recording'; seen.started.push(noteId); ctx.bus.emit('recording.started', { noteId }) },
          pause: async () => { state = 'paused' }, resume: async () => { state = 'recording' },
          stop: async (reason) => { if (broken.hang) await new Promise(() => {}); if (broken.stop) throw new Error('stop'); state = 'idle'; seen.stopped.push(reason); ctx.bus.emit('recording.stopped', { noteId: 'n', reason }) },
          segments: () => [], quietMs: () => null, holdWhile: () => undefined, goOn: () => undefined, undoable: () => new Set<string>(),
        })
      },
    })
    // the language setting belongs to the `app` module, which needs Electron
    const appSettings = defineModule({ id: 'app', settings: { 'app.language': z.enum(['system', 'pt-BR', 'en']).default('system') }, setup() {} })
    const calendar = defineModule({
      id: 'calendar',
      setup(ctx) { ctx.provide('calendar', { upcoming: () => { throw new Error('calendar') }, current: () => null, event: () => null }) },
    })
    const lock = defineModule({ id: 'privacy', setup(ctx) { ctx.provide('privacy' as never, { locked: () => privacy!.locked } as never) } })
    t = testHost([desktopModule(() => ports), appSettings, notes, ...(withRecording ? [recording] : []), ...(broken.calendar ? [calendar] : []), ...(privacy ? [lock] : []), ...extra])
    return { seen, closing: () => closing(), ask: () => ask(), refuse: () => { answer = false }, desktop: () => t.host.ctx('test').use('desktop') }
  }

  it('pauses notices and looks for updates from the tray', async () => {
    let until: number | null = null
    const check = vi.fn(async () => ({}) as never)
    const others = defineModule({
      id: 'others',
      setup(ctx) {
        ctx.provide('notices', { pausedUntil: () => until, pause: (next) => { until = next; ctx.settings.set('others.pause', next) } })
        ctx.provide('updates', { check })
      },
      settings: { 'others.pause': z.number().nullable().default(null) },
    })
    const { seen } = setup(false, {}, undefined, others)
    await t.host.start()
    const click = async (label: string) => { seen.tray.at(-1)!.menu.find((i) => i.label === label)!.click!(); await new Promise((r) => setTimeout(r)) }
    await click('Pausar avisos por uma hora')
    expect(until).toBeGreaterThan(Date.now() + 3_500_000)
    await click('Voltar a avisar')
    expect(until).toBeNull()
    await click('Procurar atualizações')
    expect(check).toHaveBeenCalled()
    expect(t.sent.find((m) => m.channel === 'app:navigate')?.payload).toEqual({ path: '/settings/about' })
  })

  it('neither makes nor opens a note while locked, but still stops a recording', async () => {
    const privacy = { locked: false }
    const { seen, desktop } = setup(true, {}, privacy)
    await t.host.start()
    const notesCount = (): number => t.host.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notes')!.n
    await desktop().toggleRecording()
    privacy.locked = true
    await desktop().toggleRecording()
    expect(seen.stopped).toEqual(['user'])

    const navigations = () => t.sent.filter((m) => m.channel === 'app:navigate').length
    const before = { notes: notesCount(), navigations: navigations() }
    await desktop().toggleRecording()
    await desktop().record()
    desktop().newNote()
    expect(desktop().openEvent('some-event')).toBeNull()
    expect(seen.started).toHaveLength(1)
    expect({ notes: notesCount(), navigations: navigations() }).toEqual(before)
  })

  it('draws the tray again as soon as the app locks', async () => {
    const { seen } = setup()
    await t.host.start()
    const before = seen.tray.length
    t.host.bus.emit('privacy.lockChanged', { locked: true })
    expect(seen.tray.length).toBe(before + 1)
  })

  it('records into a new note, and stays alive while recording', async () => {
    const { seen, closing, desktop } = setup()
    await t.host.start()
    expect(closing()).toBe('hide')
    t.host.settings.set('desktop.closeToTray', false)
    expect(closing()).toBe('close')
    await desktop().toggleRecording()
    expect(seen.started).toHaveLength(1)
    // closing the window must not leave a hidden app recording for ever
    expect(closing()).toBe('ask')
    expect(seen.tray.at(-1)!.recording).toBe(true)
    expect(t.sent).toContainEqual({ channel: 'app:navigate', payload: { path: `/note/${seen.started[0]}` } })
    await desktop().toggleRecording()
    expect(seen.stopped).toEqual(['user'])
    expect(seen.tray.at(-1)!.recording).toBe(false)
  })

  it('uses one note per calendar event', async () => {
    const { desktop } = setup()
    await t.host.start()
    const first = desktop().openEvent('e1')
    expect(first).toBeTruthy()
    expect(desktop().openEvent('e1')).toBe(first)
  })

  it('asks before quitting during a recording', async () => {
    const { seen, refuse, desktop } = setup()
    await t.host.start()
    await desktop().record()
    refuse()
    await t.client(desktopContract).quit()
    expect(seen).toMatchObject({ quit: 0, stopped: [] })
  })

  it('stops the recording before quitting when confirmed', async () => {
    const { seen, desktop } = setup()
    await t.host.start()
    await desktop().record()
    await desktop().quit()
    expect(seen).toMatchObject({ quit: 1, stopped: ['quit'] })
  })

  it('asks before quitting while a recording is transcribed again, and says when it costs again', async () => {
    const privacy = { locked: false }, { seen, refuse, desktop } = setup(true, {}, privacy)
    let running: { title: string; charges: boolean } | null = { title: 'Orçamento', charges: true }
    await t.host.start()
    t.host.ctx('test').provide('again', { running: () => running })
    refuse()
    await t.client(desktopContract).quit()
    expect(seen.quit).toBe(0)
    expect(seen.asked.at(-1)).toMatchObject({ title: 'Sair durante a transcrição?', detail: expect.stringMatching(/“Orçamento”.*O serviço cobra de novo\./) })
    running = { title: 'Orçamento', charges: false }
    privacy.locked = true
    await t.client(desktopContract).quit()
    expect(seen.asked.at(-1)!.detail).toBe('O áudio de uma nota está sendo transcrito de novo. Se você sair, será preciso começar outra vez.')
    running = null
    await desktop().quit()
    expect(seen).toMatchObject({ quit: 1, stopped: [] })
  })

  it('works without a recording feature', async () => {
    const { seen, desktop } = setup(false)
    await t.host.start()
    await desktop().record()
    await desktop().quit()
    expect(seen.quit).toBe(1)
    expect(seen.tray.at(-1)!.menu.map((i) => i.label)).not.toContain('Iniciar gravação')
  })

  it('registers with the system only when the person changes the setting, never on start', async () => {
    const { seen } = setup()
    await t.host.start()
    expect(seen.login).toEqual([])
    t.host.settings.set('desktop.openAtLogin', true)
    t.host.settings.set('desktop.startHidden', false)
    expect(seen.login).toEqual([[true, true, 'open'], [true, false, 'hidden']])
  })

  it('asks to quit when the window is closed during a recording with close-to-tray off', async () => {
    const { seen, ask, desktop } = setup()
    await t.host.start()
    await desktop().record()
    ask()
    await vi.waitFor(() => expect(seen).toMatchObject({ quit: 1, stopped: ['quit'] }))
  })

  it('still quits when stopping the recording fails', async () => {
    const { seen, desktop } = setup(true, { stop: true })
    await t.host.start()
    await desktop().record()
    await desktop().quit()
    expect(seen.quit).toBe(1)
  })

  it('quits after a while when stopping the recording never ends, asking only once', async () => {
    const { seen, desktop } = setup(true, { hang: true })
    await t.host.start()
    await desktop().record()
    vi.useFakeTimers()
    try {
      const first = desktop().quit()
      await vi.advanceTimersByTimeAsync(11_000)
      await desktop().quit()
      expect(seen.quit).toBe(0)
      await vi.advanceTimersByTimeAsync(2_000)
      await first
      expect(seen.quit).toBe(1)
    } finally { vi.useRealTimers() }
  })

  it('keeps the tray and the way out when the recording or the calendar is broken', async () => {
    const { seen, desktop } = setup(true, { state: true, calendar: true })
    await t.host.start()
    expect(seen.tray.at(-1)!.menu.map((i) => i.label)).toContain('Sair do Açaí')
    await desktop().quit()
    expect(seen.quit).toBe(1)
  })

  it('does not bring the tray back while closing', async () => {
    const { seen } = setup()
    await t.host.start()
    const drawn = seen.tray.length
    await t.host.stop()
    t.host.bus.emit('recording.stopped', { noteId: 'n', reason: 'quit' })
    expect(seen.tray.length).toBe(drawn)
    // a second host for afterEach to close
    setup()
  })
})
