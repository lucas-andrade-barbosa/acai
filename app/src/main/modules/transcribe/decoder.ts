import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, session } from 'electron'
import { AppError } from '@shared/contract'
import { webPreferences } from '../../core/window'

/** The sound is kept in memory: six hours take 690 MB. */
const MAX_SAMPLES = 6 * 3600 * 16_000
/** more than any part of a file that has to be read in one go */
const MAX_READ = 256 * 1024 ** 2
/** how long a file may take between two signs of life */
const STUCK_MS = 5 * 60_000
const dir = import.meta.dirname

interface Job { size: number; read(start: number, end: number): Promise<Uint8Array>; parts: Int16Array[]; samples: number; alive(): void; fail(e: unknown): void }

/** Reads the sound of any file the browser engine can play, in a hidden page of its own that can reach nothing else. One at a time. */
export class Decoder {
  private queue: Promise<unknown> = Promise.resolve()
  private job: Job | null = null
  private win: BrowserWindow | null = null

  owns(senderId: number): boolean { return this.win?.webContents.id === senderId }
  size(): number { return this.need().size }
  async read(start: number, end: number): Promise<Uint8Array> { const j = this.need(); j.alive(); return j.read(start, Math.min(end, j.size)) }
  sound(at: number, pcm: Int16Array): void {
    const j = this.need()
    j.alive()
    if (at === 0) { j.parts = []; j.samples = 0 }
    if (at !== j.samples) throw new AppError('import_failed', 'A part of the sound is missing.')
    j.parts.push(pcm)
    j.samples += pcm.length
    if (j.samples > MAX_SAMPLES) j.fail(new AppError('import_too_long', 'The file has more than six hours of sound.'))
  }
  close(): void { this.win?.destroy(); this.win = null; this.job = null }

  decode(path: string, signal?: AbortSignal): Promise<Int16Array> {
    const run = this.queue.then(() => this.run(path, signal))
    this.queue = run.catch(() => undefined)
    return run
  }
  private need(): Job { if (!this.job) throw new AppError('import_failed', 'Nothing is being read.'); return this.job }

  private async run(path: string, signal?: AbortSignal): Promise<Int16Array> {
    signal?.throwIfAborted()
    const info = await stat(path).catch(() => { throw new AppError('import_missing', 'The file is not there any more.') })
    if (!info.isFile()) throw new AppError('import_unreadable', 'This is not a file.')
    const file = await open(path, 'r').catch(() => { throw new AppError('import_missing', 'The file cannot be opened.') })
    let timer: NodeJS.Timeout | undefined, stop = (): void => undefined
    try {
      // asked to stop while the file was being opened
      signal?.throwIfAborted()
      const win = this.win = new BrowserWindow({ show: false, width: 200, height: 100, skipTaskbar: true, focusable: false, webPreferences: { ...webPreferences, preload: join(dir, '../preload/decode.cjs'), session: session.fromPartition('decode'), backgroundThrottling: false, spellcheck: false } })
      let job!: Job
      await new Promise<void>((done, fail) => {
        const alive = (): void => { clearTimeout(timer); timer = setTimeout(() => fail(new AppError('import_unreadable', 'Reading the file took too long.')), STUCK_MS) }
        job = this.job = {
          size: info.size, parts: [], samples: 0, alive, fail,
          read: async (start, end) => {
            if (end - start > MAX_READ) throw new AppError('import_unreadable', 'Too much of the file at once.')
            const b = new Uint8Array(Math.max(0, end - start))
            let n = 0
            for (let got = 1; got && n < b.length; n += got) got = (await file.read(b, n, b.length - n, start + n)).bytesRead
            return n === b.length ? b : b.slice(0, n)
          },
        }
        alive()
        stop = () => fail(signal?.reason)
        signal?.addEventListener('abort', stop, { once: true })
        win.webContents.once('render-process-gone', () => fail(new AppError('import_failed', 'The page that reads files ended.')))
        win.once('closed', () => fail(new AppError('import_failed', 'Reading was stopped.')))
        win.webContents.once('did-fail-load', () => fail(new AppError('import_failed', 'The page that reads files did not open.')))
        win.webContents.once('did-finish-load', () => {
          // this can still arrive after the window was ended, and an error here would be shown to the person and hold up quitting
          if (win.isDestroyed()) return
          (win.webContents.executeJavaScript('window.readSound()') as Promise<string | null>).then((code) => { if (code) fail(new AppError(code, 'The file has no sound that can be read.')); else done() }, fail)
        })
        if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/decode.html`)
        else void win.loadFile(join(dir, '../renderer/decode.html'))
      })
      const pcm = new Int16Array(job.samples)
      let at = 0
      for (let p; (p = job.parts.shift());) { pcm.set(p, at); at += p.length }
      return pcm
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      this.close()
      await file.close()
    }
  }
}
