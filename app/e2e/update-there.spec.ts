import { expect, test } from './app'

/** Demo mode: the CRM is a stand-in inside the app; nothing leaves the computer. */
test('brings a CRM record up to date only after showing both texts', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  const card = page.getByRole('listitem', { name: 'HubSpot' })
  await card.getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar HubSpot' })
  await connect.getByLabel('Token de acesso do app privado').fill('pat-demonstracao')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(card.getByText('HubSpot 123456')).toBeVisible()

  // a meeting from the demo calendar brings people, whom a CRM needs
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Calendário' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(page.getByRole('button', { name: /Remover/ })).toBeVisible()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: /Kickoff do projeto Aurora/ }).first().click()

  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  const share = page.getByRole('dialog', { name: 'Enviar para…' })
  await expect(share.getByRole('region', { name: 'Prévia do conteúdo' })).toContainText('Kickoff do projeto Aurora')
  await share.getByRole('button', { name: 'Enviar', exact: true }).click()
  await expect(share).toBeHidden()

  await page.getByLabel('Título da nota').fill('Kickoff Aurora: prazo novo')
  await page.getByLabel('Título da nota').blur()
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('tab', { name: 'Histórico' }).click()
  const row = page.getByRole('listitem').filter({ hasText: 'Kickoff Aurora: prazo novo' })
  await row.getByRole('button', { name: 'Atualizar lá…' }).click()

  const dialog = page.getByRole('dialog', { name: 'Atualizar no HubSpot' })
  await expect(dialog.getByText('será atualizado')).toBeVisible()
  await expect(dialog.getByText('Vai ficar')).toBeVisible()
  await expect(dialog.getByText('Kickoff Aurora: prazo novo')).toBeVisible()
  if (process.env.SHOTS) for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
    await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${process.env.SHOTS}/update-${scheme}-${width}.png` })
  }
  await dialog.getByRole('button', { name: 'Atualizar lá' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('listitem').filter({ hasText: 'atualização' }).getByText('Enviado')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Atualizar lá…' })).toHaveCount(0)

  // the app is made to answer as it would for a failed update whose note changed: trying again must not open a new send
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<{ value?: unknown }>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => {
      if (channel === 'connectors.retry') return { ok: false, error: { code: 'preview_changed', message: 'changed' } }
      const answer = await real(event, channel, input)
      if (channel !== 'connectors.history') return answer
      // `updates` points at the send that holds the record, which here is this one
      return { ...answer, value: (answer.value as { id: string; isUpdate: boolean }[]).map((d) => (d.isUpdate ? { ...d, status: 'failed', updates: d.id } : d)) }
    })
  })
  await page.getByRole('tab', { name: 'Conectados' }).click()
  await page.getByRole('tab', { name: 'Histórico' }).click()
  await page.getByRole('listitem').filter({ hasText: 'atualização' }).getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByRole('dialog', { name: 'Atualizar no HubSpot' })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Enviar para…' })).toHaveCount(0)
})
