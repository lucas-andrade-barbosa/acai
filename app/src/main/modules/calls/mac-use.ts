import { AppError } from '@shared/contract'
import type { HelperRun } from '../../lib/mac-access'
import type { MicList, MicUser } from './mic-use'

/**
 * The programs that use a microphone now, by their bundle ids. macOS says it to anyone who asks, without a permission; Electron does
 * not ask, so the app's own small program does. Since when is not said: a program counts from the first time it was seen.
 */
export function macMicUsers(run: HelperRun, matter: (app: string) => boolean = () => true, now: () => number = Date.now): () => Promise<MicList> {
  const seen = new Map<string, number>()
  return async () => {
    const { code, out } = await run('mic', 10_000)
    if (code !== 0) throw new AppError(code === 'timeout' ? 'mic_list_timeout' : typeof code === 'number' ? 'mic_list_unreadable' : 'mic_list_failed', 'macOS did not say which programs use the microphone.')
    const apps = new Set(out.split('\n').map((l) => l.trim().toLowerCase()).filter((app) => app && matter(app)))
    for (const app of seen.keys()) if (!apps.has(app)) seen.delete(app)
    const users: MicUser[] = []
    for (const app of apps) {
      if (!seen.has(app)) seen.set(app, now())
      users.push({ app, since: seen.get(app)! })
    }
    return { users, whole: true }
  }
}
