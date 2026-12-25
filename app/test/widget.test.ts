import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { widgetContract } from '@shared/contracts/widget'
import { defineModule, type MainModule, type Services } from '@main/core/module'
import notes from '@main/modules/notes'
import { shortcutsModule } from '@main/modules/shortcuts/shortcuts'
import { EventEmitter } from 'node:events'
import { barKeyboard, beside, CLOSE_MS, clock, DRAWN_MS, inside, NOTED_MS, OPEN_MS, PANEL, typingTop, unveil, widgetModule, type WidgetPorts } from '@main/modules/widget/widget'
import type { RecordingState } from '@main/services'
import { newest } from '@shared/transcript'
import type { Segment } from '@shared/types'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
let finishOther = (_id: string): void => {}
let said: Segment[] = []
let lock = false
afterEach(() => { said = []; lock = false })

function setup(...extra: MainModule[]) {
  let state: RecordingState = 'idle'
  let noteId: string | null = null
  const seen = { open: false, look: '', panel: false, shown: 0, pointed: null as 'icon' | 'panel' | null, protected: null as boolean | null, typing: false, moved: (_: { x: number; y: number }) => {}, hears: (_: string): boolean => false }
  const ports: WidgetPorts = {
    open: ({ look, hidden, moved, panelHears }) => { seen.open = true; seen.look = look; if (look === 'bar') seen.panel = false; seen.protected = hidden; seen.moved = (p) => moved(look, p); seen.hears = panelHears },
    panel: (show) => { seen.panel = show; if (show) seen.shown++ },
    drag: () => {}, pointed: () => seen.pointed,
    close: () => { seen.open = false; seen.panel = false }, typing: (on) => { seen.typing = on }, protect: (on) => { seen.protected = on },
  }
  const recording = defineModule({
    id: 'recording',
    setup(ctx) {
      ctx.provide('recording', {
        busy: () => false,
        state: () => ({ state, noteId, startedAt: null }),
        start: async (id) => { state = 'recording'; noteId = id; ctx.bus.emit('recording.started', { noteId: id }) },
        pause: async () => { state = 'paused' }, resume: async () => { state = 'recording' },
        stop: async (reason) => { const id = noteId!; state = 'idle'; noteId = null; ctx.bus.emit('recording.stopped', { noteId: id, reason }) },
        segments: () => said, quietMs: () => null, holdWhile: () => undefined, goOn: () => undefined, undoable: () => new Set<string>(),
      })
      // finishing an interrupted note announces a stop while something else may be recording
      finishOther = (id) => ctx.bus.emit('recording.stopped', { noteId: id, reason: 'interrupted' })
    },
  })
  const privacy = defineModule({ id: 'privacy', setup: (ctx) => ctx.provide('privacy', { locked: () => lock } as Services['privacy']) })
  const bar = widgetModule(() => ports)
  t = testHost([...extra, bar, recording, notes, privacy])
  const use = () => ({ recording: t.host.ctx('test').use('recording'), notes: t.host.ctx('test').use('notes') })
  return { seen, use, bar, widget: t.client(widgetContract) }
}

it('writes the recorded time', () => {
  expect([clock(0), clock(65_000), clock(3_725_000)]).toEqual(['00:00', '01:05', '1:02:05'])
})

it('shrinks back to where it grew from, wherever near the bottom it was', () => {
  const screen = 1000
  // bars of 56, ending 0 to 80 above the bottom: the line needs 48 more
  for (let gap = 0; gap <= 80; gap++) {
    const y = screen - gap - 56
    const grown = typingTop(y, 56, 104, screen, false)
    expect(grown.top + 104, `gap ${gap}`).toBeLessThanOrEqual(screen)
    const again = typingTop(grown.top, 104, 104, screen, grown.grewUp)
    expect(typingTop(again.top, 104, 56, screen, again.grewUp).top, `gap ${gap}`).toBe(y)
  }
})

describe('quick note by shortcut', () => {
  afterEach(() => t.dispose())
  it('opens the line while recording, also on a bar that was hidden, and only then', async () => {
    const keys = new Map<string, () => void>()
    const s = setup(shortcutsModule(() => ({ register: (k, run) => { keys.set(k, run); return true }, unregister: (k) => { keys.delete(k) } })))
    await t.host.start()
    keys.get('Ctrl+Alt+F11')!()
    expect(s.seen).toMatchObject({ open: false, typing: false })
    await s.use().recording.start(s.use().notes.create().id)
    await s.widget.dismiss()
    keys.get('Ctrl+Alt+F11')!()
    expect(s.seen).toMatchObject({ open: true, typing: true })
    expect(await s.widget.view()).toMatchObject({ writing: true })
    await s.widget.typing({ on: false })
    expect(await s.widget.view()).toMatchObject({ writing: false })
    keys.get('Ctrl+Alt+F11')!()
    await s.widget.stop()
    expect(await s.widget.view()).toMatchObject({ writing: false })
  })
})

describe('recording bar', () => {
  afterEach(() => t.dispose())
  it('follows the recording and remembers where it was put', async () => {
    const { seen, use, widget } = setup()
    t.host.settings.set('widget.look', 'bar')
    await t.host.start()
    const note = use().notes.create({ title: 'Sprint' })
    await use().recording.start(note.id)
    expect(seen).toMatchObject({ open: true, protected: true })
    expect(await widget.view()).toMatchObject({ state: 'recording', title: 'Sprint', preview: false })
    seen.moved({ x: 10, y: 20 })
    expect(t.host.settings.get('widget.position')).toEqual({ x: 10, y: 20 })
    t.host.settings.set('widget.hideFromSharing', false)
    expect(seen.protected).toBe(false)
    await widget.pause()
    expect(seen.open).toBe(true)
    await widget.stop()
    expect(seen.open).toBe(false)
  })
  it('drops the title as soon as the app locks', async () => {
    const { use } = setup()
    const api = use()
    await t.host.start()
    await api.recording.start(api.notes.create({ title: 'Sprint' }).id)
    const before = t.sent.length
    t.host.bus.emit('privacy.lockChanged', { locked: true })
    expect(t.sent.length).toBe(before + 1)
    expect(t.sent.at(-1)!.channel).toBe('widget:changed')
  })

  it('stays hidden once dismissed, until the next recording', async () => {
    const { seen, use, widget } = setup()
    const note = use().notes.create()
    await use().recording.start(note.id)
    await widget.dismiss()
    await widget.pause()
    expect(seen.open).toBe(false)
    await use().recording.stop('user')
    await use().recording.start(note.id)
    expect(seen.open).toBe(true)
  })
  it('does not open when switched off, but can be shown to be placed', async () => {
    const { seen, use, widget } = setup()
    t.host.settings.set('widget.enabled', false)
    await use().recording.start(use().notes.create().id)
    expect(seen.open).toBe(false)
    await use().recording.stop('user')
    await widget.preview()
    expect(seen.open).toBe(true)
    expect((await widget.view()).preview).toBe(true)
  })
  it('adds quick notes after what the person had written', async () => {
    const { use, widget } = setup()
    const api = use()
    const note = api.notes.create()
    api.notes.update(note.id, { userDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'antes' }] }, { type: 'paragraph' }] } })
    await expect(widget.note({ text: 'x', atMs: 0 })).rejects.toMatchObject({ code: 'not_recording' })
    await api.recording.start(note.id)
    await widget.note({ text: ' prazo sexta ', atMs: 75_000 })
    expect(api.notes.get(note.id).userText).toBe('antes\n[01:15] prazo sexta')
  })

  it('saves what was being typed when the recording ends by itself', async () => {
    const { use, widget } = setup()
    const api = use()
    const note = api.notes.create()
    await api.recording.start(note.id)
    await widget.draft({ text: 'ligar para', atMs: 4_000 })
    await widget.draft({ text: 'ligar para o fornecedor ', atMs: 9_000 })
    await api.recording.stop('silence')
    expect(api.notes.get(note.id).userText).toBe('[00:09] ligar para o fornecedor')
  })

  it('saves what was being typed when the app is closed without stopping the recording', async () => {
    const { use, bar, widget } = setup()
    const notes = use().notes, note = notes.create({ title: 'Sprint' })
    await use().recording.start(note.id)
    await widget.draft({ text: 'ligar para a Ana', atMs: 5_000 })
    await bar.stop!()
    expect(JSON.stringify(notes.get(note.id).userDoc)).toContain('[00:05] ligar para a Ana')
  })
  it('saves it once when sent, never when given up, and also when the bar is hidden', async () => {
    const { use, widget } = setup()
    const api = use()
    const note = api.notes.create()
    await api.recording.start(note.id)
    await widget.draft({ text: 'um', atMs: 1_000 })
    await widget.note({ text: 'um', atMs: 1_000 })
    await widget.draft({ text: 'apagado', atMs: 2_000 })
    await widget.draft({ text: '', atMs: 2_000 })
    await widget.draft({ text: 'dois', atMs: 3_000 })
    await widget.dismiss()
    await api.recording.stop('user')
    expect(api.notes.get(note.id).userText).toBe('[00:01] um\n[00:03] dois')
  })

  it('is not brought back, nor given a line, by another note being finished', async () => {
    const { seen, use, widget } = setup()
    const api = use()
    const interrupted = api.notes.create()
    const current = api.notes.create()
    await api.recording.start(current.id)
    await widget.draft({ text: 'desta reunião', atMs: 0 })
    finishOther(interrupted.id)
    expect(api.notes.get(interrupted.id).userText).toBe('')
    await widget.dismiss()
    finishOther(interrupted.id)
    // a pause ending announces a start too
    await api.recording.start(current.id)
    expect(seen.open).toBe(false)
  })
})

describe('the keyboard of the bar', () => {
  const window = () => {
    const events = new EventEmitter()
    const bar = Object.assign(events, { visible: false, focused: 0, setFocusable() {}, blur() {}, hide() {}, showInactive() {}, isFocused: () => false, isVisible: () => bar.visible, focus: () => { bar.focused++ } })
    return bar
  }
  it('takes it when a hidden bar appears, unless it was given up before that', () => {
    const keyboard = barKeyboard()
    const bar = window()
    keyboard(bar, true)
    bar.emit('show')
    expect(bar.focused).toBe(1)
    keyboard(bar, true)
    keyboard(bar, false)
    bar.emit('show')
    expect(bar.focused).toBe(1)
  })
  it('never takes it in a run that has to stay quiet', () => {
    const bar = window()
    bar.visible = true
    barKeyboard(true)(bar, true)
    bar.emit('show')
    expect(bar.focused).toBe(0)
  })
})

const line = (id: string, text: string, more: Partial<Segment> = {}): Segment => ({ id, noteId: 'n', source: 'mic', speakerId: null, speaker: null, startMs: 0, endMs: 1, text, final: true, redacted: false, ...more })

describe('the icon and its panel', () => {
  afterEach(() => { vi.useRealTimers(); return t.dispose() })
  const begin = async () => {
    const s = setup()
    await t.host.start()
    await s.use().recording.start(s.use().notes.create({ title: 'Sprint' }).id)
    vi.useFakeTimers()
    const at = async (where: 'icon' | 'panel' | null, ms: number) => {
      const came = where === 'icon' && s.seen.pointed !== 'icon'
      s.seen.pointed = where
      if (came) await s.widget.hover({ on: true })
      vi.advanceTimersByTime(ms)
    }
    const panel = async () => (await s.widget.view()).panel
    return { ...s, at, panel }
  }

  it('is what everyone gets, but who chose the bar keeps it', async () => {
    const s = setup()
    expect(t.host.settings.get('widget.look')).toBe('icon')
    t.host.settings.set('widget.look', 'bar')
    await s.use().recording.start(s.use().notes.create().id)
    expect(s.seen.look).toBe('bar')
    await s.widget.look({ look: 'icon' })
    expect(s.seen.look).toBe('icon')
  })

  it('opens after the pointer rests on the icon, not when it only passes', async () => {
    const s = await begin()
    await s.at('icon', OPEN_MS - 50)
    await s.at(null, 1000)
    expect(s.seen).toMatchObject({ panel: false, shown: 0 })
    await s.at('icon', OPEN_MS)
    expect(await s.panel()).toBe('peek')
    expect(s.seen.panel).toBe(true)
  })

  it('stays while the pointer crosses to the panel, and closes a moment after it left both', async () => {
    const s = await begin()
    await s.at('icon', OPEN_MS)
    for (let i = 0; i < 5; i++) {
      await s.at(null, CLOSE_MS - 100)
      await s.at('panel', 100)
      await s.at(null, CLOSE_MS - 100)
      await s.at('icon', 100)
    }
    // shown once: no flicker on the way
    expect(s.seen).toMatchObject({ panel: true, shown: 1 })
    await s.at(null, CLOSE_MS - 50)
    expect(s.seen.panel).toBe(true)
    vi.advanceTimersByTime(50)
    expect(s.seen.panel).toBe(false)
    expect(await s.panel()).toBe('closed')
  })

  it('is kept open by a click and closed by another, and then waits for the pointer to come back', async () => {
    const s = await begin()
    await s.widget.panel({ to: 'pinned' })
    vi.advanceTimersByTime(60_000)
    expect(s.seen.panel).toBe(true)
    s.seen.pointed = 'icon'
    await s.widget.panel({ to: 'closed' })
    vi.advanceTimersByTime(5000)
    expect(s.seen.panel).toBe(false)
    await s.at(null, 100)
    await s.at('icon', OPEN_MS)
    expect(s.seen.panel).toBe(true)
    // no longer kept open: it goes with the pointer
    await s.widget.panel({ to: 'pinned' })
    await s.widget.panel({ to: 'peek' })
    await s.at(null, CLOSE_MS)
    expect(s.seen.panel).toBe(false)
  })

  it('is not opened by a drag, goes away during one, and comes back only if it was kept open', async () => {
    const s = await begin()
    await s.at('icon', OPEN_MS - 50)
    await s.widget.hover({ on: false })
    vi.advanceTimersByTime(1000)
    await s.widget.drag({ dx: 9, dy: 0, done: false })
    vi.advanceTimersByTime(1000)
    await s.widget.drag({ dx: 9, dy: 0, done: true })
    vi.advanceTimersByTime(1000)
    expect(s.seen.shown).toBe(0)
    await s.at(null, 100)
    await s.at('icon', OPEN_MS)
    await s.widget.drag({ dx: 9, dy: 0, done: false })
    expect(s.seen.panel).toBe(false)
    await s.widget.drag({ dx: 9, dy: 0, done: true })
    vi.advanceTimersByTime(1000)
    expect(await s.panel()).toBe('closed')
    await s.widget.panel({ to: 'pinned' })
    await s.widget.drag({ dx: 9, dy: 0, done: false })
    expect(s.seen.panel).toBe(false)
    await s.widget.drag({ dx: 9, dy: 0, done: true })
    await s.at(null, 5000)
    expect(s.seen.panel).toBe(true)
  })

  it('stays open over a line being typed, says that it was noted, and closes', async () => {
    const s = await begin()
    await s.at('icon', OPEN_MS)
    await s.widget.typing({ on: true })
    await s.at(null, 60_000)
    expect(s.seen).toMatchObject({ panel: true, typing: true })
    await s.widget.note({ text: 'prazo sexta', atMs: 0 })
    expect(s.seen.typing).toBe(false)
    vi.advanceTimersByTime(NOTED_MS - 50)
    expect(s.seen.panel).toBe(true)
    vi.advanceTimersByTime(50)
    expect(s.seen.panel).toBe(false)
  })

  it('keeps the typed line when the panel is closed or the shape is changed, and saves it once at the end', async () => {
    const s = await begin()
    const note = (await s.widget.view()).noteId!
    await s.widget.typing({ on: true })
    await s.widget.draft({ text: 'ligar para a Ana', atMs: 5000 })
    await s.widget.panel({ to: 'closed' })
    expect((await s.widget.view()).draft).toBe('')
    await s.widget.typing({ on: true })
    expect(await s.widget.view()).toMatchObject({ draft: 'ligar para a Ana', panel: 'peek' })
    await s.widget.look({ look: 'bar' })
    expect(await s.widget.view()).toMatchObject({ draft: 'ligar para a Ana', panel: 'closed', writing: true })
    expect(s.seen).toMatchObject({ look: 'bar', panel: false, typing: true })
    await s.use().recording.stop('user')
    expect(s.seen.open).toBe(false)
    expect(s.use().notes.get(note).userText).toBe('[00:05] ligar para a Ana')
  })

  it('gives and hears what is said only while it is open and the app is not locked', async () => {
    const s = await begin()
    said = [line('a', 'Bom dia'), line('b', 'segredo', { redacted: true }), line('c', 'eco', { hidden: true })]
    const words = async () => (await s.widget.lines()).map((l) => l.text)
    const hears = () => ['recording:line', 'recording:levels', 'widget:changed', 'notes:changed', 'chat:changed'].filter((c) => s.seen.hears(c))
    expect(await words()).toEqual([])
    expect(hears()).toEqual(['recording:levels', 'widget:changed'])
    await s.widget.panel({ to: 'pinned' })
    expect(await words()).toEqual(['Bom dia'])
    expect(hears()).toEqual(['recording:line', 'recording:levels', 'widget:changed'])
    lock = true
    t.host.bus.emit('privacy.lockChanged', { locked: true })
    expect(await words()).toEqual([])
    expect(hears()).toEqual(['recording:levels', 'widget:changed'])
    expect(await s.widget.view()).toMatchObject({ locked: true, title: '' })
  })

  it('keeps a line that is being typed through a lock, tells no window of it meanwhile, and starts none', async () => {
    for (const look of ['icon', 'bar'] as const) {
      lock = false
      const s = await begin()
      await s.widget.look({ look })
      await s.widget.typing({ on: true })
      await s.widget.draft({ text: 'ligar para a Ana', atMs: 0 })
      lock = true
      t.host.bus.emit('privacy.lockChanged', { locked: true })
      expect(await s.widget.view()).toMatchObject({ look, locked: true, writing: true, draft: '' })
      lock = false
      t.host.bus.emit('privacy.lockChanged', { locked: false })
      expect(await s.widget.view()).toMatchObject({ look, locked: false, writing: true, draft: 'ligar para a Ana' })
      await s.widget.typing({ on: false })
      lock = true
      await s.widget.typing({ on: true })
      expect(await s.widget.view()).toMatchObject({ writing: false })
      expect(s.seen.typing).toBe(false)
      vi.useRealTimers()
      await t.dispose()
    }
    setup()
  })

  it('closes with the recording, and starts closed in the next one, where the icon was put', async () => {
    const s = await begin()
    s.seen.moved({ x: 5, y: 6 })
    await s.widget.panel({ to: 'pinned' })
    await s.use().recording.stop('user')
    expect(s.seen).toMatchObject({ open: false, panel: false })
    // nothing to open it for
    await s.widget.panel({ to: 'pinned' })
    expect(s.seen.panel).toBe(false)
    await s.use().recording.start(s.use().notes.create().id)
    expect(s.seen).toMatchObject({ open: true, look: 'icon', panel: false })
    expect(t.host.settings.get('widget.iconPosition')).toEqual({ x: 5, y: 6 })
    expect(t.host.settings.get('widget.position')).toBeNull()
  })
})

describe('a window that was hidden', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const hidden = () => {
    const did: string[] = [], answers: { yes(): void; no(): void }[] = []
    const win = { gone: false, isDestroyed: () => win.gone, setOpacity: (to: number) => { did.push(`opacity ${to}`) }, showInactive: () => { did.push('show') } }
    const veil = unveil()
    const show = () => veil.show(win, () => new Promise<void>((yes, no) => { answers.push({ yes, no: () => no(new Error('gone')) }) }), () => { did.push('late') })
    const answer = async (n: number, how: 'yes' | 'no' = 'yes') => { answers[n]![how](); await vi.advanceTimersByTimeAsync(0) }
    return { did, win, veil, show, answer }
  }
  const unseen = ['opacity 0', 'show']

  it('is seen only after its page has drawn again', async () => {
    const w = hidden()
    w.show()
    await vi.advanceTimersByTimeAsync(DRAWN_MS - 1)
    expect(w.did).toEqual(unseen)
    await w.answer(0)
    await vi.advanceTimersByTimeAsync(DRAWN_MS)
    expect(w.did).toEqual([...unseen, 'opacity 1'])
  })
  it('waits for the page anew when it is hidden and shown again meanwhile', async () => {
    const w = hidden()
    w.show()
    w.veil.stop()
    w.show()
    await w.answer(0)
    expect(w.did).toEqual([...unseen, ...unseen])
    await w.answer(1)
    expect(w.did).toEqual([...unseen, ...unseen, 'opacity 1'])
  })
  it('is not left unseen by a page that does not answer, or cannot', async () => {
    const w = hidden()
    w.show()
    await vi.advanceTimersByTimeAsync(DRAWN_MS)
    await w.answer(0)
    expect(w.did).toEqual([...unseen, 'late'])
    w.show()
    await w.answer(1, 'no')
    await vi.advanceTimersByTimeAsync(DRAWN_MS)
    expect(w.did).toEqual([...unseen, 'late', ...unseen, 'late'])
  })
  it('is left alone once it is gone', async () => {
    const w = hidden()
    w.show()
    w.win.gone = true
    await w.answer(0)
    expect(w.did).toEqual(unseen)
  })
})

it('keeps the newest lines, whatever order they come in, with the ones that changed in their place', () => {
  const at = (n: number, text = '') => ({ ...line(`l${n}`, text), startMs: n })
  const ids = (m: ReadonlyMap<string, Segment>) => [...m.values()].map((l) => l.startMs)
  let now: ReadonlyMap<string, Segment> = new Map()
  for (const n of [1, 2, 4, 5, 3]) now = newest(now, [at(n)], 3)
  expect(ids(now)).toEqual([3, 4, 5])
  now = newest(now, [at(4, 'outro')], 3)
  expect([ids(now), now.get('l4')?.text]).toEqual([[3, 4, 5], 'outro'])
  // a change to one that is no longer shown does not bring it back
  expect(ids(newest(now, [at(1, 'tarde')], 3))).toEqual([3, 4, 5])
})

it('stays whole on a screen that is there', () => {
  const areas = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 1000 }]
  const icon = { width: 44, height: 72 }
  expect(inside({ x: 1900, y: -30, ...icon }, [areas[0]!])).toEqual({ x: 1876, y: 0, ...icon })
  // the second screen was unplugged
  expect(inside({ x: 3000, y: 500, ...icon }, [areas[0]!])).toEqual({ x: 1876, y: 500, ...icon })
})

it('opens the panel whole on the icon\'s screen and never over the icon, wherever that is and at any scale', () => {
  // screens left of and above the main one, and a 2560x1440 and a 1366x768 one at 100, 125, 150 and 200%
  const setups = [
    [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 1000 }, { x: -1600, y: -900, width: 1600, height: 860 }],
    ...[1, 1.25, 1.5, 2].flatMap((k) => [[2560, 1400], [1366, 728]].map(([w, h]) => [{ x: 0, y: 0, width: Math.floor(w! / k), height: Math.floor(h! / k) }])),
  ]
  for (const areas of setups) for (const a of areas) for (const fx of [0, 0.3, 0.5, 0.7, 1]) for (const fy of [0, 0.5, 1]) {
    const icon = { x: Math.round(a.x + fx * (a.width - 44)), y: Math.round(a.y + fy * (a.height - 72)), width: 44, height: 72 }
    const p = beside(icon, PANEL, areas), where = JSON.stringify({ a, icon, p })
    expect(p.x >= a.x && p.y >= a.y && p.x + p.width <= a.x + a.width && p.y + p.height <= a.y + a.height, where).toBe(true)
    expect(p.x + p.width <= icon.x || p.x >= icon.x + icon.width || p.y + p.height <= icon.y || p.y >= icon.y + icon.height, where).toBe(true)
  }
  const area = [{ x: 0, y: 0, width: 1920, height: 1040 }]
  expect(beside({ x: 1868, y: 484, width: 44, height: 72 }, PANEL, area)).toEqual({ x: 1568, y: 348, ...PANEL })
  expect(beside({ x: 8, y: 0, width: 44, height: 72 }, PANEL, area)).toEqual({ x: 60, y: 8, ...PANEL })
})
