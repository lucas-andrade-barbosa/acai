import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AppError } from '@shared/contract'
import type { ModelId, ModelState } from '@shared/contracts/transcribe'

export interface Model { id: ModelId; file: string; url: string; bytes: number; sha256: string }
const from = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1'
const model = (id: ModelId, file: string, bytes: number, sha256: string): Model => ({ id, file, url: `${from}/${file}`, bytes, sha256 })
/** Whisper models in ggml form, pinned to one version and checked against its checksum. */
export const MODELS: Model[] = [
  model('light', 'ggml-base-q5_1.bin', 59_707_625, '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898'),
  model('balanced', 'ggml-small-q5_1.bin', 190_085_487, 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb'),
  model('precise', 'ggml-large-v3-turbo-q5_0.bin', 574_041_195, '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2'),
]

/** Speech models on disk. An interrupted download goes on from where it was. */
export class ModelStore {
  private running = new Map<ModelId, { stop: AbortController; done: number }>()
  constructor(private dir: string, private models: Model[], private changed: () => void, private get: typeof fetch = fetch) {}

  list(): ModelState[] {
    return this.models.map((m) => {
      const now = this.running.get(m.id)
      return { id: m.id, bytes: m.bytes, state: now ? 'downloading' : existsSync(this.path(m.id)) ? 'ready' : 'absent', done: now?.done ?? 0 }
    })
  }
  has(id: ModelId): boolean { return !this.running.has(id) && existsSync(this.path(id)) }
  path(id: ModelId): string { return join(this.dir, this.find(id).file) }
  sizes(): Record<ModelId, number> { return Object.fromEntries(this.models.map((m) => [m.id, m.bytes])) as Record<ModelId, number> }
  /** bytes that still have to be fetched */
  left(id: ModelId): number { return this.has(id) ? 0 : this.find(id).bytes - (statSync(`${this.path(id)}.part`, { throwIfNoEntry: false })?.size ?? 0) }

  async download(id: ModelId): Promise<void> {
    if (this.running.has(id) || this.has(id)) return
    const m = this.find(id), target = this.path(id), part = `${target}.part`
    const job = { stop: new AbortController(), done: 0 }
    this.running.set(id, job)
    this.changed()
    let stalled: NodeJS.Timeout | undefined
    try {
      mkdirSync(this.dir, { recursive: true })
      let have = existsSync(part) ? statSync(part).size : 0
      if (have > m.bytes) { rmSync(part); have = 0 }
      if (have < m.bytes) {
        const silence = () => { clearTimeout(stalled); stalled = setTimeout(() => job.stop.abort(new AppError('model_download', 'The download stopped answering.')), 45_000) }
        silence()
        const r = await this.get(m.url, { signal: job.stop.signal, headers: have ? { Range: `bytes=${have}-` } : {} })
        if (!r.ok || !r.body) throw new AppError('model_download', `The server answered ${r.status}.`)
        if (r.status !== 206) have = 0
        job.done = have
        let told = Date.now()
        const count = async function* (this: ModelStore, chunks: AsyncIterable<Uint8Array>) {
          for await (const c of chunks) {
            job.done += c.length
            silence()
            if (job.done > m.bytes) throw new AppError('model_damaged', 'The file is larger than it should be.')
            if (Date.now() - told > 250) { told = Date.now(); this.changed() }
            yield c
          }
        }.bind(this)
        await pipeline(Readable.fromWeb(r.body as never), count, createWriteStream(part, { flags: have ? 'a' : 'w' }), { signal: job.stop.signal })
      }
      clearTimeout(stalled)
      const hash = createHash('sha256')
      for await (const c of createReadStream(part)) { job.stop.signal.throwIfAborted(); hash.update(c as Buffer) }
      job.stop.signal.throwIfAborted()
      if (hash.digest('hex') !== m.sha256) throw new AppError('model_damaged', 'The file does not match its checksum.')
      renameSync(part, target)
    } catch (e) {
      const why = job.stop.signal.aborted ? job.stop.signal.reason as unknown : e
      if (why === 'cancelled') { rmSync(part, { force: true }); return }
      if (why === 'closing') return
      const { code } = why as { code?: string }
      // a wrong file is of no use, and half a file would keep a full disk full
      if (code === 'ENOSPC' || code === 'model_damaged') rmSync(part, { force: true })
      if (code === 'ENOSPC') throw new AppError('disk_full', 'There is not enough room on the disk.')
      throw why instanceof AppError ? why : new AppError('model_download', String(why))
    } finally {
      clearTimeout(stalled)
      this.running.delete(id)
      this.changed()
    }
  }
  cancel(id: ModelId): void { const job = this.running.get(id); if (job) job.stop.abort('cancelled'); else rmSync(`${this.path(id)}.part`, { force: true }) }
  /** Stops for now and keeps what was fetched. */
  pause(id: ModelId): void { this.running.get(id)?.stop.abort('closing') }
  /** Keeps what was fetched, for the next time. */
  close(): void { for (const id of this.running.keys()) this.pause(id) }
  remove(id: ModelId): void { this.cancel(id); for (const f of [this.path(id), `${this.path(id)}.part`]) rmSync(f, { force: true }); this.changed() }
  private find(id: ModelId): Model { return this.models.find((m) => m.id === id)! }
}
