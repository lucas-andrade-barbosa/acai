import { join } from 'node:path'
import { expect, test } from './app'

/** Demo mode: Notion answers from a stand-in, so nothing leaves the computer. */
test('makes a Notion database item after showing each property', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('listitem', { name: 'Notion' }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Notion' })
  await connect.getByLabel('Token de acesso do Notion').fill('ntn_demonstracao')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByLabel('Título da nota').fill('Planejamento do trimestre')
  await page.getByLabel('Título da nota').blur()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  const share = page.getByRole('dialog', { name: 'Enviar para…' })
  await share.getByRole('combobox', { name: 'Destino' }).click()
  await page.getByRole('option', { name: /Criar item em um banco de dados/ }).click()
  const preview = share.getByRole('region', { name: 'Prévia do conteúdo' })
  await expect(preview).toContainText('Escolha um banco de dados')
  await expect(share.getByRole('button', { name: 'Enviar', exact: true })).toBeDisabled()
  await share.getByRole('combobox', { name: 'Banco de dados' }).click()
  await page.getByRole('option', { name: 'Reuniões' }).click()
  await expect(preview).toContainText('Nome: Planejamento do trimestre')

  const shots = process.env['SHOTS']
  if (shots) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1200, 700]) {
        await electronApp.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size, 900), width)
        await page.emulateMedia({ colorScheme: theme })
        await page.screenshot({ path: join(shots, `notion-database-${theme}-${width}.png`) })
      }
    }
    await page.emulateMedia({ colorScheme: null })
  }
  await share.getByRole('button', { name: 'Enviar', exact: true }).click()
  await expect(share).toBeHidden()
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('tab', { name: 'Histórico' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Planejamento do trimestre' }).getByText('Enviado')).toBeVisible()
})
