import { mkdirSync, rmSync, statSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { KeptSound } from '@shared/contracts/recording'
import type { Id } from '@shared/types'
import { fromJson, newId, toJson, type Db } from '../../core/db'
import { removeTree } from '../../lib/remove'
import { RATE } from './ports'
import { room, roomNow } from './room'

export const HEAD = 44
/** the two sides do not arrive at the same moment; sound waits this long to be mixed */
const LATE = 2 * RATE
/** a WAV file cannot say that it is longer than this */
const MOST = 0xffff_ffff - HEAD
/** what the sound never takes: the words, and everything else on this computer, need room too */
export const RESERVE = 500 * 1024 ** 2
/** other programs fill the disk as well, so the room is looked at again after this much sound */
const LOOK = 20 * RATE
/** The disk is almost full. */
export class NoRoom extends Error {}

/** The first bytes of a WAV file with one 16-bit track. */
export function head(bytes: number): Buffer {
  const b = Buffer.alloc(HEAD)
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(HEAD - 8 + bytes, 4); b.write('WAVEfmt ', 8, 'latin1')
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36, 'latin1'); b.writeUInt32LE(bytes, 40)
  return b
}

/**
 * One stretch of recording in one file, both sides mixed. The place in the file is the place in the recording, so silence is written
 * where nothing arrived. The file can be played at any moment, also when the app ends by surprise: at most the last seconds are missing.
 */
export class Tape {
  /** what may still be mixed, and where it begins in the file, in samples */
  private mix = new Int16Array(LATE * 2)
  private from = 0
  private reached = 0
  private work: Promise<void>
  private file: FileHandle | null = null
  private failed = false
  /** where in the file the room was last looked at */
  private looked = 0

  constructor(readonly path: string, private broke: (e: unknown) => void) {
    this.work = open(path, 'wx').then((f) => { this.file = f; return this.put(head(0), 0) }).catch((e: unknown) => this.fail(e))
  }

  /** `atMs` counts from the start of this stretch. */
  write(pcm: Int16Array, atMs: number): void {
    if (this.failed) return
    // there may be no memory for a long gap
    try { this.add(pcm, atMs) } catch (e) { this.fail(e) }
  }
  /** Puts everything in the file and lets go of it. */
  async close(): Promise<void> {
    if (this.reached) this.keep(this.reached)
    await this.work
    this.failed = true
    const f = this.file
    this.file = null
    await f?.close()
  }

  private add(pcm: Int16Array, atMs: number): void {
    let at = Math.round(atMs * RATE / 1000) - this.from, sound = pcm
    // later than what is already in the file
    if (at < 0) { sound = pcm.subarray(-at); at = 0 }
    if (!sound.length) return
    const end = at + sound.length
    if (end > this.mix.length) { const more = new Int16Array(end + LATE); more.set(this.mix); this.mix = more }
    for (let i = 0; i < sound.length; i++) this.mix[at + i] = Math.max(-32768, Math.min(32767, this.mix[at + i]! + sound[i]!))
    this.reached = Math.max(this.reached, end)
    if (this.reached >= 2 * LATE) this.keep(this.reached - LATE)
  }
  private keep(n: number): void {
    const part = this.mix.slice(0, n), at = this.from * 2
    this.mix.copyWithin(0, n, this.reached)
    this.mix.fill(0, this.reached - n, this.reached)
    this.from += n
    this.reached -= n
    // a long gap made it large
    if (this.mix.length > 8 * LATE) this.mix = this.mix.slice(0, Math.max(2 * LATE, this.reached))
    if (at + part.byteLength > MOST) { this.fail(new Error('the sound is too long for one file')); return }
    const look = this.from - this.looked >= LOOK
    if (look) this.looked = this.from
    this.work = this.work.then(async () => {
      if (this.failed) return
      if (look && await room(this.path) < RESERVE) throw new NoRoom('the disk is almost full')
      await this.put(new Uint8Array(part.buffer), HEAD + at)
      await this.put(head(at + part.byteLength), 0)
    }).catch((e: unknown) => this.fail(e))
  }
  private async put(data: Uint8Array, at: number): Promise<void> {
    for (let done = 0; done < data.length;) done += (await this.file!.write(data, done, data.length - done, at + done)).bytesWritten
  }
  /** What is already in the file stays; nothing more is added. */
  private fail(e: unknown): void { if (this.failed) return; this.failed = true; this.broke(e) }
}

interface Row { id: string; path: string; bytes: number; meta: string }
/** The sound kept with the notes. The files are ordinary attachments, so the app shows, exports and removes them like others. */
export class Tapes {
  /** the files still being written, and how each is let go of */
  private running = new Map<Id, () => Promise<void>>()
  constructor(private db: Db, private root: string, private changed: (noteId: Id) => void) {}

  /** `broke` is told which file cannot go on. `owed`: its words are still to be written down, and it is kept only until then unless `keep`. Throws when there is no room to begin with. */
  start(noteId: Id, startMs: number, broke: (e: unknown, id: Id) => void, owed = false, keep = true): { id: Id; startMs: number; tape: Tape; discard(): Promise<void>; finish(): Promise<void> } {
    const id = newId(), path = join(this.folder(noteId), `${id}.wav`)
    mkdirSync(this.folder(noteId), { recursive: true })
    if (roomNow(this.folder(noteId)) < RESERVE) throw new NoRoom('the disk is almost full')
    const now = Date.now(), day = new Date(now - new Date(now).getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')
    const tape = new Tape(path, (e) => broke(e, id))
    const over = async (): Promise<void> => { try { await tape.close() } finally { this.running.delete(id) } }
    this.running.set(id, over)
    // known from the first moment, so that nothing is left behind unseen after a crash
    this.db.run(`INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES (:id, :noteId, 'audio', :name, 'audio/wav', :path, 0, :now, :meta)`,
      { id, noteId, name: `${day}.wav`, path, now, meta: toJson({ recording: true, startMs: Math.round(startMs), ...(owed ? { owed, keep } : {}) }) })
    return {
      id, startMs, tape,
      finish: async () => { await over(); this.settle(noteId); this.changed(noteId) },
      discard: async () => { await over(); this.drop(id, path) },
    }
  }
  /** What can be played, in the order of the recording. Files that are gone are forgotten. */
  list(noteId: Id): KeptSound[] { return this.files(noteId).map(({ id, startMs, ms }) => ({ id, startMs, ms })) }
  /** The same, with where each file is. */
  files(noteId: Id): (KeptSound & { path: string })[] {
    return this.settle(noteId).map(({ id, path, bytes, meta }) => ({ id, path, startMs: Number(fromJson<{ startMs?: number }>(meta, {}).startMs ?? 0), ms: (bytes - HEAD) / 2 * 1000 / RATE }))
      .sort((a, b) => a.startMs - b.startMs)
  }
  /** Deletes the sound of a note, or only these files of it. One that is still being written ends here; nothing may write to it any more. */
  async remove(noteId: Id, ids?: Id[]): Promise<void> {
    const rows = this.rows(noteId).filter((r) => !ids || ids.includes(r.id))
    try {
      for (const { id, path } of rows) { await this.running.get(id)?.().catch(() => undefined); this.drop(id, path) }
    } finally { this.changed(noteId) }
  }
  /** Finished sound whose words are still to be written down, the oldest first: of one note, or of all that are not in the trash. `keep`: the person wanted it kept. */
  owed(noteId?: Id): { id: Id; noteId: Id; keep: boolean }[] {
    return this.db.all<{ id: Id; noteId: Id; keep: number | null }>(`SELECT a.id, a.note_id AS noteId, json_extract(a.meta, '$.keep') AS keep FROM attachments a JOIN notes n ON n.id = a.note_id
      WHERE ${noteId ? 'n.id = :noteId' : 'n.trashed_at IS NULL'} AND a.kind = 'audio' AND json_extract(a.meta, '$.owed') ORDER BY a.created_at, a.id`, noteId ? { noteId } : {})
      .filter((r) => !this.running.has(r.id)).map((r) => ({ ...r, keep: !!r.keep }))
  }
  /** From now on this is sound like any other that is kept. */
  settleOwed(ids: Id[]): void { for (const id of ids) this.db.run("UPDATE attachments SET meta = json_remove(meta, '$.owed', '$.keep') WHERE id = :id", { id }) }
  /** The rows go with the note; this removes the files. */
  forget(noteId: Id): void { removeTree(this.folder(noteId)) }

  private rows(noteId: Id): Row[] {
    return this.db.all<Row>(`SELECT id, path, bytes, meta FROM attachments WHERE note_id = :noteId AND kind = 'audio' AND json_extract(meta, '$.recording')`, { noteId })
  }
  private settle(noteId: Id): Row[] {
    const out: Row[] = []
    for (const row of this.rows(noteId)) {
      if (this.running.has(row.id)) continue
      const bytes = statSync(row.path, { throwIfNoEntry: false })?.size
      // the person's rule for old sound, or the person, took the file
      if (bytes === undefined) { this.db.run('DELETE FROM attachments WHERE id = :id', { id: row.id }); continue }
      // ended before anything was heard
      if (bytes <= HEAD) { this.drop(row.id, row.path); continue }
      if (bytes !== row.bytes) this.db.run('UPDATE attachments SET bytes = :bytes WHERE id = :id', { id: row.id, bytes })
      out.push({ ...row, bytes })
    }
    return out
  }
  private drop(id: Id, path: string): void {
    rmSync(path, { force: true })
    this.db.run('DELETE FROM attachments WHERE id = :id', { id })
  }
  private folder(noteId: Id): string {
    if (!/^[\w-]+$/.test(noteId)) throw new Error('bad note id')
    return join(this.root, noteId)
  }
}
