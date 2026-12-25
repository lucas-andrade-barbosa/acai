import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { stopOnce } from '@main/core/lifecycle'
import { catchUncaught, safeError, TELL_APART, UNCAUGHT_TEXT, uncaughtHandler, type Phase, type Uncaught } from '@main/core/uncaught'

function setup(start: Phase = 'running') {
  const state = { phase: start, now: 0 }
  const ports = { phase: () => state.phase, now: () => state.now, log: vi.fn(), tell: vi.fn(), cannotStart: vi.fn() }
  const handler = uncaughtHandler(ports)
  return { state, ports, handle: (e: unknown, what: Uncaught = 'error') => handler(e, what) }
}

describe('an error nobody caught', () => {
  it('is caught whether it was thrown or a promise was left to fail', () => {
    const source = new EventEmitter(), handle = vi.fn()
    catchUncaught(source, handle)
    source.emit('uncaughtException', new Error('a'), 'uncaughtException')
    source.emit('unhandledRejection', 'b', Promise.resolve())
    expect(handle.mock.calls).toEqual([[expect.any(Error), 'error'], ['b', 'promise']])
  })

  it('is written down without its message or the folders of its path', () => {
    const e = Object.assign(new TypeError('cannot read "Reunião secreta" of ana@example.com sk-test-0000\n    at Reunião (nota.ts:1:1)'), { code: 'ERR_X' })
    e.stack = `TypeError: ${e.message}\n    at Decoder.open (C:\\Users\\Ana Exemplo\\AppData\\acai\\out\\main\\index.js:10:5)\n    at node:internal/process/task_queues:95:5`
    expect(safeError(e)).toEqual({ kind: 'TypeError', code: 'ERR_X', at: ['Decoder.open index.js:10:5', 'task_queues:95:5'] })
    const { ports, handle } = setup()
    handle(e)
    handle('um texto solto de uma nota')
    expect(JSON.stringify(ports.log.mock.calls)).not.toMatch(/Reunião|example\.com|sk-test|Exemplo|texto solto/)
    e.message = 'changed after the stack was taken'
    expect(safeError(e).at).toEqual([])
  })

  it('says once that something went wrong, however many follow, and stops writing the same one', () => {
    const { ports, handle } = setup()
    const again = new Error('again')
    for (let i = 0; i < 20; i++) handle(again)
    handle(new RangeError('another'))
    expect(ports.tell).toHaveBeenCalledTimes(1)
    expect(ports.log).toHaveBeenCalledTimes(4)
    expect(ports.cannotStart).not.toHaveBeenCalled()
  })

  it('tells of another problem a day later, never again of the same one', () => {
    const { state, ports, handle } = setup()
    const one = new Error('one'), two = new Error('two')
    handle(one); handle(two)
    expect(ports.tell).toHaveBeenCalledTimes(1)
    state.now = TELL_APART
    handle(one)
    expect(ports.tell).toHaveBeenCalledTimes(1)
    handle(two)
    expect(ports.tell).toHaveBeenCalledTimes(2)
    state.now = 5 * TELL_APART
    handle(one); handle(two)
    expect(ports.tell).toHaveBeenCalledTimes(2)
  })

  it('stops writing when there is no end of different ones', () => {
    const { ports, handle } = setup()
    for (let i = 0; i < 500; i++) handle(Object.assign(new Error('x'), { code: `E_${i}` }))
    expect(ports.log.mock.calls.length).toBeLessThan(110)
  })

  it('before the first window says that the app could not start, once', () => {
    const { ports, handle } = setup('starting')
    handle(new Error('a'))
    handle(new Error('b'))
    expect(ports.cannotStart).toHaveBeenCalledTimes(1)
    expect(ports.tell).not.toHaveBeenCalled()
  })

  it.each<Phase>(['starting', 'running', 'quitting'])('only writes down a promise nobody waited for (%s)', (phase) => {
    const { ports, handle } = setup(phase)
    const e = Object.assign(new Error('loading C:/Users/Ana/nota'), { code: 'ERR_ABORTED' })
    handle(e, 'promise')
    expect(ports.log).toHaveBeenCalledWith(`nobody caught a failed promise (${phase})`, expect.objectContaining({ code: 'ERR_ABORTED' }))
    expect(JSON.stringify(ports.log.mock.calls)).not.toContain('Ana')
    expect(ports.tell).not.toHaveBeenCalled()
    expect(ports.cannotStart).not.toHaveBeenCalled()
    // the same place, thrown this time, is still told
    handle(e)
    expect(ports.tell).toHaveBeenCalledTimes(phase === 'running' ? 1 : 0)
    expect(ports.cannotStart).toHaveBeenCalledTimes(phase === 'starting' ? 1 : 0)
  })

  it('while quitting says nothing, and the quit saves and leaves as ever', async () => {
    const { state, ports, handle } = setup()
    const done: string[] = []
    const quit = stopOnce(async () => {
      state.phase = 'quitting'
      handle(new Error('a page that was already gone'))
      await Promise.resolve()
      done.push('saved')
    }, () => { done.push('left') }, () => { done.push('failed') })
    await quit()
    expect(done).toEqual(['saved', 'left'])
    expect(ports.log).toHaveBeenCalledTimes(1)
    expect(ports.tell).not.toHaveBeenCalled()
    expect(ports.cannotStart).not.toHaveBeenCalled()
  })

  it('never fails itself, even when what it calls does', () => {
    const { ports, handle } = setup()
    ports.log.mockImplementation(() => { throw new Error('disk') })
    ports.tell.mockImplementation(() => { throw new Error('no screen') })
    expect(() => handle(new Error('a'))).not.toThrow()
    expect(ports.tell).toHaveBeenCalled()
  })

  it('speaks both languages', () => {
    expect(Object.keys(UNCAUGHT_TEXT.en)).toEqual(Object.keys(UNCAUGHT_TEXT['pt-BR']))
  })
})
