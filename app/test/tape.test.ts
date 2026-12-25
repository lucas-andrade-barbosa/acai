import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Attachments, migrations } from '@main/modules/attachments/service'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { FakeRecogniser, type FakeSource } from '@main/modules/recording/fake'
import { head, NoRoom, RESERVE, Tape } from '@main/modules/recording/tape'
import { notesContract } from '@shared/contracts/notes'
import { recordingContract } from '@shared/contracts/recording'
import { defineModule } from '@main/core/module'
import { testHost } from './helpers'

const { computer, disk } = vi.hoisted(() => ({ computer: { events: null as unknown as EventEmitter }, disk: { free: Infinity } }))
vi.mock('electron', async () => {
  computer.events = new (await import('node:events')).EventEmitter()
  return { powerMonitor: computer.events, shell: {} }
})
vi.mock('@main/modules/recording/room', () => ({ room: async () => disk.free, roomNow: () => disk.free }))
beforeEach(() => { disk.free = Infinity })

const flat = (n: number, value: number) => new Int16Array(n).fill(value)
/** the sound in a file, after checking that its first bytes tell the truth */
function sound(path: string): Int16Array {
  const b = readFileSync(path)
  expect(b.subarray(0, 44)).toEqual(head(b.length - 44))
  return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length))
}

describe('a sound file', () => {
  let dir: string, path: string
  const broke = vi.fn()
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acai-tape-')); path = join(dir, 'a.wav'); broke.mockClear() })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('has both sides mixed at their place, and silence where nothing came', async () => {
    const t = new Tape(path, broke)
    t.write(flat(1600, 1000), 0)
    t.write(flat(1600, 500), 50)
    t.write(flat(1600, 30_000), 1000)
    t.write(flat(1600, 30_000), 1000)
    await t.close()
    const s = sound(path)
    expect([s.length, s[0], s[799], s[800], s[1599], s[1600], s[2399], s[2400], s[15_999], s[16_000], s[17_599]]).toEqual([17_600, 1000, 1000, 1500, 1500, 500, 500, 0, 0, 32_767, 32_767])
    expect(broke).not.toHaveBeenCalled()
  })
  it('is the same as what was heard, also over a long time and after a long gap', async () => {
    const t = new Tape(path, broke), want: number[] = []
    for (let i = 0; i < 200; i++) { const at = i * 100 + (i >= 100 ? 30_000 : 0); want[at] = i + 1; t.write(flat(1600, i + 1), at); t.write(flat(1600, 1000), at) }
    await t.close()
    const s = sound(path)
    expect(s.length).toBe(50 * 16_000)
    for (let ms = 0; ms < 50_000; ms += 100) expect([s[ms * 16], s[ms * 16 + 1599]]).toEqual(want[ms] ? [want[ms]! + 1000, want[ms]! + 1000] : [0, 0])
  })
  it('leaves out only what comes after its place was written', async () => {
    const t = new Tape(path, broke)
    for (let i = 0; i < 100; i++) t.write(flat(1600, 1), i * 100)
    t.write(flat(16_000 * 10, 7), 0)
    await t.close()
    const s = sound(path), first = s.indexOf(8)
    expect(first).toBeGreaterThan(16_000 * 4)
    expect(first).toBeLessThanOrEqual(16_000 * 8)
    expect(s.subarray(first).every((v) => v === 8)).toBe(true)
  })
  it('can be played while it is still being written, as after a crash', async () => {
    const t = new Tape(path, broke)
    for (let i = 0; i < 100; i++) t.write(flat(1600, 1), i * 100)
    // how long the disk takes says nothing here
    await vi.waitFor(() => expect(sound(path).length).toBeGreaterThan(16_000 * 6), 15_000)
    await t.close()
  })
  it('ends while there is still room for the words, with what it has', async () => {
    const t = new Tape(path, broke), say = (from: number, to: number) => { for (let i = from; i < to; i++) t.write(flat(1600, 1), i * 100) }
    say(0, 300)
    disk.free = RESERVE - 1
    say(300, 700)
    await vi.waitFor(() => expect(broke).toHaveBeenCalledTimes(1))
    expect(broke.mock.calls[0]![0]).toBeInstanceOf(NoRoom)
    await t.close()
    const s = sound(path).length / 16_000
    expect(s).toBeGreaterThan(15)
    expect(s).toBeLessThan(50)
  })
  it('gives up instead of failing the recording when there is no memory for a gap', async () => {
    const t = new Tape(path, broke)
    t.write(flat(1600, 1), 0)
    expect(() => t.write(flat(1600, 1), 1e15)).not.toThrow()
    t.write(flat(1600, 1), 100)
    await t.close()
    expect(broke).toHaveBeenCalledTimes(1)
  })
  it('says once that it cannot be written, and takes no more', async () => {
    writeFileSync(path, 'something else')
    const t = new Tape(path, broke)
    for (let i = 0; i < 100; i++) t.write(flat(1600, 1), i * 100)
    await vi.waitFor(() => expect(broke).toHaveBeenCalledTimes(1))
    for (let i = 100; i < 200; i++) t.write(flat(1600, 1), i * 100)
    await t.close()
    expect(broke).toHaveBeenCalledTimes(1)
    expect(readFileSync(path, 'utf8')).toBe('something else')
  })
})

describe('the sound of a recording', () => {
  let t: ReturnType<typeof testHost>, id: string
  const r = () => t.client(recordingContract)
  const files = () => t.host.db.all<{ path: string; bytes: number }>("SELECT path, bytes FROM attachments WHERE kind = 'audio'")
  beforeEach(async () => { t = testHost([notes, recording]); await t.host.start(); id = (await t.client(notesContract).create({})).id; t.host.settings.set('recording.keepSound', true) })
  afterEach(() => t.dispose())
  const demo = () => (globalThis as unknown as { acaiSound: FakeSource }).acaiSound

  it('is not kept unless the person wants it', async () => {
    t.host.settings.set('recording.keepSound', false)
    await r().start({ noteId: id }); demo().advance(1000); await r().stop()
    expect([await r().sound({ noteId: id }), files()]).toEqual([[], []])
  })
  it('follows the recorded time through a pause and a second recording', async () => {
    await r().start({ noteId: id }); demo().advance(1000)
    // what is being recorded is not offered yet
    expect(await r().sound({ noteId: id })).toEqual([])
    await r().pause(); await r().resume(); demo().advance(1000); await r().stop()
    const first = (await r().state()).elapsedMs
    expect(first).toBe(0)
    await r().start({ noteId: id }); demo().advance(3000); await r().stop()
    const parts = await r().sound({ noteId: id })
    expect(parts).toHaveLength(2)
    expect(parts[0]!.startMs).toBe(0)
    expect(parts[0]!.ms).toBeGreaterThanOrEqual(2000)
    expect(parts[1]!.startMs).toBeCloseTo(parts[0]!.ms, -1)
    for (const f of files()) expect(sound(f.path).length * 2 + 44).toBe(f.bytes)
    expect(t.sent.filter((s) => s.channel === 'recording:soundChanged')).toHaveLength(2)
  })
  it('stays whole while a muted silence is only asked about, a file is written down in another note, and silence ends the recording at last', async () => {
    await t.dispose()
    const other = 'other-note'
    const importing = defineModule({ id: 'files', setup(ctx) { ctx.provide('imports', { has: (n: string) => n === other } as never) } })
    t = testHost([notes, recording, importing]); await t.host.start()
    id = (await t.client(notesContract).create({})).id
    t.host.settings.set('recording.keepSound', true); t.host.settings.set('recording.silence', 1)
    const told: (string | null)[] = [], why: string[] = []
    t.host.bus.on('recording.silent', (e) => { told.push(e.asking ? e.ends ? 'ends' : 'still' : null) })
    t.host.bus.on('recording.stopped', (e) => { why.push(e.reason) })
    // nobody is understood either
    const ears = vi.spyOn(FakeRecogniser.prototype, 'open').mockResolvedValue({ push: () => undefined, flush: async () => undefined, close: async () => undefined })
    await r().start({ noteId: id })
    ears.mockRestore()
    const { frame } = (demo() as unknown as { on: Parameters<FakeSource['open']>[0] }).on
    let at = 0
    const quiet = (seconds: number, loud = 40) => { for (let i = 0; i < seconds; i++, at += 1000) frame({ side: 'mic', atMs: at, pcm: flat(16_000, loud) }) }
    quiet(1, 9000)
    demo().report('mic', 'mic_silent'); quiet(125, 0)
    expect(told).toEqual(['still', 'still'])
    // the file is done; the recording and its question go on
    t.host.bus.emit('recording.stopped', { noteId: other, reason: 'import' }); why.length = 0
    expect(await r().state()).toMatchObject({ state: 'recording', noteId: id })
    expect((await r().state()).keeping).toBeTruthy()
    demo().report('mic', null); quiet(59)
    expect(why).toEqual([])
    quiet(62)
    // four minutes of sound reach the disk at once here
    await vi.waitFor(() => expect(why).toEqual(['silence']), { timeout: 20_000 })
    expect(told).toEqual(['still', 'still', 'ends', null])
    const [part] = await r().sound({ noteId: id })
    // all of it, up to where it ended
    expect(part!.startMs).toBe(0)
    expect(part!.ms).toBeGreaterThanOrEqual((1 + 125 + 60 + 60) * 1000)
    for (const f of files()) expect(sound(f.path).length * 2 + 44).toBe(f.bytes)
  }, 30_000)
  it('is never taken for a picture that no text shows any more, whatever happens to the words', async () => {
    const ctx = t.host.ctx('attachments')
    ctx.db.migrate(migrations)
    const kept = new Attachments(ctx.db, ctx.paths.attachments, () => {})
    await r().start({ noteId: id }); demo().advance(2000); await r().stop()
    const picture = kept.add(id, { name: 'a.png', mime: 'image/png', data: new Uint8Array([1]), kind: 'image' })
    await r().removeLines({ noteId: id })
    let gone = 0
    for (let day = 0; day < 20; day++) gone += await kept.checkUnused(true, Date.now() + day * 86_400_000)
    expect([gone, existsSync(picture.path)]).toEqual([1, false])
    const [part, ...more] = await r().sound({ noteId: id })
    expect(more).toEqual([])
    expect(files().map((f) => existsSync(f.path))).toEqual([true])
    expect(part!.ms).toBeGreaterThanOrEqual(2000)
  })
  it('ends when the person turns it off in the middle, and what was kept can be deleted by itself', async () => {
    await r().start({ noteId: id }); demo().advance(3000); await r().stop()
    await r().start({ noteId: id }); demo().advance(2000)
    const { keeping } = await r().state()
    expect(keeping).toBeTruthy()
    t.host.settings.set('recording.keepSound', false)
    expect((await r().state()).keeping).toBeNull()
    demo().advance(6000)
    await vi.waitFor(async () => expect(await r().sound({ noteId: id })).toMatchObject([{ startMs: 0, ms: 3000 }, { id: keeping, ms: 2000 }]))
    await r().removeSound({ noteId: id, ids: [keeping!] })
    await r().stop()
    expect(await r().sound({ noteId: id })).toMatchObject([{ startMs: 0, ms: 3000 }])
    expect(files()).toHaveLength(1)
    expect((await r().transcript({ noteId: id })).at(-1)!.endMs).toBeGreaterThan(8000)
  })
  it('begins when the person turns it on in the middle, at its place beside the words', async () => {
    t.host.settings.set('recording.keepSound', false)
    await r().start({ noteId: id }); demo().advance(4000)
    t.host.settings.set('recording.keepSound', true)
    expect((await r().state()).keeping).toBeTruthy()
    demo().advance(2000); await r().stop()
    expect(await r().sound({ noteId: id })).toMatchObject([{ startMs: 4000, ms: 2000 }])
  })
  it('deleting the sound during a recording takes all of it, and no more is kept', async () => {
    await r().start({ noteId: id }); demo().advance(2000)
    const { path } = files()[0]!
    await r().removeSound({ noteId: id })
    expect([existsSync(path), files(), (await r().state()).keeping]).toEqual([false, [], null])
    demo().advance(4000); await r().stop()
    expect([await r().sound({ noteId: id }), files()]).toEqual([[], []])
    expect((await r().transcript({ noteId: id })).length).toBeGreaterThan(1)
  })
  it('is not begun on a disk that is almost full, and ends when the disk fills up; the words go on', async () => {
    const told = () => t.sent.filter((s) => s.channel === 'recording:soundNotKept').map((s) => s.payload)
    disk.free = RESERVE - 1
    await r().start({ noteId: id }); demo().advance(2000)
    expect([told(), (await r().state()).keeping]).toEqual([[{ noteId: id, full: true }], null])
    await r().stop()
    expect(files()).toEqual([])
    disk.free = Infinity
    await r().start({ noteId: id }); demo().advance(30_000)
    disk.free = 0
    demo().advance(30_000)
    await vi.waitFor(async () => expect((await r().state()).keeping).toBeNull())
    expect(told()).toHaveLength(2)
    demo().advance(5000); await r().stop()
    expect((await r().sound({ noteId: id }))[0]!.ms).toBeGreaterThan(15_000)
    expect((await r().transcript({ noteId: id })).at(-1)!.endMs).toBeGreaterThan(60_000)
  })
  it('is silenced when the app is locked, and when the computer is, with or without a password', async () => {
    const times = () => t.sent.filter((s) => s.channel === 'recording:stopPlaying').length
    t.host.bus.emit('privacy.lockChanged', { locked: true })
    expect(times()).toBe(1)
    t.host.bus.emit('privacy.lockChanged', { locked: false })
    expect(times()).toBe(1)
    computer.events.emit('lock-screen')
    expect(times()).toBe(2)
    computer.events.emit('suspend')
    expect(times()).toBe(3)
  })
  it('leaves nothing behind when the recording does not start', async () => {
    demo().refuses = 'mic_missing'
    await expect(r().start({ noteId: id })).rejects.toMatchObject({ code: 'mic_missing' })
    demo().refuses = null
    expect(files()).toEqual([])
  })
  it('never costs a word when it fails in the middle', async () => {
    await r().start({ noteId: id }); demo().advance(1000)
    const write = vi.spyOn(Tape.prototype, 'write').mockImplementation(() => { throw new RangeError('no memory') })
    try { demo().advance(5000) } finally { write.mockRestore() }
    expect((await r().state()).keeping).toBeNull()
    demo().advance(2000); await r().stop()
    expect((await r().transcript({ noteId: id })).at(-1)!.endMs).toBeGreaterThan(6000)
  })
  it('never stops the recording when it cannot be kept', async () => {
    writeFileSync(join(t.dir, 'audio'), 'a file where the folder should be')
    await r().start({ noteId: id }); demo().advance(1500); await r().stop()
    expect((await r().transcript({ noteId: id })).length).toBeGreaterThan(0)
    expect(await r().sound({ noteId: id })).toEqual([])
    expect(t.sent.filter((s) => s.channel === 'recording:soundNotKept')).toHaveLength(1)
  })
  it('goes when the person deletes it, deletes the note, or the file is gone', async () => {
    const make = async () => { await r().start({ noteId: id }); demo().advance(1000); await r().stop(); return files()[0]!.path }
    const a = await make()
    await r().removeSound({ noteId: id })
    expect([existsSync(a), files()]).toEqual([false, []])
    rmSync(await make())
    expect([await r().sound({ noteId: id }), files()]).toEqual([[], []])
    const c = await make()
    await t.client(notesContract).trash({ ids: [id] })
    expect(existsSync(c)).toBe(true)
    await t.client(notesContract).destroy({ ids: [id] })
    await vi.waitFor(() => expect(existsSync(c)).toBe(false))
  })
  it('is offered after a crash, with its real length', async () => {
    await r().start({ noteId: id }); demo().advance(1000); await r().stop()
    t.host.db.run('UPDATE attachments SET bytes = 0')
    const [part] = await r().sound({ noteId: id })
    expect(part!.ms).toBeGreaterThanOrEqual(1000)
    expect(files()[0]!.bytes).toBeGreaterThan(44)
  })
})

describe('a run in the background', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules() })
  it('loads the module as any other run does', async () => {
    vi.stubEnv('ACAI_BACKGROUND', '1')
    vi.resetModules()
    expect((await import('@main/modules/recording')).default.id).toBe('recording')
  })
})
