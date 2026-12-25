import { afterEach, describe, expect, it, vi } from 'vitest'
import { fromEvent, normalize, otherKey, typedByAltGr } from '@shared/accelerator'
import { virtualKeys } from '@main/modules/dictation/keyboard'
import { shortcutsContract } from '@shared/contracts/shortcuts'
import { defineModule } from '@main/core/module'
import { shortcutsModule, type Shortcut, type ShortcutsService } from '@main/modules/shortcuts/shortcuts'
import { testHost } from './helpers'

const press = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}, key = '') => ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code, key, ...mods })

describe('key combinations', () => {
  it('are written one way', () => {
    expect(normalize('alt+ctrl+r')).toBe('Ctrl+Alt+R')
    expect(normalize('CommandOrControl+Shift+Space')).toBe('Ctrl+Shift+Space')
    expect(normalize('F8')).toBe('F8')
  })
  it('refuse what would swallow typing or is not a combination', () => {
    for (const bad of ['r', 'Shift+R', 'Ctrl+Alt', 'Ctrl+A+B', 'Ctrl+Escape', '']) expect(normalize(bad)).toBeNull()
  })
  it('name a Latin letter by what the layout types, on Dvorak and AZERTY too', () => {
    // Dvorak has "h" where a US keyboard has J, and AZERTY "a" where it has Q
    expect(fromEvent(press('KeyJ', { ctrlKey: true }, 'h'))).toBe('Ctrl+H')
    expect(fromEvent(press('KeyC', { ctrlKey: true, shiftKey: true }, 'J'))).toBe('Ctrl+Shift+J')
    expect(fromEvent(press('KeyQ', { ctrlKey: true }, 'a'))).toBe('Ctrl+A')
    // another alphabet, or a sign, leaves the position to name it
    expect(fromEvent(press('KeyJ', { ctrlKey: true }, 'о'))).toBe('Ctrl+J')
  })
  it('otherwise come from key presses by position, not by the character typed', () => {
    expect(fromEvent(press('KeyR', { ctrlKey: true, altKey: true }, '®'))).toBe('Ctrl+Alt+R')
    expect(fromEvent(press('Space', { metaKey: true }, ' '))).toBe('Super+Space')
    expect(fromEvent(press('ControlLeft', { ctrlKey: true }, 'Control'))).toBeNull()
  })
})

describe('the number pad', () => {
  it('is kept apart from the number row', () => {
    expect(fromEvent(press('Numpad7', { ctrlKey: true }, '7'))).toBe('Ctrl+num7')
    expect(fromEvent(press('Digit7', { ctrlKey: true }, '7'))).toBe('Ctrl+7')
    expect(normalize('ctrl+NUM7')).toBe('Ctrl+num7')
    expect(virtualKeys('Ctrl+num7')).toBe('17,103')
  })
  it('keeps its signs apart from those of the main keyboard', () => {
    const signs = [['NumpadDivide', '/', 'numdiv', 111], ['NumpadMultiply', '*', 'nummult', 106], ['NumpadSubtract', '-', 'numsub', 109], ['NumpadAdd', '+', 'numadd', 107], ['NumpadDecimal', ',', 'numdec', 110]] as const
    for (const [code, key, name, vk] of signs) {
      expect(fromEvent(press(code, { ctrlKey: true }, key))).toBe(`Ctrl+${name}`)
      expect(normalize(`ctrl+${name.toUpperCase()}`)).toBe(`Ctrl+${name}`)
      expect(virtualKeys(`Ctrl+${name}`)).toBe(`17,${vk}`)
    }
    // with Num Lock off the decimal key is Delete
    expect(fromEvent(press('NumpadDecimal', { ctrlKey: true }, 'Delete'))).toBe('Ctrl+Delete')
    // the second comma of a Brazilian number pad has no name
    expect(fromEvent(press('NumpadComma', { ctrlKey: true }, '.'))).toBeNull()
    expect(otherKey(press('NumpadComma', { ctrlKey: true }, '.'))).toBe(true)
  })
  it('is the arrows and their neighbours with Num Lock off', () => {
    expect(fromEvent(press('Numpad7', { ctrlKey: true }, 'Home'))).toBe('Ctrl+Home')
    expect(fromEvent(press('Numpad8', { ctrlKey: true }, 'ArrowUp'))).toBe('Ctrl+Up')
  })
})

describe('punctuation', () => {
  const punct = (code: string, key: string, keyCode: number, shiftKey = false) => ({ ...press(code, { ctrlKey: true, shiftKey }, key), keyCode })
  it('is saved under the key the system registers', () => {
    expect(otherKey(punct('Semicolon', ';', 186), ';')).toBe(false)
    expect(fromEvent(punct('Semicolon', ';', 186))).toBe('Ctrl+;')
    // with Shift the key types another sign, and is still the same key
    expect(fromEvent(punct('Semicolon', ':', 186, true))).toBe('Ctrl+Shift+;')
    expect(otherKey(punct('Comma', ',', 188), ',')).toBe(false)
  })
  it('is refused where the name would point to another key, as on a Brazilian keyboard', () => {
    // the key that types ç is the system's semicolon
    expect(otherKey(punct('Semicolon', 'ç', 186), 'ç')).toBe(true)
    // the one that types a semicolon is its slash
    expect(otherKey(punct('Slash', ';', 191), ';')).toBe(true)
    // and the one beside the right Shift has no name at all
    expect(otherKey(punct('IntlRo', '/', 193), '/')).toBe(true)
    expect(otherKey(punct('Semicolon', 'ç', 186))).toBe(true)
    expect(otherKey({ ...press('KeyR', { ctrlKey: true }, 'r'), keyCode: 82 }, 'r')).toBe(false)
  })
})

describe('AltGr as Chromium on Windows may report it', () => {
  const graph = (code: string, key: string, shiftKey = false) => ({ ...press(code, { shiftKey }, key), getModifierState: (name: string) => name === 'AltGraph' })
  it('is refused where it types, with neither Ctrl nor Alt set', () => {
    expect(typedByAltGr(graph('KeyQ', '/'))).toBe('/')
    expect(typedByAltGr(graph('KeyA', 'á'), 'a')).toBe('á')
    expect(typedByAltGr(graph('BracketLeft', 'Dead'))).toBe('Dead')
  })
  it('counts as Ctrl+Alt where it types nothing', () => {
    expect(typedByAltGr(graph('F9', 'F9'))).toBeNull()
    expect(fromEvent(graph('F9', 'F9'))).toBe('Ctrl+Alt+F9')
    expect(fromEvent(graph('KeyR', 'r'))).toBe('Ctrl+Alt+R')
  })
})

describe('a Brazilian keyboard that is recognised', () => {
  const abnt2 = new Map([['Semicolon', 'ç'], ['BracketRight', '['], ['KeyQ', 'q'], ['KeyE', 'e'], ['KeyR', 'r']])
  const portugal = new Map([['Semicolon', 'ç'], ['BracketRight', '´'], ['KeyQ', 'q']])
  const both = { ctrlKey: true, altKey: true }
  it('is believed even where the press does not say what AltGr types', () => {
    expect(typedByAltGr(press('KeyQ', both, 'q'), 'q', abnt2)).toBe('/')
    expect(typedByAltGr(press('KeyE', both, 'e'), 'e', abnt2)).toBe('°')
  })
  it('lets the other keys be, and Shift, under which AltGr types nothing there', () => {
    expect(typedByAltGr(press('KeyR', both, 'r'), 'r', abnt2)).toBeNull()
    expect(typedByAltGr(press('KeyQ', { ...both, shiftKey: true }, 'Q'), 'q', abnt2)).toBeNull()
    expect(typedByAltGr(press('KeyQ', { ctrlKey: true }, 'q'), 'q', abnt2)).toBeNull()
    expect(typedByAltGr(press('KeyQ', both, 'q'), 'q', portugal)).toBeNull()
  })
})

describe('AltGr, which Windows reads as Ctrl+Alt', () => {
  const altGr = (code: string, key: string, extra: Partial<Record<'shiftKey', boolean>> = {}) => press(code, { ctrlKey: true, altKey: true, ...extra }, key)
  it('is refused where a Brazilian keyboard types with it', () => {
    expect([['KeyQ', '/'], ['KeyW', '?'], ['KeyE', '°'], ['KeyC', '₢']].map(([code, key]) => typedByAltGr(altGr(code!, key!)))).toEqual(['/', '?', '°', '₢'])
    expect(typedByAltGr(altGr('KeyA', 'ą', { shiftKey: true }))).toBe('ą')
    expect(typedByAltGr(altGr('Digit2', '²'), '2')).toBe('²')
    expect(typedByAltGr(altGr('BracketLeft', 'Dead'))).toBe('Dead')
  })
  it('lets through what types nothing of its own', () => {
    expect(typedByAltGr(altGr('KeyR', 'r'))).toBeNull()
    expect(typedByAltGr(altGr('KeyR', 'R', { shiftKey: true }))).toBeNull()
    expect(typedByAltGr(altGr('Digit1', '!', { shiftKey: true }), '1')).toBeNull()
    expect(typedByAltGr(altGr('F9', 'F9'))).toBeNull()
    expect(typedByAltGr(altGr('Space', ' '))).toBeNull()
    // the key marked Q on a US board types "a" on a French one
    expect(typedByAltGr(altGr('KeyQ', 'a'), 'a')).toBeNull()
    expect(typedByAltGr(press('KeyQ', { ctrlKey: true }, '/'))).toBeNull()
  })
})

let t: ReturnType<typeof testHost>

describe('global shortcuts', () => {
  afterEach(() => t.dispose())

  async function setup(held: string[] = []) {
    const keys = new Map<string, () => void>()
    const desktop = { toggleRecording: vi.fn(async () => {}), show: vi.fn(), newNote: vi.fn() }
    const module = shortcutsModule(() => ({
      register: (k, run) => { if (held.includes(k)) return false; keys.set(k, run); return true },
      unregister: (k) => { keys.delete(k) },
    }))
    let offered: (() => ShortcutsService) | undefined
    // a feature that offers its shortcut only when the person switches it on
    t = testHost([module, defineModule({ id: 'desktop', setup(ctx) { ctx.provide('desktop', desktop as never) } }),
      defineModule({ id: 'later', setup(ctx) { offered = () => ctx.use('shortcuts') } })])
    await t.host.start()
    return { keys, desktop, api: t.client(shortcutsContract), quit: async () => { await module.stop?.() }, add: (shortcut: Shortcut) => offered!().add(shortcut) }
  }

  it('registers the defaults and runs them', async () => {
    const { keys, desktop } = await setup()
    expect([...keys.keys()]).toEqual(['Ctrl+Alt+F9', 'Ctrl+Alt+F10'])
    keys.get('Ctrl+Alt+F9')!()
    await vi.waitFor(() => expect(desktop.toggleRecording).toHaveBeenCalled())
  })
  it('lists one of the window without asking the system for it, so it can be changed like the others', async () => {
    const { keys, api, add } = await setup(['Ctrl+J'])
    add({ id: 'chat.toggle', label: 'chat.shortcut', keys: 'Ctrl+J', local: true, run: () => {} })
    const chat = async () => (await api.list()).find((s) => s.id === 'chat.toggle')
    // another program holding the keys is no matter: they are only heard in the app's own window
    expect(await chat()).toMatchObject({ keys: 'Ctrl+J', state: 'on', local: true })
    expect([...keys.keys()]).not.toContain('Ctrl+J')
    expect(await api.set({ id: 'chat.toggle', keys: 'ctrl+shift+J' })).toEqual({ ok: true })
    expect(await chat()).toMatchObject({ keys: 'Ctrl+Shift+J', state: 'on' })
    expect([...keys.keys()]).not.toContain('Ctrl+Shift+J')
    expect(await api.set({ id: 'chat.toggle', keys: 'Ctrl+,' })).toEqual({ ok: false, reason: 'reserved' })
    expect(await api.set({ id: 'chat.toggle', keys: 'Ctrl+Alt+F9' })).toEqual({ ok: false, reason: 'used', by: 'shortcuts.record' })
    expect(await api.set({ id: 'newNote', keys: 'Ctrl+Shift+J' })).toEqual({ ok: false, reason: 'used', by: 'chat.shortcut' })
    expect(await api.set({ id: 'chat.toggle', keys: 'Ctrl+K' })).toEqual({ ok: false, reason: 'reserved' })
    await api.set({ id: 'chat.toggle', keys: null })
    expect(await chat()).toMatchObject({ state: 'off' })
  })
  it('refuses reserved, repeated and impossible combinations', async () => {
    const { api } = await setup()
    expect(await api.set({ id: 'newNote', keys: 'Ctrl+C' })).toEqual({ ok: false, reason: 'reserved' })
    expect(await api.set({ id: 'newNote', keys: 'alt+ctrl+F10' })).toEqual({ ok: false, reason: 'used', by: 'shortcuts.show' })
    expect(await api.set({ id: 'newNote', keys: 'N' })).toEqual({ ok: false, reason: 'invalid' })
  })
  it('changes, switches off and restores a shortcut', async () => {
    const { keys, api } = await setup()
    await api.set({ id: 'record', keys: 'ctrl+shift+F9' })
    expect([...keys.keys()].sort()).toEqual(['Ctrl+Alt+F10', 'Ctrl+Shift+F9'])
    await api.set({ id: 'record', keys: null })
    expect((await api.list()).find((s) => s.id === 'record')).toMatchObject({ keys: null, state: 'off' })
    await api.reset({ id: 'record' })
    expect((await api.list()).find((s) => s.id === 'record')).toMatchObject({ keys: 'Ctrl+Alt+F9', state: 'on' })
  })
  it('keeps the working one when another program holds the new one', async () => {
    const { keys, api } = await setup(['Ctrl+Alt+F11'])
    expect(await api.set({ id: 'record', keys: 'Ctrl+Alt+F11' })).toEqual({ ok: false, reason: 'taken' })
    // also while the person is pressing the keys, when nothing of ours is registered
    await api.pause({ on: true })
    expect(await api.set({ id: 'record', keys: 'Ctrl+Alt+F11' })).toEqual({ ok: false, reason: 'taken' })
    expect(keys.size).toBe(0)
    await api.pause({ on: false })
    expect((await api.list()).find((s) => s.id === 'record')).toMatchObject({ keys: 'Ctrl+Alt+F9', state: 'on' })
    expect([...keys.keys()].sort()).toEqual(['Ctrl+Alt+F10', 'Ctrl+Alt+F9'])
  })
  it('refuses the number pad with Alt alone, which types symbols', async () => {
    const { api } = await setup()
    for (const keys of ['Alt+num1', 'alt+shift+num0', 'Alt+numadd']) expect(await api.set({ id: 'record', keys })).toEqual({ ok: false, reason: 'altcode' })
    expect(await api.set({ id: 'record', keys: 'Ctrl+Alt+num1' })).toEqual({ ok: true })
  })
  it('names the shortcut of its own that holds the keys, and no other program', async () => {
    const { api, add } = await setup()
    await api.set({ id: 'show', keys: 'Ctrl+Alt+Space' })
    // dictation switched on afterwards, with these keys as its default
    add({ id: 'dictate', label: 'dictation.shortcut', keys: 'Ctrl+Alt+Space', run: () => {} })
    expect((await api.list()).find((s) => s.id === 'dictate')).toMatchObject({ state: 'taken', by: 'shortcuts.show' })
    expect((await api.list()).find((s) => s.id === 'show')).not.toHaveProperty('by')
  })

  it('lets go of every combination when the app quits', async () => {
    const { keys, quit } = await setup()
    expect(keys.size).toBeGreaterThan(0)
    // what the host calls on every module as the app quits
    await quit()
    expect(keys.size).toBe(0)
  })

  it('says when another program holds the keys, and lets go while the person picks new ones', async () => {
    const { keys, api } = await setup(['Ctrl+Alt+F9'])
    expect((await api.list()).find((s) => s.id === 'record')!.state).toBe('taken')
    await api.pause({ on: true })
    expect(keys.size).toBe(0)
    await api.pause({ on: false })
    expect(keys.size).toBe(1)
  })
})
