import { afterEach, describe, expect, it, vi } from 'vitest'
import { linksContract } from '@shared/contracts/links'
import { defineModule } from '@main/core/module'
import { linksModule, type LinkPorts } from '@main/modules/links/links'
import { linkArgs, parseLink } from '@main/modules/links/parse'
import notes from '@main/modules/notes'
import type { RecordingState } from '@main/services'
import { testHost } from './helpers'

describe('acai links', () => {
  it('knows exactly five', () => {
    expect(parseLink('acai://home')).toEqual({ kind: 'home' })
    expect(parseLink('ACAI://home/')).toEqual({ kind: 'home' })
    expect(parseLink('acai://new')).toEqual({ kind: 'new' })
    expect(parseLink('acai://record')).toEqual({ kind: 'record' })
    expect(parseLink('acai://note/0b9f8a52-1c1e-4a8e-9a55-1c2d3e4f5a6b')).toEqual({ kind: 'note', id: '0b9f8a52-1c1e-4a8e-9a55-1c2d3e4f5a6b' })
    expect(parseLink('acai://settings/about')).toEqual({ kind: 'settings', page: 'about' })
  })
  it('refuses everything else', () => {
    for (const bad of [
      '', 'acai:', 'acai:home', 'acai://', 'acai://HOME', 'acai://home//', 'acai://home?x=1', 'acai://home#a', 'acai://new?title=Oi', 'acai://new/Texto', 'acai://record/now',
      'acai://note', 'acai://note/', 'acai://note/a/b', 'acai://note/..', 'acai://note/%2e%2e', 'acai://note/a b', 'acai://settings', 'acai://settings/About', 'acai://settings/a/../b',
      'acai://user@home', 'acai://home:80', 'acai://delete', ' acai://home', 'https://home', 'file://home', `acai://note/${'a'.repeat(65)}`, `acai://home${'/'.repeat(300)}`,
    ]) expect(parseLink(bad), bad).toBeNull()
  })
  it('picks them out of a launch, leaving switches and paths alone', () => {
    expect(linkArgs(['C:\\Apps\\Acai.exe', '--hidden', '--x=acai://home', '.', 'acai://record'])).toEqual(['acai://record'])
  })
})

let t: ReturnType<typeof testHost>

interface Options { argv?: string[]; answer?: boolean; recording?: RecordingState | null; packaged?: boolean; locked?: boolean }
function start(o: Options = {}) {
  let send = (_raw: string): void => {}
  let clock = 1000
  let locked = !!o.locked
  const calls: string[] = []
  const confirm = vi.fn(async () => o.answer ?? false)
  const register = vi.fn()
  const desktop = defineModule({
    id: 'desktop',
    setup: (ctx) => ctx.provide('desktop', {
      show: (path?: string) => { calls.push(`show ${path ?? ''}`.trim()) },
      newNote: (...args: unknown[]) => { calls.push(`new ${args.length}`) },
      record: async (id?: string) => { calls.push(`record ${id ?? ''}`.trim()) },
      recordingState: () => (o.recording === undefined ? 'idle' : o.recording), lang: () => 'pt-BR',
    } as never),
  })
  const privacy = defineModule({ id: 'privacy', setup: (ctx) => ctx.provide('privacy' as never, { locked: () => locked } as never) })
  const ports: LinkPorts = { argv: o.argv ?? [], onLink: (fn) => { send = fn }, confirm, register, packaged: !!o.packaged, now: () => clock }
  t = testHost([notes, desktop, privacy, linksModule(() => ports)])
  return {
    calls, confirm, register,
    lock: () => { locked = true },
    open: async (raw: string, later = 5000) => { clock += later; send(raw); await new Promise((r) => setTimeout(r, 0)) },
    ready: async () => { await t.client(linksContract).ready(); await new Promise((r) => setTimeout(r, 0)) },
    async up() { await t.host.start() },
  }
}

describe('following links', () => {
  afterEach(() => t.dispose())

  it('holds the link of the launch until the window can hear it', async () => {
    const app = start({ argv: ['acai.exe', 'acai://settings/about', 'acai://new'] })
    await app.up()
    expect(app.calls).toEqual([])
    await app.ready()
    // one launch, one link
    expect(app.calls).toEqual(['show /settings/about'])
    await app.ready()
    expect(app.calls).toHaveLength(1)
  })
  it('goes home, to a note that exists, and to a new note with nothing from the link', async () => {
    const app = start({ answer: true })
    await app.up()
    await app.ready()
    t.host.db.run(`INSERT INTO notes (id, created_at, updated_at) VALUES ('abc', 1, 1)`)
    await app.open('acai://home')
    await app.open('acai://note/abc')
    await app.open('acai://note/missing')
    await app.open('acai://new')
    expect(app.calls).toEqual(['show /', 'show /note/abc', 'show', 'show', 'new 0'])
  })
  it('counts the same link once within two seconds', async () => {
    const app = start({ answer: true })
    await app.up()
    await app.ready()
    await app.open('acai://new')
    await app.open('acai://new/', 1999)
    await app.open('acai://home', 0)
    expect(app.calls).toEqual(['show', 'new 0', 'show /'])
    await app.open('acai://new', 2000)
    expect(app.calls).toHaveLength(5)
  })
  it('creates no note without a yes, and asks nothing for a while after a no', async () => {
    const app = start()
    await app.up()
    await app.ready()
    await app.open('acai://new')
    expect(app.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Criar uma nota nova?' }))
    await app.open('acai://new', 5000)
    await app.open('acai://record', 5000)
    expect(app.confirm).toHaveBeenCalledTimes(1)
    expect(app.calls).toEqual(['show', 'show', 'show'])
    await app.open('acai://record', 30_000)
    expect(app.confirm).toHaveBeenCalledTimes(2)
  })
  it('ignores what is not on the list', async () => {
    const app = start()
    await app.up()
    await app.ready()
    await app.open('acai://note/abc?title=injected')
    await app.open('acai://erase')
    expect(app.calls).toEqual([])
  })
  it('records only after the person agrees', async () => {
    const no = start({ answer: false })
    await no.up()
    await no.ready()
    await no.open('acai://record')
    expect(no.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Começar a gravar?' }))
    expect(no.calls).toEqual(['show'])
    await t.dispose()
    const yes = start({ answer: true })
    await yes.up()
    await yes.ready()
    await yes.open('acai://record')
    expect(yes.calls).toEqual(['show', 'record'])
  })
  it('asks nothing while already recording or where nothing can record', async () => {
    for (const recording of ['recording', null] as const) {
      const app = start({ recording, answer: true })
      await app.up()
      await app.ready()
      await app.open('acai://record')
      expect(app.confirm).not.toHaveBeenCalled()
      expect(app.calls).toEqual(['show'])
      if (recording) await t.dispose()
    }
  })
  it('creates and records nothing behind the lock screen', async () => {
    const app = start({ locked: true, answer: true })
    await app.up()
    await app.ready()
    await app.open('acai://new')
    await app.open('acai://record')
    await app.open('acai://settings/about')
    expect(app.confirm).not.toHaveBeenCalled()
    expect(app.calls).toEqual(['show', 'show', 'show /settings/about'])
  })
  it('does not record when the app locked while the question was open', async () => {
    const app = start({ answer: true })
    app.confirm.mockImplementation(async () => { app.lock(); return true })
    await app.up()
    await app.ready()
    await app.open('acai://record')
    expect(app.confirm).toHaveBeenCalled()
    expect(app.calls).toEqual(['show'])
  })
  it('never registers the protocol from a test or demo run', async () => {
    const app = start({ packaged: true })
    await app.up()
    expect(app.register).not.toHaveBeenCalled()
  })
})
