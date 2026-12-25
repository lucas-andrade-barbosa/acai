import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { aboutContract } from '@shared/contracts/about'
import { AppError } from '@shared/contract'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { LOG_LINES, report, rowCounts, shownSettings } from './diagnostics'
import type { Identity } from './redact'

/** Everything that needs Electron, so the module can run in tests. */
export interface AboutPorts {
  versions(): Record<string, string>
  /** ids of the features in this build */
  modules(): string[]
  /** where to save; null when the person gives up */
  pickFile(defaultName: string): Promise<string | null>
  who: Identity
  now(): number
}

/** The newest log lines; the previous file fills in right after a rotation. */
async function logTail(dir: string): Promise<string[]> {
  const lines = async (name: string) => (await readFile(join(dir, name), 'utf8').catch(() => '')).split(/\r?\n/).filter(Boolean)
  const current = await lines('main.log')
  return (current.length >= LOG_LINES ? current : [...await lines('main.log.old'), ...current]).slice(-LOG_LINES)
}

export function aboutModule(createPorts: (ctx: Ctx) => AboutPorts): MainModule {
  return defineModule({
    id: 'about',
    setup(ctx) {
      const ports = createPorts(ctx)
      const locked = (): boolean => {
        try { return (ctx.use('privacy' as keyof Services) as unknown as { locked(): boolean }).locked() } catch { return false }
      }
      ctx.handle(aboutContract, {
        saveDiagnostics: async () => {
          if (locked()) throw new AppError('locked', 'Unlock the app first.')
          const at = ports.now()
          const file = await ports.pickFile(`acai-diagnostico-${new Date(at).toISOString().slice(0, 10)}.txt`)
          if (!file) return { saved: false }
          const text = report({
            at, versions: ports.versions(), modules: ports.modules(), tables: rowCounts(ctx.db),
            settings: shownSettings(ctx.settings.all()), log: await logTail(ctx.paths.logs), who: ports.who,
          })
          try { await writeFile(file, text, 'utf8') } catch (e) {
            // the message of a file error carries the path the person chose
            ctx.log.warn('diagnostics not saved', { code: (e as NodeJS.ErrnoException).code })
            throw new AppError('diagnostics_failed', 'The file could not be saved.')
          }
          ctx.log.info('diagnostics saved')
          return { saved: true }
        },
      })
    },
  })
}
