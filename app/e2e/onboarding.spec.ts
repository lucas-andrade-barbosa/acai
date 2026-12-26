import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from '@playwright/test'
import { expect, test } from './app'

test('a first run walks through the introduction and opens the sample note', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-first-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_ONBOARDING: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  try {
    const page = await app.firstWindow()
    const intro = page.getByRole('dialog')
    await expect(intro.getByRole('heading', { name: 'Boas-vindas ao Açaí' })).toBeVisible()
    // the one thing asked about the person, and it may be left blank
    await intro.getByRole('textbox', { name: 'Seu nome (opcional)' }).fill('Joana')
    await intro.getByRole('button', { name: 'Continuar' }).click()
    await expect(intro.getByRole('status').filter({ hasText: 'Passo 2 de 5: Teste o som' })).toHaveCount(1)
    // recording is off until the person turns it on, here or in settings
    await expect(intro.getByRole('button', { name: 'Testar' })).toBeDisabled()
    await intro.getByRole('switch', { name: 'Gravar com este computador' }).click()
    await intro.getByRole('button', { name: 'Testar' }).click()
    await expect(intro.getByRole('button', { name: 'Parar teste' })).toBeVisible()
    await intro.getByRole('button', { name: 'Parar teste' }).click()
    // it resumes where it stopped
    await page.reload()
    await expect(intro.getByRole('heading', { name: 'Teste o som' })).toBeVisible()
    for (let i = 0; i < 3; i++) await intro.getByRole('button', { name: 'Continuar' }).click()
    // the look for new versions comes turned on, and this is where the person is told
    await expect(intro.getByRole('switch', { name: 'Procurar atualizações automaticamente' })).toBeChecked()
    await page.screenshot({ path: test.info().outputPath('updates-switch.png'), animations: 'disabled' })
    await intro.getByRole('button', { name: 'Abrir a nota de exemplo' }).click()
    await expect(page.getByLabel('Título da nota')).toHaveValue('Exemplo: lançamento do site novo')
    await expect(intro).toHaveCount(0)
    // a real meeting never goes into the sample: recording from it opens a new note
    await page.getByRole('button', { name: 'Gravar', exact: true }).first().click()
    await expect(page.getByLabel('Título da nota')).toHaveValue('')
    await page.getByRole('button', { name: 'Encerrar' }).first().click()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Nova nota' }).or(page.getByLabel('Título da nota')).first()).toBeVisible()
    await expect(intro).toHaveCount(0)
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('button', { name: 'Seu perfil', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Seu nome' })).toHaveValue('Joana')
  } finally {
    await app.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('a first run started by a link shows what the link asked for', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-first-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_ONBOARDING: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR', 'acai://settings/general'], cwd: join(import.meta.dirname, '..'), env })
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'Geral' })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    await app.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('the introduction can be seen again and skipped', async ({ page }) => {
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Primeiros passos' }).click()
  await page.getByRole('button', { name: 'Ver de novo' }).click()
  // a test profile is demo mode: the introduction stays away unless asked for, also after restarting it
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Pular introdução' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('steps aside when something else is asked for', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Primeiros passos' }).click()
  await page.getByRole('button', { name: 'Ver de novo' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  // what the tray, a notification or a link send to show a page
  await electronApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => w.isResizable())!.webContents.send('acai:event', 'app:navigate', { path: '/settings/general' }) })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Geral' })).toBeVisible()
})

test('settings are found by name or by what they do', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  const search = page.getByRole('searchbox', { name: 'Buscar ajustes' })
  const nav = page.getByRole('navigation', { name: 'Configurações' })
  await search.fill('bandeja')
  await expect(nav.getByRole('button')).toHaveText(['Sistema'])
  await search.press('Enter')
  await expect(page.getByRole('heading', { name: 'Sistema' })).toBeVisible()
  // the box keeps its words and the keyboard
  await expect(search).toHaveValue('bandeja')
  await expect(search).toBeFocused()
  // one of three pages of the same feature, the one that talks about it
  await search.fill('senha')
  await search.press('Enter')
  await expect(page.getByRole('heading', { name: 'Bloqueio do app' })).toBeVisible()
  await search.fill('zzzz')
  await expect(nav.getByText('Nada encontrado.')).toBeVisible()
})
