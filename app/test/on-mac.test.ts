import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromEvent, isReserved, keyLabel, normalize, otherKey, toElectron } from '@shared/accelerator'
import { shortcutsContract } from '@shared/contracts/shortcuts'
import { defineModule } from '@main/core/module'
import { shortcutsModule, type Shortcut, type ShortcutsService } from '@main/modules/shortcuts/shortcuts'
import { testHost } from './helpers'

// every feature is loaded for its real words and commands; some look at the window as soon as they are read
vi.hoisted(() => { Object.assign(globalThis, { window: { location: { hash: '' }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, acai: { invoke: () => new Promise(() => {}), on: () => () => {} } } }) })

const { commands } = await import('@app/core/registry')
await import('@app/core/strings')
const { dictionaries, shownTexts, translate } = await import('@app/core/i18n')
const { isMac, mainKey, replaceKeys, setPlatform, keyLabel: shown } = await import('@app/core/platform')
const { searchSettings } = await import('@app/core/settings-search')
const { chosenKeys, commandFor, pressed } = await import('@app/modules/library/shortcuts')

type Held = Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>>
const press = (code: string, key: string, held: Held = {}) => ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code, key, ...held })
beforeEach(() => setPlatform('darwin'))
afterEach(() => setPlatform('linux'))

describe('texts on a Mac', () => {
  const langs = ['pt-BR', 'en'] as const
  it('take the place of a text that exists, in both languages', () => {
    const extra = langs.map((lang) => Object.keys(dictionaries[lang]).filter((key) => key.endsWith('.onMac')).sort())
    expect(extra[0]!.length).toBeGreaterThan(20)
    expect(extra[1]).toEqual(extra[0])
    for (const lang of langs) for (const key of extra[0]!) expect(dictionaries[lang], key).toHaveProperty([key.slice(0, -'.onMac'.length)])
  })

  // the English plural of a window, another program, which exists for Windows only, and what is only ever shown on Linux
  const RIGHT = ['snapshots.window', 'calendar.guide.microsoft.export', 'desktop.noTray.hint', 'dictation.system.linuxWayland', 'shortcuts.global.wayland']
  const FOREIGN = /\bWindows\b|\bCtrl\b|\bAlt\b|\b[Tt]ray\b|[Bb]andeja|Task Manager|Gerenciador de Tarefas|PowerShell|WinGet|Backspace|[Tt]askbar|[Bb]arra de tarefas/
  it.each(langs)('never speak of another system or its keys, in %s', (lang) => {
    const texts = shownTexts(dictionaries[lang])
    expect(texts.length).toBeGreaterThan(1000)
    expect(texts.filter(([key, text]) => FOREIGN.test(text) && !RIGHT.includes(key))).toEqual([])
    // the same as what is drawn
    expect(texts.filter(([key]) => FOREIGN.test(translate(lang, key)) && !RIGHT.includes(key))).toEqual([])
  })
  it('are the usual ones elsewhere', () => {
    expect(translate('pt-BR', 'dictation.say.copied')).toContain('pressione Cmd+V')
    expect(translate('en', 'desktop.closeToTray')).toContain('menu bar')
    setPlatform('win32')
    expect(isMac()).toBe(false)
    expect(translate('pt-BR', 'dictation.say.copied')).toContain('pressione Ctrl+V')
    expect(translate('en', 'desktop.closeToTray.hint')).toBe('Meeting reminders keep arriving. To really quit, use the tray icon or Ctrl+Q.')
    for (const lang of langs) for (const [key, text] of shownTexts(dictionaries[lang])) {
      expect(key).not.toMatch(/\.onMac$/)
      expect(text).not.toMatch(/Cmd|\{keys:/)
    }
  })
  it('are the ones the settings search looks in', () => {
    expect(searchSettings('barra de menus', 'pt-BR').map((p) => p.id)).toContain('system')
    setPlatform('win32')
    expect(searchSettings('barra de menus', 'pt-BR').map((p) => p.id)).not.toContain('system')
  })
  it('have no keys written into what draws them', () => {
    const dir = join(import.meta.dirname, '../src/renderer/src')
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
    expect(files.filter((f) => /\(Ctrl\+/.test(readFileSync(join(dir, f), 'utf8')))).toEqual([])
  })
})

describe('keys on a Mac', () => {
  it('have Cmd as the main one', () => {
    expect(mainKey({ ctrlKey: false, metaKey: true })).toBe(true)
    expect(mainKey({ ctrlKey: true, metaKey: false })).toBe(false)
    expect(shown('Ctrl+Shift+N')).toBe('Cmd+Shift+N')
    expect(keyLabel('Ctrl+Alt+Super+F9', true)).toBe('Cmd+Option+Control+F9')
    expect(keyLabel('Ctrl+Alt+Super+F9', false)).toBe('Ctrl+Alt+Super+F9')
  })
  it('start the window\'s commands with Cmd and never with Control', () => {
    expect(commandFor(commands, press('KeyK', 'k', { metaKey: true }), '/')?.id).toBe('library.palette')
    expect(commandFor(commands, press('KeyK', 'k', { ctrlKey: true }), '/')).toBeUndefined()
    expect(commandFor(commands, press('KeyK', 'k', { ctrlKey: true, metaKey: true }), '/')).toBeUndefined()
    // with Cmd held Chromium gives the small letter, also with Shift
    expect(commandFor(commands, press('KeyN', 'n', { metaKey: true, shiftKey: true }), '/')?.id).toBe('notes.new')
    expect(commandFor(commands, press('KeyQ', 'q', { metaKey: true }), '/')?.id).toBe('desktop.quit')
  })
  it('replace in a note without taking Cmd+H, which hides the app', () => {
    expect(shown(replaceKeys())).toBe('Cmd+Option+F')
    expect(pressed(replaceKeys(), press('KeyF', 'ƒ', { metaKey: true, altKey: true }))).toBe(true)
    expect(pressed(replaceKeys(), press('KeyH', 'h', { metaKey: true }))).toBe(false)
    expect(pressed('Ctrl+F', press('KeyF', 'ƒ', { metaKey: true, altKey: true }))).toBe(false)
    setPlatform('win32')
    expect(pressed(replaceKeys(), press('KeyH', 'h', { ctrlKey: true }))).toBe(true)
  })
  it('use none that macOS keeps', () => {
    for (const c of commands) if (c.shortcut && !['desktop.quit', 'documents.print'].includes(c.id)) expect(isReserved(normalize(c.shortcut)!, true), c.id).toBe(false)
    expect(isReserved(replaceKeys(), true)).toBe(false)
  })
  it('are read from a press by the same names', () => {
    expect(fromEvent(press('KeyR', '®', { metaKey: true, altKey: true }), true)).toBe('Ctrl+Alt+R')
    expect(fromEvent(press('KeyR', 'r', { ctrlKey: true }), true)).toBe('Super+R')
    // Option alone types: the letter is known by its place
    expect(fromEvent(press('KeyC', 'ç', { altKey: true }), true)).toBe('Alt+C')
    expect(fromEvent(press('MetaLeft', 'Meta', { metaKey: true }), true)).toBeNull()
    const chosen = chosenKeys(commands, [{ id: 'chat.toggle', label: '', keys: 'Ctrl+Alt+J', defaultKeys: 'Ctrl+J', state: 'on', local: true }])
    expect(commandFor(chosen, press('KeyJ', '∆', { metaKey: true, altKey: true }), '/')?.id).toBe('chat.toggle')
  })
  it('name punctuation by position, whatever virtual key is told', () => {
    const semicolon = { ...press('Semicolon', ';', { metaKey: true }), keyCode: 59 }
    expect(fromEvent(semicolon, true)).toBe('Ctrl+;')
    expect(otherKey(semicolon, ';', true)).toBe(false)
    expect(otherKey({ ...semicolon, key: '…', altKey: true }, undefined, true)).toBe(false)
    // where that key types ç, and one that has no name
    expect(otherKey({ ...semicolon, key: 'ç' }, 'ç', true)).toBe(true)
    expect(otherKey(press('IntlBackslash', '§', { metaKey: true }), '§', true)).toBe(true)
  })
  it('are registered as Electron names them there', () => {
    expect(['Ctrl+Alt+F9', 'Ctrl+Super+J', 'Super+F5', 'F8'].map((keys) => toElectron(keys, true))).toEqual(['Command+Alt+F9', 'Command+Control+J', 'Control+F5', 'F8'])
    expect(toElectron('Ctrl+Super+J', false)).toBe('Ctrl+Super+J')
  })
})

describe('the shortcuts\' list on a Mac', () => {
  let t: ReturnType<typeof testHost>
  afterEach(() => t.dispose())
  async function setup(saved: Record<string, string> = {}) {
    const keys = new Set<string>()
    let offered: (() => ShortcutsService) | undefined
    t = testHost([
      shortcutsModule(() => ({ mac: true, register: (k) => { keys.add(k); return true }, unregister: (k) => { keys.delete(k) } })),
      defineModule({ id: 'desktop', setup(ctx) { ctx.provide('desktop', {} as never) } }),
      defineModule({ id: 'later', setup(ctx) { offered = () => ctx.use('shortcuts') } }),
    ])
    t.host.settings.set('shortcuts.keys', saved)
    await t.host.start()
    const api = t.client(shortcutsContract)
    return { keys, api, of: async (id: string) => (await api.list()).find((s) => s.id === id), add: (s: Shortcut) => offered!().add(s) }
  }
  const dictate: Shortcut = { id: 'dictate', label: 'dictation.shortcut', keys: 'Ctrl+Alt+Space', run: () => {} }

  it('gives another default where macOS keeps the usual one', async () => {
    const { keys, api, add, of } = await setup()
    add(dictate)
    expect(await of('dictate')).toMatchObject({ keys: 'Ctrl+Shift+Space', defaultKeys: 'Ctrl+Shift+Space', state: 'on' })
    await api.set({ id: 'dictate', keys: 'Ctrl+Shift+F8' })
    expect(await api.reset({ id: 'dictate' })).toEqual({ ok: true })
    expect([...keys]).toEqual(['Ctrl+Alt+F9', 'Ctrl+Alt+F10', 'Ctrl+Shift+Space'])
  })
  it('keeps what was chosen on another system, and says which of it cannot work here', async () => {
    const { keys, of, add } = await setup({ record: 'Ctrl+Shift+R', show: 'Ctrl+M', newNote: 'Alt+N', 'chat.toggle': 'Ctrl+H' })
    add({ id: 'chat.toggle', label: 'chat.shortcut', keys: 'Ctrl+J', local: true, run: () => {} })
    expect([...keys]).toEqual(['Ctrl+Shift+R'])
    for (const id of ['show', 'newNote', 'chat.toggle']) expect(await of(id)).toMatchObject({ state: 'taken' })
  })
  it('refuses what macOS or almost every program uses, and what Option types', async () => {
    const { api } = await setup()
    for (const keys of ['Ctrl+Q', 'Ctrl+W', 'Ctrl+H', 'Ctrl+M', 'Ctrl+Space', 'Ctrl+,', 'Super+Space', 'Ctrl+Shift+4', 'Super+Ctrl+Q']) expect(await api.set({ id: 'record', keys }), keys).toEqual({ ok: false, reason: 'reserved' })
    for (const keys of ['Alt+C', 'Alt+Shift+2', 'Alt+;']) expect(await api.set({ id: 'record', keys }), keys).toEqual({ ok: false, reason: 'altcode' })
    for (const keys of ['Ctrl+Alt+R', 'Alt+F5', 'Super+R', 'Alt+Space']) expect(await api.set({ id: 'record', keys }), keys).toEqual({ ok: true })
  })
})
