import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AppError, defineContract, method } from '@shared/contract'
import { logger, logTo } from '@main/core/log'
import { defineModule } from '@main/core/module'
import { testHost } from './helpers'

const contract = defineContract('demo', {
  double: method(z.object({ n: z.number() })).returns<number>(),
  fail: method(z.object({ how: z.enum(['known', 'unknown']) })).returns<void>(),
}, {} as { ping: { n: number } })

const demo = defineModule({
  id: 'demo',
  migrations: [{ id: 'demo/001', sql: 'CREATE TABLE demo (n INTEGER)' }],
  settings: { 'demo.size': z.number().min(1).default(3) },
  setup(ctx) {
    ctx.handle(contract, {
      double: ({ n }) => n * 2,
      fail: ({ how }) => { throw how === 'known' ? new AppError('nope', 'Not today') : new Error('boom') },
    })
  },
})

let t: ReturnType<typeof testHost>
afterEach(() => t.dispose())

describe('host', () => {
  it('answers quietly, without an error in the log, what the screen asks once the database is closed', async () => {
    let release = (): void => {}
    const slow = defineContract('slow', { read: method(z.object({})).returns<number>() }, {})
    const reads = defineModule({
      id: 'slow',
      migrations: [{ id: 'slow/001', sql: 'CREATE TABLE slow (n INTEGER)' }],
      setup(ctx) {
        ctx.handle(slow, { read: async () => { await new Promise<void>((done) => { release = done }); return ctx.db.all('SELECT n FROM slow').length } })
      },
    })
    t = testHost([reads])
    const log = join(t.dir, 'main.log')
    logTo(log)
    const under = t.host.invoke('slow.read', {})
    await t.host.stop()
    release()
    const quiet = { ok: false, error: { code: 'quitting' } }
    expect(await under).toMatchObject(quiet)
    expect(await t.host.invoke('slow.read', {})).toMatchObject(quiet)
    const written = readFileSync(log, 'utf8')
    expect(written).toContain('info [host] slow.read came after the database closed')
    expect(written).toContain('warn [host] slow.read was cut off by quitting {"code":')
    expect(written).not.toContain(' error ')
    // the name of the call, never what the error said
    expect(written).not.toContain('database is not open')
  })

  it('logs a module that fails to stop, and still stops the others', async () => {
    let stopped = false
    t = testHost([defineModule({ id: 'bad', setup() {}, stop() { throw new Error('x') } }), defineModule({ id: 'good', setup() {}, async stop() { await Promise.resolve(); stopped = true } })])
    const log = join(t.dir, 'main.log')
    logTo(log)
    await t.host.stop()
    expect(stopped).toBe(true)
    expect(readFileSync(log, 'utf8')).toContain('error [host] module failed to stop: bad')
  })

  it('validates input before a handler sees it', async () => {
    t = testHost([demo])
    expect(await t.host.invoke('demo.double', { n: 4 })).toEqual({ ok: true, value: 8 })
    expect(await t.host.invoke('demo.double', { n: 'x' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(await t.host.invoke('demo.missing', {})).toMatchObject({ ok: false, error: { code: 'unknown_method' } })
  })
  it('keeps the code of expected errors', async () => {
    t = testHost([demo])
    await expect(t.client(contract).fail({ how: 'known' })).rejects.toMatchObject({ code: 'nope' })
    await expect(t.client(contract).fail({ how: 'unknown' })).rejects.toMatchObject({ code: 'internal' })
  })
  it('one module failing to start does not stop the others', async () => {
    let started = false
    t = testHost([defineModule({ id: 'bad', setup() {}, start() { throw new Error('x') } }), defineModule({ id: 'good', setup() {}, start() { started = true } })])
    await t.host.start()
    expect(started).toBe(true)
  })
  it('writes what failed to the log without the words of the error', async () => {
    const wrong = () => { throw new TypeError('words of a note') }
    t = testHost([defineModule({ id: 'bad', setup(ctx) { ctx.bus.on('app.quitting', wrong); ctx.handle(contract, { double: wrong, fail: wrong }) }, start: wrong })])
    const file = join(t.dir, 'main.log')
    logTo(file)
    await t.host.start()
    t.host.bus.emit('app.quitting', {})
    await t.host.invoke('demo.double', { n: 1 })
    const written = readFileSync(file, 'utf8')
    for (const what of ['module failed to start: bad', 'listener failed: app.quitting', 'demo.double failed']) expect(written).toContain(`${what} {"kind":"TypeError"`)
    expect(written).not.toContain('words')
  })
})

describe('the log', () => {
  beforeEach(() => { t = testHost([]); logTo(join(t.dir, 'main.log')) })
  /** the line this was written as */
  const written = (data: unknown): string => {
    logger('x').error('failed', data)
    return readFileSync(join(t.dir, 'main.log'), 'utf8').trimEnd().split('\n').at(-1)!
  }
  const PRIVATE = /Reunião|Exemplo|example\.com|sk-test/
  const failure = () => Object.assign(new TypeError('no "Reunião secreta" in C:\\Users\\Ana Exemplo for ana@example.com with sk-test-0000'), { code: 'ENOENT', path: 'C:\\Users\\Ana Exemplo\\Reunião.md' })

  it('writes the kind, the code and the place of an error, never its words', () => {
    const line = written(failure())
    expect(line).toMatch(/ error \[x\] failed \{"kind":"TypeError","code":"ENOENT","at":\["[^"]*core\.test\.ts:\d+:\d+"/)
    expect(line).not.toMatch(PRIVATE)
    expect(readFileSync(join(t.dir, 'main.log'), 'utf8').match(/\n/g)).toHaveLength(1)
  })
  it('does the same with what caused it, and with several at once', () => {
    const line = written(new Error('Reunião', { cause: new AggregateError([failure(), 'Reunião'], 'Reunião', { cause: 'ana@example.com' }) }))
    expect(line).toContain('"cause":{"kind":"AggregateError"')
    expect(line).toContain('"errors":[{"kind":"TypeError","code":"ENOENT"')
    expect(line).toContain('"cause":{"kind":"string","at":[]}')
    expect(line).not.toMatch(PRIVATE)
  })
  it('does the same with one inside other data, also when it can turn itself into text', () => {
    const own = Object.assign(failure(), { toJSON: () => ({ message: 'Reunião secreta' }) })
    const line = written({ noteId: 'n1', tries: [{ why: failure() }, own] })
    expect(line).toContain('{"noteId":"n1","tries":[{"why":{"kind":"TypeError"')
    expect(line).not.toMatch(PRIVATE)
  })
  it('does not write a text that was thrown', () => {
    expect(written('Reunião secreta')).toContain('failed {"kind":"string","at":[]}')
  })
  it('does the same with what only looks like an error', () => {
    const odd = { message: 'Reunião secreta', stack: 'at C:\\Users\\Ana Exemplo' }
    expect(written(odd)).toContain('failed {"kind":"object","at":[]}')
    expect(written({ noteId: 'n1', why: odd })).toContain('{"noteId":"n1","why":{"kind":"object","at":[]}}')
  })
  it('never fails, whatever it is given', () => {
    const round: { self?: unknown } = {}, e = new Error('Reunião')
    round.self = round; e.cause = e
    expect(written(round)).toContain('{"unreadable":true}')
    expect(written(e)).toContain('"cause":{"kind":"Error"')
    expect(written({ big: 1n })).toContain('{"unreadable":true}')
  })
  it('keeps the app\u2019s own codes and the numbers of the database, but no other text in their place', () => {
    expect(written(new AppError('speech_refused', 'Reunião'))).toContain('"code":"speech_refused"')
    expect(written(Object.assign(new Error('Reunião'), { code: 'ERR_SQLITE_ERROR', errcode: 787 }))).toContain('"code":"ERR_SQLITE_ERROR","errcode":787')
    for (const code of ['Reunião secreta', 'sk-test-0000', 'ana@example.com']) expect(written(Object.assign(new Error('x'), { code }))).not.toMatch(PRIVATE)
  })
})

describe('settings and secrets', () => {
  it('returns defaults, stores valid values and refuses invalid ones', () => {
    t = testHost([demo])
    const { settings, db } = t.host
    expect(settings.get('demo.size')).toBe(3)
    settings.set('demo.size', 9)
    expect(settings.get('demo.size')).toBe(9)
    expect(() => settings.set('demo.size', 0)).toThrow()
    db.run("UPDATE settings SET value = '\"broken\"'")
    expect(settings.get('demo.size')).toBe(3)
  })
  it('never stores a secret as plain text', () => {
    t = testHost([demo])
    t.host.secrets.set('k', 'secret-value')
    expect(t.host.secrets.get('k')).toBe('secret-value')
    expect(Buffer.from(t.host.db.get<{ value: Uint8Array }>('SELECT value FROM secrets')!.value).toString()).not.toContain('secret-value')
  })
})

describe('db', () => {
  it('rolls back only the inner step when it is caught', () => {
    t = testHost([demo])
    const { db } = t.host
    db.tx(() => {
      db.run('INSERT INTO demo VALUES (1)')
      try { db.tx(() => { db.run('INSERT INTO demo VALUES (2)'); throw new Error('inner') }) } catch { /* expected */ }
    })
    expect(db.all('SELECT n FROM demo').length).toBe(1)
    expect(() => db.tx(() => { db.run('INSERT INTO demo VALUES (3)'); throw new Error('outer') })).toThrow('outer')
    expect(db.all('SELECT n FROM demo').length).toBe(1)
  })
})
