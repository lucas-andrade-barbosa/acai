import { AppError, type Contract, type Handlers, type IpcResult } from '@shared/contract'
import { Bus } from './bus'
import { Db } from './db'
import { logger } from './log'
import type { Ctx, MainModule, Paths, Services } from './module'
import { Secrets, type Cipher } from './secrets'
import { Settings } from './settings'
import { safeError } from './uncaught'

export interface HostOptions {
  dbPath: string; paths: Paths; cipher: Cipher; fake: boolean
  send(channel: string, payload: unknown): void
}
/** The answer once the database is closed: the app is leaving, and a late question from the screen is not an error. */
const LEAVING = { ok: false, error: { code: 'quitting', message: 'the app is closing' } } as const

type Handler = { parse(input: unknown): unknown; run(input: unknown, ctx: { senderId: number }): unknown }

/** Wires modules together. It knows nothing about Electron, so tests can run every module against a temporary database. */
export class Host {
  readonly db: Db
  readonly bus: Bus
  readonly settings: Settings
  readonly secrets: Secrets
  private handlers = new Map<string, Handler>()
  private services = new Map<string, unknown>()
  private log = logger('host')
  private closed = false

  constructor(private modules: MainModule[], private options: HostOptions) {
    this.db = new Db(options.dbPath)
    this.bus = new Bus((event, e) => this.log.error(`listener failed: ${event}`, safeError(e)))
    this.settings = new Settings(this.db, this.bus)
    this.secrets = new Secrets(this.db, options.cipher)
    for (const m of modules) {
      if (m.migrations) this.db.migrate(m.migrations)
      if (m.settings) this.settings.declare(m.settings)
    }
    for (const m of modules) m.setup(this.ctx(m.id))
  }

  /** A module that fails to start is logged and skipped, so one broken feature never takes the app down. */
  async start(): Promise<void> {
    await Promise.all(this.modules.map(async (m) => {
      try { await m.start?.(this.ctx(m.id)) } catch (e) { this.log.error(`module failed to start: ${m.id}`, safeError(e)) }
    }))
  }

  async stop(): Promise<void> {
    if (this.closed) return
    this.bus.emit('app.quitting', {})
    // one that fails to stop is logged, and the others still stop before the database is closed
    await Promise.all(this.modules.map(async (m) => {
      try { await m.stop?.() } catch (e) { this.log.error(`module failed to stop: ${m.id}`, safeError(e)) }
    }))
    this.closed = true
    this.db.close()
  }

  async invoke(channel: string, input: unknown, senderId = 0): Promise<IpcResult> {
    // calls are still served while the modules stop, so that what the screen is saving gets written
    // only the call's name is written, never what it carried or what the error says
    if (this.closed) {
      this.log.info(`${channel} came after the database closed`)
      return LEAVING
    }
    const handler = this.handlers.get(channel)
    if (!handler) return { ok: false, error: { code: 'unknown_method', message: channel } }
    try {
      return { ok: true, value: await handler.run(handler.parse(input), { senderId }) }
    } catch (e) {
      // it was under way when the database closed
      if (this.closed) {
        this.log.warn(`${channel} was cut off by quitting`, { code: (e as { code?: unknown } | null)?.code ?? 'unknown' })
        return LEAVING
      }
      if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message } }
      const invalid = e instanceof Error && e.name === 'ZodError'
      this.log.error(`${channel} failed`, safeError(e))
      return { ok: false, error: { code: invalid ? 'invalid_input' : 'internal', message: e instanceof Error ? e.message : String(e) } }
    }
  }

  ctx(id: string): Ctx {
    return {
      db: this.db, bus: this.bus, settings: this.settings, secrets: this.secrets, paths: this.options.paths, fake: this.options.fake, log: logger(id),
      broadcast: (contract, event, payload) => this.options.send(`${contract.name}:${event}`, payload),
      handle: <C extends Contract>(contract: C, handlers: Handlers<C>) => {
        for (const [name, m] of Object.entries(contract.methods)) {
          const channel = `${contract.name}.${name}`
          if (this.handlers.has(channel)) throw new Error(`handled twice: ${channel}`)
          this.handlers.set(channel, { parse: (i) => m.input.parse(i), run: handlers[name as keyof Handlers<C>] as Handler['run'] })
        }
      },
      provide: (name, service) => { this.services.set(name as string, service) },
      use: <K extends keyof Services>(name: K) => {
        const service = this.services.get(name as string)
        if (!service) throw new Error(`service not available: ${String(name)}`)
        return service as Services[K]
      },
      busy: () => {
        for (const m of this.modules) {
          const code = m.busy?.(this.ctx(m.id))
          if (code) return code
        }
        return null
      },
    }
  }
}
