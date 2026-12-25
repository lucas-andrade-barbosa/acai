import { execFile, spawnSync } from 'node:child_process'

/**
 * Whether this desktop shows tray icons. GNOME does only with an extension, which the person can switch on and off, and which
 * GNOME itself switches off while the screen is locked: the answer can change at any time.
 */
const NAME = 'org.kde.StatusNotifierWatcher', PATH = '/StatusNotifierWatcher', PROPERTY = 'IsStatusNotifierHostRegistered'
/** The programs that can ask, one of which nearly every desktop has. Only one that is not installed passes the question on. */
const TOOLS: [string, string[]][] = [
  ['gdbus', ['call', '--session', '--dest', NAME, '--object-path', PATH, '--method', 'org.freedesktop.DBus.Properties.Get', NAME, PROPERTY]],
  ['busctl', ['--user', 'get-property', NAME, PATH, NAME, PROPERTY]],
  ['dbus-send', ['--session', '--print-reply', `--dest=${NAME}`, PATH, 'org.freedesktop.DBus.Properties.Get', `string:${NAME}`, `string:${PROPERTY}`]],
]
const WAIT_MS = 1500

/** What a program answered: its text, empty when it failed; `missing` when it is not installed; `late` when it took too long. */
export type Reply = { text: string } | 'missing' | 'late'
const replyOf = (error: Error | null | undefined, late: boolean, text: string): Reply =>
  (late ? 'late' : (error as { code?: unknown } | null)?.code === 'ENOENT' ? 'missing' : { text: error ? '' : text })

export interface Asker {
  ask(tool: string, args: string[]): Promise<Reply>
  /** holds the app up for the answer, for when the window is being closed */
  askNow(tool: string, args: string[]): Reply
}
export const systemAsker: Asker = {
  ask: (tool, args) => new Promise((resolve) => {
    execFile(tool, args, { timeout: WAIT_MS, encoding: 'utf8' }, (error, out) => resolve(replyOf(error, !!error?.killed, out)))
  }),
  askNow(tool, args) {
    const { error, status, stdout } = spawnSync(tool, args, { timeout: WAIT_MS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return replyOf(error, (error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT', status === 0 ? stdout : '')
  },
}

export interface TrayWatch {
  /** asked again now */
  shown(): boolean
  /** looks again, without holding anything up */
  look(): Promise<boolean>
  /** right after signing in the desktop may still be loading: gives it a while before the answer is no */
  settle(): Promise<boolean>
  stop(): void
}

export function trayWatch(asker: Asker, changed: (shown: boolean) => void, { every = 30_000, tries = 20, pause = 1000 } = {}): TrayWatch {
  // until the first answer nothing is said to be missing
  let last = true
  let stopped = false
  const learn = (reply: Reply): boolean => {
    // a computer too busy to answer says nothing about the tray
    const now = reply === 'late' ? last : reply !== 'missing' && /\btrue\b/.test(reply.text)
    if (now !== last && !stopped) { last = now; changed(now) }
    return now
  }
  const look = async (): Promise<boolean> => {
    let reply: Reply = 'missing'
    for (const [tool, args] of TOOLS) if ((reply = await asker.ask(tool, args)) !== 'missing') break
    return learn(reply)
  }
  const timer = setInterval(() => void look(), every)
  timer.unref()
  void look()
  return {
    look,
    shown() {
      let reply: Reply = 'missing'
      for (const [tool, args] of TOOLS) if ((reply = asker.askNow(tool, args)) !== 'missing') break
      return learn(reply)
    },
    async settle() {
      for (let i = 0; i < tries && !stopped; i++) {
        if (await look()) return true
        await new Promise((r) => setTimeout(r, pause))
      }
      return stopped || last
    },
    stop() { stopped = true; clearInterval(timer) },
  }
}
