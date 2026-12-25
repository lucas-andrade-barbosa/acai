import { spawn } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { expect, newProfile, removeProfile, test } from './app'

const here = join(import.meta.dirname, '..')
/** Opens the app in `folder` until it ends by itself; its exit code. */
const opened = (folder: string, profile: string): Promise<number | null> => new Promise((resolve, reject) => {
  const binary = createRequire(import.meta.url)('electron') as unknown as string
  const child = spawn(binary, ['.'], { cwd: folder, env: { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile }, stdio: 'ignore' })
  child.once('error', reject)
  child.once('exit', resolve)
})

test('an error nobody caught goes to the log and the app keeps working, also while quitting', async ({ electronApp, page }) => {
  const log = await electronApp.evaluate(({ app }) => {
    setImmediate(() => { throw new Error('words of a note') })
    void Promise.reject(new Error('words of another'))
    app.once('before-quit', () => { setImmediate(() => { throw new RangeError('words said while leaving') }) })
    return app.getPath('userData')
  })
  const written = (): string => readFileSync(join(log, 'logs', 'main.log'), 'utf8')
  await expect.poll(() => written().match(/nobody caught (an error|a failed promise) \(running\)/g)?.sort()).toEqual(['nobody caught a failed promise (running)', 'nobody caught an error (running)'])
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  // the app's own way out, which the fixture waits for
  await electronApp.close()
  expect(written()).toMatch(/nobody caught an error \(quitting\) \{"kind":"RangeError"/)
  expect(written()).not.toContain('words')
})

test('an app that cannot open its folders ends, and its log says so without the path', async () => {
  const profile = newProfile()
  try {
    writeFileSync(join(profile, 'attachments'), 'a file where the folder goes')
    expect(await opened(here, profile)).toBe(1)
    const written = readFileSync(join(profile, 'logs', 'main.log'), 'utf8')
    expect(written).toContain('failed to start {"kind":"Error","code":"EEXIST"')
    expect(written).not.toContain('acai-e2e-')
  } finally { removeProfile(profile) }
})

test('a feature that fails while it loads ends the app the same way', async () => {
  const profile = newProfile(), copy = newProfile()
  try {
    cpSync(join(here, 'out', 'main'), join(copy, 'out', 'main'), { recursive: true })
    cpSync(join(here, 'package.json'), join(copy, 'package.json'))
    writeFileSync(join(copy, 'out', 'main', 'app.js'), "throw new TypeError('words of a note')\n")
    expect(await opened(copy, profile)).toBe(1)
    const written = readFileSync(join(profile, 'logs', 'main.log'), 'utf8')
    expect(written).toContain('failed to start {"kind":"TypeError"')
    expect(written).not.toContain('words')
  } finally { removeProfile(profile); removeProfile(copy) }
})
