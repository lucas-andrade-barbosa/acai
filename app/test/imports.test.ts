import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { importsContract } from '@shared/contracts/imports'
import { recordingContract } from '@shared/contracts/recording'
import { AppError } from '@shared/contract'
import { defineModule, type Ctx } from '@main/core/module'
import { importsModule } from '@main/modules/imports/imports'
import type { SpeechParts } from '@main/services'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { testHost } from './helpers'

type Read = (o: { signal?: AbortSignal; parts?: SpeechParts }, pcm: Int16Array) => Promise<void>
const said = [{ startMs: 0, endMs: 900, text: 'Bom dia a todos.' }, { startMs: 1000, endMs: 2000, text: 'Vamos ao orçamento.' }]
const say: Read = async (o) => o.parts!.read({ endMs: 2000, segments: said })

async function app(paths: string[], over: { decode?: (path: string, signal?: AbortSignal) => Promise<Int16Array>; read?: Read; sendsTo?: () => string | null; keepable?: (text: string) => string } = {}) {
  let use!: Ctx['use']
  const ears = defineModule({ id: 'ears', setup(ctx) {
    use = ctx.use
    if (over.keepable) ctx.provide('privacy', { locked: () => false, keepable: over.keepable } as never)
    ctx.provide('transcribe', { ready: () => true, sendsTo: over.sendsTo ?? (() => null), decode: over.decode ?? (async () => new Int16Array(32_000)), transcribe: async (pcm, o) => { await (over.read ?? say)(o, pcm); return { language: 'pt', segments: [] } } })
  } })
  const module = importsModule({ choose: async () => paths })
  const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
  const t = testHost([language, notes, recording, ears, module])
  await t.host.start()
  return { ...t, module, imports: t.client(importsContract), notes: use('notes'), lines: (id: string) => use('recording').segments(id) }
}
const never = <T>() => new Promise<T>(() => undefined)

describe('importing files', () => {
  it('makes a note for each file, writes down what is said and hands it on', async () => {
    const t = await app(['C:/gravações/reunião de equipe.m4a', 'C:/b.mp4']), over: string[] = []
    try {
      t.host.bus.on('recording.stopped', (e) => { over.push(`${e.noteId}:${e.reason}`) })
      const ids = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
      expect(ids.map((id) => t.notes.get(id))).toMatchObject([{ title: 'reunião de equipe', source: 'import', status: 'ready' }, { title: 'b', status: 'ready' }])
      expect(t.lines(ids[0]!)).toMatchObject(said.map((s) => ({ ...s, source: 'import', final: true })))
      expect(over).toEqual(ids.map((id) => `${id}:import`))
      // an open transcript is told
      expect(t.sent.filter((s) => s.channel === 'recording:linesRestored').map((s) => s.payload)).toEqual(ids.map((noteId) => ({ noteId })))
    } finally { await t.dispose() }
  })
  it('keeps out of an imported sound file what the person does not want stored', async () => {
    const t = await app(['a.mp3'], { keepable: (text) => `limpo: ${text}` })
    try {
      const [id] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
      expect(t.lines(id!).map((l) => l.text)).toEqual(said.map((s) => `limpo: ${s.text}`))
    } finally { await t.dispose() }
  })
  it('numbers the voices of a file, and lets people name them', async () => {
    const segments = ['4', '2', undefined, '4'].map((speaker, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900, text: `fala ${i}`, ...(speaker ? { speaker } : {}) }))
    const t = await app(['a.mp3'], { read: async (o) => o.parts!.read({ endMs: 2000, segments }) })
    try {
      const [id] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
      expect(t.lines(id!)).toMatchObject(['Pessoa 1', 'Pessoa 2', null, 'Pessoa 1'].map((speaker) => ({ speaker, speakerId: null })))
      await t.client(recordingContract).nameVoice({ noteId: id!, ids: [t.lines(id!)[0]!.id], name: 'Marina', everywhere: true })
      expect(t.lines(id!).map((l) => l.speaker)).toEqual(['Marina', 'Pessoa 2', null, 'Marina'])
    } finally { await t.dispose() }
  })
  it('reads one at a time and shows how far it is', async () => {
    let done = () => undefined as void, at = 0, most = 0
    const t = await app(['a.mp3', 'b.mp3'], { read: async (o) => { most = Math.max(most, ++at); o.parts!.read({ endMs: 800, segments: said.slice(0, 1) }); await new Promise<void>((ok) => { done = ok }); at--; o.parts!.read({ endMs: 2000, segments: said.slice(1) }) } })
    try {
      await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ name: 'a.mp3', state: 'writing', done: 0.4 }, { name: 'b.mp3', state: 'waiting' }]))
      done()
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ name: 'b.mp3', state: 'writing' }]))
      done()
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
      expect(most).toBe(1)
    } finally { await t.dispose() }
  })
  it('says why a file failed, goes on with the next and tries again when asked', async () => {
    let broken = true
    const t = await app(['a.mp3', 'b.mp3'], { decode: async (p) => { if (p === 'a.mp3' && broken) throw new AppError('import_unreadable', 'no'); return new Int16Array(16_000) } })
    try {
      const [a, b] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([{ noteId: a, name: 'a.mp3', state: 'failed', done: 0, kept: false, code: 'import_unreadable' }]))
      expect([t.notes.get(a!).status, t.notes.get(b!).status]).toEqual(['failed', 'ready'])
      broken = false
      await t.imports.retry({ noteId: a!, told: null })
      await vi.waitFor(() => expect(t.notes.get(a!).status).toBe('ready'))
    } finally { await t.dispose() }
  })
  it('cancelling stops the reading and puts the note in the trash; so does trashing the note', async () => {
    for (const how of ['cancel', 'trash'] as const) {
      let stopped = false
      const t = await app(['a.mp3'], { read: (o) => { o.signal!.addEventListener('abort', () => { stopped = true }); return new Promise((_ok, no) => { o.signal!.addEventListener('abort', () => no(new Error('stopped'))) }) } })
      try {
        const [a] = await t.imports.choose({ told: null })
        await vi.waitFor(async () => expect((await t.imports.list())[0]?.state).toBe('writing'))
        if (how === 'cancel') await t.imports.cancel({ noteId: a! }); else t.notes.trash([a!])
        await vi.waitFor(() => expect(stopped).toBe(true))
        expect(await t.imports.list()).toEqual([])
        expect(t.notes.get(a!).trashedAt).not.toBeNull()
        expect(t.lines(a!)).toEqual([])
      } finally { await t.dispose() }
    }
  })
  it('a file cancelled while it is being decoded leaves nothing behind when that ends', async () => {
    let done = (_: Int16Array) => undefined as void
    const read = vi.fn<Read>(say)
    const t = await app(['a.mp3'], { decode: () => new Promise((ok) => { done = ok }), read })
    try {
      const [a] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect((await t.imports.list())[0]?.state).toBe('reading'))
      await t.imports.cancel({ noteId: a! })
      done(new Int16Array(16_000))
      await new Promise((ok) => setTimeout(ok, 30))
      expect(read).not.toHaveBeenCalled()
      expect(t.lines(a!)).toEqual([])
    } finally { await t.dispose() }
  })
  it('closing the app keeps the file in line', async () => {
    const t = await app(['a.mp3'], { decode: () => never() })
    const [a] = await t.imports.choose({ told: null })
    await vi.waitFor(async () => expect((await t.imports.list())[0]?.state).toBe('reading'))
    await t.host.stop()
    const db = new DatabaseSync(join(t.dir, 'test.sqlite'))
    try { expect({ ...db.prepare('SELECT note_id, code FROM import_jobs').get() }).toEqual({ note_id: a, code: null }) } finally { db.close(); rmSync(t.dir, { recursive: true, force: true }) }
  })
  it('goes on at the next start with what was in line', async () => {
    const t = await app([])
    try {
      const note = t.notes.create({ source: 'import' })
      t.host.db.run("INSERT INTO import_jobs (note_id, path, name, key, created_at) VALUES (:id, 'a.mp3', 'a.mp3', 'k', 1)", { id: note.id })
      await t.module.start!(null as never)
      await vi.waitFor(() => expect(t.notes.get(note.id).status).toBe('ready'))
      expect(t.lines(note.id)).toHaveLength(2)
    } finally { await t.dispose() }
  })
  it('a file in which nobody speaks gives a note without a transcript', async () => {
    const t = await app(['a.mp3'], { read: async (o) => o.parts!.read({ endMs: 2000, segments: [] }) })
    try {
      const [a] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
      expect(t.notes.get(a!).status).toBe('idle')
    } finally { await t.dispose() }
  })
  it('cancelled or trashed, then brought back: it says that it stopped, and goes on from there or leaves the list', async () => {
    for (const how of ['cancel', 'trash'] as const) {
      const from: number[] = []
      let hold = true
      const t = await app(['a.mp3'], { read: async (o, pcm) => {
        from.push(2000 - pcm.length / 16)
        if (hold) { o.parts!.read({ endMs: 950, segments: said.slice(0, 1) }); await new Promise((_ok, no) => { o.signal!.addEventListener('abort', () => no(new Error('stopped'))) }) }
        o.parts!.read({ endMs: 1050, segments: [{ startMs: 50, endMs: 1050, text: 'Vamos ao orçamento.' }] })
      } })
      try {
        const [a] = await t.imports.choose({ told: null })
        await vi.waitFor(() => expect(t.lines(a!)).toHaveLength(1))
        if (how === 'cancel') await t.imports.cancel({ noteId: a! }); else t.notes.trash([a!])
        await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
        t.notes.restore([a!])
        expect(t.notes.get(a!).status).toBe('failed')
        expect(await t.imports.list()).toMatchObject([{ state: 'failed', kept: true, code: 'import_stopped' }])
        if (how === 'cancel') {
          hold = false
          await t.imports.retry({ noteId: a!, told: null })
          await vi.waitFor(() => expect(t.notes.get(a!).status).toBe('ready'))
          expect(from).toEqual([0, 950])
          expect(t.lines(a!)).toMatchObject(said)
        } else {
          await t.imports.cancel({ noteId: a! })
          expect(t.notes.get(a!)).toMatchObject({ status: 'ready', trashedAt: null })
        }
        expect(await t.imports.list()).toEqual([])
      } finally { await t.dispose() }
    }
  })
  it('cancelling stops the reading of the file too', async () => {
    let stopped = false
    const t = await app(['a.mp3'], { decode: (_p, signal) => new Promise((_ok, no) => { signal!.addEventListener('abort', () => { stopped = true; no(signal!.reason) }) }) })
    try {
      const [a] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect((await t.imports.list())[0]?.state).toBe('reading'))
      await t.imports.cancel({ noteId: a! })
      expect(stopped).toBe(true)
    } finally { await t.dispose() }
  })
  it('a note that is being imported is not recorded', async () => {
    const t = await app(['a.mp3'], { decode: () => never() })
    try {
      const [a] = await t.imports.choose({ told: null }), rec = t.client(recordingContract)
      await expect(rec.start({ noteId: a! })).rejects.toMatchObject({ code: 'note_importing' })
      expect((await rec.state()).state).toBe('idle')
      const other = t.notes.create({})
      await rec.start({ noteId: other.id })
      expect((await rec.state()).noteId).toBe(other.id)
      await rec.stop()
    } finally { await t.dispose() }
  })
  it('a failure keeps what was read, and trying again goes on from there with other voices', async () => {
    const lengths: number[] = []
    const t = await app(['a.mp3'], { read: async (o, pcm) => {
      lengths.push(pcm.length / 16)
      const first = lengths.length === 1
      o.parts!.read({ endMs: 1000, segments: [{ startMs: 0, endMs: 900, text: first ? 'um' : 'dois', speaker: '0' }] })
      if (first) throw new AppError('speech_limit', 'no credit')
    } })
    try {
      const [a] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ state: 'failed', kept: true, code: 'speech_limit' }]))
      expect(t.lines(a!)).toMatchObject([{ text: 'um', speaker: 'Pessoa 1' }])
      await t.imports.retry({ noteId: a!, told: null })
      await vi.waitFor(() => expect(t.notes.get(a!).status).toBe('ready'))
      expect(lengths).toEqual([2000, 1000])
      expect(t.lines(a!)).toMatchObject([{ text: 'um', startMs: 0, speaker: 'Pessoa 1' }, { text: 'dois', startMs: 1000, endMs: 1900, speaker: 'Pessoa 2' }])
    } finally { await t.dispose() }
  })
  it('goes on from where it was when the app opens again', async () => {
    const t = await app([], { read: async (o, pcm) => { expect(pcm.length / 16).toBe(1000); o.parts!.read({ endMs: 1000, segments: [{ startMs: 0, endMs: 900, text: 'fim', speaker: '0' }] }) } })
    try {
      const note = t.notes.create({ source: 'import' })
      t.host.db.run("INSERT INTO import_jobs (note_id, path, name, key, todo, voices, created_at) VALUES (:id, 'a.mp3', 'a.mp3', 'k', '[[1000,null]]', 3, 1)", { id: note.id })
      await t.module.start!(null as never)
      await vi.waitFor(() => expect(t.notes.get(note.id).status).toBe('ready'))
      expect(t.lines(note.id)).toMatchObject([{ text: 'fim', startMs: 1000, speaker: 'Pessoa 4' }])
    } finally { await t.dispose() }
  })
  it('says which stretches are missing, and tries only those again', async () => {
    const lengths: number[] = []
    const t = await app(['a.mp3'], { read: async (o, pcm) => {
      if (lengths.push(pcm.length / 16) > 1) return o.parts!.read({ endMs: 500, segments: [{ startMs: 0, endMs: 500, text: 'meio' }] })
      o.parts!.read({ endMs: 500, segments: [{ startMs: 0, endMs: 500, text: 'começo' }] })
      o.parts!.refused({ startMs: 500, endMs: 1000 })
      o.parts!.read({ endMs: 2000, segments: [{ startMs: 1000, endMs: 2000, text: 'fim' }] })
    } })
    try {
      const [a] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ state: 'gaps', code: 'import_gaps' }]))
      expect(t.notes.get(a!).status).toBe('ready')
      await t.imports.retry({ noteId: a!, told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
      expect(lengths).toEqual([2000, 500])
      expect(t.lines(a!).map((l) => [l.startMs, l.text])).toEqual([[0, 'começo'], [500, 'meio'], [1000, 'fim']])
    } finally { await t.dispose() }
  })
  it('shows what it is waiting for', async () => {
    let on = () => undefined as void
    const t = await app(['a.mp3'], { read: async (o) => { o.parts!.waiting('speech_offline'); await new Promise<void>((ok) => { on = ok }); o.parts!.waiting(null); await say(o, null as never) } })
    try {
      await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ state: 'writing', code: 'speech_offline' }]))
      on()
      await vi.waitFor(async () => expect(await t.imports.list()).toEqual([]))
    } finally { await t.dispose() }
  })
  it('holds a restore back while words are being written, but not while it waits for its service', async () => {
    let step = () => undefined as void
    const next = () => new Promise<void>((ok) => { step = ok })
    const t = await app(['a.mp3'], { read: async (o) => { await next(); o.parts!.waiting('speech_offline'); await next(); o.parts!.waiting(null); await next(); await say(o, null as never) } })
    try {
      const busy = () => t.host.ctx('test').busy()
      expect(busy()).toBeNull()
      const [a] = await t.imports.choose({ told: null })
      expect(busy()).toBe('import_transcribing')
      const writing = () => t.host.ctx('test').use('imports').writing!(a!)
      expect(writing()).toBe(true)
      for (const code of [null, 'import_transcribing']) {
        await vi.waitFor(async () => expect((await t.imports.list())[0]?.state).toBe('writing'))
        step()
        await vi.waitFor(() => expect(busy()).toBe(code))
      }
      step()
      await vi.waitFor(() => expect(t.notes.get(a!).status).toBe('ready'))
      await vi.waitFor(() => expect(busy()).toBeNull())
      expect(writing()).toBe(false)
    } finally { await t.dispose() }
  })
  it('stops when the library was replaced, says so, and starts nothing the backup caught halfway', async () => {
    let answer = () => undefined as void
    const t = await app(['longo.mp3', 'b.mp3'], { read: async (o) => { o.parts!.waiting('speech_offline'); await new Promise<void>((ok) => { answer = ok }); await say(o, null as never) } })
    try {
      const [a, b] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => expect((await t.imports.list())[0]?.code).toBe('speech_offline'))
      // the backup knows the second file, but not the first
      t.host.db.run('DELETE FROM notes WHERE id = :a', { a: a! })
      t.host.bus.emit('library.restored', {})
      expect(t.sent.filter((s) => s.channel === 'imports:interrupted').map((s) => s.payload)).toEqual([{ names: ['longo.mp3', 'b.mp3'] }])
      answer()
      await new Promise((ok) => setTimeout(ok, 30))
      expect(await t.imports.list()).toMatchObject([{ noteId: b, state: 'failed', code: 'import_stopped' }])
      expect([t.notes.get(b!).status, t.lines(b!), t.lines(a!)]).toEqual(['failed', [], []])
      expect(t.host.ctx('test').busy()).toBeNull()
    } finally { await t.dispose() }
  })
  it('goes on after a restore that did not happen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let held = true
    const t = await app(['a.mp3'], { read: async (o) => { if (held) throw new AppError('restoring', 'x'); await say(o, null as never) } })
    try {
      const [a] = await t.imports.choose({ told: null })
      await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(0); expect((await t.imports.list())[0]?.state).toBe('waiting') })
      held = false
      await vi.advanceTimersByTimeAsync(6000)
      await vi.waitFor(() => expect(t.notes.get(a!).status).toBe('ready'))
      expect(t.lines(a!)).toHaveLength(2)
    } finally { vi.useRealTimers(); await t.dispose() }
  })
  it('sends a waiting file to another service only after the person was told of it', async () => {
    let to: string | null = null, end = () => undefined as void
    const read = vi.fn<Read>(async (o, pcm) => { if (read.mock.calls.length === 1) await new Promise<void>((ok) => { end = ok }); await say(o, pcm) })
    const t = await app(['a.mp3', 'b.mp3', 'c.mp3'], { read, sendsTo: () => to })
    try {
      const [a, b, c] = await t.imports.choose({ told: null })
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
      // the engine is changed while the first one is being written down here, and the others wait
      to = 'Deepgram'
      end()
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ noteId: b, state: 'failed', code: 'import_ask' }, { noteId: c, state: 'failed', code: 'import_ask' }]))
      expect(t.notes.get(a!).status).toBe('ready')
      expect(read).toHaveBeenCalledTimes(1)
      // an answer about another service is none
      await t.imports.retry({ noteId: b!, told: 'api.openai.com' })
      await vi.waitFor(async () => expect((await t.imports.list())[0]?.code).toBe('import_ask'))
      expect(read).toHaveBeenCalledTimes(1)
      await t.imports.retry({ noteId: b!, told: 'Deepgram' })
      await vi.waitFor(() => expect(t.notes.get(b!).status).toBe('ready'))
      expect(read).toHaveBeenCalledTimes(2)
      // back to this computer: there is nothing to ask any more
      to = null
      t.host.bus.emit('setting.changed', { key: 'speech.engine', value: 'local' })
      await vi.waitFor(() => expect(t.notes.get(c!).status).toBe('ready'))
      expect(await t.imports.list()).toEqual([])
    } finally { await t.dispose() }
  })
  it('asks again when the engine changes while a file is being read', async () => {
    let to: string | null = 'Deepgram', done = (_: Int16Array) => undefined as void
    const read = vi.fn<Read>(say)
    const t = await app(['a.mp3'], { read, sendsTo: () => to, decode: () => new Promise((ok) => { done = ok }) })
    try {
      await t.imports.choose({ told: 'Deepgram' })
      await vi.waitFor(async () => expect((await t.imports.list())[0]?.state).toBe('reading'))
      to = 'api.openai.com'
      done(new Int16Array(16_000))
      await vi.waitFor(async () => expect(await t.imports.list()).toMatchObject([{ code: 'import_ask', kept: false }]))
      expect(read).not.toHaveBeenCalled()
    } finally { await t.dispose() }
  })
  it('nothing chosen, nothing made', async () => {
    const t = await app([])
    try { expect(await t.imports.choose({ told: null })).toEqual([]); expect(t.notes.list({})).toEqual([]) } finally { await t.dispose() }
  })
})
