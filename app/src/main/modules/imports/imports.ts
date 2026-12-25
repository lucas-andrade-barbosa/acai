import { stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { importsContract as contract, type ImportJob } from '@shared/contracts/imports'
import { recordingContract } from '@shared/contracts/recording'
import type { Id, Segment } from '@shared/types'
import { AppError } from '@shared/contract'
import { newId } from '../../core/db'
import { defineModule, type MainModule } from '../../core/module'
import { personName, RecordingStore } from '../recording/store'

/** Whether the words of a file still have to go into this note. */
declare module '../../core/module' { interface Services { imports: { has(noteId: Id): boolean; writing?(noteId: Id): boolean } } }

export interface ImportPorts { choose(senderId: number): Promise<string[]> }

/** What people have: recordings of meetings and phones. Anything the browser engine can play works. */
export const EXTENSIONS = ['mp3', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'webm', 'mp4', 'm4v', 'mov', 'mkv']

/** `todo`: what is still to be read, from and to in ms, null for the end; without it nothing was read yet. `voices`: how many have a number. `told`: who the person was told gets the sound. */
interface Row { note_id: string; path: string; name: string; code: string | null; todo: string | null; voices: number; key: string; told: string | null; kept?: number }
type Stretch = [from: number, to: number | null]
/** how soon to look again while a backup is being restored */
const AGAIN_MS = 5000
const restoring = (e: unknown): boolean => (e as { code?: unknown }).code === 'restoring'
interface Running { stop: AbortController; state: 'reading' | 'writing'; done: number; code: string | null }

/** Files wait in line, one is read at a time. Each has its note from the start, and each stretch is kept as soon as it is read, so nothing is lost or paid for twice when the app closes. */
export function importsModule(ports: ImportPorts): MainModule {
  let halt = (): void => {}, begin = (): void => {}, writing = (): boolean => false
  return defineModule({
    id: 'imports',
    migrations: [{ id: 'imports/001-jobs', sql: `CREATE TABLE import_jobs (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, path TEXT NOT NULL, name TEXT NOT NULL, code TEXT,
      todo TEXT, voices INTEGER NOT NULL DEFAULT 0, key TEXT NOT NULL, created_at INTEGER NOT NULL)` }, { id: 'imports/002-told', sql: 'ALTER TABLE import_jobs ADD COLUMN told TEXT' }],
    setup(ctx) {
      const running = new Map<Id, Running>()
      const row = (noteId: Id): Row | undefined => ctx.db.get<Row>('SELECT * FROM import_jobs WHERE note_id = :noteId', { noteId })
      // the job of a note in the trash waits there with it
      const rows = (): Row[] => ctx.db.all<Row>('SELECT j.*, EXISTS (SELECT 1 FROM segments WHERE note_id = j.note_id AND redacted = 0 AND hidden = 0) AS kept FROM import_jobs j JOIN notes n ON n.id = j.note_id WHERE n.trashed_at IS NULL ORDER BY j.created_at, j.rowid')
      const list = (): ImportJob[] => rows().map((r) => {
        const now = running.get(r.note_id)
        return { noteId: r.note_id, name: r.name, state: now?.state ?? (r.code === 'import_gaps' ? 'gaps' : r.code ? 'failed' : 'waiting'), done: now?.done ?? 0, kept: r.kept === 1, code: now?.code ?? r.code }
      })
      let told = 0, busy = false, stopped = false
      /** as it was last told: a restore replaces the table before anybody can look */
      let last: ImportJob[] = []
      const changed = (often = false): void => { if (often && Date.now() - told < 250) return; told = Date.now(); last = list(); ctx.broadcast(contract, 'changed', last) }
      const forget = (noteId: Id): void => { ctx.db.run('DELETE FROM import_jobs WHERE note_id = :noteId', { noteId }) }
      const mark = (noteId: Id, code: string | null): void => { ctx.db.run('UPDATE import_jobs SET code = :code WHERE note_id = :noteId', { noteId, code }) }
      const notes = () => ctx.use('notes')
      const lines = new RecordingStore(ctx.db)
      const words = (noteId: Id): boolean => lines.lines(noteId).length > 0
      /** an imported sound file is a new transcript: personal data stays out of it when the person asked for that */
      const keepable = (text: string): string => { try { return ctx.use('privacy').keepable?.(text) ?? text } catch { return text } }

      /** The engine may be another one by now. Sound only leaves this computer for the service the person was told of. */
      const agreed = (told: string | null): boolean => { const to = ctx.use('transcribe').sendsTo(); return to === null || to === told }
      const ask = (told: string | null): void => { if (!agreed(told)) throw new AppError('import_ask', 'The person was not told of this service.') }

      const one = async (job: Row): Promise<void> => {
        const id = job.note_id, stop = new AbortController(), now: Running = { stop, state: 'reading', done: 0, code: null }
        running.set(id, now)
        changed()
        try {
          ask(job.told)
          const ears = ctx.use('transcribe')
          const pcm = await ears.decode(job.path, stop.signal)
          stop.signal.throwIfAborted()
          now.state = 'writing'
          changed()
          const total = pcm.length / 16, left: Stretch[] = job.todo ? JSON.parse(job.todo) as Stretch[] : [[0, null]], gaps: Stretch[] = []
          let voices = job.voices
          const keep = (): void => { ctx.db.run('UPDATE import_jobs SET todo = :todo, voices = :voices WHERE note_id = :id', { id, todo: JSON.stringify([...left, ...gaps]), voices }) }
          const progress = (): void => { now.done = 1 - left.reduce((n, [from, to]) => n + Math.max(0, (to ?? total) - from), 0) / Math.max(1, total); changed(true) }
          for (let stretch: Stretch | undefined; (stretch = left[0]);) {
            const [from, to] = stretch, it = stretch
            // again right before each one: `transcribe` settles on the engine before it waits for anything
            ask(job.told)
            await ears.transcribe(pcm.subarray(Math.round(from * 16), Math.round((to ?? total) * 16)), { source: 'import', signal: stop.signal, parts: {
              read: ({ endMs, segments }) => {
                stop.signal.throwIfAborted()
                // numbered in the order they speak; people can then name them like the voices of a recording
                const heard = [...new Set(segments.flatMap((s) => s.speaker ?? []))], before = voices
                const voice = (speaker?: string) => {
                  const n = speaker === undefined ? 0 : before + heard.indexOf(speaker) + 1
                  return n ? { voice: `n:${n}:${job.key}`, speaker: personName(ctx.settings, n) } : { voice: `r:${job.key}`, speaker: null }
                }
                const said = segments.map((s): Segment & { voice: string } => ({ id: newId(), noteId: id, source: 'import', speakerId: null, ...voice(s.speaker), startMs: Math.round(from + s.startMs), endMs: Math.round(from + s.endMs), text: keepable(s.text), final: true, redacted: false }))
                voices += heard.length
                it[0] = from + endMs
                // the words and how far it got belong together, or a file tried again would be in the note twice
                ctx.db.tx(() => { for (const s of said) lines.save(s); keep() })
                for (const { voice: _, ...s } of said) ctx.broadcast(recordingContract, 'line', s)
                progress()
              },
              refused: ({ startMs, endMs }) => { gaps.push([from + startMs, from + endMs]); it[0] = from + endMs; keep(); progress() },
              waiting: (code) => { now.code = code; changed() },
            } })
            stop.signal.throwIfAborted()
            left.shift()
            keep()
          }
          const any = words(id)
          if (gaps.length && !any) throw new AppError('speech_failed', 'The service took no sound at all.')
          if (gaps.length) mark(id, 'import_gaps')
          else forget(id)
          const note = notes().get(id), ms = Math.round(total)
          // the file was last written when the recording ended
          notes().update(id, { status: any ? 'ready' : 'idle', meta: { ...note.meta, lengthMs: ms }, ...(note.endedAt ? { startedAt: note.endedAt - ms } : {}) })
          // for a transcript that is open, and for the search
          ctx.broadcast(recordingContract, 'linesRestored', { noteId: id })
          ctx.bus.emit('note.updated', { id, fields: ['transcript'] })
          ctx.bus.emit('recording.stopped', { noteId: id, reason: 'import' })
        } catch (e) {
          // it goes on when that ends, unless its note is gone by then
          if (restoring(e)) throw e
          if (!stop.signal.aborted) {
            const code = (e as { code?: unknown }).code
            if (code !== 'import_ask') ctx.log.error('a file was not imported', e)
            mark(id, typeof code === 'string' && /^(import|speech)_/.test(code) ? code : 'import_failed')
            if (notes().exists(id)) {
              notes().update(id, { status: 'failed' })
              if (words(id)) ctx.bus.emit('note.updated', { id, fields: ['transcript'] })
            }
          }
        } finally { running.delete(id); if (!stopped) changed() }
      }
      const work = async (): Promise<void> => {
        if (busy) return
        busy = true
        try { for (let next: Row | undefined; !stopped && (next = rows().find((r) => !r.code));) {
          // refused while a backup is being restored, before hours of sound are read for nothing
          mark(next.note_id, null)
          await one(next)
        } } finally { busy = false }
      }
      let again: NodeJS.Timeout | undefined
      const go = (): void => {
        clearTimeout(again)
        void work().catch((e) => {
          if (!restoring(e)) return ctx.log.error('importing stopped', e)
          again = setTimeout(go, AGAIN_MS)
          again.unref()
        })
      }
      // one that waits for its service may wait for hours, and writes nothing meanwhile
      writing = () => [...running.values()].some((r) => !r.code)
      // the library is another one now: what was going on belongs to the old one, and what the backup caught halfway only goes on when asked
      ctx.bus.on('library.restored', () => {
        const names = last.filter((j) => j.state !== 'failed' && j.state !== 'gaps').map((j) => j.name)
        for (const r of running.values()) r.stop.abort()
        for (const { note_id: id } of ctx.db.all<Row>('SELECT * FROM import_jobs WHERE code IS NULL')) { mark(id, 'import_stopped'); notes().update(id, { status: 'failed' }) }
        if (names.length) ctx.broadcast(contract, 'interrupted', { names })
        changed()
      })

      // what happens to the note happens to its file; taken out of the trash, it says that it stopped and can go on when asked
      ctx.bus.on('note.trashed', ({ id }) => {
        const job = row(id)
        if (!job) return
        running.get(id)?.stop.abort()
        if (job.code !== 'import_gaps') mark(id, 'import_stopped')
        if (!job.code) notes().update(id, { status: 'failed' })
        changed()
      })
      // back to a service they were told of, or to this computer: nothing left to ask
      ctx.bus.on('setting.changed', ({ key }) => {
        if (!key.startsWith('speech.')) return
        const free = rows().filter((r) => r.code === 'import_ask' && agreed(r.told))
        if (!free.length) return
        for (const r of free) { mark(r.note_id, null); notes().update(r.note_id, { status: 'processing' }) }
        changed()
        go()
      })
      // waiting counts too: its words are still to come
      ctx.provide('imports', { has: (noteId) => row(noteId) !== undefined, writing: (noteId) => running.has(noteId) || row(noteId)?.code === null })
      ctx.handle(contract, {
        list,
        choose: async ({ told }, { senderId }) => {
          const paths = await ports.choose(senderId)
          const dates = await Promise.all(paths.map((p) => stat(p).then((s) => Math.round(s.mtimeMs), () => Date.now())))
          const ids = paths.map((path, i) => {
            const name = basename(path), at = dates[i]!
            const note = notes().create({ title: basename(path, extname(path)), titleSource: 'none', source: 'import', meta: { file: name } })
            notes().update(note.id, { status: 'processing', startedAt: at, endedAt: at })
            ctx.db.run('INSERT INTO import_jobs (note_id, path, name, key, told, created_at) VALUES (:id, :path, :name, :key, :told, :now)', { id: note.id, path, name, told, key: newId(), now: Date.now() })
            return note.id
          })
          changed()
          go()
          return ids
        },
        retry: ({ noteId, told }) => {
          if (!row(noteId)?.code) return
          ctx.db.run('UPDATE import_jobs SET code = NULL, told = :told WHERE note_id = :noteId', { noteId, told })
          notes().update(noteId, { status: 'processing' })
          changed()
          go()
        },
        cancel: ({ noteId }) => {
          const job = row(noteId)
          if (!job) return
          // a note that is wanted: brought back from the trash, or written down but for a few stretches
          if (job.code !== 'import_stopped' && job.code !== 'import_gaps') return notes().trash([noteId])
          forget(noteId)
          notes().update(noteId, { status: words(noteId) ? 'ready' : 'idle' })
          changed()
        },
      })
      halt = () => { stopped = true; clearTimeout(again); for (const r of running.values()) r.stop.abort() }
      begin = go
    },
    // what the app was doing when it closed goes on
    start() { begin() },
    busy: () => (writing() ? 'import_transcribing' : null),
    stop() { halt() },
  })
}
