import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { Limiter } from './limiter.ts'
import { createMailer, type Mailer } from './mail.ts'

export const VERSION = '0.2.0'

/** What every request handler works with. */
export interface App { config: Config; db: Db; mail: Mailer; limiter: Limiter; log(message: string, data?: Record<string, string | number>): void }

export function createApp(config: Config, db: Db, overrides: Partial<App> = {}): App {
  return {
    config, db, mail: createMailer(config), limiter: new Limiter(),
    // ids, codes and counts only: never content, names, addresses or tokens
    log: (message, data) => { process.stdout.write(`${new Date().toISOString()} ${message}${data ? ` ${JSON.stringify(data)}` : ''}\n`) },
    ...overrides,
  }
}
