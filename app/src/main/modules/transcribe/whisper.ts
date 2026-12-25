import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fitWords, WORD_TOKENS } from '@shared/words'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from '@shared/contract'
import type { Logger } from '../../core/log'
import { safeError } from '../../core/uncaught'
import { clean } from './clean'
import { wav, type Reader, type ReadOptions, type Reading } from './reader'

const run = promisify(execFile)
const REST_MS = 60_000
/** a stretch is read in a second or two; one that waits longer than this, and than it lasted, is late, and the person is told */
const ANSWER_MS = 12_000
/** a graphics card that takes longer than this, or than three times the sound, has stopped working: the processor is faster */
const CARD_MS = 30_000
/** the first use of a model on a graphics card, which prepares its programs and keeps them, takes up to half a minute */
const FIRST_MS = 60_000
/** how long an antivirus may take over the program */
const OPEN_MS = 180_000

/**
 * Opens a program once and lets it end, through the command prompt. An antivirus reads a program that it has never seen before it
 * lets it start, and whoever starts it is held meanwhile: 40 seconds were measured, in which the whole app would stand still.
 */
const seen = new Map<string, Promise<void>>()
export function openedOnce(program: string): Promise<void> {
  let first = seen.get(program)
  if (!first) {
    first = process.platform !== 'win32' ? Promise.resolve() : new Promise<void>((done) => {
      const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
      // whether it works is found out when it is started for real. The app can be closed meanwhile
      const child = spawn(cmd, ['/d', '/s', '/c', `""${program}" --help"`], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
      const late = setTimeout(done, OPEN_MS).unref()
      const over = (): void => { clearTimeout(late); done() }
      child.once('error', over).once('exit', over).unref()
    })
    seen.set(program, first)
  }
  return first
}
/** a second of a sound that nobody would take for speech; the engine has to be told to read it all the same */
const hum = (): Int16Array => Int16Array.from({ length: 16_000 }, (_, i) => Math.round(60 * Math.sin(i / 20)))

interface Options {
  program: string; vad: string; model(): string; gpu(): boolean; pidFile: string; log: Logger
  /** what to start, for tests */
  command?: [string, string[]]
  startMs?: number
  readMs?: number
  answerMs?: number
  /** how long the first use of the graphics card may take */
  firstMs?: number
}
class TooSlow extends Error {}
/** What an engine was started with. */
interface Choice { model: string; gpu: boolean }
interface Answer { language?: string; detected_language?: string; segments?: { start: number; end: number; text: string; avg_logprob?: number; no_speech_prob?: number }[] }

const freePort = (): Promise<number> => new Promise((done, fail) => {
  const s = createServer().once('error', fail)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)) })
})

/** True when a program ended by itself. The broken connection is noticed first, so this waits a moment. */
async function crashed(child: ChildProcess): Promise<boolean> {
  const over = (): boolean => child.exitCode !== null || child.signalCode !== null
  if (!over()) await once(child, 'exit', { signal: AbortSignal.timeout(500) }).catch(() => undefined)
  return over() && !child.killed
}

/**
 * Ends an engine at once. Outside Windows its server takes a polite request to end as one to finish what it is reading first,
 * which one that hangs never does. It keeps nothing that would be lost.
 */
const end = (child: ChildProcess | null): void => { child?.kill('SIGKILL') }

/** Whether the process with this number is that program. */
async function runs(pid: number, program: string): Promise<boolean> {
  if (process.platform === 'win32') {
    const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true })
    return stdout.toLowerCase().includes(`"${program.toLowerCase()}"`)
  }
  if (process.platform === 'linux') return basename(readlinkSync(`/proc/${pid}/exe`)) === program
  if (process.platform !== 'darwin') return false
  const { stdout } = await run('/bin/ps', ['-p', String(pid), '-o', 'comm='])
  return basename(stdout.trim()) === program
}

/** Speech to text on this computer: whisper.cpp's server on a private local port, started when needed and ended soon after. */
export class WhisperReader implements Reader {
  readonly drafts = true
  readonly late = 'speech_behind'
  readonly answerMs: number
  private child: ChildProcess | null = null
  private up: Promise<string> | null = null
  private running = ''
  private users = 0
  private idle: NodeJS.Timeout | undefined
  /** one stretch at a time, so that a recording with another model never ends the engine in the middle of one */
  private turn: Promise<unknown> = Promise.resolve()
  /** the graphics card failed on this computer since the app was opened */
  private noGpu = false
  /** it only was too slow once, so the next recording tries it again */
  private slowGpu = false
  /** how often that was so; a card that never answers is not tried for ever */
  private slowTimes = 0
  /** changes whenever the engine is stopped: a start that was under way then is given up */
  private epoch = 0
  /** what the engine that is up says it runs on; null for the processor */
  private backend: string | null = null

  constructor(private o: Options) { this.answerMs = o.answerMs ?? ANSWER_MS }

  installed(): boolean { return !!this.o.command || existsSync(this.o.program) }
  /** This engine with the model and card chosen now, whatever is chosen later. */
  frozen(model?: string): Reader {
    const choice = { ...this.choice(), ...(model ? { model } : {}) }
    return { drafts: this.drafts, late: this.late, answerMs: this.answerMs, read: (pcm, o) => this.read(pcm, o, choice), warm: () => this.warm(choice), rest: () => this.rest() }
  }
  private choice(): Choice { return { model: this.o.model(), gpu: this.o.gpu() } }
  warm(choice = this.choice()): void {
    const first = !this.users++
    clearTimeout(this.idle)
    this.next(() => {
      if (first && this.slowGpu && this.slowTimes < 3) { this.noGpu = this.slowGpu = false; if (choice.gpu) this.stop() }
      return this.server(choice)
    }).catch(() => undefined)
  }
  private tooSlow(): void { this.noGpu = this.slowGpu = true; this.slowTimes++ }
  /** Starts the engine once, long before it is needed. False when the graphics card was too slow for it, which can be otherwise the next time. */
  async prepare(choice = this.choice()): Promise<boolean> {
    this.users++
    try { await this.next(() => this.server(choice)); return !(choice.gpu && this.slowGpu) } finally { this.rest() }
  }
  /** Tells one build of the engine from another. */
  version(): string { try { const { size, mtimeMs } = statSync(this.o.program); return `${size}.${Math.round(mtimeMs)}` } catch { return '' } }
  rest(): void {
    this.users = Math.max(0, this.users - 1)
    clearTimeout(this.idle)
    if (!this.users) this.idle = setTimeout(() => this.stop(), REST_MS).unref()
  }
  stop(): void { this.epoch++; clearTimeout(this.idle); end(this.child); this.child = null; this.up = null }

  /** Ends the engine if this is the model it was started with. */
  drop(model: string): void { if (this.running.startsWith(`${model}|`)) this.stop() }

  read(pcm: Int16Array, o: ReadOptions, choice = this.choice()): Promise<Reading> { return this.next(() => this.readNow(pcm, o, choice)) }
  private next<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(work)
    this.turn = mine.catch(() => undefined)
    return mine
  }
  private async readNow(pcm: Int16Array, o: ReadOptions, choice: Choice): Promise<Reading> {
    o.signal?.throwIfAborted()
    const url = await this.server(choice), child = this.child
    // whisper keeps the end of a long prompt, which would drop the words that come first
    const form = new FormData(), hint = fitWords(o.words, WORD_TOKENS.local).join(', ')
    form.set('file', new Blob([wav(pcm)], { type: 'audio/wav' }), 'speech.wav')
    form.set('response_format', 'verbose_json')
    form.set('language', o.language ?? 'auto')
    form.set('temperature', '0.0')
    // a long sentence is divided into lines, which otherwise can end in the middle of a word
    form.set('split_on_word', 'true')
    if (hint) form.set('prompt', hint)
    if (o.draft) { form.set('beam_size', '1'); form.set('best_of', '1') }
    const soundMs = pcm.length / 16, card = this.backend, from = Date.now(), began = performance.now()
    const limit = AbortSignal.timeout(this.o.readMs ?? (card ? Math.max(CARD_MS, soundMs * 3) : Math.max(45_000, soundMs * 8)))
    let answer: Answer
    try {
      const r = await fetch(`${url}/inference`, { method: 'POST', body: form, redirect: 'error', signal: o.signal ? AbortSignal.any([o.signal, limit]) : limit })
      if (!r.ok) throw Object.assign(new Error(`whisper answered ${r.status}`), { code: r.status })
      answer = await r.json().catch(() => { throw new Error('whisper answered with something else') }) as Answer
    } catch (e) {
      if (limit.aborted) {
        this.o.log.warn('speech engine did not answer in time', { ms: Date.now() - from, soundMs: Math.round(soundMs), backend: card, draft: !!o.draft })
        // a guess is no reason to leave the card: it is started again, and shows at once whether it works
        if (!o.draft && !this.noGpu) this.tooSlow()
        this.stop()
      }
      else if (!o.signal?.aborted && child && await crashed(child)) {
        this.o.log.warn('speech engine ended while reading')
        // a driver can also fail in the middle of a stretch, and would do so again; without it, it is the stretch
        if (this.noGpu || !choice.gpu) throw new AppError('speech_refused', 'The speech engine ended while reading.')
        this.noGpu = true
      }
      throw e
    } finally { o.took?.(performance.now() - began) }
    if (Date.now() - from > this.answerMs) this.o.log.info('speech was read slowly', { ms: Date.now() - from, soundMs: Math.round(soundMs), backend: card, draft: !!o.draft })
    // the server reports times in seconds
    const pieces = clean((answer.segments ?? []).map((s) => ({ startMs: s.start * 1000, endMs: Math.min(s.end * 1000, pcm.length / 16), text: s.text, silent: s.no_speech_prob ?? 0, sure: s.avg_logprob ?? 0 })), hint)
    return { language: answer.detected_language ?? answer.language ?? null, pieces }
  }

  private server(choice: Choice): Promise<string> {
    const wanted = `${choice.model}|${choice.gpu}`
    if (this.up && this.running !== wanted) this.stop()
    if (!this.up) {
      this.running = wanted
      const up = this.up = this.start(choice).catch((e: unknown) => { if (this.up === up) this.up = null; throw e })
    }
    return this.up
  }
  private async start(choice: Choice): Promise<string> {
    if (!this.installed()) throw new AppError('speech_missing', 'The speech engine is not part of this installation.')
    if (!existsSync(choice.model)) throw new AppError('speech_no_model', 'The speech model is not on this computer yet.')
    const mine = this.epoch
    await this.endLeftover()
    try { return await this.launch(choice, mine) } catch (e) {
      // a graphics driver that cannot run it ends the program while it loads; one that was stopped says nothing about the card
      if (this.epoch !== mine || this.noGpu || !choice.gpu) throw e
      this.o.log.warn('speech engine failed with the graphics card, using the processor', { why: safeError(e) })
      if (e instanceof TooSlow || (e as Error)?.name === 'TimeoutError') this.tooSlow(); else this.noGpu = true
      return this.launch(choice, mine)
    }
  }
  private async launch({ model, gpu }: Choice, mine: number): Promise<string> {
    if (!this.o.command) await openedOnce(this.o.program)
    const port = await freePort()
    if (this.epoch !== mine) throw new Error('speech engine was stopped')
    // more threads than processors make it many times slower
    // the engine asks for no password: nobody else on the computer can guess where it answers
    const path = `/${randomBytes(16).toString('hex')}`
    const args = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '--request-path', path, '-t', String(Math.min(4, availableParallelism())), '-bs', '5']
    if (existsSync(this.o.vad)) args.push('--vad', '-vm', this.o.vad)
    if (this.noGpu || !gpu) args.push('-ng')
    const [program, first] = this.o.command ?? [this.o.program, []]
    const child = this.child = spawn(program, [...first, ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let said = '', card: string | null = null
    child.stderr!.on('data', (d: Buffer) => {
      const all = said + d.toString()
      // said once, early, and much can follow; the processor's own helpers are backends too, and say so elsewhere
      card ??= /whisper_backend_init_gpu: using (\w+) backend/.exec(all)?.[1] ?? null
      said = all.slice(-1500)
    })
    const gone = new Promise<never>((_, fail) => {
      child.once('error', (e) => fail(new Error(`speech engine did not start: ${e.message}`, { cause: e })))
      child.once('exit', (code) => fail(Object.assign(new Error(`speech engine ended (${code}): ${said.slice(-300)}`), { code })))
    })
    gone.catch(() => undefined)
    child.once('exit', () => {
      if (this.child === child) { this.child = null; this.up = null }
      this.forget(child.pid)
    })
    if (child.pid) { mkdirSync(dirname(this.o.pidFile), { recursive: true }); writeFileSync(this.o.pidFile, String(child.pid)) }
    const url = `http://127.0.0.1:${port}${path}`
    const ready = async (): Promise<string> => {
      const until = Date.now() + (this.o.startMs ?? 90_000)
      while (Date.now() < until && this.child === child) {
        try { if ((await fetch(`${url}/`, { signal: AbortSignal.timeout(2000) })).ok) return url } catch { /* still loading */ }
        await new Promise((done) => setTimeout(done, 120))
      }
      end(child)
      throw new TooSlow('speech engine did not get ready')
    }
    const started = Date.now()
    await Promise.race([ready(), gone])
    this.backend = this.noGpu || !gpu ? null : card
    const readyMs = Date.now() - started
    if (this.backend) try { await Promise.race([this.first(url), gone]) } catch (e) { end(child); throw e }
    this.o.log.info('speech engine ready', { ms: readyMs, firstMs: Date.now() - started - readyMs, model: basename(model), backend: this.backend })
    return url
  }
  /** Uses the graphics card once before someone's words depend on it. Fails when the card does not answer. */
  private async first(url: string): Promise<void> {
    const form = new FormData()
    form.set('file', new Blob([wav(hum())], { type: 'audio/wav' }), 'speech.wav')
    form.set('response_format', 'json')
    form.set('language', 'en')
    form.set('temperature', '0.0')
    form.set('vad', 'false')
    const r = await fetch(`${url}/inference`, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(this.o.firstMs ?? FIRST_MS) })
    await r.arrayBuffer()
    // an engine that answers, whatever it says, works
  }
  private forget(pid: number | undefined): void { try { if (Number(readFileSync(this.o.pidFile, 'utf8')) === pid) rmSync(this.o.pidFile) } catch { /* already gone */ } }
  /** An engine left behind by a crash would keep its memory for good. Only ends a process that is still that program. */
  private async endLeftover(): Promise<void> {
    let pid = 0
    try { pid = Number(readFileSync(this.o.pidFile, 'utf8')) } catch { return }
    rmSync(this.o.pidFile, { force: true })
    if (!Number.isInteger(pid) || pid <= 4) return
    try { if (await runs(pid, basename(this.o.program))) process.kill(pid, 'SIGKILL') } catch { /* gone meanwhile */ }
  }
}
