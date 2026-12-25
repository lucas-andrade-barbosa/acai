import { expect, test } from './app'

test('picks free times from the home page and copies only times', async ({ page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Horários livres' }).press('Enter')
  const panel = page.getByRole('dialog')
  const text = panel.getByRole('region', { name: 'Texto que será copiado' })
  // every day, so the run does not depend on the day of the week
  await panel.getByText('Horário de trabalho').click()
  const off = panel.getByRole('group', { name: 'Dias de trabalho' }).getByRole('button', { pressed: false })
  while (await off.count()) await off.first().click()
  await expect(text).toContainText('Horários possíveis')
  await expect(text).not.toContainText('Aurora')
  await expect(text).not.toContainText('Revisão')
  const boxes = panel.getByRole('checkbox', { checked: true })
  const before = await boxes.count()
  await boxes.first().press('Space')
  await expect(boxes).toHaveCount(before - 1)
  await panel.getByRole('button', { name: 'Copiar' }).click()
  await expect(page.getByText('Copiado', { exact: true })).toBeVisible()
})
