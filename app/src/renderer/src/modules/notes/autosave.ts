import { appContract } from '@shared/contracts/app'
import { notesContract } from '@shared/contracts/notes'
import { client, subscribe } from '../../core/api'
import { beforeClosing } from '../../core/window'

const notes = client(notesContract)
type Held = { readonly key?: string; flush(): Promise<void> }
const unsaved = new Set<Held>()
let told = false
/** Keeps what is not stored yet, and tells the app at once when that starts and ends: it cannot ask a page that hangs. */
function hold(one: Held, on: boolean): void {
  if (on) unsaved.add(one)
  else unsaved.delete(one)
  if (told === unsaved.size > 0) return
  told = !told
  void notes.pending({ unsaved: told }).catch(() => {})
}

/**
 * Saves a changing value soon after it changes and never forgets the last one. While typing goes on it saves every `delay`,
 * one save at a time and always the newest value; a failed save is kept and tried again.
 */
export class Autosave<T> {
  private next: { value: T } | undefined
  private saving: { value: T } | undefined
  private running: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  failed = false
  constructor(private save: (value: T) => Promise<void>, public onState: (state: 'saved' | 'failed') => void = () => {}, private delay: number | null = 350, readonly key?: string) {}

  get dirty(): boolean { return !!this.next || !!this.running }
  /** The newest value while it is not stored yet. */
  get pending(): { value: T } | undefined { return this.next ?? this.saving }
  /** Forgets what still waits to be saved, for a caller that has put it elsewhere. */
  discard(): void { this.next = undefined }
  change(value: T): void {
    this.next = { value }
    hold(this, true)
    if (this.delay !== null) this.timer ??= setTimeout(() => void this.flush(), this.delay)
  }
  /** Resolves when nothing is left to save, or when a save failed. */
  flush(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined
    this.running ??= this.run().finally(() => { this.running = null })
    return this.running
  }
  private async run(): Promise<void> {
    while (this.next) {
      const now = this.next
      this.saving = now
      this.next = undefined
      try { await this.save(now.value) } catch (e) {
        if ((e as { code?: string }).code === 'note_not_found') break // deleted meanwhile
        this.next ??= now
        this.saving = undefined
        this.failed = true
        this.onState('failed')
        this.timer ??= setTimeout(() => void this.flush(), 3000)
        return
      }
    }
    this.saving = undefined
    this.failed = false
    hold(this, false)
    this.onState('saved')
  }
}

/**
 * The autosave of one value for the whole window. Text that could not be saved outlives the page it was typed on: coming back
 * finds the same autosave, shows that text and goes on from it, so an older save can never replace newer words.
 */
export function autosaveFor<T>(key: string, save: (value: T) => Promise<void>, delay?: number | null): Autosave<T> {
  return ([...unsaved].find((a) => a.key === key) as Autosave<T> | undefined) ?? new Autosave<T>(save, undefined, delay, key)
}

/** The value of an autosave that is not stored yet. */
export const pendingOf = <T>(key: string): T | undefined => ([...unsaved].find((a) => a.key === key) as Autosave<T> | undefined)?.pending?.value
/** Whether a text of the note, not only its title, is still to be stored. */
export const textWaits = (id: string): boolean => [...unsaved].some((a) => a.key === `${id}:userDoc` || a.key === `${id}:aiDoc`)

/** False when something could not be saved. */
export const flushAll = async (): Promise<boolean> => { await Promise.allSettled([...unsaved].map((a) => a.flush())); return !unsaved.size }

/**
 * Runs once per window: the app waits for every window before it quits, and a window with unsaved text saves it before closing.
 * When the text cannot be saved, `ask` lets the person decide; true means leaving without it.
 */
export function guardWindow(ask: (leaving: 'window' | 'app') => Promise<boolean>): void {
  void notes.window({ open: true })
  let quitting = false
  subscribe(notesContract, 'flush', () => {
    if (quitting) return
    quitting = true
    void (async () => {
      // the rest of the app has already stopped, so the choice is to try again or to lose the text
      while (!(await flushAll())) {
        await notes.flushed({ waiting: true })
        if (await ask('app')) break
      }
      await notes.flushed({ waiting: false })
    })()
  })
  subscribe(notesContract, 'save', () => void flushAll())
  let leaving = false, asking = false
  window.addEventListener('beforeunload', (e) => {
    if (leaving || !unsaved.size) { void notes.window({ open: false }); return }
    e.preventDefault()
    if (asking || quitting) return
    asking = true
    void (async () => {
      leaving = (await flushAll()) || (await ask('window'))
      asking = false
      if (leaving) await client(appContract).window({ action: 'close' })
    })()
  })
  window.addEventListener('blur', () => void flushAll())
  beforeClosing(() => void flushAll())
}
