import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/contract'
import { againContract, type AgainOption } from '@shared/contracts/again'
import { recordingContract } from '@shared/contracts/recording'
import type { Segment } from '@shared/types'
import { defineModule } from '@main/core/module'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { pieces, type RereadService } from '@main/modules/recording/again'
import { fit, merge, minus, moves, plan, type Read, type Span } from '@main/modules/recording/match'
import type { SavedLine } from '@main/modules/recording/store'
import { head } from '@main/modules/recording/tape'
import { priceOf } from '@main/modules/transcribe/prices'
import { againRows } from '../src/renderer/src/modules/recording/again-rows'
import { testHost } from './helpers'

vi.mock('electron', async () => ({ powerMonitor: new (await import('node:events')).EventEmitter() as EventEmitter, shell: {} }))

const line = (id: string, from: number, to: number, over: Partial<SavedLine> = {}): SavedLine => ({
  id, noteId: 'n', source: 'system', speakerId: null, speaker: null, startMs: from * 1000, endMs: to * 1000, text: id, final: true, redacted: false, voice: 'r:k', named: false, hidden: false, ...over,
})
const read = (text: string, from: number, to: number, speaker?: string, part = 0): Read => ({ text, startMs: from * 1000, endMs: to * 1000, part, ...(speaker ? { speaker } : {}) })
const all = [{ startMs: 0, endMs: 600_000 }]
const names = (given: Record<string, string> = {}) => ({ key: 'new', voices: 4, named: (s: string, v: string) => given[`${s}|${v}`] ?? null, label: (v: string) => /^n:(\d+)/.exec(v)?.[1]?.replace(/^/, 'Pessoa ') ?? null })
const over = (old: SavedLine[], reads: Read[], given = {}, covered = all, silenced: Span[] = [], removed: Span[] = []) => { const f = fit(old, { read: reads, covered, silenced }, removed); return merge('n', old, f.stays, f.read, names(given)) }
const short = (l: SavedLine) => [l.id.length > 8 ? '+' : l.id, l.text, l.source, l.voice, l.speaker]

describe('what is read again', () => {
  it('is everything that has sound, but for what was deleted or redacted', () => {
    const old = [line('a', 0, 10), line('secret', 20, 25, { redacted: true }), line('before', 595, 610)]
    const p = plan(old, all, [{ startMs: 40_000, endMs: 42_000 }])
    expect(p.stays.map((l) => l.id)).toEqual(['secret', 'before'])
    expect(p.quiet).toEqual([{ startMs: 19_750, endMs: 25_250 }, { startMs: 39_900, endMs: 42_100 }, { startMs: 595_000, endMs: 610_000 }])
  })
  it('leaves a line alone whose words were partly silenced for another', () => {
    const old = [line('mine', 0, 10, { source: 'mic' }), line('secret', 4, 8, { redacted: true }), line('echo', 0, 10, { hidden: true })]
    expect(plan(old, all, []).stays.map((l) => l.id)).toEqual(['mine', 'secret', 'echo'])
    // a word in between costs the long line nothing
    expect(plan([line('mine', 0, 20)], all, [{ startMs: 5000, endMs: 5400 }]).stays).toEqual([])
  })
})

describe('the new lines', () => {
  const old = [line('a', 0, 5, { source: 'mic', voice: 'r:m' }), line('b', 6, 12, { voice: 'n:1:k', speaker: 'Ana' }), line('c', 13, 20, { voice: 'n:2:k', speaker: 'Pessoa 2' })]
  const given = { 'system|n:1:k': 'Ana' }
  it('take the voice, the name and the id of what was said at the same time', () => {
    expect(over(old, [read('A', 0.2, 5), read('B1', 6, 9), read('B2', 9, 12.5), read('C', 13, 20), read('longe', 100, 101)], given).map(short)).toEqual([
      ['a', 'A', 'mic', 'r:m', null], ['b', 'B1', 'system', 'n:1:k', 'Ana'], ['+', 'B2', 'system', 'n:1:k', 'Ana'], ['c', 'C', 'system', 'n:2:k', 'Pessoa 2'], ['+', 'longe', 'import', 'r:new', null],
    ])
  })
  it('keep the names when the engine tells voices apart by other numbers, also when it starts to count again', () => {
    const got = over(old, [read('A', 0, 5, '7'), read('B', 6, 12, '3'), read('C', 13, 16, '0', 1), read('D', 16, 20, '0', 1), read('nova', 30, 40, '3', 2)], given)
    expect(got.map(short)).toEqual([['a', 'A', 'mic', 'r:m', null], ['b', 'B', 'system', 'n:1:k', 'Ana'], ['+', 'C', 'system', 'n:2:k', 'Pessoa 2'], ['c', 'D', 'system', 'n:2:k', 'Pessoa 2'], ['+', 'nova', 'system', 'n:5:new', 'Pessoa 5']])
  })
  it('give two voices of the same time never one name', () => {
    const got = over([line('b', 0, 20, { voice: 'n:1:k', speaker: 'Ana' })], [read('x', 0, 8, '0'), read('y', 8, 12, '1'), read('z', 12, 20, '0')], given)
    expect(got.map((l) => l.speaker)).toEqual(['Ana', 'Pessoa 5', 'Ana'])
  })
  it('tell the others apart who were one crowd before, but leave a single one unnumbered', () => {
    const crowd = [line('a', 0, 20)]
    expect(over(crowd, [read('x', 0, 8, '0'), read('y', 8, 12, '1'), read('z', 12, 20, '0')]).map((l) => l.speaker)).toEqual(['Pessoa 5', 'Pessoa 6', 'Pessoa 5'])
    expect(over(crowd, [read('x', 0, 8, '0'), read('y', 8, 20, '0', 1)]).map((l) => l.voice)).toEqual(['r:k', 'r:k'])
  })
  it('keep a name given to one line alone', () => {
    const got = over([line('a', 0, 5, { named: true, speaker: 'Rui' }), line('b', 6, 9)], [read('A', 0, 5), read('B', 6, 9)])
    expect(got.map((l) => [l.speaker, l.named])).toEqual([['Rui', true], [null, false]])
  })
  it('stand beside what has no sound, and never where something is redacted', () => {
    const got = over([line('a', 0, 5), line('s', 6, 9, { redacted: true }), line('h', 0, 5, { source: 'mic', hidden: true }), line('z', 700, 705)], [read('A', 0, 5), read('segredo', 6, 9)])
    expect(got.map((l) => [l.id, l.text, l.redacted])).toEqual([['a', 'A', false], ['s', 's', true], ['z', 'z', false]])
  })
})

describe('what was deleted after it was read', () => {
  const removed = [{ startMs: 6000, endMs: 10_000 }], old = [line('a', 0, 6), line('c', 10, 20), line('d', 20, 30)]
  it('takes every new line with a part of it out, and leaves the present ones there', () => {
    expect(over(old, [read('um segredo tres', 0, 20), read('D', 20, 30)], {}, all, [], removed).map((l) => l.text)).toEqual(['a', 'c', 'D'])
    expect(over(old, [read('um s', 0, 6.01), read('C', 10, 20), read('D', 20, 30)], {}, all, [], removed).map((l) => l.text)).toEqual(['a', 'C', 'D'])
  })
  it('says nothing twice where the present lines stay', () => {
    // the second new line would repeat most of "c"
    expect(over(old, [read('um segredo t', 0, 14), read('res quatro', 14, 30)], {}, all, [], removed).map((l) => l.text)).toEqual(['a', 'c', 'd'])
  })
  it('does not matter to lines read from sound in which it was already silenced', () => {
    const silenced = [{ startMs: 5900, endMs: 10_100 }]
    expect(over(old, [read('um tres', 0, 20), read('D', 20, 30)], {}, minus(all, silenced), silenced, removed).map((l) => l.text)).toEqual(['um tres', 'D'])
  })
  it('goes for a redacted line, and for a hidden one that repeats it', () => {
    const lines = [line('a', 0, 6), line('s', 6, 10, { redacted: true }), line('h', 7, 11, { hidden: true, source: 'mic' }), line('c', 12, 20)]
    expect(over(lines, [read('A', 0, 5.9), read('eco', 10.5, 11.5), read('C', 12, 20)]).filter((l) => !l.hidden).map((l) => l.text)).toEqual(['A', 's', 'C'])
  })
  it('is never in the result, whatever the lines look like', () => {
    let seed = 7
    const any = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 * n }
    const some = (n: number, most: number) => Array.from({ length: n }, () => { const from = any(100); return [from, from + 0.2 + any(most)] as const })
    for (let run = 0; run < 200; run++) {
      const secret = some(3, 4).map(([a, b]) => ({ startMs: a * 1000, endMs: b * 1000 })), was = some(20, 8).map(([a, b], i) => line(`l${i}`, a, b))
      const got = over(was, some(20, 12).map(([a, b]) => read('new', a, b)), {}, all, [], secret)
      expect(got.filter((l) => l.text === 'new' && secret.some((s) => Math.min(s.endMs, l.endMs) - Math.max(s.startMs, l.startMs) > 1))).toEqual([])
    }
  })
})
it('knows which line took the words of one that is gone', () => {
  expect(moves([line('a', 0, 6), line('b', 6, 10), line('z', 50, 51)], [line('a', 0, 10), line('c', 10, 20)])).toEqual([{ from: 'b', to: 'a' }])
})
it('shows what was said at the same time beside each other', () => {
  const rows = againRows([line('a', 0, 5), line('b', 5.1, 12), line('c', 20, 25)], [{ ...line('x', 0, 5.3), text: 'a' }, line('y', 5.3, 8), line('z', 8, 12), line('w', 40, 41)])
  expect(rows.map((r) => [r.startMs / 1000, r.before.map((l) => l.id).join(), r.after.map((l) => l.id).join(), r.same])).toEqual([[0, 'a', 'x', true], [5.1, 'b', 'y,z', false], [20, 'c', '', false], [40, '', 'w', false]])
})
it('knows what the services ask', () => {
  expect(priceOf('deepgram', 'nova-3', undefined, true)).toBeCloseTo(0.0065)
  expect(priceOf('deepgram', 'nova-3', 'pt', false)).toBe(0.0043)
  expect(priceOf('api.openai.com', 'whisper-1', 'pt', false)).toBe(0.006)
  expect([priceOf('api.openai.com', 'other', 'pt', false), priceOf('api.groq.com', 'whisper-1', 'pt', false)]).toEqual([null, null])
})
it('cuts a long file where it is quiet and loses nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acai-again-')), path = join(dir, 'a.wav')
  try {
    const pcm = Int16Array.from({ length: 16_000 * 10 }, (_, i) => (i > 16_000 * 3.6 && i < 16_000 * 4 ? 0 : i % 2000 + 1))
    writeFileSync(path, Buffer.concat([head(pcm.byteLength), Buffer.from(pcm.buffer)]))
    const got: { pcm: Int16Array; atMs: number }[] = []
    for await (const p of pieces(path, 16_000 * 5, 16_000 * 2)) got.push(p)
    expect(got.length).toBeGreaterThan(1)
    expect(got[1]!.atMs).toBeGreaterThan(3600)
    expect(got[1]!.atMs).toBeLessThan(4000)
    expect(Int16Array.from(got.flatMap((p) => [...p.pcm]))).toEqual(pcm)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

describe('transcribing again', () => {
  let answer: RereadService['read']
  let options: AgainOption[]
  const heard: Int16Array[] = []
  const app = () => {
    const ears = defineModule({ id: 'ears', setup(ctx) { ctx.provide('reread', { pricesOf: '2026-12', options: () => options, read: (pcm, c, o) => { heard.push(pcm.slice()); return answer(pcm, c, o) } }) } })
    return testHost([notes, recording, ears])
  }
  let t: ReturnType<typeof app>, id: string
  const api = () => t.client(againContract), rec = () => t.client(recordingContract), choice = { engine: 'deepgram' as const, model: 'nova-3', language: 'pt' }
  const lines = async () => (await rec().transcript({ noteId: id })).map((l: Segment) => [l.id, l.text])
  const add = (l: SavedLine) => t.host.db.run(`INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text, final, redacted, voice, named, hidden) VALUES (:id, :n, :source, :speaker, :a, :b, :text, 1, :redacted, :voice, 0, :hidden)`,
    { id: l.id, n: id, source: l.source, speaker: l.speaker, a: l.startMs, b: l.endMs, text: l.text, redacted: l.redacted, voice: l.voice ?? null, hidden: !!l.hidden })
  const says = (...reads: Read[]) => { answer = async () => ({ said: reads, refused: [] }) }
  const done = (what = 'done') => vi.waitFor(() => { const e = t.sent.findLast((s) => s.channel === `again:${what}`); expect(e).toBeDefined(); return e!.payload })
  const go = async () => { t.sent.length = 0; await api().start({ noteId: id, ...choice }); await done() }

  beforeEach(async () => {
    heard.length = 0
    options = [{ engine: 'deepgram', model: 'nova-3', sendsTo: 'Deepgram', gap: null, perMinute: 0.0043, speed: null }]
    t = app()
    await t.host.start()
    id = t.host.ctx('test').use('notes').create({ title: 'Reunião' }).id
    const folder = join(t.dir, 'audio', id), path = join(folder, 's.wav'), pcm = new Int16Array(16_000 * 30).fill(500)
    mkdirSync(folder, { recursive: true })
    writeFileSync(path, Buffer.concat([head(pcm.byteLength), Buffer.from(pcm.buffer)]))
    t.host.db.run(`INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES ('s', :id, 'audio', 's.wav', 'audio/wav', :path, 0, 0, '{"recording":true,"startMs":0}')`, { id, path })
    for (const l of [line('a', 0, 5), line('b', 6, 12), line('c', 13, 20), line('d', 50, 55)]) add(l)
    says(read('A nova', 0, 5), read('B nova', 6, 12), read('C nova', 13, 20))
  })
  afterEach(() => t.dispose())

  it('puts the new lines beside the old ones, and in their place only after a yes; the old ones can come back', async () => {
    expect(await api().choices({ noteId: id, language: 'pt,en' })).toMatchObject({ soundMs: 30_000, stays: 1, leftOut: 0, options })
    await go()
    expect(await lines()).toEqual([['a', 'a'], ['b', 'b'], ['c', 'c'], ['d', 'd']])
    expect(await api().state({ noteId: id })).toMatchObject({ job: null, ready: { engine: 'deepgram', model: 'nova-3' }, previous: null })
    const c = await api().compare({ noteId: id })
    expect([c.before.map((l) => l.text), c.after.map((l) => l.text), c.stays]).toEqual([['a', 'b', 'c', 'd'], ['A nova', 'B nova', 'C nova', 'd'], ['d']])
    await api().accept({ noteId: id })
    expect(await lines()).toEqual([['a', 'A nova'], ['b', 'B nova'], ['c', 'C nova'], ['d', 'd']])
    expect(await api().state({ noteId: id })).toMatchObject({ ready: null, previous: { at: expect.any(Number) } })
    await api().undo({ noteId: id })
    expect(await lines()).toEqual([['a', 'a'], ['b', 'b'], ['c', 'c'], ['d', 'd']])
    // what was read is not lost, and need not be paid twice
    expect(await api().state({ noteId: id })).toMatchObject({ ready: { model: 'nova-3' }, previous: null })
    await api().discard({ noteId: id })
    expect(t.host.db.all('SELECT * FROM transcript_again')).toEqual([])
  })
  it('sends nothing of a deleted or redacted line, and brings neither back', async () => {
    t.host.db.run("UPDATE segments SET redacted = 1 WHERE id = 'c'")
    await rec().removeLines({ noteId: id, ids: ['b'] })
    says(read('A nova', 0, 5), read('B nova', 6, 12), read('C nova', 13, 20))
    expect(await api().choices({ noteId: id, language: 'pt' })).toMatchObject({ stays: 2, leftOut: 1 })
    await go()
    const at = (s: number) => heard[0]![s * 16_000]
    expect([at(3), at(6), at(9), at(11.9), at(13), at(19), at(25)]).toEqual([500, 0, 0, 0, 0, 0, 500])
    await api().accept({ noteId: id })
    expect(await lines()).toEqual([['a', 'A nova'], ['c', 'c'], ['d', 'd']])
  })
  it('keeps what the person does while the new lines wait, and after they took over', async () => {
    await go()
    await rec().nameVoice({ noteId: id, ids: ['a'], name: 'Ana', everywhere: true })
    const { undo } = await rec().removeLines({ noteId: id, ids: ['b'] })
    const kept = () => t.host.db.get<{ read: string; old: string | null }>('SELECT read, old FROM transcript_again')!
    // the words are gone from there too, and not only out of sight
    expect(kept().read).not.toContain('B nova')
    await rec().undoRemove({ undo })
    expect(kept().read).toContain('B nova')
    await rec().removeLines({ noteId: id, ids: ['c'] })
    await api().accept({ noteId: id })
    expect((await rec().transcript({ noteId: id })).map((l) => [l.text, l.speaker])).toEqual([['A nova', 'Ana'], ['B nova', 'Ana'], ['d', 'Ana']])
    await rec().removeLines({ noteId: id, ids: ['a'] })
    expect(kept().old).not.toContain('"a"')
    add(line('later', 60, 65))
    await api().undo({ noteId: id })
    expect(await lines()).toEqual([['b', 'b'], ['d', 'd'], ['later', 'later']])
  })
  it('a transcript that is deleted leaves no version behind, and is written anew without asking', async () => {
    await go()
    await api().accept({ noteId: id })
    await rec().removeLines({ noteId: id })
    expect(t.host.db.all('SELECT * FROM transcript_again')).toEqual([])
    await go()
    expect(await done()).toEqual({ noteId: id, title: 'Reunião', used: true })
    expect((await lines()).map((l) => l[1])).toEqual(['A nova', 'B nova', 'C nova'])
    expect((await api().state({ noteId: id })).previous).toBeNull()
    // the same when the person's rule for old transcripts takes the lines
    await go()
    t.host.db.run('DELETE FROM segments')
    t.host.bus.emit('note.updated', { id, fields: ['transcript'] })
    expect(t.host.db.all('SELECT * FROM transcript_again')).toEqual([])
  })
  it('undoing the deletion of a whole transcript brings its versions back; lines deleted one by one stay out of the next', async () => {
    await rec().removeLines({ noteId: id, ids: ['b'] })
    await go()
    await api().accept({ noteId: id })
    const row = t.host.db.get('SELECT * FROM transcript_again'), { undo } = await rec().removeLines({ noteId: id })
    await rec().undoRemove({ undo })
    expect(t.host.db.get('SELECT * FROM transcript_again')).toEqual(row)
    await rec().removeLines({ noteId: id })
    await go()
    expect((await lines()).map((l) => l[1])).toEqual(['A nova', 'C nova'])
  })
  it('a line deleted while the sound is read, or while the new lines wait, stays out of a longer new one', async () => {
    const stored = () => t.host.db.get<{ read: string }>('SELECT read FROM transcript_again')!.read, row = () => t.host.db.get('SELECT * FROM transcript_again')
    let on = () => undefined as void
    answer = async () => { await new Promise<void>((ok) => { on = ok }); return { said: [read('A nova B nova', 0, 12), read('C nova', 13, 20)], refused: [] } }
    await api().start({ noteId: id, ...choice })
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    await rec().removeLines({ noteId: id, ids: ['b'] })
    t.sent.length = 0
    on()
    await done()
    expect(stored()).not.toContain('B nova')
    const c = await api().compare({ noteId: id })
    expect([c.after.map((l) => l.text), c.cut]).toEqual([['a', 'C nova', 'd'], 1])
    // the same later, and back again
    const before = row(), { undo } = await rec().removeLines({ noteId: id, ids: ['c'] })
    expect(stored()).not.toContain('C nova')
    await rec().undoRemove({ undo })
    expect(row()).toEqual(before)
    await api().accept({ noteId: id })
    expect((await lines()).map((l) => l[1])).toEqual(['a', 'C nova', 'd'])
  })
  it('a new line with two deleted ones in it stays out until both are back', async () => {
    says(read('A nova B nova C nova', 0, 20))
    await go()
    const one = await rec().removeLines({ noteId: id, ids: ['a'] }), two = await rec().removeLines({ noteId: id, ids: ['b'] })
    await rec().undoRemove({ undo: one.undo })
    const text = async () => (await api().compare({ noteId: id })).after.map((l) => l.text)
    expect(await text()).toEqual(['a', 'c', 'd'])
    await rec().undoRemove({ undo: two.undo })
    // it was thrown away for the second one; the present lines are all there
    expect(await text()).toEqual(['a', 'b', 'c', 'd'])
  })
  it('a line that comes back after its sound was left out is not lost', async () => {
    const { undo } = await rec().removeLines({ noteId: id, ids: ['b'] })
    says(read('A nova', 0, 5), read('C nova', 13, 20))
    await go()
    await rec().undoRemove({ undo })
    await api().accept({ noteId: id })
    expect((await lines()).map((l) => l[1])).toEqual(['A nova', 'b', 'C nova', 'd'])
  })
  it('deleting the whole transcript ends the reading that would bring it back', async () => {
    let on = () => undefined as void
    answer = async () => { await new Promise<void>((ok) => { on = ok }); return { said: [read('A nova', 0, 5)], refused: [] } }
    for (const ids of [undefined, ['a', 'b', 'c', 'd']]) {
      const n = heard.length
      await api().start({ noteId: id, ...choice })
      await vi.waitFor(() => expect(heard).toHaveLength(n + 1))
      const { undo } = await rec().removeLines({ noteId: id, ...(ids ? { ids } : {}) })
      on()
      expect(await api().state({ noteId: id })).toEqual({ job: null, ready: null, previous: null })
      expect(await lines()).toEqual([])
      await rec().undoRemove({ undo })
    }
  })
  it('the rest of a line that was deleted while it was still being said stays out too', async () => {
    id = t.host.ctx('test').use('notes').create({ title: 'Ao vivo' }).id
    await rec().start({ noteId: id })
    const growing = () => t.host.db.get<{ id: string; end: number }>('SELECT id, end_ms AS end FROM segments WHERE note_id = :id AND final = 0', { id })
    await vi.waitFor(() => expect(growing()).toBeTruthy(), { timeout: 8000, interval: 5 })
    const { id: line, end } = growing()!
    const { undo } = await rec().removeLines({ noteId: id, ids: [line] })
    const mark = () => t.host.db.get<{ end: number }>('SELECT end_ms AS end FROM removed_speech WHERE id = :line', { line })?.end
    await vi.waitFor(() => expect(mark()).toBeGreaterThan(end + 500), { timeout: 8000 })
    await rec().stop()
    const whole = mark()!, folder = join(t.dir, 'audio', id), path = join(folder, 's.wav'), pcm = new Int16Array(16_000 * 10).fill(500)
    mkdirSync(folder, { recursive: true })
    writeFileSync(path, Buffer.concat([head(pcm.byteLength), Buffer.from(pcm.buffer)]))
    t.host.db.run(`INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES ('s2', :id, 'audio', 's.wav', 'audio/wav', :path, 0, 0, '{"recording":true,"startMs":0}')`, { id, path })
    says(read('o resto apagado', (end + 100) / 1000, whole / 1000), read('depois', 8, 9))
    await go()
    expect(heard[0]!.subarray(0, whole * 16).every((v) => v === 0)).toBe(true)
    const texts = (await lines()).map((l) => l[1])
    expect(texts).toContain('depois')
    expect(texts).not.toContain('o resto apagado')
    await rec().undoRemove({ undo })
    expect(mark()).toBeUndefined()
  }, 30_000)
  it('redacted words, and what repeats them, stay out after the whole transcript is gone', async () => {
    const marks = () => t.host.db.all<{ id: string }>('SELECT id FROM removed_speech ORDER BY id').map((m) => m.id)
    add(line('h', 13, 21, { hidden: true, source: 'mic' }))
    add(line('i', 1, 4, { hidden: true, source: 'mic' }))
    t.host.db.run("UPDATE segments SET redacted = 1 WHERE id = 'c'")
    const { undo } = await rec().removeLines({ noteId: id })
    expect(marks()).toEqual(['c', 'h'])
    await rec().undoRemove({ undo })
    expect(marks()).toEqual([])
    // the rule for old transcripts deletes the lines by itself
    t.host.db.run('DELETE FROM segments WHERE note_id = :id', { id })
    t.host.bus.emit('note.updated', { id, fields: ['transcript'] })
    says(read('A nova', 0, 5), read('C nova', 12.5, 20))
    await go()
    expect(heard[0]!.subarray(13 * 16_000, 21 * 16_000).every((v) => v === 0)).toBe(true)
    expect((await lines()).map((l) => l[1])).toEqual(['A nova'])
  })
  it('a redacted line that stays leaves no mark, and a note that goes leaves none either', async () => {
    t.host.db.run("UPDATE segments SET redacted = 1 WHERE id = 'c'")
    await go()
    await api().accept({ noteId: id })
    await api().undo({ noteId: id })
    expect(t.host.db.all('SELECT * FROM removed_speech')).toEqual([])
    t.host.db.run('DELETE FROM notes WHERE id = :id', { id })
    expect(t.host.db.all('SELECT * FROM segments')).toEqual([])
    expect(t.host.db.all('SELECT * FROM removed_speech')).toEqual([])
  })
  it('a line deleted from the new transcript does not come back in a longer old one', async () => {
    t.host.db.run("DELETE FROM segments WHERE id IN ('b', 'c')")
    t.host.db.run("UPDATE segments SET end_ms = 12000, text = 'a e b' WHERE id = 'a'")
    says(read('A nova', 0, 5), read('B nova', 6, 12), read('C nova', 13, 20))
    await go()
    await api().accept({ noteId: id })
    const b = (await lines()).find((l) => l[1] === 'B nova')![0]!, { undo } = await rec().removeLines({ noteId: id, ids: [b] })
    expect(t.host.db.get<{ old: string }>('SELECT old FROM transcript_again')!.old).not.toContain('a e b')
    await rec().undoRemove({ undo })
    expect(t.host.db.get<{ old: string }>('SELECT old FROM transcript_again')!.old).toContain('a e b')
    await rec().removeLines({ noteId: id, ids: [b] })
    await api().undo({ noteId: id })
    // the rest of the old line is not lost with it
    expect((await lines()).map((l) => l[1])).toEqual(['A nova', 'd'])
  })
  it('keeps the first transcript however often another one is taken, with what was recorded since', async () => {
    await go()
    await api().accept({ noteId: id })
    const { previous } = await api().state({ noteId: id })
    add(line('later', 60, 65))
    says(read('A outra', 0, 5), read('B outra', 6, 12), read('C outra', 13, 20))
    await go()
    await api().accept({ noteId: id })
    expect((await lines()).map((l) => l[1])).toEqual(['A outra', 'B outra', 'C outra', 'd', 'later'])
    expect((await api().state({ noteId: id })).previous).toEqual(previous)
    await api().undo({ noteId: id })
    expect((await lines()).map((l) => l[1])).toEqual(['a', 'b', 'c', 'd', 'later'])
  })
  it('links and tasks follow the words, there and back', async () => {
    for (const s of ['a', 'b']) t.host.db.run("INSERT INTO tasks (id, note_id, title, segment_id, lines, status, external, created_at, updated_at) VALUES (:t, :id, 'x', :s, :lines, 'open', '{}', 0, 0)", { t: `t${s}`, id, s, lines: JSON.stringify([s, '', 'c']) })
    const tasks = () => t.host.db.all<{ segment_id: string }>('SELECT segment_id FROM tasks ORDER BY id').map((x) => x.segment_id), whereIs = (lineId: string) => api().whereIs({ noteId: id, lineId })
    const sources = () => t.host.db.all<{ lines: string }>('SELECT lines FROM tasks ORDER BY id').map((x) => JSON.parse(x.lines) as string[])
    says(read('A e B', 0, 12), read('C1', 13, 16), read('C2', 16, 20))
    await go()
    await api().accept({ noteId: id })
    const [ab, c1, c2] = (await lines()).map((l) => l[0]!)
    expect([ab, await whereIs('a'), tasks()]).toEqual(['b', 'b', ['b', 'b']])
    const c = await whereIs('c') ?? 'c'
    expect(sources()).toEqual([['b', '', c], ['b', '', c]])
    // once more, where it is one line with the rest
    says(read('tudo', 0, 20))
    await go()
    await api().accept({ noteId: id })
    const one = (await lines())[0]![0]!
    for (const gone of ['a', 'b', 'c', c1!, c2!]) expect(gone === one ? one : await whereIs(gone)).toBe(one)
    expect(tasks()).toEqual([one, one])
    expect(sources()).toEqual([[one, '', one], [one, '', one]])
    await api().undo({ noteId: id })
    expect(tasks()).toEqual(['a', 'b'])
    expect(sources()).toEqual([['a', '', 'c'], ['b', '', 'c']])
    // a link made to a line that only the new transcript had
    for (const made of [c1!, c2!]) if (made !== 'c') expect(await whereIs(made)).toBe('c')
    expect(await whereIs('unknown')).toBeNull()
  })
  it('leaves the lines there are where the service takes no sound, and says while it waits for it', async () => {
    let on = () => undefined as void
    answer = async (_p, _c, o) => { o.waiting('speech_offline'); await new Promise<void>((ok) => { on = ok }); o.waiting(null); return { said: [read('A nova', 0, 5), read('C nova', 13, 20)], refused: [{ startMs: 6000, endMs: 12_500 }] } }
    t.sent.length = 0
    await api().start({ noteId: id, ...choice })
    await vi.waitFor(async () => expect((await api().state({ noteId: id })).job).toMatchObject({ waiting: 'speech_offline' }))
    on()
    await done()
    expect((await api().state({ noteId: id })).ready).toMatchObject({ gaps: 1 })
    await api().accept({ noteId: id })
    expect((await lines()).map((l) => l[1])).toEqual(['A nova', 'b', 'C nova', 'd'])
  })
  it('never puts nothing in the place of a transcript', async () => {
    says()
    await api().start({ noteId: id, ...choice })
    expect(await done('failed')).toMatchObject({ code: 'again_empty' })
    says(read('B nova', 6, 12))
    await rec().removeLines({ noteId: id, ids: ['d'] })
    await go()
    await rec().removeLines({ noteId: id, ids: ['b'] })
    await expect(api().accept({ noteId: id })).rejects.toMatchObject({ code: 'again_empty' })
    expect((await lines()).map((l) => l[1])).toEqual(['a', 'c'])
  })
  it('a second time keeps the lines replaced last, and a no keeps those of the first', async () => {
    await go()
    await api().accept({ noteId: id })
    says(read('A outra', 0, 5))
    await go()
    await api().discard({ noteId: id })
    await api().undo({ noteId: id })
    expect((await lines())[0]).toEqual(['a', 'a'])
    // the first reading was replaced by the one that was refused
    expect((await api().state({ noteId: id })).ready).toBeNull()
  })
  it('can be stopped, and says why it failed', async () => {
    answer = (_p, _c, o) => new Promise((_ok, no) => o.signal.addEventListener('abort', () => no(o.signal.reason as Error)))
    await api().start({ noteId: id, ...choice })
    expect((await api().state({ noteId: id })).job).toMatchObject({ done: 0, held: false })
    await expect(api().start({ noteId: id, ...choice })).rejects.toMatchObject({ code: 'again_running' })
    await api().cancel({ noteId: id })
    expect(await api().state({ noteId: id })).toEqual({ job: null, ready: null, previous: null })
    answer = async () => { throw new AppError('speech_offline', 'x') }
    await api().start({ noteId: id, ...choice })
    expect(await done('failed')).toEqual({ noteId: id, title: 'Reunião', code: 'speech_offline' })
    expect(await lines()).toHaveLength(4)
    options[0]!.gap = 'speech_key'
    await expect(api().start({ noteId: id, ...choice })).rejects.toMatchObject({ code: 'speech_key' })
  })
  it('ends with the note, its sound, or the library it was for', async () => {
    let stopped = 0
    answer = (_p, _c, o) => new Promise((_ok, no) => o.signal.addEventListener('abort', () => { stopped++; no(o.signal.reason as Error) }))
    for (const end of [() => t.host.ctx('test').use('notes').trash([id]), () => t.host.bus.emit('library.restored', {}), () => rec().removeSound({ noteId: id })]) {
      const before = stopped
      await api().start({ noteId: id, ...choice })
      await vi.waitFor(() => expect(heard.length).toBeGreaterThan(before))
      await end()
      expect(stopped).toBe(before + 1)
    }
    // only what the person did not do is said
    expect(t.sent.filter((s) => s.channel === 'again:failed').map((s) => s.payload)).toEqual([{ noteId: id, title: 'Reunião', code: 'again_restored' }])
    await expect(api().start({ noteId: id, ...choice })).rejects.toMatchObject({ code: 'again_no_sound' })
  })
  it('waits with the result while a backup is put in place', async () => {
    let end = () => undefined as void
    answer = async () => { await new Promise<void>((ok) => { end = ok }); return { said: [read('A nova', 0, 5)], refused: [] } }
    await api().start({ noteId: id, ...choice })
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    const hold = t.host.db.hold(new AppError('restoring', 'x'))
    end()
    await new Promise((ok) => setTimeout(ok, 50))
    expect(t.sent.some((s) => s.channel === 'again:done' || s.channel === 'again:failed')).toBe(false)
    hold.release()
    await vi.waitFor(() => expect(t.sent.some((s) => s.channel === 'again:done')).toBe(true), { timeout: 3000 })
  })
  it('lets a recording go first where this computer reads itself, and does not touch the note being recorded', async () => {
    await rec().start({ noteId: t.host.ctx('test').use('notes').create().id })
    answer = async (_p, _c, o) => { await o.turn(); return { said: [read('A nova', 0, 5)], refused: [] } }
    await api().start({ noteId: id, ...choice })
    await vi.waitFor(async () => expect((await api().state({ noteId: id })).job).toMatchObject({ held: true }))
    await rec().stop()
    await vi.waitFor(async () => expect((await api().state({ noteId: id })).ready).not.toBeNull(), { timeout: 4000 })
    await rec().start({ noteId: id })
    await expect(api().accept({ noteId: id })).rejects.toMatchObject({ code: 'again_recording' })
    await rec().stop()
  })
})
