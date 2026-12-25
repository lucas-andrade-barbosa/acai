import type { Page } from '@playwright/test'
import { expect } from './app'

/** From the calendar's settings: connects the demo calendar, which only reads, and allows creating events the first time one is wanted. Ends on the home screen. */
export async function connectToCreate(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(page.getByRole('switch', { name: 'Mostrar Trabalho (demonstração)' })).toBeVisible()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  const dialog = page.getByRole('dialog', { name: 'Novo evento' })
  await expect(dialog.getByText(/precisa da sua permissão/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Criar evento' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Continuar com Google' }).click()
  await expect(dialog.getByRole('button', { name: 'Criar evento' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancelar' }).click()
  await expect(dialog).toBeHidden()
}
