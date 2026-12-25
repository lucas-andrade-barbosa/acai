import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { recordingContract } from '@shared/contracts/recording'
import { markdownToDoc } from '@shared/doc'
import { notesContract } from '@shared/contracts/notes'
import { transcriptText, turns } from '@shared/transcript'
import type { NoteStatus } from '@shared/types'
import { Db } from '@main/core/db'
import { logger } from '@main/core/log'
import { CORE_MIGRATIONS } from '@main/core/schema'
import { transcriptLines } from '@main/material'
import notesModule from '@main/modules/notes'
import recordingModule from '@main/modules/recording'
import { FakeRecogniser, FakeSource, SCRIPT } from '@main/modules/recording/fake'
import type { AudioSource, Heard, Recogniser } from '@main/modules/recording/ports'
import { Recorder, type RecorderDeps } from '@main/modules/recording/recorder'
import { RECORDING_MIGRATIONS, RecordingStore } from '@main/modules/recording/store'
import { AppError } from '@shared/contract'
import { isSample, SAMPLE } from '@main/modules/notes/sample'
import { EchoGuard } from '@main/modules/transcribe/echo'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
let source: FakeSource
beforeEach(() => { t = testHost([notesModule]); t.host.db.migrate(RECORDING_MIGRATIONS); source = new FakeSource(true) })
afterEach(() => t.dispose())

const notes = () => t.host.ctx('test').use('notes')
function recorder(over: { source?: AudioSource; recogniser?: Recogniser; limits?: RecorderDeps['limits']; store?: RecordingStore; keep?: RecorderDeps['keep']; awaited?: () => boolean; able?: () => boolean; owed?: () => boolean; hold?: (noteId: string) => boolean; silenceMs?: number | (() => number) } = {}) {
  const tell = { changed: vi.fn(), levels: vi.fn(), line: vi.fn(), removed: vi.fn(), droppedOn: vi.fn(), amended: vi.fn(() => () => undefined), restored: vi.fn(), lost: vi.fn(), ended: vi.fn(), whole: vi.fn() }
  const r = new Recorder({
    store: over.store ?? new RecordingStore(t.host.db), bus: t.host.bus, log: logger('test'), notes, tell, person: (n) => `Pessoa ${n}`, silenceMs: typeof over.silenceMs === 'function' ? over.silenceMs : () => over.silenceMs as number ?? 0, ...(over.limits ? { limits: over.limits } : {}), ...(over.keep ? { keep: over.keep } : {}), ...(over.awaited ? { awaited: over.awaited } : {}), ...(over.able ? { able: over.able } : {}), ...(over.owed ? { owed: over.owed } : {}), ...(over.hold ? { hold: over.hold } : {}),
    source: () => over.source ?? source, recogniser: () => over.recogniser ?? new FakeRecogniser(),
  })
  return Object.assign(r, { told: tell })
}
const never = () => new Promise<never>(() => undefined)
const text = (r: Recorder, id: string) => r.segments(id).map((s) => s.text)

describe('a recording', () => {
  it('goes from start to stop, moving the note along and keeping both sides', async () => {
    const id = notes().create().id, r = recorder()
    const seen: string[] = [], finals: string[] = []
    t.host.bus.on('note.status', (e) => { seen.push(e.status) })
    t.host.bus.on('segment.final', (s) => { finals.push(s.source) })
    t.host.bus.on('recording.stopped', (e) => { seen.push(`stopped:${e.reason}:${r.segments(id).length}`) })
    await r.start(id)
    source.advance(2900)
    await r.stop('user')
    expect(seen).toEqual<(NoteStatus | string)[]>(['recording', 'processing', 'ready', 'stopped:user:2'])
    expect(text(r, id)).toEqual([SCRIPT[0]!.text, SCRIPT[1]!.text])
    expect(finals).toEqual(['mic', 'system'])
    expect(notes().get(id)).toMatchObject({ status: 'ready', startedAt: expect.any(Number), endedAt: expect.any(Number) })
    expect(r.state().state).toBe('idle')
  })
  it('shows words as they come, as one line that grows', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id)
    source.advance(500)
    expect(r.segments(id)).toMatchObject([{ final: false, source: 'mic' }])
    const first = r.segments(id)[0]!
    source.advance(1000)
    expect(r.segments(id)[0]).toMatchObject({ id: first.id, final: true, text: SCRIPT[0]!.text })
    await r.stop('user')
  })
  it('keeps the words said just before a pause, and the pause takes no time', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id)
    source.advance(600)
    await r.pause()
    expect(notes().get(id).status).toBe('paused')
    expect(r.segments(id)[0]).toMatchObject({ final: true })
    source.advance(5000) // nobody is listening
    await r.resume()
    source.advance(300)
    expect(r.snapshot().elapsedMs).toBe(900)
    expect(r.segments(id)[1]!.startMs).toBe(600)
    await r.stop('user')
  })
  it('continues a finished note after its last word', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id); source.advance(1000); await r.stop('user')
    await r.start(id); source.advance(200)
    expect(r.segments(id).at(-1)!.startMs).toBe(1000)
    await r.stop('user')
  })
  it('refuses a second note, a trashed note and a missing note', async () => {
    const a = notes().create().id, b = notes().create().id, r = recorder()
    await r.start(a)
    await expect(r.start(b)).rejects.toMatchObject({ code: 'recording_busy' })
    await r.stop('user')
    notes().trash([b])
    await expect(r.start(b)).rejects.toMatchObject({ code: 'note_in_trash' })
    await expect(r.start('nope')).rejects.toMatchObject({ code: 'note_not_found' })
    expect(r.state().state).toBe('idle')
  })
  it('orders given at once run one after the other', async () => {
    const id = notes().create().id, r = recorder()
    await Promise.all([r.start(id), r.start(id), r.pause(), r.resume(), r.stop('user'), r.stop('user')])
    expect(r.state().state).toBe('idle')
    expect(notes().get(id).status).toBe('idle') // nothing was said
  })
  it('leaves the note as it was when the microphone cannot open', async () => {
    const id = notes().create().id
    const r = recorder({ source: { open: async () => { throw new Error('denied') } } })
    await expect(r.start(id)).rejects.toThrow('denied')
    expect(notes().get(id)).toMatchObject({ status: 'idle', startedAt: null })
    expect(r.snapshot()).toMatchObject({ state: 'idle', noteId: null, interrupted: [] })
  })
  it('stops even when the recogniser never answers', async () => {
    const id = notes().create().id, fake = new FakeRecogniser()
    const r = recorder({ limits: { flushMs: 20, lateMs: 20, closeMs: 20 }, recogniser: { open: async (on) => ({ ...(await fake.open(on)), flush: never, close: never }) } })
    await r.start(id); source.advance(400); await r.stop('user')
    expect(r.segments(id)).toMatchObject([{ final: true }])
  })
  it('passes on problems and clears them', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id)
    source.report('mic', 'device_lost')
    expect(r.snapshot().problem).toEqual({ code: 'device_lost', source: 'mic' })
    source.report('mic', null)
    expect(r.snapshot().problem).toBeNull()
    await r.stop('user')
  })
  describe('a side that stops arriving', () => {
    const listen = async () => {
      const id = notes().create().id, r = recorder(), lost: string[] = []
      t.host.bus.on('recording.problem', (e) => { lost.push(e.side) })
      await r.start(id)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const after = (ms = 5000) => vi.advanceTimersByTime(ms)
      return { r, lost, after, end: async () => { vi.useRealTimers(); await r.stop('user') } }
    }
    it('is said on the bus once, until it is well again', async () => {
      const s = await listen()
      source.report('mic', 'mic_lost'); source.report('mic', 'mic_busy'); source.report('system', 'system_lost'); s.after()
      expect(s.lost).toEqual(['mic', 'system'])
      source.report('mic', null); source.report('mic', 'mic_lost'); s.after()
      expect(s.lost).toEqual(['mic', 'system', 'mic'])
      await s.end()
    })
    it('is not said of a muted microphone', async () => {
      const s = await listen()
      source.report('mic', 'mic_silent'); s.after(600_000)
      expect(s.lost).toEqual([])
      await s.end()
    })
    it('is said when a muted microphone then disappears', async () => {
      const s = await listen()
      source.report('mic', 'mic_silent'); s.after()
      source.report('mic', 'mic_lost'); s.after()
      expect(s.lost).toEqual(['mic'])
      await s.end()
    })
    it('is not said of one lost just before a pause', async () => {
      const s = await listen()
      source.report('mic', 'mic_lost'); s.after(2000)
      await s.r.pause(); s.after(600_000)
      expect(s.lost).toEqual([])
      await s.end()
    })
    it('is not said of one that is back within a few seconds', async () => {
      const s = await listen()
      source.report('mic', 'mic_lost'); s.after(4000)
      source.report('mic', null); s.after(600_000)
      expect(s.lost).toEqual([])
      await s.end()
    })
  })
  it('levels move with the voice of each side', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id)
    source.advance(100)
    expect(r.told.levels.mock.calls[0]![0].mic).toBeGreaterThan(0.5)
    await r.stop('user')
  })
})

describe('when something does not answer or fails', () => {
  /** a source whose opening and closing the test controls */
  const slow = (over: { open?: () => Promise<void>; close?: () => Promise<void> } = {}) => {
    const s = { opened: 0, closed: 0, on: null as Parameters<AudioSource['open']>[0] | null }
    const src: AudioSource = { open: async (on) => { s.on = on; await over.open?.(); s.opened++; return { close: async () => { s.closed++; await over.close?.() } } } }
    return Object.assign(s, { src })
  }
  const ears = (over: Partial<{ push(): void; flush(): Promise<void>; close(): Promise<void> }> = {}) => {
    const e = { closed: 0, on: null as Parameters<Recogniser['open']>[0] | null }
    const rec: Recogniser = { open: async (on) => { e.on = on; return { push: () => over.push?.(), flush: async () => over.flush?.(), close: async () => { e.closed++; await over.close?.() } } } }
    return Object.assign(e, { rec, say: (key: string, words: string, final: boolean) => e.on!.heard({ key, side: 'mic', startMs: 0, endMs: 500, text: words, final }) })
  }
  const loud = () => Int16Array.from({ length: 1600 }, (_, i) => 9000 * Math.sin(i / 6))

  it('stop and quit end although the source and the recogniser never close', async () => {
    for (const end of ['stop', 'leave'] as const) {
      const id = notes().create().id, r = recorder({ source: slow({ close: never }).src, recogniser: ears({ flush: never, close: never }).rec, limits: { closeMs: 20, flushMs: 20, lateMs: 20, leaveMs: 20 } })
      await r.start(id)
      await (end === 'stop' ? r.stop('user') : r.leave())
      expect(r.state()).toMatchObject({ state: 'idle', noteId: null })
    }
  })
  it('keeps the words heard while the sound file is closing', async () => {
    let written = () => undefined as void
    const file = new Promise<void>((done) => { written = done }), e = ears({ flush: async () => { flushed = true } }), id = notes().create().id
    let flushed = false
    const r = recorder({ source: slow().src, recogniser: e.rec, keep: () => ({ id: 'k', startMs: 0, tape: { write: () => undefined }, finish: () => file, discard: async () => undefined }) })
    await r.start(id)
    e.say('a', 'Até amanhã.', true)
    const over = r.stop('user')
    await vi.waitFor(() => expect(flushed).toBe(true))
    await new Promise((done) => setTimeout(done, 20))
    // the disk is still busy: one sentence with its end, and one whose words are all known but whose last version never comes
    expect(r.state().state).toBe('stopping')
    e.say('b', 'Obrigada a todos.', true)
    e.on!.heard({ key: 'c', side: 'system', startMs: 600, endMs: 900, text: 'Tchau.', final: false, whole: true })
    expect(r.segments(id)).toMatchObject([{ text: 'Até amanhã.', final: true }, { text: 'Obrigada a todos.', final: true }, { text: 'Tchau.', final: true }])
    written()
    await over
    expect(r.segments(id).map((s) => [s.text, s.final])).toEqual([['Até amanhã.', true], ['Obrigada a todos.', true], ['Tchau.', true]])
    expect([r.state().state, notes().get(id).status]).toEqual(['idle', 'ready'])
  })
  it('gives up on devices that never open, and closes them if they open later', async () => {
    let open = () => undefined as void
    const s = slow({ open: () => new Promise<void>((done) => { open = done }) }), e = ears()
    const id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec, limits: { openMs: 20 } })
    await expect(r.start(id)).rejects.toMatchObject({ code: 'mic_lost' })
    expect(e.closed).toBe(1)
    expect(notes().get(id).status).toBe('idle')
    open()
    await vi.waitFor(() => expect(s).toMatchObject({ opened: 1, closed: 1 }))
  })
  it('stop and quit cancel a start in progress', async () => {
    for (const end of ['stop', 'leave'] as const) {
      const s = slow({ open: never }), e = ears(), id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec })
      const starting = r.start(id)
      await vi.waitFor(() => expect(s.on).not.toBeNull())
      await (end === 'stop' ? r.stop('user') : r.leave())
      await starting
      expect(r.state()).toMatchObject({ state: 'idle', noteId: null })
      expect(e.closed).toBe(1)
      expect(notes().get(id)).toMatchObject({ status: 'idle', startedAt: null })
    }
  })
  it('quitting does not wait for a slow stop, and starts nothing that was still in line', async () => {
    const s = slow(), id = notes().create().id, other = notes().create().id, r = recorder({ source: s.src, recogniser: ears({ flush: never, close: never }).rec, limits: { leaveMs: 50 } })
    await r.start(id)
    const at = performance.now(), stopped = r.stop('user'), started = r.start(other)
    await r.leave()
    await Promise.all([stopped, started])
    expect(performance.now() - at).toBeLessThan(1500)
    expect(s).toMatchObject({ opened: 1, closed: 1 })
    expect(r.state().state).toBe('idle')
  })
  it('shows a pause as soon as nobody is heard, and still writes the last words', async () => {
    let words = () => undefined as void, last = false
    const e = ears({ flush: () => last ? Promise.resolve() : new Promise<void>((done) => { words = () => { e.say('a', 'Até amanhã.', true); done() } }) }), id = notes().create().id, r = recorder({ source: slow().src, recogniser: e.rec })
    await r.start(id)
    const paused = r.pause()
    await vi.waitFor(() => expect(r.state().state).toBe('paused'))
    expect(notes().get(id).status).toBe('paused')
    await vi.waitFor(() => { words(); expect(r.segments(id)).toMatchObject([{ text: 'Até amanhã.', final: true }]) })
    await paused
    last = true
    await r.stop('user')
  })
  it('a sound file that cannot be closed does not keep the last words waiting', async () => {
    const e = ears({ flush: async () => { e.say('a', 'Até amanhã.', true) } }), id = notes().create().id, keep = () => ({ id: 's', startMs: 0, tape: { write() {} }, finish: never, discard: never })
    const r = recorder({ source: slow().src, recogniser: e.rec, keep, limits: { closeMs: 1500 } })
    await r.start(id)
    const stopped = r.stop('user')
    await vi.waitFor(() => expect(r.segments(id)).toMatchObject([{ text: 'Até amanhã.', final: true }]), { timeout: 700 })
    await stopped
    expect(r.state().state).toBe('idle')
  })
  it('undo brings back the whole sentence, also what was said after it was taken out', async () => {
    const e = ears(), id = notes().create().id, r = recorder({ source: slow().src, recogniser: e.rec }), finals: string[] = []
    t.host.bus.on('segment.final', (s) => { finals.push(s.text) })
    await r.start(id)
    e.say('a', 'O prazo', false)
    const { undo } = r.remove(id, r.segments(id).map((s) => s.id))
    e.say('a', 'O prazo é sexta', false)
    e.say('a', 'O prazo é sexta-feira.', true)
    expect([r.segments(id), finals]).toEqual([[], []])
    r.undoRemove(undo)
    expect(r.segments(id)).toMatchObject([{ text: 'O prazo é sexta-feira.', final: true }])
    expect(finals).toEqual(['O prazo é sexta-feira.'])
    await r.stop('user')
  })
  it('quitting has one limit for everything, and what is known is saved before anything is waited for', async () => {
    for (const [end, most] of [['quit', 8000], ['leave', 3000]] as const) {
      const s = slow({ close: never }), e = ears({ flush: never, close: never }), id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec })
      await r.start(id)
      e.say('a', 'Fica para a próxima', false)
      vi.useFakeTimers()
      try {
        let over = false
        const at = performance.now(), ended = (end === 'quit' ? r.stop('quit') : r.leave()).then(() => { over = true })
        expect(r.segments(id)).toMatchObject([{ text: 'Fica para a próxima', final: true }])
        await vi.advanceTimersByTimeAsync(most + 100)
        expect(over).toBe(true)
        await ended
        expect(performance.now() - at).toBeLessThanOrEqual(most + 100)
      } finally { vi.useRealTimers() }
      expect(r.state().state).toBe('idle')
    }
  })
  it('quitting cuts short a stop that is still waiting for the last words', async () => {
    const id = notes().create().id, r = recorder({ source: slow().src, recogniser: ears({ flush: never, close: never }).rec, limits: { quitMs: 60 } })
    await r.start(id)
    const at = performance.now(), first = r.stop('user')
    await r.stop('quit')
    await first
    expect(performance.now() - at).toBeLessThan(1500)
    expect(notes().get(id).status).toBe('idle')
  })
  it('records again when the app did not quit after all', async () => {
    const s = slow(), id = notes().create().id, r = recorder({ source: s.src, recogniser: ears().rec, limits: { quitMs: 20 } })
    await r.start(id)
    await r.stop('quit')
    await new Promise((done) => setTimeout(done, 40))
    await r.start(id)
    expect(r.state().state).toBe('recording')
    await r.stop('user')
  })
  it('stop cancels a resume in progress and still finishes the note', async () => {
    let hang = false
    const s = slow({ open: () => hang ? never() : Promise.resolve() }), e = ears(), id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec })
    await r.start(id)
    e.say('a', 'Bom dia.', true)
    await r.pause()
    hang = true
    void r.resume()
    await vi.waitFor(() => expect(r.state().state).toBe('starting'))
    await r.stop('user')
    expect(notes().get(id).status).toBe('ready')
    expect(s).toMatchObject({ opened: 1, closed: 1 })
  })
  it('closes the microphone when the note goes away while it opens', async () => {
    const id = notes().create().id, s = slow({ open: async () => { notes().trash([id]); notes().destroy([id]) } }), e = ears(), r = recorder({ source: s.src, recogniser: e.rec })
    await expect(r.start(id)).rejects.toMatchObject({ code: 'note_not_found' })
    expect(s).toMatchObject({ opened: 1, closed: 1 })
    expect(e.closed).toBe(1)
    expect(r.state().state).toBe('idle')
  })
  it('says so when lines cannot be saved, and saves them once it can', async () => {
    const store = new RecordingStore(t.host.db), save = vi.spyOn(store, 'save').mockImplementation(() => { throw new Error('database or disk is full') })
    const finals: string[] = [], e = ears(), id = notes().create().id, r = recorder({ store, recogniser: e.rec })
    t.host.bus.on('segment.final', (x) => { finals.push(x.text) })
    await r.start(id)
    e.say('a', 'Isto não pode se perder.', true)
    expect(r.snapshot().problem).toEqual({ code: 'not_saved', source: null })
    expect(finals).toEqual([])
    save.mockRestore()
    await r.stop('user')
    expect(text(r, id)).toEqual(['Isto não pode se perder.'])
    expect(finals).toEqual(['Isto não pode se perder.'])
    expect(r.told.lost).not.toHaveBeenCalled()
  })
  it('stops cleanly and says that words were lost when the disk stays full', async () => {
    const store = new RecordingStore(t.host.db), full = () => { throw new Error('database or disk is full') }
    const e = ears(), id = notes().create().id, r = recorder({ store, recogniser: e.rec })
    await r.start(id)
    for (const m of ['save', 'beat', 'end', 'settleLines'] as const) vi.spyOn(store, m).mockImplementation(full)
    e.say('a', 'Perdido.', true)
    await r.stop('user')
    expect(r.state().state).toBe('idle')
    expect(r.told.lost).toHaveBeenCalledWith(id)
  })
  it('a recogniser that refuses sound does not disturb the source', async () => {
    let broken = true
    const s = slow(), e = ears({ push: () => { if (broken) throw new Error('full') } }), id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec })
    await r.start(id)
    expect(() => s.on!.frame({ side: 'mic', pcm: loud(), atMs: 0 })).not.toThrow()
    expect(r.snapshot().problem).toEqual({ code: 'speech_failed', source: null })
    broken = false
    s.on!.frame({ side: 'mic', pcm: loud(), atMs: 100 })
    expect(r.snapshot().problem).toBeNull()
    await r.stop('user')
  })
  it('progress that cannot be saved is a problem, not a crash', async () => {
    const store = new RecordingStore(t.host.db), s = slow(), id = notes().create().id, r = recorder({ store, source: s.src, recogniser: ears().rec })
    await r.start(id)
    vi.spyOn(store, 'beat').mockImplementation(() => { throw new Error('full') })
    const real = performance.now()
    vi.spyOn(performance, 'now').mockReturnValue(real + 60_000)
    expect(() => s.on!.frame({ side: 'mic', pcm: loud(), atMs: 0 })).not.toThrow()
    expect(r.snapshot().problem?.code).toBe('not_saved')
    vi.restoreAllMocks()
    await r.stop('user')
  })
  it('keeps the problem of one side when the other comes back', async () => {
    const s = slow(), id = notes().create().id, r = recorder({ source: s.src, recogniser: ears().rec })
    await r.start(id)
    s.on!.problem('mic', 'mic_lost'); s.on!.problem('system', 'system_lost')
    s.on!.problem('system', null)
    expect(r.snapshot().problem).toEqual({ code: 'mic_lost', source: 'mic' })
    s.on!.problem('mic', null)
    expect(r.snapshot().problem).toBeNull()
    await r.stop('user')
  })
  it('stops by itself, keeping the words, when the sound ends for good', async () => {
    const s = slow(), e = ears(), id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec }), why: string[] = []
    t.host.bus.on('recording.stopped', (x) => { why.push(x.reason) })
    await r.start(id)
    e.say('a', 'Até aqui.', true)
    s.on!.ended('mic_lost')
    await vi.waitFor(() => expect(r.told.ended).toHaveBeenCalledWith(id, 'mic_lost'))
    expect(why).toEqual(['error'])
    expect(text(r, id)).toEqual(['Até aqui.'])
  })
  it('says why when the sound ends while it is still opening', async () => {
    let hang = true
    const s = slow({ open: () => hang ? never() : Promise.resolve() }), e = ears(), id = notes().create().id, r = recorder({ source: s.src, recogniser: e.rec })
    const failed = expect(r.start(id)).rejects.toMatchObject({ code: 'mic_missing' })
    await vi.waitFor(() => expect(s.on).not.toBeNull())
    s.on!.ended('mic_missing')
    await failed
    expect(r.state().state).toBe('idle')
    hang = false
    await r.start(id)
    await r.pause()
    hang = true
    const again = expect(r.resume()).rejects.toMatchObject({ code: 'mic_missing' })
    await vi.waitFor(() => expect(r.state().state).toBe('starting'))
    await Promise.resolve()
    s.on!.ended('mic_missing')
    await again
    expect(r.state().state).toBe('paused')
    await r.stop('user')
  })
  it('keeps the sound that a source hands over while it closes', async () => {
    const heard: number[] = [], s = slow({ close: async () => { await Promise.resolve(); s.on!.frame({ side: 'mic', pcm: loud(), atMs: 300 }); s.on!.problem('mic', 'mic_lost'); s.on!.ended('mic_lost') } })
    const rec: Recogniser = { open: async () => ({ push: (_side, _pcm, startMs) => { heard.push(startMs) }, flush: async () => { heard.push(-1) }, close: async () => undefined }) }
    const id = notes().create().id, r = recorder({ source: s.src, recogniser: rec })
    await r.start(id)
    await r.pause()
    expect(heard).toEqual([300, -1])
    expect(r.snapshot()).toMatchObject({ state: 'paused', problem: null })
    await r.resume()
    await r.stop('user')
    expect(heard).toEqual([300, -1, 700, -1])
    expect(r.told.ended).not.toHaveBeenCalled()
  })
  it('late words make an empty note ready', async () => {
    const e = ears({ flush: never }), id = notes().create().id, r = recorder({ recogniser: e.rec, limits: { flushMs: 20 } })
    await r.start(id)
    await r.stop('user')
    expect(notes().get(id).status).toBe('idle')
    // stopped, but not done: nothing may restart the app now
    expect(r.state().state).toBe('idle')
    expect(r.busy()).toBe(true)
    e.say('a', 'Só agora.', true)
    expect(notes().get(id).status).toBe('ready')
  })
  it('says when the last words are in, and leaves that to the next recording when the note goes on', async () => {
    const seen: string[] = [], id = notes().create().id, r = recorder({ recogniser: ears({ flush: never }).rec, limits: { flushMs: 20, lateMs: 60 } })
    for (const event of ['recording.stopped', 'recording.settled'] as const) t.host.bus.on(event, (e) => { seen.push(`${event}:${e.reason}:${r.busy()}`) })
    await r.start(id)
    await r.stop('user')
    expect(seen).toEqual(['recording.stopped:user:true'])
    await vi.waitFor(() => expect(seen).toEqual(['recording.stopped:user:true', 'recording.settled:user:false']))
    seen.length = 0
    await r.start(id); await r.stop('user')
    await r.start(id)
    await new Promise((done) => setTimeout(done, 120))
    expect(seen).toEqual(['recording.stopped:user:true'])
    await r.stop('call-ended')
    await vi.waitFor(() => expect(seen.at(-1)).toBe('recording.settled:call-ended:false'))
    expect(seen).toHaveLength(3)
  })
  it('is busy until the late words are in or given up on', async () => {
    const r = recorder({ recogniser: ears({ flush: never }).rec, limits: { flushMs: 20, lateMs: 50 } })
    expect(r.busy()).toBe(false)
    const { id } = notes().create()
    await r.start(id)
    expect(r.busy()).toBe(true)
    expect(r.snapshot().writing).toEqual([])
    await r.stop('user')
    expect(r.busy()).toBe(true)
    // the note says so meanwhile, and stops saying so
    expect(r.told.changed.mock.lastCall![0]).toMatchObject({ state: 'idle', writing: [id] })
    await vi.waitFor(() => expect(r.busy()).toBe(false))
    expect(r.told.changed.mock.lastCall![0]).toMatchObject({ state: 'idle', writing: [] })
  })
  it('says that words were lost when the engine fails at the end or a late line cannot be saved', async () => {
    for (const end of ['pause', 'stop'] as const) {
      const r = recorder({ recogniser: ears({ flush: () => Promise.reject(new Error('gone')) }).rec }), id = notes().create().id
      await r.start(id)
      await r[end]('user')
      expect(r.told.lost).toHaveBeenCalledExactlyOnceWith(id)
      await r.stop('user')
    }
    let answer = () => undefined as void
    const store = new RecordingStore(t.host.db), e = ears({ flush: () => new Promise<void>((done) => { answer = done }) }), id = notes().create().id
    const r = recorder({ store, recogniser: e.rec, limits: { flushMs: 20 } })
    await r.start(id)
    await r.stop('user')
    vi.spyOn(store, 'save').mockImplementation(() => { throw new Error('database or disk is full') })
    e.say('a', 'Tarde demais.', true)
    answer()
    await vi.waitFor(() => expect(r.told.lost).toHaveBeenCalledExactlyOnceWith(id))
  })
  it('knows afterwards why a recording has no text: nobody spoke, or it could not be written', async () => {
    const store = new RecordingStore(t.host.db), silent = notes().create().id, failed = notes().create().id, spoken = notes().create().id
    const a = recorder({ store, recogniser: ears({}).rec })
    await a.start(silent); await a.stop('user')
    expect(store.wordless(silent)).toBe('silence')
    const b = recorder({ store, recogniser: ears({ flush: () => Promise.reject(new Error('gone')) }).rec })
    await b.start(failed); await b.stop('user')
    expect(store.wordless(failed)).toBe('lost')
    const e = ears({}), c = recorder({ store, recogniser: e.rec })
    await c.start(spoken); e.say('a', 'Bom dia.', true); await c.stop('user')
    expect(store.wordless(spoken)).toBeNull()
    // what the person takes out themselves is no failure, also while it is recorded
    c.remove(spoken)
    expect(store.wordless(spoken)).toBeNull()
    const f = ears({}), d = recorder({ store, recogniser: f.rec }), taken = notes().create().id
    await d.start(taken); f.say('a', 'Bom dia.', true); d.remove(taken); await d.stop('user')
    expect(store.wordless(taken)).toBeNull()
    // the app was closed while the engine still had words
    const closed = notes().create().id, g = recorder({ store, recogniser: ears({ flush: never }).rec, limits: { flushMs: 20 } })
    await g.start(closed); await g.stop('quit')
    expect(store.wordless(closed)).toBe('lost')
    // so the sound, if it waits for them, is not said to be written down
    expect([d.told.whole.mock.calls, g.told.whole.mock.calls]).toEqual([[[taken, []]], []])
    expect(store.wordless(notes().create().id)).toBeNull()
  })
  it('a late guess never reopens a finished line, and each line is announced once', async () => {
    const e = ears({ flush: never }), id = notes().create().id, r = recorder({ recogniser: e.rec, limits: { flushMs: 20 } }), finals: string[] = []
    t.host.bus.on('segment.final', (x) => { finals.push(x.text) })
    await r.start(id)
    e.say('a', 'Bom', false)
    await r.pause()
    e.say('a', 'Bom di', false)
    expect(r.segments(id)).toMatchObject([{ text: 'Bom', final: true }])
    e.say('a', 'Bom dia.', true)
    expect(r.segments(id)).toMatchObject([{ text: 'Bom dia.', final: true }])
    expect(finals).toEqual(['Bom'])
    await r.stop('user')
  })
  it('adds the words that come after stop, and says when they never come', async () => {
    let answer = () => undefined as void
    const e = ears({ flush: () => new Promise<void>((done) => { answer = done }) }), id = notes().create().id, r = recorder({ recogniser: e.rec, limits: { flushMs: 20 } }), changed: string[] = []
    t.host.bus.on('note.updated', (x) => { if (x.fields.includes('transcript')) changed.push(x.id) })
    await r.start(id)
    e.say('a', 'Primeira.', true)
    await r.stop('user')
    expect(e.closed).toBe(0)
    e.say('b', 'Última.', true)
    expect(text(r, id)).toEqual(['Primeira.', 'Última.'])
    expect(changed).toEqual([id])
    answer()
    await vi.waitFor(() => expect(e.closed).toBe(1))
    expect(r.told.lost).not.toHaveBeenCalled()

    const deaf = ears({ flush: never }), other = notes().create().id, q = recorder({ recogniser: deaf.rec, limits: { flushMs: 20, lateMs: 20 } })
    await q.start(other)
    await q.stop('user')
    await vi.waitFor(() => expect(q.told.lost).toHaveBeenCalledWith(other))
    expect(deaf.closed).toBe(1)
  })
  it('a slow engine that keeps writing after stop is given more time', async () => {
    let answer = () => undefined as void
    const e = ears({ flush: () => new Promise<void>((done) => { answer = done }) }), id = notes().create().id, r = recorder({ recogniser: e.rec, limits: { flushMs: 20, lateMs: 150 } })
    await r.start(id)
    await r.stop('user')
    for (let i = 0; i < 6; i++) { await new Promise((done) => setTimeout(done, 75)); e.say(`w${i}`, `Fala ${i}.`, true) }
    expect(e.closed).toBe(0)
    answer()
    await vi.waitFor(() => expect(e.closed).toBe(1))
    expect(text(r, id)).toHaveLength(6)
    expect(r.told.lost).not.toHaveBeenCalled()
  })
  it('writes down nothing more once the engine was let go of', async () => {
    const e = ears({ flush: never }), id = notes().create().id, r = recorder({ recogniser: e.rec, limits: { flushMs: 20, lateMs: 60 } })
    await r.start(id)
    await r.stop('user')
    e.say('a', 'Atrasada.', true)
    await vi.waitFor(() => expect(r.busy()).toBe(false))
    e.say('b', 'Tarde demais.', true)
    expect(text(r, id)).toEqual(['Atrasada.'])
  })
  describe('with words that wait for a model', () => {
    /** `safe`: the sound is in a file until the words are written */
    const waiting = (safe: boolean) => {
      const held: string[] = [], now = { coming: true, able: false }, e = ears({ flush: never }), id = notes().create().id
      const r = recorder({ recogniser: e.rec, limits: { flushMs: 5000, lateMs: 60 }, awaited: () => now.coming, able: () => now.able, owed: () => safe, hold: (noteId) => { held.push(noteId); return safe }, keep: () => ({ id: 'f', add: () => undefined, finish: async () => undefined, discard: async () => undefined }) as never })
      return { now, e, id, r, held }
    }
    it('lets go of them once they have waited long enough, as the sound is safe', async () => {
      const { r, id, held } = waiting(true), settled: string[] = []
      t.host.bus.on('recording.settled', (x) => { settled.push(x.noteId) })
      await r.start(id); await r.stop('user')
      expect(r.busy()).toBe(true)
      await vi.waitFor(() => expect(r.busy()).toBe(false))
      await vi.waitFor(() => expect(held).toEqual([id]))
      expect([r.told.lost.mock.calls, r.told.whole.mock.calls, settled]).toEqual([[], [], []])
    })
    it('goes on waiting when the sound is not safe', async () => {
      const { r, id } = waiting(false)
      await r.start(id); await r.stop('user')
      await new Promise((done) => setTimeout(done, 200))
      expect([r.busy(), r.told.lost.mock.calls]).toEqual([true, []])
    })
    it('lets go at once when no model comes, during the recording or after it', async () => {
      for (const after of [true, false]) {
        const { now, r, id } = waiting(true)
        await r.start(id)
        const give = () => { now.coming = false; r.giveUp() }, from = Date.now()
        if (!after) give()
        await r.stop('user')
        if (after) give()
        await vi.waitFor(() => expect(r.busy()).toBe(false))
        expect([Date.now() - from < 2500, r.told.lost.mock.calls]).toEqual([true, []])
      }
    })
  })
  it('meters go on when the clock of the computer is set back', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id)
    source.advance(100)
    const before = r.told.levels.mock.calls.length, real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real - 3_600_000)
    await new Promise((done) => setTimeout(done, 150))
    source.advance(100)
    vi.restoreAllMocks()
    expect(r.told.levels.mock.calls.length).toBeGreaterThan(before)
    await r.stop('user')
  })
})

describe('after a surprise', () => {
  it('a crash keeps the words and asks whether to go on', async () => {
    const id = notes().create().id
    const crashed = recorder()
    await crashed.start(id); source.advance(700) // and the app is gone

    const r = recorder()
    r.recover()
    expect(r.snapshot().interrupted).toEqual([id])
    expect(notes().get(id).status).toBe('paused')
    expect(r.segments(id)).toMatchObject([{ final: true }])

    const stopped: string[] = []
    t.host.bus.on('recording.stopped', (e) => { stopped.push(e.reason) })
    await r.finish(id)
    await r.finish(id)
    expect(stopped).toEqual(['interrupted'])
    expect(r.snapshot().interrupted).toEqual([])
    expect(notes().get(id).status).toBe('ready')
  })
  it('continuing an interrupted recording settles it', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id); source.advance(700); await r.leave()
    expect(notes().get(id).status).toBe('paused')
    expect(r.snapshot().interrupted).toEqual([id])
    // the app starts again
    const next = recorder()
    await next.start(id)
    expect(next.snapshot().interrupted).toEqual([])
    await next.stop('user')
  })
})

describe('silence', () => {
  const setup = async (problem?: string, silenceMs: number | (() => number) = 60_000) => {
    let on: Parameters<AudioSource['open']>[0] | undefined, say: (h: Heard) => void = () => undefined, words: (code: string | null) => void = () => undefined, at = 0
    const src: AudioSource = { open: async (h) => { on = h; at = 0; return { close: async () => undefined } } }
    const rec: Recogniser = { open: async (h) => { say = h.heard; words = h.problem; return { push: () => undefined, flush: async () => undefined, close: async () => undefined } } }
    const id = notes().create().id, r = recorder({ source: src, recogniser: rec, silenceMs }), why: string[] = [], asked: boolean[] = [], told: (string | null)[] = []
    t.host.bus.on('recording.silent', (e) => { asked.push(e.asking); told.push(e.asking ? e.ends ? 'ends' : 'still' : null) })
    t.host.bus.on('recording.stopped', (e) => { why.push(e.reason) })
    await r.start(id)
    if (problem) on!.problem('mic', problem)
    const run = (seconds: number, loud = 40) => { for (let i = 0; i < seconds; i++, at += 1000) on!.frame({ side: 'mic', atMs: at, pcm: new Int16Array(16_000).fill(loud) }) }
    return { r, id, run, why, asked, told, gap: (seconds: number) => { at += seconds * 1000 }, say: (h: Heard) => say(h), wrong: (side: 'mic' | 'words', code: string | null) => side === 'mic' ? on!.problem('mic', code) : words(code) }
  }
  // a stop goes through the queue of orders
  const settled = () => new Promise((done) => setTimeout(done, 30))
  it('asks first, and ends a recording only after as long again without an answer', async () => {
    const s = await setup()
    s.run(59); await settled()
    expect(s.asked).toEqual([])
    s.run(1); await settled()
    expect([s.asked, s.why]).toEqual([[true], []])
    s.run(59); await settled()
    expect(s.r.state().state).toBe('recording')
    s.run(5)
    await vi.waitFor(() => expect(s.why).toEqual(['silence']))
    expect(s.asked).toEqual([true, false])
    expect(new RecordingStore(t.host.db).lastEnd(s.id)).toMatchObject({ reason: 'silence' })
  })
  it('that is broken takes the question back, and is asked about again later', async () => {
    const s = await setup()
    s.run(90); s.run(1, 6000); s.run(1)
    expect(s.asked).toEqual([true, false])
    s.run(50); await settled()
    expect(s.asked).toHaveLength(2)
    s.run(60); s.say({ key: 'a', side: 'system', text: 'oi', startMs: 190_000, endMs: 195_000, final: true }); s.run(1)
    expect(s.asked).toEqual([true, false, true, false])
    s.run(50); await settled()
    expect(s.why).toEqual([])
    await s.r.stop('user')
  })
  it('means nothing any more once the person goes on, until the next recording', async () => {
    const s = await setup()
    s.run(70); s.r.goOn()
    expect(s.asked).toEqual([true, false])
    s.run(600); await s.r.pause(); await s.r.resume(); s.run(600); await settled()
    expect([s.asked, s.why]).toEqual([[true, false], []])
    await s.r.stop('user'); await s.r.start(s.id)
    s.run(61)
    expect(s.asked).toEqual([true, false, true])
    await s.r.stop('user')
  })
  it('does not count the time in which nobody could hear', async () => {
    for (const side of ['mic', 'words'] as const) {
      const s = await setup()
      s.run(10, 6000)
      s.wrong(side, 'mic_silent'); s.run(50, 0); s.wrong(side, null)
      s.run(1); await settled()
      expect([s.r.state().state, s.asked, s.why]).toEqual(['recording', [], []])
      expect(s.r.quietMs()).toBeLessThanOrEqual(1000)
      // a problem takes an open question back too
      s.run(65); s.wrong(side, 'mic_lost'); s.run(1); s.wrong(side, null); s.run(55); await settled()
      expect([s.asked, s.why]).toEqual([[true, false], []])
      // the sound was away altogether, and the time went on
      s.wrong(side, 'mic_lost'); s.gap(300); s.wrong(side, null); s.run(2)
      expect(s.asked).toHaveLength(2)
      await s.r.stop('user')
    }
  })
  it('follows the time the person chose, also when that changes to never', async () => {
    let ms = 300_000
    const s = await setup(undefined, () => ms)
    s.run(299)
    expect(s.asked).toEqual([])
    s.run(5)
    expect(s.asked).toEqual([true])
    ms = 0; s.run(1200); await settled()
    expect([s.asked, s.why]).toEqual([[true, false], []])
    await s.r.stop('user')
  })
  it('does not end a recording that was paused, or in which somebody spoke, before the end came', async () => {
    const s = await setup()
    s.run(110)
    const paused = s.r.pause()
    s.run(20); await paused; await settled()
    expect([s.r.state().state, s.asked, s.why]).toEqual(['paused', [true, false], []])
    await s.r.resume(); s.run(110)
    const busy = s.r.start(s.id)
    s.run(20); s.run(1, 6000); await busy; await settled()
    expect([s.r.state().state, s.why]).toEqual(['recording', []])
    await s.r.stop('user')
  })
  it('is broken by words and by sound, also when nobody could write them down', async () => {
    const s = await setup()
    s.run(50); s.say({ key: 'a', side: 'system', text: 'oi', startMs: 49_000, endMs: 50_000, final: true }); s.run(50)
    s.run(1, 6000); s.run(50)
    expect(s.r.state().state).toBe('recording')
    await s.r.pause(); await s.r.resume()
    s.run(50)
    expect(s.r.state().state).toBe('recording')
    await s.r.stop('user')
  })
  it('is asked about while something stays wrong, again and again, and never ends the recording', async () => {
    for (const code of ['mic_silent', 'mic_lost']) {
      const s = await setup(code)
      s.run(59, 0); await settled()
      expect(s.told).toEqual([])
      s.run(1, 0)
      expect(s.told).toEqual(['still'])
      s.run(59, 0)
      expect(s.told).toHaveLength(1)
      s.run(181, 0); await settled()
      expect([s.told, s.r.state().state, s.why]).toEqual([['still', 'still', 'still', 'still', 'still'], 'recording', []])
      // the other side speaks: all is well, muted or not
      s.run(1, 6000); s.run(59, 0); await settled()
      expect(s.told.slice(5)).toEqual([null])
      s.run(1, 0); s.r.goOn(); s.run(600, 0); await settled()
      expect([s.told.slice(6), s.why]).toEqual([['still', null], []])
      await s.r.stop('user')
    }
  })
  it('only counts towards an end from when the problem is gone', async () => {
    const s = await setup('mic_silent')
    s.run(70, 0); s.wrong('mic', null); s.run(60); await settled()
    expect([s.told, s.why]).toEqual([['still'], []])
    s.run(1)
    expect(s.told).toEqual(['still', 'ends'])
    // a problem now: nothing ends, and it is not asked about at once again
    s.wrong('mic', 'mic_silent'); s.run(59, 0); await settled()
    expect(s.told).toEqual(['still', 'ends', null])
    s.run(1, 0); s.wrong('mic', null); s.run(121)
    await vi.waitFor(() => expect(s.why).toEqual(['silence']))
    expect(s.told).toEqual(['still', 'ends', null, 'still', 'ends', null])
  })
  it('is asked about but never ends the recording while a call goes on, and only counts from its end', async () => {
    const s = await setup()
    let call = true
    s.r.holdWhile(() => call)
    s.run(8 * 60); await settled()
    expect([s.told, s.why]).toEqual([Array(8).fill('still'), []])
    call = false
    s.run(59); await settled()
    expect(s.told).toHaveLength(8)
    s.run(1)
    expect(s.told.slice(8)).toEqual(['ends'])
    // a call that begins takes the question back
    call = true; s.run(59); await settled()
    expect([s.told.slice(9), s.why]).toEqual([[null], []])
    call = false; s.run(120)
    await vi.waitFor(() => expect(s.why).toEqual(['silence']))
  })
  it('is told in time without sound or words on either side, and not at all when something is wrong', async () => {
    const s = await setup()
    s.r.holdWhile(() => true)
    s.run(90)
    expect(s.r.quietMs()).toBe(90_000)
    s.say({ key: 'a', side: 'system', text: 'oi', startMs: 79_000, endMs: 80_000, final: true })
    expect(s.r.quietMs()).toBe(10_000)
    s.run(1, 6000)
    expect(s.r.quietMs()).toBe(0)
    await s.r.pause()
    expect(s.r.quietMs()).toBeNull()
    await s.r.stop('user')
    // text that comes late is no reason: the sound is heard, and the recording still ends by itself
    const slow = await setup()
    slow.wrong('words', 'speech_behind')
    slow.run(30)
    slow.wrong('words', null)
    slow.wrong('words', 'speech_behind')
    slow.run(20)
    expect(slow.r.quietMs()).toBe(50_000)
    slow.run(80)
    await vi.waitFor(() => expect(slow.why).toEqual(['silence']))
    const broken = await setup('mic_lost')
    broken.run(90)
    expect(broken.r.quietMs()).toBeNull()
    await broken.r.stop('user')
  })
})

describe('who said it', () => {
  const setup = async () => {
    let say: (h: Heard) => void = () => undefined
    const rec: Recogniser = { open: async (on) => { say = on.heard; return { push: () => undefined, flush: async () => undefined, close: async () => undefined } } }
    const id = notes().create().id, r = recorder({ recogniser: rec })
    await r.start(id)
    let n = 0
    const heard = (side: 'mic' | 'system', words: string, speaker?: string) => { n++; say({ key: `k${n}`, side, text: words, startMs: n * 1000, endMs: n * 1000 + 900, final: true, ...(speaker ? { speaker } : {}) }) }
    return { id, r, heard, who: () => r.segments(id).map((s) => s.speaker), line: (i: number) => [r.segments(id)[i]!.id] }
  }
  it('names a voice everywhere in the note, also in what is still to come', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('system', 'um', '0'); heard('system', 'dois', '1'); heard('system', 'três', '0'); heard('mic', 'quatro')
    expect(who()).toEqual(['Pessoa 1', 'Pessoa 2', 'Pessoa 1', null])
    r.name(id, line(0), 'Marina', true)
    heard('system', 'cinco', '0')
    expect(who()).toEqual(['Marina', 'Pessoa 2', 'Marina', null, 'Marina'])
    r.name(id, line(4), 'Mariana', true)
    heard('system', 'seis', '0')
    expect(who()).toEqual(['Mariana', 'Pessoa 2', 'Mariana', null, 'Mariana', 'Mariana'])
    // taking the name away brings back what told the voice apart
    r.name(id, line(0), null, true)
    expect(who()).toEqual(['Pessoa 1', 'Pessoa 2', 'Pessoa 1', null, 'Pessoa 1', 'Pessoa 1'])
    expect(r.told.restored).toHaveBeenCalledTimes(3)
    await r.stop('user')
  })
  it('takes the first voice of the microphone and the first of the other side for two people', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('mic', 'um', '0'); heard('system', 'dois', '0'); heard('mic', 'três', '1'); heard('mic', 'quatro', '0')
    expect(who()).toEqual(['Pessoa 1', 'Pessoa 2', 'Pessoa 3', 'Pessoa 1'])
    r.name(id, line(0), 'Rui', true)
    heard('mic', 'cinco', '0'); heard('system', 'seis', '0')
    expect(who()).toEqual(['Rui', 'Pessoa 2', 'Pessoa 3', 'Rui', 'Rui', 'Pessoa 2'])
    await r.stop('user')
  })
  it('names voices nobody could tell apart, each side on its own', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('system', 'um'); heard('mic', 'dois'); heard('system', 'três')
    r.name(id, line(0), 'Marina', true)
    heard('mic', 'quatro'); heard('system', 'cinco')
    expect(who()).toEqual(['Marina', null, 'Marina', null, 'Marina'])
    r.name(id, line(2), null, true)
    expect(who()).toEqual([null, null, null, null, null])
    await r.stop('user')
  })
  it('names only the chosen part when asked', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('mic', 'um'); heard('mic', 'dois')
    r.name(id, line(0), 'Convidado', false)
    heard('mic', 'três')
    expect(who()).toEqual(['Convidado', null, null])
    await r.stop('user')
  })
  describe('names given before', () => {
    let at = 1000
    /** a meeting that was: who was there, its series, and the names given to its voices */
    const met = (o: { series?: string; account?: string; people?: string[]; side?: 'mic' | 'system'; names?: string[]; only?: string[] } = {}): string => {
      const id = notes().create().id, { db } = t.host, store = new RecordingStore(db), source = o.side ?? 'system'
      at += 1000
      db.run('UPDATE notes SET started_at = :at WHERE id = :id', { id, at })
      if (o.series) {
        db.run("INSERT INTO events (id, account_id, calendar_id, title, starts_at, ends_at, series_id) VALUES (:e, :account, 'c', 'Semanal', 0, 1, :series)", { e: `e-${id}`, account: o.account ?? 'a', series: o.series })
        db.run('UPDATE notes SET event_id = :e WHERE id = :id', { id, e: `e-${id}` })
      }
      for (const p of o.people ?? []) {
        db.run('INSERT OR IGNORE INTO people (id, name, is_me, created_at) VALUES (:p, :p, :me, 0)', { p, me: p === 'eu' })
        db.run('INSERT INTO note_people (note_id, person_id) VALUES (:id, :p)', { id, p })
      }
      const all = [...(o.names ?? []).map((name) => ({ name, everywhere: true })), ...(o.only ?? []).map((name) => ({ name, everywhere: false }))]
      all.forEach(({ name, everywhere }, i) => {
        const line = `${id}-${i}`
        store.save({ id: line, noteId: id, source, speakerId: null, speaker: `Pessoa ${i + 1}`, voice: `n:${i + 1}:k`, startMs: i * 1000, endMs: i * 1000 + 900, text: 'oi', final: true, redacted: false })
        store.name(id, [line], name, everywhere, (v) => `Pessoa ${v.split(':')[1]}`)
      })
      return id
    }
    const known = (id: string, side: 'mic' | 'system' = 'system') => new RecordingStore(t.host.db).knownNames(id, side)

    it('are offered in the next meeting of the series, the latest first, and never given by themselves', async () => {
      met({ series: 's', names: ['Marina', 'Caio'] })
      met({ series: 's', names: ['Rui', 'Marina'], only: ['Lia'] })
      const now = met({ series: 's' })
      expect(known(now)).toEqual(['Rui', 'Marina', 'Lia', 'Caio'])
      new RecordingStore(t.host.db).save({ id: 'x', noteId: now, source: 'system', speakerId: null, speaker: 'Pessoa 1', voice: 'n:1:z', startMs: 0, endMs: 900, text: 'oi', final: true, redacted: false })
      expect(new RecordingStore(t.host.db).lines(now).map((l) => l.speaker)).toEqual(['Pessoa 1'])
    })
    it('come from a meeting with exactly the same people too, not counting the person', () => {
      met({ people: ['eu', 'm', 'c'], names: ['Marina'] })
      met({ people: ['m'], names: ['Segredo'] })
      met({ people: ['m', 'c', 'x'], names: ['Outra'] })
      expect(known(met({ people: ['c', 'm'] }))).toEqual(['Marina'])
      // nobody known to be there says nothing about who was
      met({ names: ['Solta'] })
      expect(known(met())).toEqual([])
      expect(known(met({ people: ['eu'] }))).toEqual([])
    })
    it('stay out when they belong to another series, calendar or side, came later, or are gone', () => {
      met({ series: 'other', names: ['A'] })
      met({ series: 's', account: 'b', names: ['B'] })
      met({ series: 's', side: 'mic', names: ['Eu Mesma'] })
      const deleted = met({ series: 's', names: ['C'] }), redacted = met({ series: 's', names: ['D'] }), trashed = met({ series: 's', names: ['E'] }), undone = met({ series: 's', names: ['F'] })
      new RecordingStore(t.host.db).remove(deleted)
      t.host.db.run('UPDATE segments SET redacted = 1 WHERE note_id = :redacted', { redacted })
      notes().trash([trashed])
      new RecordingStore(t.host.db).name(undone, [`${undone}-0`], null, false, () => 'Pessoa 1')
      const now = met({ series: 's' })
      met({ series: 's', names: ['Depois'] })
      expect(known(now)).toEqual([])
      expect(known(now, 'mic')).toEqual(['Eu Mesma'])
    })
  })
  it('two voices given the same name stay two, so correcting one leaves the other', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('system', 'um', '0'); heard('system', 'dois', '1'); heard('system', 'três', '0')
    r.name(id, line(0), 'Marina', true); r.name(id, line(1), 'Marina', true)
    expect(who()).toEqual(['Marina', 'Marina', 'Marina'])
    expect(turns(r.segments(id))).toHaveLength(3)
    r.name(id, line(1), 'Ana', true)
    heard('system', 'quatro', '1')
    expect(who()).toEqual(['Marina', 'Ana', 'Marina', 'Ana'])
    r.name(id, line(1), 'Marina', true); r.name(id, line(1), null, true)
    expect(who()).toEqual(['Marina', 'Pessoa 2', 'Marina', 'Pessoa 2'])
    await r.stop('user')
  })
  it('a name for one part and one for the whole voice are each taken away on their own', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('system', 'um', '0'); heard('system', 'dois', '0'); heard('system', 'três', '0')
    r.name(id, line(0), 'Convidado', false)
    // naming the voice from another line does not reach what was named on purpose
    r.name(id, line(1), 'Marina', true)
    expect(who()).toEqual(['Convidado', 'Marina', 'Marina'])
    r.name(id, line(0), null, false)
    expect(who()).toEqual(['Marina', 'Marina', 'Marina'])
    // this part was not Marina, whoever it was
    r.name(id, line(2), null, false)
    expect(who()).toEqual(['Marina', 'Marina', 'Pessoa 1'])
    r.name(id, line(0), 'Convidado', false); r.name(id, line(0), null, true)
    expect(who()).toEqual(['Pessoa 1', 'Pessoa 1', 'Pessoa 1'])
    r.name(id, line(0), 'Convidado', false); r.name(id, line(0), null, false)
    expect(who()).toEqual(['Pessoa 1', 'Pessoa 1', 'Pessoa 1'])
    await r.stop('user')
  })
  it('keeps the name of one part when its last words come', async () => {
    let say: (h: Heard) => void = () => undefined
    const id = notes().create().id, r = recorder({ recogniser: { open: async (on) => { say = on.heard; return { push: () => undefined, flush: async () => undefined, close: async () => undefined } } } })
    await r.start(id)
    const h = { key: 'k', side: 'system' as const, startMs: 0, endMs: 900, speaker: '0' }
    say({ ...h, text: 'o frete', final: false })
    r.name(id, [r.segments(id)[0]!.id], 'Lúcia', false)
    say({ ...h, text: 'o frete sai quinta', final: true })
    expect(r.segments(id)).toMatchObject([{ speaker: 'Lúcia', text: 'o frete sai quinta' }])
    r.name(id, [r.segments(id)[0]!.id], null, false)
    expect(r.segments(id)[0]!.speaker).toBe('Pessoa 1')
    await r.stop('user')
  })
  it('a new recording in the same note has new voices, so no name passes to somebody else', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('system', 'um', '0'); heard('system', 'dois', '1'); heard('mic', 'três')
    r.name(id, line(0), 'Marina', true); r.name(id, line(2), 'Rui', true)
    // a pause is still the same recording
    await r.pause(); await r.resume()
    heard('system', 'quatro', '0')
    expect(who()).toEqual(['Marina', 'Pessoa 2', 'Rui', 'Marina'])
    await r.stop('user')
    await r.start(id)
    heard('system', 'cinco', '0'); heard('mic', 'seis'); heard('system', 'sete')
    expect(who().slice(4)).toEqual(['Pessoa 3', null, null])
    r.name(id, line(4), 'Ana', true)
    expect(who()).toEqual(['Marina', 'Pessoa 2', 'Rui', 'Marina', 'Ana', null, null])
    await r.stop('user')
  })
  it('words taken out of a note also leave its lines deleted a moment ago, until that is taken back', async () => {
    const { id, r, heard, line } = await setup()
    heard('system', 'número 4567', '0')
    const first = r.remove(id, line(0))
    r.amend(id, (text) => text.replace('4567', '[x]'))
    r.undoRemove(first.undo)
    expect(r.segments(id)[0]!.text).toBe('número [x]')
    const second = r.remove(id, line(0))
    r.amend(id, (text) => text.replace('[x]', '[y]'))()
    r.undoRemove(second.undo)
    expect(r.segments(id)[0]!.text).toBe('número [x]')
    await r.stop('user')
  })
  it('a line brought back after its voice was named has the new name', async () => {
    const { id, r, heard, who, line } = await setup()
    heard('system', 'um', '0'); heard('system', 'dois', '0')
    const { undo } = r.remove(id, line(0))
    r.name(id, line(0), 'Marina', true)
    r.undoRemove(undo)
    expect(who()).toEqual(['Marina', 'Marina'])
    await r.stop('user')
  })
  it('a sentence taken out while it is said comes back whole, under the name its voice got meanwhile', async () => {
    let say: (h: Heard) => void = () => undefined
    const rec: Recogniser = { open: async (on) => { say = on.heard; return { push: () => undefined, flush: async () => undefined, close: async () => undefined } } }
    const id = notes().create().id, r = recorder({ recogniser: rec }), finals: (string | null)[] = []
    t.host.bus.on('segment.final', (s) => { finals.push(s.speaker) })
    await r.start(id)
    const line = (key: string, text: string, final: boolean) => say({ key, side: 'system', startMs: 0, endMs: 900, text, final, speaker: '0' })
    line('a', 'primeira', true); line('b', 'o prazo', false)
    const [first, second] = r.segments(id)
    const { undo } = r.remove(id, [second!.id])
    line('b', 'o prazo é sexta', true)
    r.name(id, [first!.id], 'Marina', true)
    r.undoRemove(undo)
    expect(r.segments(id)).toMatchObject([{ speaker: 'Marina' }, { text: 'o prazo é sexta', final: true, speaker: 'Marina' }])
    expect(finals).toEqual(['Pessoa 1', 'Marina'])
    await r.stop('user')
  })
  it('gives the model no address, also when one was used as a name', async () => {
    const { id, r, heard, line } = await setup()
    heard('system', 'o frete sai quinta', '0')
    r.name(id, line(0), 'lucia.prado@fretes.example', true)
    expect(transcriptLines(t.host.db, id).map((l) => l.text)).toEqual(['lucia.prado: o frete sai quinta'])
    await r.stop('user')
  })
})

describe('a transcript from before voices were told apart', () => {
  it('opens as it was, and its names can be changed and brought back', () => {
    const path = join(t.dir, 'old.sqlite'), old = new DatabaseSync(path)
    old.exec(`CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL); ${CORE_MIGRATIONS[0]!.sql}`)
    old.exec(`INSERT INTO _migrations VALUES ('${CORE_MIGRATIONS[0]!.id}', 1); INSERT INTO notes (id, created_at, updated_at) VALUES ('n', 1, 1);
      INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES ('a', 'n', 'system', 'Rui', 0, 900, 'um'), ('b', 'n', 'system', NULL, 1000, 1900, 'dois'), ('c', 'n', 'system', 'Rui', 2000, 2900, 'três'), ('d', 'n', 'mic', NULL, 3000, 3900, 'quatro')`)
    old.close()
    const db = new Db(path)
    try {
      db.migrate(RECORDING_MIGRATIONS)
      const store = new RecordingStore(db), who = () => store.lines('n').map((l) => l.speaker), label = (v: string) => v.slice(4) || null
      expect(store.lines('n').map((l) => [l.text, l.speaker, l.hidden])).toEqual([['um', 'Rui', false], ['dois', null, false], ['três', 'Rui', false], ['quatro', null, false]])
      store.name('n', ['b'], 'Rui', true, label)
      store.name('n', ['a'], 'Lúcia', true, label)
      expect(who()).toEqual(['Lúcia', 'Rui', 'Lúcia', null])
      store.name('n', ['a'], null, true, label); store.name('n', ['b'], null, true, label)
      expect(who()).toEqual(['Rui', null, 'Rui', null])
    } finally { db.close() }
  })
})

describe('what only repeats the other side', () => {
  const setup = async () => {
    let say: (h: Heard) => void = () => undefined
    const id = notes().create().id, r = recorder({ recogniser: { open: async (on) => { say = on.heard; return { push: () => undefined, flush: async () => undefined, close: async () => undefined } } } })
    await r.start(id)
    const mic = (key: string, words: string, startMs: number, more: Partial<Heard> = {}) => say({ key, side: 'mic', text: words, startMs, endMs: startMs + 900, final: true, ...more })
    return { id, r, mic }
  }
  it('is kept, left out of what the AI reads, and comes back one by one or all', async () => {
    const { id, r, mic } = await setup(), finals: string[] = [], told: string[][] = []
    t.host.bus.on('segment.final', (s) => { finals.push(s.text) })
    t.host.bus.on('note.updated', (e) => { told.push(e.fields) })
    mic('a', 'eu mando o resumo', 0); mic('b', 'o frete sai na quinta de manhã', 1000, { hidden: true }); mic('c', 'quem recebe é a dona Lúcia', 2000, { hidden: true }); mic('d', 'a nota vai junto com a carga', 3000, { hidden: true })
    const hidden = () => r.segments(id).filter((l) => l.hidden).map((l) => l.text), read = () => transcriptLines(t.host.db, id).map((l) => l.text).join(' ')
    expect(hidden()).toHaveLength(3)
    expect(finals).toEqual(['eu mando o resumo'])
    expect(read()).toBe('Me: eu mando o resumo')
    expect(transcriptText(r.segments(id), { me: 'Eu', them: 'Outros' })).toBe('[0:00] Eu: eu mando o resumo')
    r.reveal(id, [r.segments(id)[1]!.id])
    expect(hidden()).toEqual(['quem recebe é a dona Lúcia', 'a nota vai junto com a carga'])
    expect(read()).toContain('o frete sai na quinta')
    r.reveal(id)
    expect(hidden()).toEqual([])
    expect(told.at(-1)).toContain('hidden')
    expect(r.told.restored).toHaveBeenCalledTimes(2)
    await r.stop('user')
  })
  it('stays when the person brought it back while the words were still coming', async () => {
    const { id, r, mic } = await setup()
    mic('a', 'o frete sai na quinta', 0, { hidden: true, final: false })
    r.reveal(id)
    mic('a', 'o frete sai na quinta de manhã', 0, { hidden: true })
    expect(r.segments(id)).toMatchObject([{ text: 'o frete sai na quinta de manhã', hidden: false, final: true }])
    await r.stop('user')
  })
})

describe('own words read after the recording ended', () => {
  const said = 'a reunião de amanhã passou para as três da tarde', loud = Int16Array.from({ length: 1600 }, (_, i) => (i % 2 ? 6000 : -6000))
  it.each([['an echo', said, true], ['own words', 'a reunião de amanhã passou para as quatro da tarde', false]])('are saved at once, and stay one line when they are known to be %s', async (_what, words, hidden) => {
    let say: (h: Heard) => void = () => undefined, sound: (at: number) => void = () => undefined, done: () => void = () => undefined
    const guard = new EchoGuard({ open: async (on) => { say = on.heard; return { push: () => undefined, flush: () => new Promise<void>((d) => { done = d }), close: async () => undefined } } })
    const id = notes().create().id, told: string[][] = []
    const r = recorder({ limits: { flushMs: 20 }, recogniser: { open: async (on) => { const s = await guard.open(on); sound = (at) => s.push('system', loud, at); return s } } })
    await r.start(id)
    for (let at = 0; at < 4000; at += 100) sound(at)
    await r.stop('user')
    say({ key: 'm1', side: 'mic', text: words, startMs: 100, endMs: 4100, final: true })
    // a crash now would keep them
    expect(r.segments(id)).toMatchObject([{ text: words, final: true, hidden: false }])
    const first = r.segments(id)[0]!.id
    t.host.bus.on('note.updated', (e) => { told.push(e.fields) })
    say({ key: 's1', side: 'system', text: said, startMs: 0, endMs: 4000, final: true })
    done()
    await vi.waitFor(() => expect(r.segments(id)).toHaveLength(2))
    expect(r.segments(id).find((l) => l.source === 'mic')).toMatchObject({ id: first, text: words, final: true, hidden })
    // notes written meanwhile are behind only when the line went away
    expect(told.some((f) => f.includes('hidden'))).toBe(hidden)
  })
})

describe('a line that was hidden or shown when the recording ended', () => {
  const setup = async () => {
    let say: (h: Heard) => void = () => undefined, done: () => void = () => undefined
    const id = notes().create().id, told: string[][] = []
    const r = recorder({ limits: { flushMs: 20 }, recogniser: { open: async (on) => { say = on.heard; return { push: () => undefined, flush: () => new Promise<void>((d) => { done = d }), close: async () => undefined } } } })
    await r.start(id)
    const mic = (hidden: boolean, final: boolean) => say({ key: 'm1', side: 'mic', text: 'o frete sai na quinta de manhã', startMs: 0, endMs: 2000, final, hidden })
    t.host.bus.on('note.updated', (e) => { if (e.fields.includes('hidden')) told.push(e.fields) })
    return { id, r, mic, told, done: () => done() }
  }
  it.each([[true, false, 1], [false, true, 1], [true, true, 0], [false, false, 0]])('leaves the AI notes behind only when that changes (hidden: %s, then %s)', async (atStop, later, times) => {
    const { id, r, mic, told, done } = await setup()
    mic(atStop, false)
    await r.stop('user')
    expect(r.segments(id)).toMatchObject([{ final: true, hidden: atStop }])
    mic(later, true)
    expect(r.segments(id)).toMatchObject([{ final: true, hidden: later }])
    expect(told).toHaveLength(times)
    done()
  })
  it('says it once when the person brought the line back first', async () => {
    const { id, r, mic, told, done } = await setup()
    mic(true, false)
    await r.stop('user')
    r.reveal(id)
    mic(true, true)
    expect(r.segments(id)).toMatchObject([{ hidden: false }])
    expect(told).toHaveLength(1)
    done()
  })
})

describe('lines', () => {
  it('can be removed and brought back', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id); source.advance(2900); await r.stop('user')
    const [first] = r.segments(id)
    const { removed, undo } = r.remove(id, [first!.id])
    expect(removed).toBe(1)
    expect(text(r, id)).toEqual([SCRIPT[1]!.text])
    r.undoRemove(undo); r.undoRemove(undo)
    expect(text(r, id)).toEqual([SCRIPT[0]!.text, SCRIPT[1]!.text])
    expect(r.remove(id).removed).toBe(2)
    expect(t.host.db.all("SELECT rowid FROM segments_fts WHERE segments_fts MATCH 'orcamento'")).toEqual([])
  })
  it('says that the person edited the note only for what is asked for on the screen', async () => {
    const host = testHost([notesModule, recordingModule])
    await host.host.start()
    try {
      const api = host.client(recordingContract), notes = host.client(notesContract), { id } = await notes.create({})
      const add = (key: string, hidden: number) => host.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final, hidden) VALUES (:key, :id, 'mic', 0, 1, 'fala', 1, :hidden)", { key, id, hidden })
      add('a', 0); add('b', 1)
      const told: string[][] = []
      host.host.bus.on('note.edited', (e) => { expect(e.id).toBe(id); told.push(e.fields) })
      const { undo } = await api.removeLines({ noteId: id, ids: ['a'] })
      await api.undoRemove({ undo })
      await api.showHidden({ noteId: id, ids: ['b'] })
      await api.nameVoice({ noteId: id, ids: ['a'], name: 'Bia', everywhere: false })
      expect(told).toEqual([['transcript'], ['transcript'], ['transcript'], ['transcript']])
      // nothing there to change
      await api.removeLines({ noteId: id, ids: ['z'] })
      await api.undoRemove({ undo })
      await api.showHidden({ noteId: id, ids: ['b'] })
      expect(told).toHaveLength(4)

      // typing counts, and what the editor adds on its own or another part of the app stores does not
      const doc = markdownToDoc('escrito à mão')
      await notes.setTitle({ id, title: 'Nome' })
      await notes.setUserDoc({ id, doc })
      await notes.setAiDoc({ id, doc })
      expect(told.slice(4)).toEqual([['title'], ['userDoc'], ['aiDoc']])
      await notes.setTitle({ id, title: 'Nome' })
      await notes.setUserDoc({ id, doc: { ...doc, content: [...doc.content!, { type: 'paragraph' }] } })
      host.host.ctx('test').use('notes').update(id, { title: 'Outro', aiDoc: markdownToDoc('da IA') })
      expect(told).toHaveLength(7)
    } finally { await host.dispose() }
  })
  it('a sentence removed while it is being said goes on after undo', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id); source.advance(400)
    r.undoRemove(r.remove(id).undo)
    source.advance(1000)
    expect(text(r, id)[0]).toBe(SCRIPT[0]!.text)
    await r.stop('user')
  })
  it('a line removed while it is being said does not come back', async () => {
    const id = notes().create().id, r = recorder()
    await r.start(id); source.advance(400)
    r.remove(id, [r.segments(id)[0]!.id])
    source.advance(1000)
    expect(r.segments(id).filter((s) => s.source === 'mic')).toEqual([])
    await r.stop('user')
  })
})

describe('the module', () => {
  it('works through its channel and stops when the note goes to the trash', async () => {
    const host = testHost([notesModule, recordingModule])
    try {
      await host.host.start()
      const api = host.client(recordingContract), n = await host.client(notesContract).create({})
      await api.start({ noteId: n.id })
      expect(await api.state()).toMatchObject({ state: 'recording', noteId: n.id })
      await host.client(notesContract).trash({ ids: [n.id] })
      await vi.waitFor(async () => expect((await api.state()).state).toBe('idle'))
    } finally { await host.dispose() }
  })
  it('an interrupted note that goes to the trash is not offered any more', async () => {
    const m = testHost([notesModule, recordingModule])
    try {
      await m.host.start()
      const note = await m.client(notesContract).create({})
      m.host.db.run("INSERT INTO recording_sessions (id, note_id, started_at, offset_ms, seen_at, ended_at, reason, settled) VALUES ('s', :id, 1, 0, 1, 1, 'quit', 0)", { id: note.id })
      expect((await m.client(recordingContract).state()).interrupted).toEqual([note.id])
      m.sent.length = 0
      await m.client(notesContract).trash({ ids: [note.id] })
      expect(m.sent.filter((s) => s.channel === 'recording:changed').at(-1)?.payload).toMatchObject({ interrupted: [] })
    } finally { await m.dispose() }
  })
})

describe('recording from the sample note', () => {
  const sample = () => notes().create({ title: 'Exemplo', ...SAMPLE }).id

  it('goes to a new note and leaves the sample as it was', async () => {
    const id = sample(), r = recorder()
    const into = await r.start(id)
    source.advance(2900)
    await r.stop('user')
    expect(into).not.toBe(id)
    expect(r.segments(id)).toEqual([])
    expect(r.segments(into)).not.toEqual([])
    expect(isSample(notes().get(into))).toBe(false)
    expect(notes().get(id)).toMatchObject({ startedAt: null, status: notes().get(id).status })
  })

  it('leaves no empty note behind when the recording cannot start', async () => {
    const id = sample(), r = recorder({ source: { open: async () => { throw new AppError('capture_off', 'off') } } })
    await expect(r.start(id)).rejects.toMatchObject({ code: 'capture_off' })
    expect(notes().list().map((n) => n.id)).toEqual([id])
    expect(notes().list({ trashed: true })).toEqual([])
  })
})
