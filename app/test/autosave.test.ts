import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const calls: unknown[] = []
vi.stubGlobal('window', { acai: { invoke: async (channel: string, input: unknown) => { calls.push([channel, input]); return { ok: true } }, on: () => () => {} }, addEventListener: () => {} })
const { Autosave, autosaveFor, flushAll } = await import('@app/modules/notes/autosave')
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('saves the newest value while typing goes on, one save at a time', async () => {
  const saved: number[] = []
  let running = 0, most = 0
  const a = new Autosave<number>(async (v) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 200)); running--; saved.push(v) }, () => {}, 100)
  for (let i = 1; i <= 20; i++) { a.change(i); await vi.advanceTimersByTimeAsync(30) }
  await vi.advanceTimersByTimeAsync(1000)
  expect(saved.at(-1)).toBe(20)
  expect(saved.length).toBeGreaterThan(1)
  expect(most).toBe(1)
  expect(a.dirty).toBe(false)
})
it('flushing saves a change made a moment ago, even during another save', async () => {
  const saved: string[] = []
  const a = new Autosave<string>(async (v) => { await Promise.resolve(); saved.push(v) })
  a.change('a'); const first = a.flush(); a.change('b')
  await Promise.all([first, flushAll()])
  expect(saved.at(-1)).toBe('b')
})
it('keeps a value that could not be saved and tries again', async () => {
  const states: string[] = [], saved: string[] = []
  let broken = true
  const a = new Autosave<string>(async (v) => { if (broken) throw new Error('disk full'); saved.push(v) }, (s) => states.push(s))
  a.change('x'); await a.flush()
  expect(states).toEqual(['failed'])
  broken = false
  await vi.advanceTimersByTimeAsync(3100)
  expect([saved, states]).toEqual([['x'], ['failed', 'saved']])
})
it('goes on from text that could not be saved when the page is opened again', async () => {
  const saved: string[] = []
  let broken = true
  const open = () => autosaveFor<string>('n1:userDoc', async (v) => { if (broken) throw new Error('disk full'); saved.push(v) })
  const first = open()
  first.change('one'); await first.flush()
  const second = open()
  expect(second).toBe(first)
  expect([second.pending?.value, second.failed]).toEqual(['one', true])
  expect(autosaveFor('n2:userDoc', async () => {})).not.toBe(first)
  second.change('one two')
  broken = false
  await vi.advanceTimersByTimeAsync(4000)
  expect([saved, second.pending, second.failed]).toEqual([['one two'], undefined, false])
  expect(open()).not.toBe(first)
})
it('still offers a value while it is being saved', async () => {
  const a = autosaveFor<string>('n3:title', () => new Promise((r) => setTimeout(r, 100)))
  a.change('x'); const done = a.flush()
  expect(autosaveFor('n3:title', async () => {}).pending?.value).toBe('x')
  await vi.advanceTimersByTimeAsync(100); await done
  expect(a.pending).toBeUndefined()
})
it('tells the app when text starts to wait for saving and when all of it is stored, before anything else can hang', async () => {
  calls.length = 0
  let broken = true
  const a = new Autosave<string>(async () => { if (broken) throw new Error('disk full') }), b = new Autosave<string>(async () => {})
  a.change('x')
  // at the keystroke itself, not when the save runs
  expect(calls).toEqual([['notes.pending', { unsaved: true }]])
  a.change('xy'); b.change('y')
  await flushAll()
  expect(calls).toHaveLength(1)
  broken = false
  await flushAll()
  expect(calls.slice(1)).toEqual([['notes.pending', { unsaved: false }]])
})
