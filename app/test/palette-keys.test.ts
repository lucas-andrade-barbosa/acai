import { expect, it, vi } from 'vitest'
import type { Command } from '../src/renderer/src/core/module'
import { commands } from '../src/renderer/src/core/registry'
import { periodRange } from '../src/renderer/src/modules/library/period'
import { commandFor, PALETTE, pressed, started } from '../src/renderer/src/modules/library/shortcuts'

// every feature is loaded for its real commands; some look at the window as soon as they are read
vi.hoisted(() => { Object.assign(globalThis, { window: { location: { hash: '' }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, acai: { invoke: () => new Promise(() => {}), on: () => () => {} } } }) })

const keys = (key: string, held = '') => ({ key, ctrlKey: held.includes('c'), shiftKey: held.includes('s'), altKey: held.includes('a'), metaKey: held.includes('m') })
it('matches exactly the keys written', () => {
  expect(pressed('Ctrl+Shift+N', keys('N', 'cs'))).toBe(true)
  expect(pressed('Ctrl+Shift+N', keys('n', 'c'))).toBe(false)
  expect(pressed('Ctrl+K', keys('k', 'cs'))).toBe(false)
  expect(pressed('Ctrl+K', keys('k', 'cm'))).toBe(false)
  expect(pressed('Ctrl++', keys('+', 'c'))).toBe(true)
})
it('finds the command allowed on this page and never one for plain typing', () => {
  const list = [{ id: 'a', label: 'a', shortcut: 'Ctrl+J', when: (p: string) => p === '/', run() {} }, { id: 'b', label: 'b', shortcut: 'N', run() {} }, { id: 'c', label: 'c', shortcut: 'F2', run() {} }] satisfies Command[]
  expect(commandFor(list, keys('j', 'c'), '/')?.id).toBe('a')
  expect(commandFor(list, keys('j', 'c'), '/note/1')).toBeUndefined()
  expect(commandFor(list, keys('n'), '/')).toBeUndefined()
  expect(commandFor(list, keys('F2'), '/')?.id).toBe('c')
})
it('starts nothing behind an open dialog', () => {
  const list = [{ id: PALETTE, label: 'p', shortcut: 'Ctrl+K', run() {} }, { id: 'b', label: 'b', shortcut: 'Ctrl+J', run() {} }] satisfies Command[]
  const ids = (open: 'palette' | 'dialog' | null) => ['k', 'j', 'x'].map((k) => { const c = started(list, keys(k, 'c'), '/', open); return c ? c.id : c })
  expect(ids(null)).toEqual([PALETTE, 'b', undefined])
  expect(ids('palette')).toEqual([PALETTE, null, undefined])
  expect(ids('dialog')).toEqual([null, null, undefined])
})
it('lets the person quit whatever is open, and nothing else', () => {
  for (const open of [null, 'palette', 'dialog'] as const) expect(started(commands, keys('q', 'c'), '/', open)?.id).toBe('desktop.quit')
  expect(commands.filter((c) => c.always).map((c) => c.id)).toEqual(['desktop.quit'])
})
it('turns a period into whole days', () => {
  const now = new Date(2026, 11, 23, 15, 30), day = (m: number, d: number) => new Date(2026, m, d).getTime()
  expect(periodRange('any', null, null, now)).toEqual({})
  expect(periodRange('today', null, null, now)).toEqual({ from: day(11, 23) })
  expect(periodRange('week', null, null, now)).toEqual({ from: day(11, 17) })
  expect(periodRange('year', null, null, now)).toEqual({ from: day(0, 1) })
  expect(periodRange('custom', '2026-12-01', '2026-12-05', now)).toEqual({ from: day(11, 1), to: day(11, 6) - 1 })
  expect(periodRange('custom', 'x', '', now)).toEqual({})
})
