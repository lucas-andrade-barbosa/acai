import { afterEach, expect, it, vi } from 'vitest'
import { floating } from '@main/core/floating'

type Key = { key: string; meta: boolean }
const made = vi.hoisted(() => [] as { options: Record<string, unknown>; spaces: unknown[]; excludedFromShownWindowsMenu?: boolean; keys: ((e: { preventDefault(): void }, input: Key) => void)[] }[])
vi.mock('electron', () => ({
  screen: {},
  BrowserWindow: class {
    spaces: unknown[] = []
    keys: ((e: { preventDefault(): void }, input: Key) => void)[] = []
    webContents = { on: (_: string, f: (e: { preventDefault(): void }, input: Key) => void) => { this.keys.push(f) } }
    setBounds = vi.fn()
    setAlwaysOnTop = vi.fn()
    setContentProtection = vi.fn()
    setVisibleOnAllWorkspaces = (...args: unknown[]) => { this.spaces = args }
    constructor(public options: Record<string, unknown>) { made.push(this) }
  },
}))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => Object.defineProperty(process, 'platform', platform))
const open = (name: NodeJS.Platform) => {
  Object.defineProperty(process, 'platform', { value: name })
  floating({ x: 0, y: 0, width: 40, height: 40 }, true)
  return made.at(-1)!
}

it('is a panel on a Mac, over full screen apps, without taking the app out of the Dock', () => {
  const win = open('darwin')
  expect(win.options).toMatchObject({ type: 'panel', acceptFirstMouse: true, focusable: false, alwaysOnTop: true })
  expect(win.spaces).toEqual([true, { visibleOnFullScreen: true, skipTransformProcessType: true }])
  expect(win.excludedFromShownWindowsMenu).toBe(true)
})

it('does not let ⌘W of the menu close it on a Mac', () => {
  const win = open('darwin')
  const press = (input: Key) => { const e = { preventDefault: vi.fn() }; for (const f of win.keys) f(e, input); return e.preventDefault.mock.calls.length }
  expect([press({ key: 'w', meta: true }), press({ key: 'W', meta: true }), press({ key: 'v', meta: true }), press({ key: 'w', meta: false })]).toEqual([1, 1, 0, 0])
})

it('stays a plain window elsewhere', () => {
  const win = open('win32')
  expect(win.options).not.toHaveProperty('type')
  expect(win.keys).toHaveLength(0)
})
