import { execFile } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron, test as base, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { keyLabel } from '../src/shared/accelerator'

export const newProfile = (): string => mkdtempSync(join(tmpdir(), 'acai-e2e-'))
export const removeProfile = (profile: string): void => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
const quits = new WeakMap<ElectronApplication, Promise<void>>()
/** Playwright turns the key store of Linux off, and without one the app saves no key: Electron's own stand-in takes its place. */
export const keepKeys = async (app: ElectronApplication): Promise<void> => {
  if (process.platform === 'linux') await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
}
/** Presses a button that closes its own window, which can be gone before Playwright hears that the press ended. */
export const pressLast = (button: Locator): Promise<void> => button.click().catch((e: unknown) => { if (!/has been closed/.test(String(e))) throw e })
/** Linux has no way to keep a window out of screen sharing. */
export const canHide = process.platform !== 'linux'
/** Starts the built app in fake mode on `profile`. */
export async function launch(profile: string, args: string[] = []): Promise<ElectronApplication> {
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const since = Date.now()
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR', ...args], cwd: join(import.meta.dirname, '..'), env })
  await keepKeys(app)
  const child = app.process()
  // kept for the report of an app that does not close
  const said: string[] = []
  const seen = { quit: false, pipesClosed: false }
  const keep = (data: unknown) => { said.push(...String(data).split('\n').filter(Boolean)); said.splice(0, said.length - 40) }
  child.stderr?.on('data', keep)
  child.once('close', () => { seen.pipesClosed = true })
  quits.set(app, new Promise((resolve) => {
    child.once('exit', () => resolve())
    child.stdout?.on('data', (data) => { keep(data); if (String(data).includes(QUIT)) { seen.quit = true; resolve() } })
  }))
  // the process that was launched may be a shell around the app
  const { pid, exe } = await app.evaluate(({ app, BrowserWindow }, line) => {
    // Playwright's mouse does not go through Windows, and the real one lies still over these windows. When another test's window opens
    // under it, Windows says that the mouse left, with no button held: between a press and its first move, no drag starts
    for (const w of BrowserWindow.getAllWindows()) w.setIgnoreMouseEvents(true)
    app.on('browser-window-created', (_e, w) => w.setIgnoreMouseEvents(true))
    // written at once: what is only queued can wait for as long as the process does
    app.on('quit', () => { process.getBuiltinModule('node:fs').writeSync(1, `${line}\n`) })
    return { pid: process.pid, exe: process.execPath }
  }, QUIT)
  const close = app.close.bind(app)
  app.close = async () => {
    const gone = close()
    let end: NodeJS.Timeout | undefined
    // once the app has closed, or the worker goes, a report still being made stops, and PowerShell with it
    const over = new AbortController()
    const abort = () => over.abort()
    process.once('exit', abort)
    // a quit takes a second or two: past this the test is about to fail with no word of why
    const late = setTimeout(() => void record(app, { pid, exe, since }, seen, said, over.signal), 20_000)
    try {
      await Promise.race([gone, left(app)])
      // everything is saved and closed by now: what is left of the process gets a moment, and is then ended
      end = setTimeout(() => { try { process.kill(pid) } catch { /* gone just now */ } }, 2000)
      await gone
    } finally {
      clearTimeout(end)
      clearTimeout(late)
      over.abort()
      process.off('exit', abort)
    }
  }
  return app
}
const QUIT = '[e2e] the app has quit'

/** A test run's output is public: the person's folders, which carry their name, are written as `~`. */
function tidy(text: string): string {
  const temp = [tmpdir(), realpathSync.native(tmpdir())]
  // the temporary folder can name the home folder in its short form
  const home = [homedir(), ...temp.map((t) => t.split(/[\\/]AppData[\\/]/i)[0]!)]
  // either slash, also doubled as inside JSON; the longer folders first, since one is inside the other
  return [...temp, ...home].sort((a, b) => b.length - a.length)
    .reduce((out, folder) => out.replace(new RegExp(folder.split(/[\\/]+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+'), 'gi'), '~'), text)
}

/** What an app that does not close was doing, written into the test run's own output. Nothing here may hold up the tests. */
async function record(app: ElectronApplication, started: { pid: number; exe: string; since: number }, seen: { quit: boolean; pipesClosed: boolean }, said: string[], signal: AbortSignal): Promise<void> {
  const { pid, exe, since } = started
  const child = app.process()
  const alive = (id: number): boolean => { try { process.kill(id, 0); return true } catch { return false } }
  const print = (...lines: string[]) => console.log(tidy(lines.join('\n')))
  const first = `[e2e] the app has not closed 20 s after being asked: it said it quit: ${seen.quit}; process ${pid} alive: ${alive(pid)};`
    + ` launched process ${child.pid} exit code: ${child.exitCode}; its pipes closed: ${seen.pipesClosed}`
  // no answer means the main process is blocked, for instance by a box that waits for a click
  let timer: NodeJS.Timeout | undefined
  const answers = await Promise.race([
    app.evaluate(({ app, BrowserWindow }) => `yes, ready: ${app.isReady()}, windows: ${BrowserWindow.getAllWindows().length}`).catch((e: unknown) => `it cannot be asked (${String(e).split('\n')[0]})`),
    new Promise<string>((resolve) => { timer = setTimeout(resolve, 3000, 'no, not within 3 s') }),
  ])
  clearTimeout(timer)
  if (signal.aborted) return
  // said before the processes are listed, which can take long on a machine that is struggling
  print(first, `[e2e] does the main process answer: ${answers}`, '[e2e] the last it wrote:', ...said.slice(-25))
  if (process.platform !== 'win32') return
  try {
    // Windows gives a number again once its process has gone: only this app's own file, started since the launch, is named
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter 'ProcessId=${pid} or ParentProcessId=${pid}' | Where-Object { $_.ExecutablePath -eq $env:ACAI_E2E_EXE -and ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() -ge ${since} } | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; '{0} {1} parent={2} type={3} threads={4} cpu={5} window={6}' -f $_.ProcessId, $_.Name, $_.ParentProcessId, ([regex]::Match([string]$_.CommandLine, '--type=(\S+)').Groups[1].Value), $_.ThreadCount, $p.CPU, $p.MainWindowTitle }`
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 25_000, signal, env: { ...process.env, ACAI_E2E_EXE: exe } })
    if (signal.aborted) return
    print(`[e2e] the processes of the app that did not close (${pid}):`, stdout.trim() || 'none left')
  } catch (e) { if (!signal.aborted) print(`[e2e] the processes could not be listed: ${String(e).split('\n')[0]}`) }
}

/**
 * Resolves when the app has left by itself: everything is saved, the database and the windows are closed. Its process can stay for
 * a minute after that when the disk is slow, which nobody sees, since the app can be opened again meanwhile. Call before asking it to leave.
 */
export const left = (app: ElectronApplication): Promise<void> => quits.get(app)!

export const mac = process.platform === 'darwin'
/** A combination written as the app keeps it (`Ctrl+Shift+N`), as this system's screens name it. It is pressed with `ControlOrMeta`. */
export const keys = (combo: string): string => keyLabel(combo, mac)
/** What moves the caret in a text: macOS does not move it with Home and End, and uses Cmd and Option with the arrows. */
export const CARET = mac
  ? { lineStart: 'Meta+ArrowLeft', lineEnd: 'Meta+ArrowRight', textStart: 'Meta+ArrowUp', textEnd: 'Meta+ArrowDown', selectWordLeft: 'Alt+Shift+ArrowLeft' }
  : { lineStart: 'Home', lineEnd: 'End', textStart: 'Control+Home', textEnd: 'Control+End', selectWordLeft: 'Control+Shift+ArrowLeft' }
/** Replace in a note: on a Mac, Cmd+H hides the app. */
export const REPLACE = mac ? 'Meta+Alt+f' : 'Control+h'

/** Waits for the app to be drawn. Windows and Linux draw their own window buttons; on a Mac the system does, so another one is looked for. */
export const drawn = (page: Page): Promise<void> => page.getByRole('button', { name: mac ? 'Nova nota' : 'Maximizar' }).first().waitFor({ timeout: 45_000 })

/** Starts the built app in fake mode on an empty profile. */
export const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  electronApp: async ({}, use) => {
    const profile = newProfile()
    const app = await launch(profile)
    await use(app)
    // a test may have closed it already
    await app.close().catch(() => {})
    removeProfile(profile)
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow()
    // until the app knows it is not locked, the lock screen covers it, with window buttons of its own
    await drawn(page)
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    // the pictures some tests take in both themes ask for them as the computer's own
    if (process.env.SHOTS) await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'app.theme', value: 'system' }))
    await use(page)
  },
})
export { expect } from '@playwright/test'
