// Opens the packaged app once, in fake and quiet mode with a throwaway profile: the first window has to show,
// and asked to quit, the process has to end by itself. Run after `electron-builder`, from anywhere:
//   node app/scripts/smoke-packaged.mjs [path to the program: dist/win-unpacked/Acai.exe, dist/linux-unpacked/acai or Acai.app/Contents/MacOS/Acai]
// Linux without a screen: under xvfb-run
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from '@playwright/test'

const windows = process.platform === 'win32', mac = process.platform === 'darwin'
const built = windows ? '../dist/win-unpacked/Acai.exe' : mac ? '../dist/mac-arm64/Acai.app/Contents/MacOS/Acai' : '../dist/linux-unpacked/acai'
const exe = resolve(process.argv[2] ?? join(import.meta.dirname, built))
const profile = mkdtempSync(join(tmpdir(), 'acai-smoke-'))
const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE

const within = (ms, what, work) => {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: nothing after ${ms / 1000} s`)), ms) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
const log = () => { try { return readFileSync(join(profile, 'logs', 'main.log'), 'utf8') } catch { return '' } }

let app
let child
try {
  // on a Mac, Chromium keeps the key of its cookies in the person's keychain: a test must not touch it
  app = await _electron.launch({ executablePath: exe, args: mac ? ['--use-mock-keychain'] : [], env, timeout: 120_000 })
  child = app.process()
  const page = await app.firstWindow({ timeout: 60_000 })
  // the app's own screen is drawn, not only a window that exists: its sidebar and the heading of the first page
  await page.locator('aside nav').waitFor({ timeout: 60_000 })
  await page.locator('main h1').waitFor({ timeout: 60_000 })
  // a main process that is blocked answers neither of these two calls, so each has its limit
  const seen = await within(30_000, 'asking about the window', app.evaluate(({ app, BrowserWindow }) => ({ packaged: app.isPackaged, visible: BrowserWindow.getAllWindows().some((w) => w.isVisible()) })))
  if (!seen.packaged) throw new Error('this is not a packaged app')
  if (!seen.visible) throw new Error('no window is showing')
  for (const end = Date.now() + 30_000; !/ info \[main\] ready/.test(log());) {
    if (Date.now() > end) throw new Error('starting: not ready after 30 s')
    await new Promise((r) => setTimeout(r, 250))
  }

  const ended = new Promise((done) => child.once('exit', done))
  await within(30_000, 'asking it to quit', app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) }))
  const code = await within(60_000, 'quitting', ended)
  if (code !== 0) throw new Error(`the app ended with code ${code}`)
  // read once it is over, so that what went wrong while stopping counts too
  const broken = log().split('\n').filter((line) => /module failed to start|failed to start|failed to stop/.test(line))
  if (broken.length) throw new Error(`the app did not start or stop whole:\n${broken.join('\n')}`)
  console.log(`ok: ${exe} opened its window and quit by itself`)
} catch (e) {
  console.error(e)
  console.error(log().slice(-4000))
  process.exitCode = 1
} finally {
  // the whole tree: killing the main process alone can leave its helpers holding files of the build
  if (windows) {
    if (child && child.exitCode === null) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'])
  } else if (child) {
    // elsewhere Playwright starts it as the head of its own group, which also holds helpers that outlived it
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* nothing of it is left */ }
  }
  // the profile is left behind if the system still holds a file of it; the runner is thrown away anyway
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* see above */ }
}
