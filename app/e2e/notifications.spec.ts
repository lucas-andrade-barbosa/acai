import { expect, test } from './app'

test('notification settings: switches, quiet hours and a test', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Avisos' }).click()
  await expect(page.getByRole('switch', { name: 'Uma reunião estiver para começar' })).toBeChecked()
  await page.getByRole('switch', { name: 'Não avisar em um horário' }).click()
  await page.getByLabel('Das').fill('21:30')
  await expect(page.getByLabel('Até')).toHaveValue('07:00')
  // a test run shows nothing on screen, and says so
  await page.getByRole('button', { name: 'Enviar um aviso de teste' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'O sistema não permite avisos agora.' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Nova nota' }).or(page.getByRole('button', { name: 'Configurações' })).first()).toBeVisible()
})
