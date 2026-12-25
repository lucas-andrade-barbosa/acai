import { expect, test } from './app'
import { connectToCreate } from './calendar-account'

/** Demo mode: the event is kept inside the app; nothing leaves the computer. */
test('creates an event only after showing what will be created', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Calendário' }).click()
  await connectToCreate(page)

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  const dialog = page.getByRole('dialog', { name: 'Novo evento' })
  await dialog.getByLabel('Título').fill('Retorno com o cliente')
  await expect(dialog.getByRole('status')).toContainText('Ninguém é convidado.')
  await dialog.getByLabel('Convidados').fill('ana')
  await expect(dialog.getByRole('alert')).toContainText('Não dá para convidar ana.')
  await expect(dialog.getByRole('button', { name: /Criar/ })).toBeDisabled()
  await dialog.getByLabel('Convidados').fill('ana@exemplo.com.br')
  await expect(dialog.getByRole('status')).toContainText('Convites serão enviados por e-mail para: ana@exemplo.com.br.')
  // the date in words, in the app's language
  await expect(dialog.getByText(/-feira, .+ de \d{4}|^(sábado|domingo), .+ de \d{4}/)).toBeVisible()
  await expect(dialog.getByText(/^Horários no fuso deste computador: .+\(GMT/)).toBeVisible()

  if (process.env.SHOTS) for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
    await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${process.env.SHOTS}/event-${scheme}-${width}.png` })
  }
  await dialog.getByRole('button', { name: 'Criar e enviar convites' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('region', { name: 'A seguir' }).getByText('Retorno com o cliente')).toBeVisible()
})
