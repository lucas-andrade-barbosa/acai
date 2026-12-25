import { join } from 'node:path'
import { uptime } from 'node:os'
import { app, clipboard, Notification, powerMonitor } from 'electron'
import { quiet } from '../../core/window'
import { knowsMicUsers, macHelper, macVersion } from '../../lib/mac-access'
import { callsModule } from './calls'
import { cardWindow } from './card'
import { macMicUsers } from './mac-use'
import { micUsers, type MicList, type MicUser } from './mic-use'
import { linuxMicUsers } from './mic-use-linux'
import { nameOf } from './watch'

/** what the demo and the tests pretend is using the microphone */
const pretended = (): MicUser[] => (globalThis as { acaiMicUsers?: MicUser[] }).acaiMicUsers ?? []

/** a test can pretend that recording was never turned on; the invented sound needs no permission otherwise */
const neverOn = (): boolean => (globalThis as { acaiRecordingOff?: boolean }).acaiRecordingOff === true

const matters = (app: string): boolean => nameOf(app) !== null

/** who uses the microphone, asked of each system in its own way */
function users(resources: string): () => Promise<MicList> {
  if (process.platform === 'win32') return () => micUsers(undefined, matters)
  if (process.platform === 'darwin') return macMicUsers(macHelper(resources), matters)
  if (process.platform !== 'linux') return async () => ({ users: [], whole: true })
  const ask = linuxMicUsers()
  return () => ask(matters)
}

export default callsModule(({ fake, paths, settings }) => ({
  users: fake ? async () => ({ users: pretended(), whole: true }) : users(paths.resources),
  never: !fake && process.platform === 'darwin' && !knowsMicUsers(macVersion()),
  ask({ title, body, silent, actions, no, open }) {
    // a test run puts nothing on the person's screen
    if (quiet || !Notification.isSupported()) return () => undefined
    const n = new Notification({ title, body, silent, icon: join(paths.resources, 'icons', 'icon.png'), actions: actions.map((a) => ({ type: 'button', text: a.label })), timeoutType: 'never' })
    let used = false
    n.on('action', (e) => { used = true; actions[e.actionIndex]?.run() })
    n.on('click', () => { used = true; open() })
    // only the person closing it is an answer; it also closes after a click, and when the app takes it back
    n.on('close', (e) => { if (!used && e.reason === 'userCanceled') no() })
    n.show()
    return () => n.close()
  },
  card: cardWindow(),
  resting: () => powerMonitor.getSystemIdleTime() > 180,
  reader: () => app.accessibilitySupportEnabled,
  off: () => (!fake || neverOn()) && !settings.get<boolean>('recording.enabled'),
  copy: (text) => clipboard.writeText(text),
  locale: () => app.getLocale(),
  bootedAt: () => fake ? 0 : Date.now() - uptime() * 1000,
  now: () => Date.now(),
  times: fake
    // the invented conversation never falls silent
    ? { everyMs: 300, slowMs: 3000, sureMs: 500, awayMs: 1000, silentMs: 5000 }
    : { everyMs: 3000, calmMs: 5000, restMs: 15_000, slowMs: 5 * 60_000, sureMs: 4000, browserMs: 6000, messagesMs: 15_000, againMs: 60_000, awayMs: 3 * 60_000, silentMs: 2 * 60_000 },
}))
