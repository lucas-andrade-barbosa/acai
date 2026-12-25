import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication } from '@playwright/test'
import { expect, test } from './app'

const cwd = join(import.meta.dirname, '..')
const heading = (name: string) => ({ name, level: 1 }) as const

/** what Electron does when the system opens a link while the app is running */
const hand = (app: ElectronApplication, link: string) => app.evaluate(({ app }, url) => { app.emit('second-instance', {}, ['acai.exe', url], '') }, link)

test('follows links while running, and only the known ones', async ({ electronApp, page }) => {
  await expect(page.getByRole('button', { name: 'Nova nota' })).toBeVisible()
  await hand(electronApp, 'acai://settings/shortcuts')
  await expect(page.getByRole('heading', heading('Atalhos'))).toBeVisible()
  await hand(electronApp, 'acai://delete-everything')
  await hand(electronApp, 'acai://new?title=Injetado')
  await expect(page.getByRole('heading', heading('Atalhos'))).toBeVisible()
  // a new note is asked about first, and a test run has nobody to say yes
  await hand(electronApp, 'acai://new')
  await hand(electronApp, 'acai://home')
  await expect(page.getByRole('button', { name: 'Nova nota' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Sem título/ })).toHaveCount(0)
})

test('takes a link from a second launch of the app', async ({ electronApp, page }) => {
  await expect(page.getByRole('button', { name: 'Nova nota' })).toBeVisible()
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const binary = createRequire(import.meta.url)('electron') as unknown as string
  const second = spawn(binary, ['.', 'acai://settings/about'], { cwd, env: { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile }, stdio: 'ignore' })
  try {
    await expect(page.getByRole('heading', heading('Sobre'))).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => second.exitCode, { timeout: 20_000 }).toBe(0)
  } finally { second.kill() }
})

test('follows the link the app was started with', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR', 'acai://settings/shortcuts'], cwd, env })
  try {
    await expect((await app.firstWindow()).getByRole('heading', heading('Atalhos'))).toBeVisible()
  } finally {
    await app.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})
