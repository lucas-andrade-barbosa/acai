import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Settings } from '@main/core/settings'
import { createMainWindow, PAGE, setClosing } from '@main/core/window'
import app from '@main/modules/app'
import { testHost } from './helpers'

// a background run would change what is under test, and it is read when the module loads
vi.hoisted(() => { delete process.env.ACAI_BACKGROUND })
const windows = vi.hoisted(() => [] as { emit(event: string, e?: unknown): boolean; show: () => void; maximize: () => void; hide: () => void; setFullScreen: () => void; isFullScreen: () => boolean; colours: string[]; options: Record<string, unknown> }[])
const theme = vi.hoisted(() => ({ shouldUseDarkColors: false, themeSource: 'system', heard: new Set<() => void>(), on: (_: string, f: () => void) => { theme.heard.add(f) }, off: (_: string, f: () => void) => { theme.heard.delete(f) } }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const area = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  class BrowserWindow extends EventEmitter {
    show = vi.fn(() => { this.emit('show') })
    showInactive = vi.fn()
    maximize = vi.fn()
    hide = vi.fn()
    loadFile = vi.fn()
    loadURL = vi.fn()
    colours: string[] = []
    setFullScreen = vi.fn()
    isFullScreen = vi.fn(() => false)
    setBackgroundColor = (c: string) => { this.colours.push(c) }
    setAccentColor = (c: string) => { this.colours.push(`outline ${c}`) }
    isDestroyed = () => false
    isMinimized = () => false
    isMaximized = () => false
    getNormalBounds = () => ({ x: 10, y: 10, width: 900, height: 700 })
    constructor(public options: Record<string, unknown>) { super(); windows.push(this) }
  }
  return {
    app: { on: vi.fn(), quit: vi.fn() }, BrowserWindow, nativeTheme: theme, clipboard: {}, ClipboardItem: class {}, shell: {},
    screen: { getAllDisplays: () => [area], getDisplayNearestPoint: () => area, getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  }
})

const dir = mkdtempSync(join(tmpdir(), 'acai-window-'))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('keeps a hidden start hidden when the window was maximised, and maximises it when first shown', () => {
  const stateFile = join(dir, 'window.json')
  writeFileSync(stateFile, JSON.stringify({ x: 10, y: 10, width: 900, height: 700, maximized: true }))
  createMainWindow({ get: () => 'system' } as unknown as Settings, { stateFile, hidden: true })
  const win = windows[0]!
  win.emit('ready-to-show')
  expect(win.show).not.toHaveBeenCalled()
  expect(win.maximize).not.toHaveBeenCalled()
  // quitting before it was ever shown keeps what was remembered
  win.emit('close')
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ maximized: true })
  win.show()
  expect(win.maximize).toHaveBeenCalledTimes(1)
})

it('paints what Windows draws around the page in the page\'s own colour, also when the theme changes', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    createMainWindow({ get: () => 'light' } as unknown as Settings)
    const win = windows.at(-1)!
    expect(theme.themeSource).toBe('light')
    expect(win.colours.splice(0)).toEqual([PAGE.light, `outline ${PAGE.light}`])
    theme.shouldUseDarkColors = true
    for (const heard of theme.heard) heard()
    expect(win.colours.splice(0)).toEqual([PAGE.dark, `outline ${PAGE.dark}`])
    const before = theme.heard.size
    win.emit('closed')
    expect(theme.heard.size).toBe(before - 1)
  } finally { Object.defineProperty(process, 'platform', platform); theme.shouldUseDarkColors = false }
})

const on = (platform: NodeJS.Platform, work: () => void): void => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: platform })
  try { work() } finally { Object.defineProperty(process, 'platform', real) }
}

it('leaves room for the window buttons on a Mac only', () => {
  on('darwin', () => createMainWindow({ get: () => 'light' } as unknown as Settings))
  expect(windows.at(-1)!.options).toMatchObject({ titleBarStyle: 'hidden', titleBarOverlay: { height: 44 }, trafficLightPosition: { x: 14, y: 15 } })
  on('win32', () => createMainWindow({ get: () => 'light' } as unknown as Settings))
  expect(windows.at(-1)!.options).not.toHaveProperty('titleBarOverlay')
})

it('leaves full screen on a Mac before hiding, which would otherwise leave a black screen', () => {
  setClosing({ action: () => 'hide', ask: () => {} })
  try {
    on('darwin', () => {
      createMainWindow({ get: () => 'light' } as unknown as Settings)
      const win = windows.at(-1)!
      const close = () => win.emit('close', { preventDefault: () => {} })
      close()
      expect(win.hide).toHaveBeenCalledTimes(1)
      vi.mocked(win.isFullScreen).mockReturnValue(true)
      close()
      expect(win.setFullScreen).toHaveBeenCalledWith(false)
      expect(win.hide).toHaveBeenCalledTimes(1)
      win.emit('leave-full-screen')
      expect(win.hide).toHaveBeenCalledTimes(2)
    })
  } finally { setClosing({ action: () => 'close', ask: () => {} }) }
})

it('tells the app before a Mac hides the window, whose close button the page does not see', () => {
  const hiding = vi.fn()
  setClosing({ action: () => 'hide', ask: () => {} })
  try {
    for (const [platform, told] of [['darwin', 1], ['win32', 0]] as const) {
      on(platform, () => {
        createMainWindow({ get: () => 'light' } as unknown as Settings, { hiding })
        windows.at(-1)!.emit('close', { preventDefault: () => {} })
      })
      expect(hiding, platform).toHaveBeenCalledTimes(told)
      expect(windows.at(-1)!.hide).toHaveBeenCalledTimes(1)
      hiding.mockClear()
    }
  } finally { setClosing({ action: () => 'close', ask: () => {} }) }
})

it('knows the page\'s colours as the styles have them', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/renderer/src/styles/app.css'), 'utf8')
  const bg = (selector: string) => /--bg: (#\w+)/.exec(css.slice(css.indexOf(`\n${selector} {`)))![1]
  expect({ light: bg(':root'), dark: bg("[data-theme='dark']") }).toEqual(PAGE)
})

it('is dark until the person chooses, and what they chose stays and reaches Windows\' own parts', async () => {
  const t = testHost([app])
  try {
    expect(t.host.settings.get('app.theme')).toBe('dark')
    for (const chosen of ['light', 'system', 'dark'] as const) {
      t.host.settings.set('app.theme', chosen)
      expect(t.host.settings.get('app.theme')).toBe(chosen)
      expect(theme.themeSource).toBe(chosen)
    }
  } finally { await t.dispose() }
})
