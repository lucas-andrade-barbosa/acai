import { expect, test } from './app'
import { shots } from './shots'

test('a template is picked from the "/" menu and offered for writing', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await text.click()
  await page.keyboard.type('orçamento de 9.500 reais, contrato até sexta')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  await expect(page.getByRole('option', { name: 'Modelo: Reunião de equipe' })).toBeAttached()
  await page.keyboard.type('equipe')
  await expect(page.getByRole('option')).toHaveCount(1)
  await shots(electronApp, page, 'slash-template')
  await page.keyboard.press('Enter')

  await expect(page.getByRole('status').filter({ hasText: 'Reunião de equipe' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Opções das notas da IA/ })).toHaveAccessibleName(/Reunião de equipe, escolhido por você/)
  // nothing was written, and what was typed to find the template is gone
  await expect(page.getByRole('tab', { name: 'Notas da IA' })).toHaveCount(0)
  await expect(text).not.toContainText('equipe')
  await shots(electronApp, page, 'slash-chosen')
  await page.getByRole('button', { name: 'Escrever agora' }).click()
  await expect(page.getByRole('tab', { name: 'Notas da IA' })).toBeVisible()
})
