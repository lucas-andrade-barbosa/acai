import { describe, expect, it, vi } from 'vitest'
import { restoreMaximized } from '@main/core/bounds'
import { holdQuit, QUIT_WAIT, reloadBudget, stopOnce } from '@main/core/lifecycle'
import { writeLoginItem, type LoginApi } from '@main/modules/desktop/login'

describe('quitting', () => {
  it('stops once and leaves only when that stop is over, also when asked twice', async () => {
    let finish = () => {}
    const stop = vi.fn(() => new Promise<void>((done) => { finish = done }))
    const exit = vi.fn()
    const quit = stopOnce(stop, exit, () => {})
    const both = [quit(), quit()]
    await Promise.resolve()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()
    finish()
    await Promise.all(both)
    expect(exit).toHaveBeenCalledTimes(1)
  })
  it('leaves after a while when stopping never ends, also when asked again', async () => {
    vi.useFakeTimers()
    try {
      const exit = vi.fn()
      const failed = vi.fn()
      const quit = stopOnce(() => new Promise(() => {}), exit, failed)
      void quit()
      await vi.advanceTimersByTimeAsync(QUIT_WAIT - 1)
      const again = quit()
      expect(exit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await again
      expect(failed).toHaveBeenCalledTimes(1)
      expect(exit).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  it('never cuts short the time a person takes to answer, and waits again after it', async () => {
    vi.useFakeTimers()
    try {
      const exit = vi.fn()
      const quit = stopOnce(() => new Promise(() => {}), exit, () => {})
      const answered = holdQuit()
      void quit()
      await vi.advanceTimersByTimeAsync(10 * QUIT_WAIT)
      expect(exit).not.toHaveBeenCalled()
      answered()
      answered()
      await vi.advanceTimersByTimeAsync(QUIT_WAIT - 500)
      expect(exit).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(500)
      expect(exit).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  it('leaves even when stopping fails', async () => {
    const exit = vi.fn()
    const failed = vi.fn()
    await stopOnce(async () => { throw new Error('disk') }, exit, failed)()
    expect(failed).toHaveBeenCalled()
    expect(exit).toHaveBeenCalled()
  })
})

describe('a crashed page', () => {
  it('is loaded again a few times, then left alone until a calm minute passes', () => {
    let now = 0
    const may = reloadBudget(2, 60_000, () => now)
    expect([may(), may(), may()]).toEqual([true, true, false])
    now = 61_000
    expect(may()).toBe(true)
  })
})

describe('a window left maximised', () => {
  it('is maximised the first time it is shown and remembers that until then', () => {
    let shown = () => {}
    const win = { once: (_e: 'show', fn: () => void) => { shown = fn }, maximize: vi.fn() }
    const pending = restoreMaximized(win, true)
    expect(pending()).toBe(true)
    expect(win.maximize).not.toHaveBeenCalled()
    shown()
    expect(win.maximize).toHaveBeenCalledTimes(1)
    expect(pending()).toBe(false)
  })
  it('is left alone when it was not', () => {
    let shown = () => {}
    const win = { once: (_e: 'show', fn: () => void) => { shown = fn }, maximize: vi.fn() }
    restoreMaximized(win, false)
    shown()
    expect(win.maximize).not.toHaveBeenCalled()
  })
})

describe('start with the computer', () => {
  const api = (isPackaged: boolean, disabled = false) => ({ isPackaged, get: () => ({ launchItems: disabled ? [{ enabled: false }] : [] }), set: vi.fn<LoginApi['set']>() })
  it('never registers a development or test run', () => {
    const dev = api(false), test = api(true)
    writeLoginItem(dev, false, true, true, 'open', 'win32')
    writeLoginItem(test, true, true, true, 'open', 'win32')
    expect(dev.set).not.toHaveBeenCalled()
    expect(test.set).not.toHaveBeenCalled()
  })
  it('registers what the person chose', () => {
    const a = api(true)
    writeLoginItem(a, false, true, true, 'open', 'win32')
    expect(a.set).toHaveBeenLastCalledWith({ openAtLogin: true, enabled: true, args: ['--hidden'] })
    writeLoginItem(a, false, false, true, 'open', 'win32')
    expect(a.set).toHaveBeenLastCalledWith({ openAtLogin: false, enabled: true, args: ['--hidden'] })
  })
  it('does not switch on again what was switched off in Task Manager', () => {
    const a = api(true, true)
    writeLoginItem(a, false, true, false, 'hidden', 'win32')
    expect(a.set).toHaveBeenLastCalledWith({ openAtLogin: true, enabled: false, args: [] })
  })
  it('writes nothing for "start hidden" while start-up is off', () => {
    const a = api(true)
    writeLoginItem(a, false, false, false, 'hidden', 'win32')
    expect(a.set).not.toHaveBeenCalled()
  })
})
