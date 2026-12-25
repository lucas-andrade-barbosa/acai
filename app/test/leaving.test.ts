import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deadline } from '@main/core/lifecycle'
import { OpenWindows, watchPage, type PageEvents, type Unanswered } from '@main/modules/notes/leaving'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Quits with one window asking about unsaved text, and says how that ended. */
function quitting(windows: OpenWindows, ask: () => void = () => {}, question: (withdrawn: AbortSignal) => Promise<Unanswered> = async () => { throw new Error('asked for no reason') }) {
  const state = { end: '' }
  deadline(windows.settle(ask, question)).then(() => { state.end = 'left' }, () => { state.end = 'cut' })
  return state
}
describe('quitting with open windows', () => {
  it('ends at once without windows, and when all have saved', async () => {
    const windows = new OpenWindows()
    const none = quitting(windows)
    await vi.advanceTimersByTimeAsync(0)
    expect(none.end).toBe('left')
    windows.add(1); windows.add(2)
    const two = quitting(windows, () => windows.left(1))
    await vi.advanceTimersByTimeAsync(100)
    expect(two.end).toBe('')
    windows.left(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(two.end).toBe('left')
  })
  it('gives up on a window that does not answer and had nothing unsaved', async () => {
    const windows = new OpenWindows()
    windows.add(1)
    windows.pending(1, true); windows.pending(1, false)
    const q = quitting(windows)
    await vi.advanceTimersByTimeAsync(7900)
    expect(q.end).toBe('')
    await vi.advanceTimersByTimeAsync(100)
    expect(q.end).toBe('left')
  })
  describe('when a window with unsaved text does not answer', () => {
    /** A question that stays open until the test answers it. */
    const asked = () => {
      const open: { answer(a: Unanswered): void; withdrawn: AbortSignal }[] = []
      return { open, question: (withdrawn: AbortSignal) => new Promise<Unanswered>((answer) => { open.push({ answer, withdrawn }) }) }
    }
    const hanging = () => { const windows = new OpenWindows(); windows.add(1); windows.pending(1, true); return windows }

    it('never leaves without the person deciding, who has all the time', async () => {
      const windows = hanging(), { open, question } = asked()
      const q = quitting(windows, () => {}, question)
      await vi.advanceTimersByTimeAsync(7900)
      expect(open).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect([open.length, q.end]).toEqual([1, ''])
      open[0]!.answer('leave')
      await vi.advanceTimersByTimeAsync(0)
      expect(q.end).toBe('left')
    })
    it('waits again when told to, and asks again', async () => {
      const windows = hanging(), { open, question } = asked(), ask = vi.fn()
      const q = quitting(windows, ask, question)
      await vi.advanceTimersByTimeAsync(60_000)
      open[0]!.answer('wait')
      await vi.advanceTimersByTimeAsync(7900)
      expect([ask.mock.calls.length, open.length]).toEqual([2, 1])
      await vi.advanceTimersByTimeAsync(60_000)
      expect([open.length, q.end]).toEqual([2, ''])
      // saved after all
      windows.pending(1, false); windows.left(1)
      await vi.advanceTimersByTimeAsync(0)
      expect([open[1]!.withdrawn.aborted, q.end]).toEqual([true, 'left'])
    })
    it('takes the question back when the page asks itself, and waits for that answer', async () => {
      const windows = hanging(), { open, question } = asked()
      const q = quitting(windows, () => {}, question)
      await vi.advanceTimersByTimeAsync(9000)
      windows.asking(1)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect([open.length, open[0]!.withdrawn.aborted, q.end]).toEqual([1, true, ''])
      windows.left(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(q.end).toBe('left')
    })
    it('asks about it also when another window has answered', async () => {
      const windows = hanging(), { open, question } = asked()
      windows.add(2)
      const q = quitting(windows, () => windows.left(2), question)
      await vi.advanceTimersByTimeAsync(9000)
      expect(open).toHaveLength(1)
      open[0]!.answer('leave')
      await vi.advanceTimersByTimeAsync(0)
      expect(q.end).toBe('left')
    })
    it('does not ask when the computer shuts down, and stops asking when it does so meanwhile', async () => {
      const windows = hanging()
      windows.rush()
      const q = quitting(windows)
      await vi.advanceTimersByTimeAsync(2900)
      expect(q.end).toBe('')
      await vi.advanceTimersByTimeAsync(100)
      expect(q.end).toBe('left')

      const later = hanging(), { open, question } = asked()
      const r = quitting(later, () => {}, question)
      await vi.advanceTimersByTimeAsync(60_000)
      later.rush()
      await vi.advanceTimersByTimeAsync(0)
      expect([open[0]!.withdrawn.aborted, r.end]).toEqual([true, 'left'])
    })
  })
  it('waits for a slow page that only then says it is asking', async () => {
    const windows = new OpenWindows()
    windows.add(1)
    const q = quitting(windows, () => { setTimeout(() => windows.asking(1), 5000) })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(q.end).toBe('')
    windows.left(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(q.end).toBe('left')
  })
  it('waits without a limit for a person deciding, and goes on after the answer', async () => {
    const windows = new OpenWindows()
    windows.add(1); windows.add(2)
    const q = quitting(windows, () => { windows.asking(1); windows.asking(1) })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(q.end).toBe('')
    windows.left(1) // window 2 never answered
    await vi.advanceTimersByTimeAsync(0)
    expect(q.end).toBe('left')
    // nothing holds the next wait
    const stuck = deadline(new Promise(() => {})).catch(() => 'cut')
    await vi.advanceTimersByTimeAsync(13_000)
    expect(await stuck).toBe('cut')
  })
  for (const [name, args] of [['its page crashes', ['render-process-gone']], ['it is destroyed', ['destroyed']], ['its page is loaded again', ['did-start-navigation', { isMainFrame: true, isSameDocument: false }]]] as [string, [string, ...unknown[]]][]) it(`stops waiting for a window when ${name}`, async () => {
    const windows = new OpenWindows(), page = new EventEmitter()
    watchPage(page as unknown as PageEvents, () => windows.left(1))
    windows.add(1)
    const q = quitting(windows, () => windows.asking(1))
    await vi.advanceTimersByTimeAsync(60_000)
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true }) // only another address in the app
    page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(q.end).toBe('')
    page.emit(...args)
    await vi.advanceTimersByTimeAsync(0)
    expect(q.end).toBe('left')
  })
})
