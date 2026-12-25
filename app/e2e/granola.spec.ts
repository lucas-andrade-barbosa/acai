import { expect, test } from './app'

test('brings the chosen notes with the person’s key, and not twice', async ({ page }) => {
  const openPage = async () => {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('button', { name: 'Importar e exportar' }).click()
    await page.getByRole('button', { name: 'Ver notas…' }).click()
  }
  const dialog = page.getByRole('dialog', { name: 'Trazer notas do Granola' })

  await openPage()
  await dialog.getByLabel('Chave da API do Granola').fill('nao-e-uma-chave')
  await dialog.getByRole('button', { name: 'Listar notas' }).click()
  await expect(dialog.getByRole('alert')).toContainText('não aceitou esta chave')
  await dialog.getByLabel('Chave da API do Granola').fill('grn_demo')
  await dialog.getByRole('button', { name: 'Listar notas' }).click()
  await expect(dialog.getByRole('button', { name: 'Importar 2 notas' })).toBeVisible()
  await dialog.getByRole('checkbox', { name: /Retrospectiva de março/ }).uncheck()
  await dialog.getByRole('button', { name: 'Importar 1 nota' }).click()
  await expect(page.getByRole('region', { name: 'Importar' }).getByText('1 nota importada')).toBeVisible()

  // the key stays, and what came is marked
  await page.getByRole('button', { name: 'Ver notas…' }).click()
  await expect(dialog.getByRole('checkbox', { name: /Alinhamento do projeto Aurora/ })).toBeDisabled()
  await expect(dialog.getByText('já está aqui')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Importar 1 nota' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Esquecer a chave' }).click()
  await expect(dialog.getByLabel('Chave da API do Granola')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancelar' }).click()

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: /Alinhamento do projeto Aurora/ }).click()
  await expect(page.getByText('Começar em abril')).toBeVisible()
})

test('reaches the notes one list does not hold, and says which came without a transcript', async ({ electronApp, page }) => {
  // the app is made to answer as for an account with more notes than a list holds, and transcripts closed to the API
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    const row = (n: number, title: string) => ({ id: `not_Listed000000${n}`, title, createdAt: Date.UTC(2026, 2, 10 - n), owner: 'Você', imported: false, incomplete: false, similar: false })
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: { before?: string }) => {
      if (channel === 'transfer.granolaStatus') return { ok: true, value: { saved: true } }
      if (channel === 'transfer.granolaList') return { ok: true, value: input.before ? { notes: [row(1, 'Mais nova'), row(2, 'Mais antiga')], truncated: false } : { notes: [row(1, 'Mais nova')], truncated: true } }
      if (channel === 'transfer.granolaImport') return { ok: true, value: { imported: 2, skipped: [], failed: [], noTranscript: ['Mais antiga'] } }
      return real(event, channel, input)
    })
  })
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Importar e exportar' }).click()
  await page.getByRole('button', { name: 'Ver notas…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Trazer notas do Granola' })
  await dialog.getByRole('button', { name: 'Mostrar mais antigas' }).click()
  await expect(dialog.getByRole('checkbox', { name: /Mais antiga/ })).toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Mostrar mais antigas' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Importar 2 notas' }).click()
  const result = page.getByRole('region', { name: 'Importar' })
  await expect(result.getByText('1 nota veio sem a transcrição')).toBeVisible()
  await expect(result.getByText('Mais antiga')).toBeVisible()
})
