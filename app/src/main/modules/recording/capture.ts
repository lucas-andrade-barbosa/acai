import { BrowserWindow, powerSaveBlocker, session, systemPreferences, type Session } from 'electron'
import { AppError } from '@shared/contract'
import type { CaptureFault, CaptureOrder, CaptureResult, Microphone } from '@shared/contracts/capture'
import type { Logger } from '../../core/log'
import { safeError } from '../../core/uncaught'
import { loadPage, webPreferences } from '../../core/window'
import { SilenceWatch } from './level'
import type { AudioSource, Hearing, Side } from './ports'

const IDLE_MS = 45_000
/** Windows can leave a request for a device unanswered forever when its audio service is stuck. */
const OPEN_MS = 35_000
const CLOSE_MS = 3000
const LIST_MS = 10_000
/** sound arrives ten times a second, silence included */
const STALL_MS = 5000
/** In one recording, however it goes. Going on after a pause or an error is the person's choice and starts counting afresh. */
const REOPENINGS = 20
const CRASHES = 5
/** how long the person has to answer macOS about the microphone; less than a recording waits to begin */
const QUESTION_MS = 45_000
/** the computer's sound can be exact silence for a while, unlike that of a microphone */
const COMPUTER_QUIET_MS = 20_000

/** What macOS lets the app hear. Other systems do not ask. */
export interface SoundAccess {
  mic(): 'granted' | 'denied' | 'unasked'
  /** shows the question of macOS; true when the answer is yes */
  askMic(): Promise<boolean>
  /** false where macOS is too old to hand over the computer's sound */
  hearsComputer: boolean
  /** what this version of the app is known to be allowed: `open` once the computer's sound opened, `heard` once there was any in it */
  computer(): 'unknown' | 'open' | 'heard'
  setComputer(known: 'unknown' | 'open' | 'heard'): void
}

const lost = () => new AppError('mic_lost', 'The sound devices did not answer.')
const stuck = () => new AppError('sound_stuck', 'The system did not answer a request for a sound device.')

/**
 * Hears the microphone and the computer's own sound through a hidden window of the app. Chromium does the device work:
 * no driver, no native code and no screen picture (the video half of the request is the hidden page itself and is dropped at once).
 */
export class ElectronSource implements AudioSource {
  private win: BrowserWindow | null = null
  private loading: Promise<BrowserWindow> | null = null
  private on: Hearing | null = null
  private openedAt = 0
  /** where the window's own clock starts, after it had to be opened again */
  private offsetMs = 0
  private faults: Record<Side, CaptureFault | null> = { mic: null, system: null }
  private echoes = false
  private silence = new SilenceWatch()
  /** only on macOS, and only until the computer was heard once: silence may mean that it is not allowed */
  private computerQuiet: SilenceWatch | null = null
  private idle: NodeJS.Timeout | undefined
  private crashes = 0
  private reopened: Record<Side, number> = { mic: 0, system: 0 }
  /** what the window was last told to listen to */
  private asked: CaptureOrder | null = null
  private recovering: Hearing | null = null
  private watch: NodeJS.Timeout | undefined
  private frameAt = 0
  private heardAt: Record<Side, number> = { mic: 0, system: 0 }
  /** ends together with the hidden window, so that nobody waits for an answer it can no longer give */
  private life = new AbortController()
  private closing: Promise<void> = Promise.resolve()
  private awake: number | undefined

  constructor(private chosen: () => CaptureOrder, private log: Logger, private access?: SoundAccess) {}

  async open(on: Hearing, signal?: AbortSignal) {
    if (this.on) throw new AppError('capture_busy', 'The microphone is already in use by the app.')
    this.on = on
    this.crashes = 0
    this.reopened = { mic: 0, system: 0 }
    this.faults = { mic: null, system: null }
    this.openedAt = performance.now()
    // the computer must not fall asleep in the middle of a conversation
    this.awake = powerSaveBlocker.start('prevent-app-suspension')
    // ending the window is the surest way to free a device that is still being opened
    const cancel = (): void => this.drop()
    try {
      await this.closing
      signal?.throwIfAborted()
      signal?.addEventListener('abort', cancel, { once: true })
      const { mic, system } = await this.begin(on)
      if (mic && (system || !this.order().system)) throw new AppError(`mic_${mic}`, 'The microphone could not be opened.')
      this.watch = setInterval(() => this.look(), 1000).unref()
      void this.change()
    } catch (e) { await this.close(); throw e } finally { signal?.removeEventListener('abort', cancel) }
    return { close: () => this.close() }
  }
  private order(): CaptureOrder {
    const order = this.chosen(), { access } = this
    if (!access) return order
    return { ...order, mac: { sure: access.computer() !== 'unknown', mic: access.mic() === 'denied' ? 'denied' : null, system: access.hearsComputer ? null : 'old' } }
  }
  get result(): CaptureResult { return { ...this.faults, ...(this.echoes ? { echoes: true } : {}) } }

  async microphones(): Promise<Microphone[]> {
    const list = await this.ask<Microphone[]>('microphones()', LIST_MS)
    if (!this.on) this.rest()
    return list
  }
  /** Only the hidden window may deliver sound. */
  owns(senderId: number): boolean { return !!this.win && !this.win.isDestroyed() && this.win.webContents.id === senderId }

  frames(f: { mic: Int16Array | null; system: Int16Array | null; atMs: number }): void {
    if (!this.on) return
    const atMs = this.offsetMs + f.atMs, now = this.frameAt = performance.now()
    if (f.mic) this.heardAt.mic = now
    if (f.system) this.heardAt.system = now
    if (f.mic) {
      const change = this.silence.hear(f.mic)
      if (change !== null) this.fault('mic', change ? 'silent' : null)
      this.on?.frame({ side: 'mic', pcm: f.mic, atMs })
    }
    if (f.system) {
      const change = this.computerQuiet?.hear(f.system) ?? null
      if (change !== null) this.fault('system', change ? 'silent' : null)
      if (this.computerQuiet && !this.computerQuiet.silent) { this.computerQuiet = null; this.access?.setComputer('heard') }
      this.on?.frame({ side: 'system', pcm: f.system, atMs })
    }
  }
  fault(side: Side, fault: CaptureFault | null): void {
    // a side that is back gets its full time before it counts as quiet
    if (!fault) this.heardAt[side] = performance.now()
    if (side === 'system' && !fault) this.allowed()
    // the person took it back: the next start does not count on it
    if (side === 'system' && fault === 'denied') this.access?.setComputer('unknown')
    if (this.faults[side] === fault) return
    this.faults[side] = fault
    this.on?.problem(side, fault && `${side}_${fault}`)
  }
  /** The computer's sound is open, so macOS will not ask about it again: from now on its echo can be taken out as well. */
  private allowed(): void {
    if (!this.on || !this.order().system || this.access?.computer() !== 'unknown') return
    this.access.setComputer('open')
    void this.change()
  }
  /** Nothing can be heard any more, and trying again did not help. */
  gaveUp(): void { this.on?.ended(`mic_${this.faults.mic ?? 'lost'}`) }
  /** Opens a side again, unless that was done too often: false then. */
  async reopen(side: Side): Promise<boolean> {
    if (!this.on) return true
    if (this.reopened[side] >= REOPENINGS) { this.log.error('a device was opened too often', { side }); return false }
    this.reopened[side]++
    await this.ask(side === 'mic' ? 'openMic()' : 'openSystem()')
    return true
  }
  /**
   * The system left a request for a device without an answer. It cannot be taken back, and more of them can only make things worse:
   * the window ends, nothing asks again by itself, and the person is told and may try later.
   */
  stuck(): void {
    const { on } = this, running = !!this.watch && this.recovering !== on
    if (on) this.log.error('the system does not answer')
    // perhaps macOS asks again after all: the next start waits for that
    if (on) this.access?.setComputer('unknown')
    this.drop(stuck())
    if (on && running) this.over(on, 'sound_stuck')
  }
  /** The person chose other devices; a recording in progress follows. While it is being opened, the end of that looks again. */
  async change(): Promise<void> {
    const order = this.order()
    if (!this.on || !this.watch || this.recovering === this.on || JSON.stringify(order) === JSON.stringify(this.asked)) return
    this.asked = order
    this.heardAt.mic = this.heardAt.system = performance.now()
    await this.ask(`change(${JSON.stringify(order)})`).catch((e: unknown) => { this.log.warn('devices not changed', { why: safeError(e) }) })
  }

  dispose(): void { this.on = null; clearInterval(this.watch); this.watch = undefined; this.sleepAgain(); this.drop() }

  // ---- internals
  /** Whoever stopped listening while this waits gets nothing opened. */
  private async begin(on: Hearing): Promise<CaptureResult> {
    const still = (): void => { if (this.on !== on) throw new AppError('capture_cancelled', 'Nobody is listening any more.') }
    clearTimeout(this.idle)
    this.silence = new SilenceWatch()
    this.computerQuiet = this.access && this.access.computer() !== 'heard' ? new SilenceWatch(COMPUTER_QUIET_MS) : null
    if (this.access?.mic() === 'unasked') { await this.question(this.access); still() }
    const { mac, system } = this.order()
    if (mac?.mic && (!system || mac.system)) throw new AppError(`mic_${mac.mic}`, 'macOS does not let the app hear anything.')
    await this.ask('ready', OPEN_MS)
    still()
    this.offsetMs = performance.now() - this.openedAt
    const order = this.asked = this.order()
    const result = await this.ask<CaptureResult>(`open(${JSON.stringify(order)})`, OPEN_MS)
    still()
    this.frameAt = this.heardAt.mic = this.heardAt.system = performance.now()
    this.echoes = !!result.echoes
    this.fault('mic', result.mic)
    this.fault('system', result.system)
    this.log.info('listening', result)
    return result
  }
  /** Asked before anything is opened, as a microphone that is not allowed may open and be silent. */
  private question(access: SoundAccess): Promise<void> {
    const life = this.life.signal
    return new Promise<void>((done, fail) => {
      const gone = (): void => { clearTimeout(timer); fail(life.reason ?? lost()) }
      const timer = setTimeout(() => fail(new AppError('mic_asking', 'macOS is still asking about the microphone.')), QUESTION_MS)
      life.addEventListener('abort', gone, { once: true })
      access.askMic().then(() => done(), fail).finally(() => { clearTimeout(timer); life.removeEventListener('abort', gone) })
    })
  }
  /** The devices are free when this returns. A window that cannot let go of them is ended, which frees them too. */
  private async close(): Promise<void> {
    this.on = null
    clearInterval(this.watch)
    this.watch = undefined
    this.sleepAgain()
    if (this.win) this.closing = this.ask<void>('close()', CLOSE_MS).catch((e: unknown) => { this.log.warn('sound window did not let go', { why: safeError(e) }); this.drop() })
    await this.closing
    if (!this.on) this.rest()
  }
  private sleepAgain(): void {
    if (this.awake !== undefined) powerSaveBlocker.stop(this.awake)
    this.awake = undefined
  }
  /** The window is kept for a moment, so going on after a pause is instant. */
  private rest(): void { clearTimeout(this.idle); this.idle = setTimeout(() => this.drop(), IDLE_MS).unref() }
  /** Ends the window with everything it has open, and every wait for it. */
  private drop(why = lost()): void {
    clearTimeout(this.idle)
    const { win, life } = this
    this.win = this.loading = null
    this.life = new AbortController()
    life.abort(why)
    if (win && !win.isDestroyed()) win.destroy()
  }

  private over(on: Hearing, code: string): void {
    clearInterval(this.watch)
    this.watch = undefined
    on.ended(code)
  }

  /** Asks the window for something, for at most `ms`; one that does not answer is ended. A mere list of devices does not end a recording. */
  private ask<T>(call: string, ms?: number): Promise<T> {
    const life = this.life.signal
    return new Promise<T>((done, fail) => {
      const timer = ms === undefined ? undefined : setTimeout(() => { if (this.life.signal !== life) return; if (this.on && ms === LIST_MS) gone(); else this.stuck() }, ms)
      const gone = (): void => { clearTimeout(timer); fail(life.reason ?? stuck()) }
      life.addEventListener('abort', gone, { once: true })
      // run as if the person had clicked: opening the computer's sound asks for that
      this.window().then((win) => win.webContents.executeJavaScript(`window.acaiCapture.${call}`, true) as Promise<T>)
        .then(done, fail).finally(() => { clearTimeout(timer); life.removeEventListener('abort', gone) })
    })
  }
  private window(): Promise<BrowserWindow> {
    if (this.loading) return this.loading
    const loading = this.loading = this.create()
    loading.catch(() => { if (this.loading === loading) this.drop() })
    return loading
  }
  private async create(): Promise<BrowserWindow> {
    const win = this.win = new BrowserWindow({
      show: false, width: 200, height: 100, skipTaskbar: true, focusable: false,
      webPreferences: { ...webPreferences, session: soundSession(), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: false },
    })
    win.webContents.on('render-process-gone', (_e, { reason }) => { void this.crashed(win, reason) })
    const loaded = new Promise<void>((done, fail) => {
      win.webContents.once('did-finish-load', () => done())
      win.webContents.once('did-fail-load', (_e, code, why) => fail(new Error(`sound window: ${why} (${code})`)))
    })
    loadPage(win, '/capture')
    await loaded
    await win.webContents.executeJavaScript("new Promise((ok) => { if (window.acaiCapture) ok(true); else window.addEventListener('acai-capture-ready', () => ok(true), { once: true }) })")
    return win
  }
  private async crashed(win: BrowserWindow, reason: string): Promise<void> {
    this.log.error('sound window ended', { reason })
    if (this.win === win) await this.recover()
  }
  /** Notices when sound stops coming although nobody reported a problem. */
  private look(): void {
    const now = performance.now()
    if (!this.on || this.recovering === this.on) return
    if (now - this.frameAt > STALL_MS) { this.log.error('no sound arrives'); void this.recover(); return }
    for (const side of ['mic', 'system'] as const) {
      if ((side === 'system' && !this.order().system) || (this.faults[side] && this.faults[side] !== 'silent') || now - this.heardAt[side] <= STALL_MS) continue
      this.heardAt[side] = now
      this.log.error('one side stopped arriving', { side })
      void this.ask(`check('${side}')`).catch(() => undefined)
    }
  }
  /** Starts the hidden window again and goes on; gives up when it keeps failing. */
  private async recover(): Promise<void> {
    const on = this.on
    this.drop()
    // a start that is not through yet fails instead
    if (!on || !this.watch || this.recovering === on) return
    this.recovering = on
    try {
      while (this.on === on) {
        this.fault('mic', 'lost')
        if (this.order().system) this.fault('system', 'lost')
        if (++this.crashes > CRASHES) return this.over(on, 'mic_lost')
        await new Promise((done) => setTimeout(done, 500 * this.crashes))
        if (this.on !== on) return
        try { await this.begin(on); return } catch (e) {
          if (this.on !== on) return
          this.log.error('sound did not come back', e)
          if ((e as { code?: string }).code === 'sound_stuck') return this.over(on, 'sound_stuck')
        }
      }
    } finally { if (this.recovering === on) { this.recovering = null; void this.change() } }
  }
}

/** What macOS says about the microphone, without asking the person. */
export function micAccess(): 'granted' | 'denied' | 'unasked' {
  const status = systemPreferences.getMediaAccessStatus('microphone')
  return status === 'denied' || status === 'restricted' ? 'denied' : status === 'not-determined' ? 'unasked' : 'granted'
}

/** A session of its own: the only one that may reach the microphone and the computer's sound, and nothing else. The others get neither (`main/index.ts`). */
export function soundSession(): Session {
  const s = session.fromPartition('sound')
  s.setPermissionRequestHandler((_w, permission, allow, details) => allow(permission === 'display-capture' || (permission === 'media' && !(details as { mediaTypes?: string[] }).mediaTypes?.includes('video'))))
  s.setPermissionCheckHandler((_w, permission, _origin, details) => permission === 'media' && details.mediaType !== 'video')
  // the picture that has to come with the sound is the hidden page itself, never the screen
  s.setDisplayMediaRequestHandler((request, give) => give(request.frame ? { video: request.frame, audio: 'loopback' } : null as never))
  return s
}
