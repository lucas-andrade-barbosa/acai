import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from '@shared/contracts/attachments'
import { snapshotsContract } from '@shared/contracts/snapshots'
import snapshots from '@main/modules/snapshots'
import { snapshotsModule, type Shot } from '@main/modules/snapshots/snapshots'
import { defineModule } from '@main/core/module'
import { latest } from '../src/renderer/src/modules/snapshots/latest'
import { testHost } from './helpers'

/** Stand-ins for the app's windows and the screen: which windows a picture would show. */
const { desk } = vi.hoisted(() => ({ desk: { windows: [] as Win[], inPicture: [] as string[], fails: false, made: new Set<(e: unknown, w: Win) => void>() } }))
class Win {
  gone = false
  dot = false
  constructor(readonly name: string, public opacity = 1, public visible = true) { desk.windows.push(this); for (const tell of desk.made) tell({}, this) }
  isDestroyed() { return this.gone }
  getOpacity() { return this.opacity }
  setOpacity(o: number) { if (this.gone) throw new Error('Object has been destroyed'); this.opacity = o }
  setShape(rects: unknown[]) { this.dot = rects.length > 0 }
  getMediaSourceId() { return `window:${this.name}` }
  destroy() { this.gone = true; desk.windows = desk.windows.filter((w) => w !== this) }
}
vi.mock('electron', () => ({
  app: { on: (_: string, f: (e: unknown, w: Win) => void) => desk.made.add(f), off: (_: string, f: (e: unknown, w: Win) => void) => desk.made.delete(f) },
  BrowserWindow: { getAllWindows: () => desk.windows }, nativeImage: {}, screen: { getAllDisplays: () => [{ size: { width: 100, height: 50 }, scaleFactor: 1 }] },
  desktopCapturer: { getSources: async () => {
    desk.inPicture = desk.windows.filter((w) => w.visible && w.opacity > 0).map((w) => w.name)
    if (desk.fails) throw new Error('no screen')
    return [{ id: 'screen:0:0', name: 'Tela 1', thumbnail: picture() }]
  } },
}))

const picture = (bytes = 10, empty = false): Shot['picture'] => ({ isEmpty: () => empty, toPNG: () => new Uint8Array(bytes), toJPEG: () => new Uint8Array(3), toDataURL: () => 'data:image/png;base64,AAAA' })
describe('pictures of the screen', () => {
  let t: ReturnType<typeof testHost>, there: Shot[], asked: { kinds: string[]; width: number }[], order: string[], locked: boolean, meanwhile: () => void
  const s = () => t.client(snapshotsContract)
  beforeEach(async () => {
    asked = []; order = []; locked = false; meanwhile = () => undefined
    there = [{ id: 'screen:0:0', name: 'Tela 1', picture: picture() }, { id: 'window:5:0', name: 'Proposta', picture: picture() }, { id: 'window:6:0', name: 'Minimizada', picture: picture(0, true) }]
    const privacy = defineModule({ id: 'privacy', setup(ctx) { ctx.provide('privacy' as never, { locked: () => locked } as never) } })
    const away = async () => { order.push('away'); await Promise.resolve(); order.push('gone'); return () => { order.push('back') } }
    t = testHost([privacy, snapshotsModule(() => ({ away, shots: async (kinds, size) => { asked.push({ kinds, width: size.width }); order.push(`picture:${kinds.join()}`); await Promise.resolve(); meanwhile(); return there.filter((x) => kinds.some((k) => x.id.startsWith(k))) }, largest: () => ({ width: 3840, height: 2160 }) }))])
    await t.host.start()
  })
  afterEach(() => t.dispose())

  it('offers what can be seen, in small', async () => {
    expect((await s().sources()).map((x) => [x.kind, x.name])).toEqual([['screen', 'Tela 1'], ['window', 'Proposta']])
    expect(asked).toEqual([{ kinds: ['screen', 'window'], width: 320 }])
  })
  it('takes only the chosen one in full size, looking at no other kind', async () => {
    expect(await s().take({ id: 'window:5:0' })).toMatchObject({ mime: 'image/png' })
    expect(asked).toEqual([{ kinds: ['window'], width: 3840 }])
  })
  it('takes the screen without the app in it, and puts the app back whatever happens', async () => {
    await s().take({ id: 'screen:0:0' })
    expect(order).toEqual(['away', 'gone', 'picture:screen', 'back'])
    order = []; meanwhile = () => { throw new Error('no screen') }
    await expect(s().take({ id: 'screen:0:0' })).rejects.toThrow()
    expect(order).toEqual(['away', 'gone', 'picture:screen', 'back'])
    order = []; meanwhile = () => undefined
    await s().take({ id: 'window:5:0' })
    expect(order).toEqual(['away', 'gone', 'picture:window', 'back'])
  })
  it('takes one at a time, so the app is never remembered as it is while it is away', async () => {
    await Promise.all([s().take({ id: 'screen:0:0' }), s().take({ id: 'screen:0:0' })])
    expect(order).toEqual(['away', 'gone', 'picture:screen', 'back', 'away', 'gone', 'picture:screen', 'back'])
  })
  it('does not look at the screen while the app is locked, and gives nothing out when it is locked meanwhile', async () => {
    locked = true
    await expect(s().sources()).rejects.toMatchObject({ code: 'locked' })
    await expect(s().take({ id: 'screen:0:0' })).rejects.toMatchObject({ code: 'locked' })
    expect(order).toEqual([])
    for (const ask of [() => s().sources(), () => s().take({ id: 'screen:0:0' })]) {
      locked = false; meanwhile = () => { locked = true }
      await expect(ask()).rejects.toMatchObject({ code: 'locked' })
    }
    expect(order.at(-1)).toBe('back')
  })
  it('makes a very large picture smaller', async () => {
    there[0]!.picture = picture(MAX_ATTACHMENT_BYTES + 1)
    const shot = await s().take({ id: 'screen:0:0' })
    expect([shot.mime, shot.data.length]).toEqual(['image/jpeg', 3])
  })
  it('says so when the window is gone or minimised', async () => {
    await expect(s().take({ id: 'window:6:0' })).rejects.toMatchObject({ code: 'snapshot_gone' })
    await expect(s().take({ id: 'window:9:0' })).rejects.toMatchObject({ code: 'snapshot_gone' })
  })
})

describe.each(['win32', 'linux'] as const)('the windows of the app while a picture is taken, on %s', (system) => {
  const real = process.platform
  beforeEach(() => { Object.defineProperty(process, 'platform', { value: system }) })
  afterEach(() => { Object.defineProperty(process, 'platform', { value: real }) })
  let t: ReturnType<typeof testHost>
  const take = () => t.client(snapshotsContract).take({ id: 'screen:0:0' })
  const now = () => desk.windows.map((w) => [w.name, w.opacity])
  beforeEach(async () => { desk.windows = []; desk.fails = false; t = testHost([snapshots], { fake: false }); await t.host.start(); new Win('main'); new Win('bar', 0.6) })
  afterEach(() => t.dispose())

  it('leaves out one that was hidden and one that is made while it waits, and gives each its look back', async () => {
    const hidden = new Win('dictation', 1, false)
    setTimeout(() => { hidden.visible = true; new Win('late', 0.9) }, 50)
    await take()
    expect(desk.inPicture).toEqual([])
    expect(now()).toEqual([['main', 1], ['bar', 0.6], ['dictation', 1], ['late', 0.9]])
    expect(desk.windows.some((w) => w.dot)).toBe(false)
    // and leaves later windows alone
    expect([new Win('after').opacity, desk.made.size]).toEqual([1, 0])
  })
  it('brings them back when the picture fails or a window closes meanwhile', async () => {
    desk.fails = true
    await expect(take()).rejects.toThrow()
    expect(now()).toEqual([['main', 1], ['bar', 0.6]])
    desk.fails = false
    setTimeout(() => desk.windows[1]!.destroy(), 50)
    await Promise.all([take(), take()])
    expect([now(), desk.inPicture]).toEqual([[['main', 1]], []])
  })
  it('brings back those already away when one cannot be', async () => {
    const odd = new Win('odd')
    odd.setOpacity = () => { throw new Error('refused') }
    await expect(take()).rejects.toThrow()
    odd.destroy()
    expect([now(), desk.made.size]).toEqual([[['main', 1], ['bar', 0.6]], 0])
  })
})

describe('a list that arrives late', () => {
  it('is dropped when a newer one was asked for, or the choice is over', async () => {
    const l = latest(), got: string[] = [], keep = (v: string) => { got.push(v) }, failed = () => { got.push('failed') }
    let first = (_: string) => undefined as void, second = (_: string) => undefined as void
    l.ask(new Promise<string>((ok) => { first = ok }), keep, failed)
    l.ask(new Promise<string>((ok) => { second = ok }), keep, failed)
    second('new'); first('old')
    await new Promise((ok) => setTimeout(ok))
    expect(got).toEqual(['new'])
    let no = (_: Error) => undefined as void
    l.ask(new Promise<string>((ok) => { first = ok }), keep, failed); l.drop(); first('late')
    l.ask(new Promise<string>((_ok, fail) => { no = fail }), keep, failed); l.drop(); no(new Error('late'))
    await new Promise((ok) => setTimeout(ok))
    expect(got).toEqual(['new'])
  })
})
