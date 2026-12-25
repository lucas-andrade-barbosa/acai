import { expect, test } from './app'
import { shots } from './shots'

test('suggests a template from the title, and takes yes or no', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const title = page.getByLabel('Título da nota')
  await title.fill('Entrevista com a candidata')
  await title.press('Enter')
  const card = page.getByRole('group', { name: 'Sugestão de modelo: Entrevista de emprego' })
  await expect(card).toContainText('por causa do título da reunião')
  await shots(electronApp, page, 'suggestion')
  await card.getByRole('button', { name: 'Usar este modelo' }).click()
  await expect(card).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Entrevista de emprego' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Notas da IA' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await title.fill('Daily')
  await title.press('Enter')
  await page.getByRole('button', { name: 'Não sugerir nesta nota' }).click()
  await expect(page.getByRole('group', { name: /^Sugestão de modelo/ })).toHaveCount(0)
})
