import { join } from 'node:path'
import { BrowserWindow, session } from 'electron'
import { AppError } from '@shared/contract'
import type { FileText } from '@shared/contracts/chat'
import { webPreferences } from '../../core/window'

const dir = import.meta.dirname
/** what a document may take; one of hundreds of pages takes a few seconds */
const SLOW_MS = 60_000

/**
 * Reads the words of a PDF or Word file in a hidden page of its own, a sandboxed process that can reach nothing but that
 * file: one made to hang, to fill the memory or to break the reader ends that process, and the app goes on. One at a time.
 */
export class DocumentReader {
  private queue: Promise<unknown> = Promise.resolve()
  private file: { name: string; data: Uint8Array } | null = null
  private win: BrowserWindow | null = null
  private closed = false
  constructor(private slowMs = SLOW_MS) {}

  owns(senderId: number): boolean { return !!this.win && !this.win.isDestroyed() && this.win.webContents.id === senderId }
  /** the document the page was opened for */
  given(): { name: string; data: Uint8Array } { if (!this.file) throw new AppError('chat_file_broken', 'Nothing is being read.'); return this.file }
  close(): void { this.closed = true; this.end() }

  read(file: { name: string; data: Uint8Array }): Promise<FileText> {
    const run = this.queue.then(() => this.run(file))
    this.queue = run.catch(() => undefined)
    return run
  }

  private end(): void {
    const { win } = this
    this.win = this.file = null
    if (win && !win.isDestroyed()) win.destroy()
  }
  private async run(file: { name: string; data: Uint8Array }): Promise<FileText> {
    if (this.closed) throw new AppError('chat_file_broken', 'The app is closing.')
    let timer: NodeJS.Timeout | undefined
    try {
      const win = this.win = new BrowserWindow({ show: false, width: 200, height: 100, skipTaskbar: true, focusable: false, webPreferences: { ...webPreferences, preload: join(dir, '../preload/reader.cjs'), session: session.fromPartition('reader'), backgroundThrottling: false, spellcheck: false } })
      this.file = file
      const read = await new Promise<FileText | { code: string }>((done, fail) => {
        const broken = (): void => fail(new AppError('chat_file_broken', 'The document could not be read.'))
        timer = setTimeout(() => {
          fail(new AppError('chat_file_slow', 'Reading the document took too long.'))
          // a page that never stops working does not hear that it is being closed
          win.webContents.forcefullyCrashRenderer()
        }, this.slowMs)
        win.webContents.once('render-process-gone', broken)
        win.once('closed', broken)
        win.webContents.once('did-fail-load', broken)
        win.webContents.once('did-finish-load', () => {
          // this can still arrive after the window was ended
          if (!win.isDestroyed()) (win.webContents.executeJavaScript('window.readText()') as Promise<FileText | { code: string }>).then(done, broken)
        })
        if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/reader.html`).catch(broken)
        else void win.loadFile(join(dir, '../renderer/reader.html')).catch(broken)
      })
      if ('code' in read) throw new AppError(`chat_file_${read.code}`, 'The document has no text to give.')
      return read
    } finally { clearTimeout(timer); this.end() }
  }
}
