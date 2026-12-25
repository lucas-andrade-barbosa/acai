import type { ElectronApplication, Page } from '@playwright/test'
import { expect, launch, newProfile, removeProfile, test } from './app'
import { shots } from './shots'

/** A first run on `profile`; `pace` is how long each of the twenty pieces of the invented model takes. */
async function first(profile: string, pace: number): Promise<{ app: ElectronApplication; page: Page }> {
  const before = { ...process.env }
  Object.assign(process.env, { ACAI_ONBOARDING: '1', ACAI_FAKE_DOWNLOAD_MS: String(pace) })
  try { const app = await launch(profile); return { app, page: await app.firstWindow() } } finally {
    for (const key of ['ACAI_ONBOARDING', 'ACAI_FAKE_DOWNLOAD_MS']) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]
  }
}
const settings = async (page: Page) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('main').getByRole('button', { name: 'Transcrição', exact: true }).click()
}

test('a first run gets the model for this computer by itself, and goes on with it after a restart', async () => {
  const profile = newProfile()
  let { app, page } = await first(profile, 3000)
  try {
    const intro = page.getByRole('dialog')
    await intro.getByRole('button', { name: 'Continuar' }).click()
    // a statement, not a question
    await expect(intro.getByText('O Açaí escolheu o modelo Equilibrado para este computador e está baixando.')).toBeVisible()
    await expect(intro.getByRole('progressbar', { name: 'Equilibrado' })).toBeVisible()
    await expect(intro.getByRole('button', { name: 'Baixar' })).toHaveCount(0)
    await expect(intro.getByRole('button', { name: 'Continuar' })).toBeEnabled()
    await shots(app, page, 'onboarding')
    await intro.getByRole('button', { name: 'Escolher outro' }).click()
    await expect(intro.getByRole('group', { name: 'Equilibrado' })).toContainText('Escolhido para este computador')
    await expect(intro.getByRole('group', { name: 'Leve' }).getByRole('button', { name: 'Baixar' })).toBeVisible()
    await shots(app, page, 'onboarding-others')
    await intro.getByRole('button', { name: 'Pular introdução' }).click()
    await settings(page)
    const model = page.getByRole('group', { name: 'Equilibrado' })
    await expect(model.getByRole('progressbar')).toBeVisible()
    await expect.poll(async () => Number(await model.getByRole('progressbar').getAttribute('aria-valuenow'))).toBeGreaterThan(0)
    await expect(page.getByText('O Açaí escolheu o modelo que funciona bem nele.')).toBeVisible()
    await shots(app, page, 'settings-getting')

    await app.close();
    ({ app, page } = await first(profile, 20))
    await settings(page)
    const now = page.getByRole('group', { name: 'Equilibrado' })
    await expect(now.getByText('Em uso')).toBeVisible({ timeout: 15_000 })
    await expect(now).toContainText('Escolhido para este computador')
    await expect(page.getByRole('button', { name: 'Testar' })).toBeEnabled()
    // nothing was asked and nothing popped up
    await expect(page.getByText('Modelo pronto para usar')).toHaveCount(0)
    await shots(app, page, 'settings-ready')
  } finally { await app.close(); removeProfile(profile) }
})

test('someone whose chosen model fell behind is told under the note, and switches with one button', async ({ page, electronApp }) => {
  const set = (key: string, value: unknown) => page.evaluate(([k, v]) => window.acai.invoke('app.setSetting', { key: k, value: v }), [key, value] as const)
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
  const told = page.getByRole('note').filter({ hasText: 'O modelo Equilibrado ficou lento neste computador' })
  await expect(told).toHaveCount(0)
  await set('speech.model', 'balanced')
  await set('speech.behind', { model: 'balanced', told: false })
  await expect(told).toBeVisible()
  await shots(electronApp, page, 'slow-model')
  await told.getByRole('button', { name: 'Fechar' }).click()
  await expect(told).toHaveCount(0)
  await set('speech.behind', { model: 'balanced', told: false })
  await told.getByRole('button', { name: 'Usar o Leve' }).click()
  await expect(told).toHaveCount(0)
  await settings(page)
  await expect(page.getByRole('group', { name: 'Leve' }).getByText('Em uso')).toBeVisible()
})

test('a cancelled download stays cancelled after a restart, and another model can be chosen', async () => {
  const profile = newProfile()
  let { app, page } = await first(profile, 3000)
  try {
    await page.getByRole('dialog').getByRole('button', { name: 'Pular introdução' }).click()
    await settings(page)
    await page.getByRole('group', { name: 'Equilibrado' }).getByRole('button', { name: 'Cancelar' }).click()
    await expect(page.getByRole('group', { name: 'Equilibrado' }).getByRole('button', { name: 'Baixar' })).toBeVisible()
    await app.close();
    ({ app, page } = await first(profile, 5))
    await settings(page)
    // long enough for the whole of it to arrive
    await page.waitForTimeout(1000)
    await expect(page.getByRole('main').getByRole('button', { name: 'Baixar' })).toHaveCount(3)
    await expect(page.getByRole('button', { name: 'Testar' })).toBeDisabled()
    await page.getByRole('group', { name: 'Leve' }).getByRole('button', { name: 'Baixar' }).click()
    await expect(page.getByRole('group', { name: 'Leve' }).getByText('Em uso')).toBeVisible()
    await expect(page.getByText('Escolhido para este computador')).toHaveCount(0)
  } finally { await app.close(); removeProfile(profile) }
})
