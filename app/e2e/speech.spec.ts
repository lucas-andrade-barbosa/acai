import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from '@playwright/test'
import { expect, test } from './app'

test('downloads a model, chooses who transcribes and tries it out', async ({ page }) => {
  const open = async () => {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('main').getByRole('button', { name: 'Transcrição', exact: true }).click()
  }
  await open()
  await expect(page.getByRole('button', { name: 'Testar' })).toBeDisabled()

  // a download can be given up and started again
  const model = page.getByRole('group', { name: 'Preciso' })
  await model.getByRole('button', { name: 'Baixar' }).click()
  await expect(model.getByRole('progressbar')).toBeVisible()
  await model.getByRole('button', { name: 'Cancelar' }).click()
  await model.getByRole('button', { name: 'Baixar' }).click()
  await expect(model.getByText('Em uso')).toBeVisible({ timeout: 15_000 })

  // several, with the keyboard; this computer's models take one, and the page says so
  const languages = page.getByRole('combobox', { name: 'Idiomas' })
  await expect(languages).toContainText('Descobrir sozinho')
  await languages.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: 'Português' })).toBeVisible()
  await page.getByRole('option', { name: 'Português' }).click()
  await expect(page.getByText('aceitam um idioma só')).toHaveCount(0)
  // Enter takes the option that is marked, and a pointer that leaves the list takes the mark along. Windows reports
  // that when another test opens its window under the computer's own pointer: then go to the option again
  const english = page.getByRole('option', { name: 'Inglês' })
  await expect(async () => {
    if (await english.getAttribute('aria-selected') !== 'true') { await english.focus(); await page.keyboard.press('Enter') }
    await expect(english).toHaveAttribute('aria-selected', 'true', { timeout: 1000 })
  }).toPass({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect(languages).toContainText('Português, Inglês')
  await expect(page.getByText('aceitam um idioma só')).toBeVisible()
  await page.getByRole('textbox', { name: 'Nomes e termos' }).fill('Marina Prado\nAcme, Acme\n')
  await page.getByRole('button', { name: 'Testar' }).click()
  await expect(page.getByText('Vamos começar pela proposta')).toBeVisible()
  await page.getByRole('button', { name: 'Parar teste' }).click()
  await expect(page.getByRole('button', { name: 'Testar' })).toBeEnabled()

  // a service needs its key, which is never shown again
  await page.getByRole('combobox', { name: 'Quem transcreve' }).click()
  await page.getByRole('option', { name: 'Deepgram' }).click()
  await expect(page.getByRole('button', { name: 'Testar' })).toBeDisabled()
  await page.getByLabel('Chave de acesso').fill('invented-key')
  await page.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.getByRole('button', { name: 'Esquecer' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Testar' })).toBeEnabled()
  await expect(page.getByLabel('Chave de acesso')).toHaveValue('')

  await page.reload()
  await open()
  await expect(page.getByRole('combobox', { name: 'Quem transcreve' })).toContainText('Deepgram')
  await expect(page.getByRole('combobox', { name: 'Idiomas' })).toContainText('Português, Inglês')
  await expect(page.getByText('A Deepgram dá preferência aos idiomas marcados.')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Nomes e termos' })).toHaveValue('Marina Prado\nAcme')
})

// outside the demo, but nothing is opened: without a model the recording ends before it reaches the microphone
test('leads to the settings when there is nothing to transcribe with', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  delete env.ACAI_FAKE
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  try {
    const page = await app.firstWindow()
    // where the speech program is in place, the app starts getting a model by itself: here it is told not to, before anything arrives
    await page.evaluate(async () => { for (const id of ['light', 'balanced', 'precise']) await window.acai.invoke('transcribe.cancelDownload', { id }) })
    // outside the demo, a new profile starts with the introduction
    await page.getByRole('button', { name: 'Pular introdução' }).click()
    await page.getByRole('button', { name: 'Nova nota' }).click()
    await page.getByRole('button', { name: 'Gravar' }).click()
    await page.getByRole('button', { name: 'Configurar' }).click()
    await expect(page.getByRole('heading', { name: 'Transcrição' })).toBeVisible()
  } finally {
    await app.close()
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* left for the system to clean */ }
  }
})

test('tells several people at one microphone apart, once that is turned on', async ({ page }) => {
  const settings = async () => {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('main').getByRole('button', { name: 'Transcrição', exact: true }).click()
  }
  const room = page.getByRole('switch', { name: 'Várias pessoas neste microfone' })
  await settings()
  await expect(page.getByRole('combobox', { name: 'Quem transcreve' })).toBeVisible()
  await expect(room).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Quem transcreve' }).click()
  await page.getByRole('option', { name: 'Deepgram' }).click()
  await expect(room).not.toBeChecked()
  await room.click()
  await expect(room).toBeChecked()
  for (const theme of ['light', 'dark']) for (const width of [1200, 700]) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await page.setViewportSize({ width, height: 820 })
    await page.screenshot({ path: test.info().outputPath(`room-${theme}-${width}.png`), animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1200, height: 820 })
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'profile.name', value: 'Rita Lopes' }))

  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  const log = page.getByRole('log', { name: 'Transcrição' })
  await expect(log.getByRole('article', { name: /^Pessoa 1/ }).first()).toContainText('Vamos começar pela proposta do novo site.')
  await expect(log.getByRole('article', { name: /^Pessoa 2/ }).first()).toContainText('Quem cuida da revisão dos textos?', { timeout: 20_000 })
  await expect(log.getByRole('article', { name: /^Eu/ })).toHaveCount(0)
  await log.getByRole('button', { name: 'Pessoa 1' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Rita Lopes' }).click()
  await expect(log.getByRole('article', { name: /^Rita Lopes/ }).first()).toContainText('Vamos começar')
  await expect(log.getByRole('article', { name: /^Pessoa 2/ }).first()).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('voices.png') })
})
