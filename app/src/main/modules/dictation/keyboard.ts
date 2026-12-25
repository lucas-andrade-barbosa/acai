/**
 * Watching the shortcut's keys and sending the paste keystroke, per system. Electron can do neither, so Windows uses one
 * hidden PowerShell process (`resources/dictation/keys.ps1`), macOS `osascript` and Linux `xdotool`.
 */
import { PasteError, type PasteProblem, type Sent } from './paste'

export interface Keyboard {
  /** whether letting go of keys can be noticed, which hold mode needs */
  holdSupported: boolean
  /** `keys`: text can be typed into the program in front; `clipboard`: it can only be copied */
  pasting(): 'keys' | 'clipboard'
  /** true while what watches the keys is still getting ready: holding them cannot be followed yet */
  preparing(): boolean
  start(): void
  stop(): void
  /** resolves once the combination is no longer held, or Esc is pressed. `aborted` stops waiting. */
  waitRelease(keys: string, signal: AbortSignal): Promise<'released' | 'cancelled' | 'aborted'>
  /** names the window in front, so the text cannot land in another one; null where the system cannot tell */
  target(): Promise<string | null>
  /** names what is on the clipboard now, so that something copied afterwards is not pasted instead; null where the system cannot tell */
  mark(): Promise<string | null>
  /**
   * `target` is what `target()` answered and `mark` what `mark()` did; the keys are not sent if another window is in
   * front, or something else is on the clipboard, by now. Throws PasteError.
   */
  paste(target: string | null, mark?: string | null): Promise<Sent>
}

export interface HelperProcess {
  send(line: string): void
  onLine(fn: (line: string) => void): void
  /** called once, when the process ends or could not start */
  onExit(fn: () => void): void
  kill(): void
}

/** compiling the helper's code takes a few seconds the first time, more on a busy computer */
const STARTING_MS = 25_000
const REPLY_MS = 4_000

/** One long-lived helper process, started when first needed and again after it dies. */
export class Helper {
  private proc: HelperProcess | null = null
  private ready = false
  /** it died or hung before ever answering, as when the system blocks it */
  private broken = false
  /** switched off: nothing may bring the process back */
  private off = false
  private next = 1
  private pending = new Map<number, { resolve(data: string): void; reject(e: Error): void; timer: NodeJS.Timeout }>()

  constructor(private spawn: () => HelperProcess) {}

  get running(): boolean { return this.proc !== null }
  get preparing(): boolean { return !this.ready && !this.broken }

  start(): void {
    this.off = false
    if (this.proc) return
    const proc = this.spawn()
    this.proc = proc
    this.ready = false
    proc.onLine((line) => {
      const [, id, status, data = ''] = /^(\d+) (ok|error)(?: (.*))?$/.exec(line.trim()) ?? []
      const waiting = id ? this.pending.get(Number(id)) : undefined
      if (!waiting) return
      this.ready = true
      this.broken = false
      this.pending.delete(Number(id))
      clearTimeout(waiting.timer)
      if (status === 'ok') waiting.resolve(data)
      else waiting.reject(new HelperError(data))
    })
    proc.onExit(() => { if (this.proc === proc) this.fail() })
  }

  request(command: string, timeoutMs = REPLY_MS): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.off) return reject(new HelperError('off'))
      try {
        this.start()
        const id = this.next++
        const timer = setTimeout(() => this.fail(), timeoutMs + (this.ready ? 0 : STARTING_MS))
        this.pending.set(id, { resolve, reject, timer })
        this.proc!.send(`${id} ${command}`)
      } catch (e) { this.fail(); reject(e as Error) }
    })
  }

  stop(): void {
    this.off = true
    this.drop()
  }

  private fail(): void {
    if (!this.ready) this.broken = true
    this.drop()
  }

  /** kills a process that stopped answering, and fails whatever was waiting on it */
  private drop(): void {
    const proc = this.proc
    this.proc = null
    this.ready = false
    for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new HelperError('gone')) }
    this.pending.clear()
    proc?.kill()
  }
}
export class HelperError extends Error { constructor(readonly reason: string) { super(`key helper: ${reason}`) } }

const NAMED: Record<string, number> = { Space: 0x20, PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24, Left: 0x25, Up: 0x26, Right: 0x27, Down: 0x28, Insert: 0x2d, Delete: 0x2e }
const MODIFIER: Record<string, string> = { Ctrl: '17', Alt: '18', Shift: '16', Super: '91|92' }

/**
 * The Windows key codes of a combination such as `Ctrl+Alt+Space`. Punctuation is left out, because its code depends on
 * the keyboard layout; null when nothing is left to watch.
 */
export function virtualKeys(keys: string): string | null {
  const codes = keys.split('+').map((part) => {
    if (MODIFIER[part]) return MODIFIER[part]
    if (/^[A-Z0-9]$/.test(part)) return String(part.charCodeAt(0))
    const pad = /^num(\d)$/.exec(part)
    if (pad) return String(0x60 + Number(pad[1]))
    const sign = ['nummult', 'numadd', '', 'numsub', 'numdec', 'numdiv'].indexOf(part)
    if (sign >= 0) return String(0x6a + sign)
    const f = /^F(\d{1,2})$/.exec(part)
    if (f) return String(0x6f + Number(f[1]))
    return NAMED[part] === undefined ? null : String(NAMED[part])
  }).filter((c): c is string => c !== null)
  return codes.length ? codes.join(',') : null
}

export function windowsKeyboard(helper: Helper): Keyboard {
  return {
    holdSupported: true,
    pasting: () => 'keys',
    preparing: () => helper.preparing,
    start() {
      helper.start()
      // warms it up, so the first dictation does not wait for it to compile
      void helper.request('ping').catch(() => {})
    },
    stop: () => helper.stop(),
    async waitRelease(keys, signal) {
      const codes = virtualKeys(keys)
      if (!codes) throw new HelperError('unwatchable')
      // in short slices, so that stopping to wait never leaves the helper busy for long
      while (!signal.aborted) {
        const answer = await helper.request(`wait 300 ${codes}`)
        if (signal.aborted) break
        if (answer === 'released') return 'released'
        if (answer === 'esc') return 'cancelled'
      }
      return 'aborted'
    },
    async target() {
      // the window and, after the colon, the field in it
      const target = await helper.request('window')
      if (!/^[1-9]\d*(:[\d.-]*)?$/.test(target)) throw new HelperError('no_window')
      return target
    },
    mark: () => helper.request('mark').catch(() => null),
    async paste(target, mark) {
      try {
        // sent, though whether the field was one for a password could not be told
        if ((await helper.request(`paste ${target ?? 0} ${mark ?? 0}`, 6_000)) === 'unchecked') return 'unchecked'
      } catch (e) {
        const reason = e instanceof HelperError ? e.reason : ''
        throw new PasteError(reason === 'elevated' || reason === 'password' || reason === 'keys_held' || reason === 'moved' || reason === 'changed' ? reason : 'failed')
      }
    },
  }
}

/** Runs a program and fails when it does; `execFile` without a shell. */
export type Run = (file: string, args: string[]) => Promise<void>

/** What is known of the program in front on a Mac before keys are sent to it. */
export interface Front { /** keys of the shortcut are still down */ held: boolean; /** whether macOS lets the app type into it; null when that cannot be told */ allowed: boolean | null }

/** Why `osascript` failed. Its words are in the person's language, the numbers are not. */
function macProblem(e: unknown): PasteProblem {
  const { killed, message = '' } = e as { killed?: boolean; message?: string }
  // it waits for as long as macOS has its question on the screen
  if (killed) return 'asking'
  return /\(-1743\)/.test(message) ? 'no_automation' : /\((1002|-25211)\)/.test(message) ? 'not_allowed' : 'failed'
}

/**
 * System Events sends the keys. macOS asks the person once whether the app may control it, and never by itself whether the app may
 * type into other programs: without that the keys are refused, or dropped without a word, so it is looked up first.
 */
export function macKeyboard(run: Run, wait: (ms: number) => Promise<void>, front: () => Promise<Front | null> = () => Promise.resolve(null)): Keyboard {
  return {
    holdSupported: false,
    pasting: () => 'keys',
    preparing: () => false,
    start() {}, stop() {},
    mark: () => Promise.resolve(null),
    waitRelease: () => Promise.reject(new HelperError('unwatchable')),
    target: () => Promise.resolve(null),
    async paste() {
      // time to let go of the shortcut, whose keys would otherwise join the Cmd+V
      await wait(250)
      const now = await front()
      if (now?.held) throw new PasteError('keys_held')
      if (now?.allowed === false) throw new PasteError('not_allowed')
      try { await run('/usr/bin/osascript', ['-e', 'tell application "System Events" to keystroke "v" using command down']) } catch (e) { throw new PasteError(macProblem(e)) }
      if (now?.allowed === null) return 'unsure'
    },
  }
}

/** Under Wayland xdotool only reaches programs that run through XWayland, and may make the system ask to control the computer: the text is copied instead. */
export function linuxKeyboard(run: Run, wayland = false): Keyboard {
  let has = false
  return {
    holdSupported: false,
    pasting: () => (has ? 'keys' : 'clipboard'),
    preparing: () => false,
    mark: () => Promise.resolve(null),
    start() { if (!wayland) void run('xdotool', ['version']).then(() => { has = true }, () => { has = false }) },
    stop() {},
    waitRelease: () => Promise.reject(new HelperError('unwatchable')),
    target: () => Promise.resolve(null),
    async paste() {
      if (wayland) throw new PasteError('no_keys')
      try { await run('xdotool', ['key', '--clearmodifiers', 'ctrl+v']) } catch { throw new PasteError(has ? 'failed' : 'no_keys') }
    },
  }
}
