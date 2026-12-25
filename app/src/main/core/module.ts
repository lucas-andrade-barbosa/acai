import type {} from '../services'
import type { Contract, Handlers } from '@shared/contract'
import type { Bus } from './bus'
import type { Db, Migration } from './db'
import type { Logger } from './log'
import type { Secrets } from './secrets'
import type { SettingDefs, Settings } from './settings'

/** Services one module offers to others. Extend by declaration merging in the module that provides it. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Services {}

export interface Paths { userData: string; attachments: string; audio: string; models: string; resources: string; logs: string }

export interface Ctx {
  db: Db; bus: Bus; settings: Settings; secrets: Secrets; paths: Paths; log: Logger
  /** true in demo and test runs: no network, no microphone, no real models */
  fake: boolean
  /** sends an event to every window */
  broadcast<C extends Contract, K extends keyof C['events'] & string>(contract: C, event: K, payload: C['events'][K]): void
  /** binds a contract's handlers to IPC */
  handle<C extends Contract>(contract: C, handlers: Handlers<C>): void
  provide<K extends keyof Services>(name: K, service: Services[K]): void
  /** a service from another module; call it when used, not while modules are being set up */
  use<K extends keyof Services>(name: K): Services[K]
  /** the first answer any module gives to `busy`, or null when nobody has anything left to write */
  busy(): string | null
}

export interface MainModule {
  id: string
  migrations?: Migration[]
  settings?: SettingDefs
  /** register handlers and services; runs before any window opens */
  setup(ctx: Ctx): void
  /** start background work; every module is set up by now */
  start?(ctx: Ctx): void | Promise<void>
  /**
   * For a feature that goes on writing after the call that began it: while it does, the code of an error that tells the
   * person what to wait for. The database is not replaced meanwhile.
   */
  busy?(ctx: Ctx): string | null
  stop?(): void | Promise<void>
}
export const defineModule = (m: MainModule): MainModule => m
