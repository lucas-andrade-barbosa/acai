import { holdQuit } from '../../core/lifecycle'

/** Windows ends an app some five seconds after it said that it is shutting down. */
const SHUTDOWN_WAIT = 3000

/** The parts of a page's `webContents` that say it is gone. */
export interface PageEvents {
  on(event: 'render-process-gone' | 'destroyed', run: () => void): unknown
  on(event: 'did-start-navigation', run: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown
}
/** Calls `gone` when the page crashes, closes or is loaded again: whatever it had not saved, or was asking, went with it. */
export function watchPage(page: PageEvents, gone: () => void): void {
  page.on('render-process-gone', gone)
  page.on('destroyed', gone)
  page.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) gone() })
}

/** What the person chose when a window with unsaved text gave no answer. */
export type Unanswered = 'wait' | 'leave'

/**
 * The windows that may hold text not saved yet. Quitting waits a moment for each to save it, and without a limit while the person
 * decides about text that could not be saved. Every window says beforehand whether it holds any, since one that hangs cannot be asked.
 */
export class OpenWindows {
  private open = new Map<number, (() => void) | null>()
  private unsaved = new Set<number>()
  private rushed = false
  private changed: () => void = () => {}

  add(id: number): void { if (!this.open.has(id)) this.open.set(id, null) }
  pending(id: number, unsaved: boolean): void {
    if (unsaved) this.unsaved.add(id)
    else this.unsaved.delete(id)
    this.changed()
  }
  asking(id: number): void { this.open.set(id, this.open.get(id) ?? holdQuit()); this.changed() }
  left(id: number): void {
    this.open.get(id)?.()
    this.open.delete(id)
    this.unsaved.delete(id)
    this.changed()
  }
  /** The computer is shutting down: it waits for nobody, so neither does leaving. */
  rush(): void { this.rushed = true; this.changed() }

  private get isAsking(): boolean { return [...this.open.values()].some(Boolean) }
  /** Resolves once `over` holds, looked at again after every change and when `ms` have gone by. */
  private until(over: (late: boolean) => boolean, ms?: number): Promise<void> {
    return new Promise((resolve) => {
      let late = false
      const look = () => { if (!over(late)) return; clearTimeout(timer); this.changed = () => {}; resolve() }
      const timer = ms === undefined ? undefined : setTimeout(() => { late = true; look() }, ms)
      this.changed = look
      look()
    })
  }
  /**
   * Asks every window to save, and resolves when all have answered or are gone. A page can take seconds to answer on a busy computer,
   * and leaving before it does loses the text. One that hangs is left behind only when it had nothing unsaved; otherwise `question`
   * lets the person wait for it or leave without the text. The question is withdrawn through its signal when the page answers after all.
   */
  async settle(ask: () => void, question: (withdrawn: AbortSignal) => Promise<Unanswered>, ms = 8000): Promise<void> {
    while (this.open.size) {
      ask()
      const limit = this.rushed ? Math.min(ms, SHUTDOWN_WAIT) : ms
      await this.until((late) => !this.open.size || (late && (this.rushed || !this.isAsking)), limit)
      if (!this.unsaved.size || this.rushed) return
      const answered = new AbortController(), decided = holdQuit()
      const choice = await Promise.race([
        question(answered.signal),
        this.until(() => !this.unsaved.size || this.isAsking || this.rushed).then((): Unanswered => 'wait'),
      ])
      decided()
      answered.abort()
      if (choice === 'leave' || this.rushed) return
    }
  }
}
