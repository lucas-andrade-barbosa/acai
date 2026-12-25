import { join } from 'node:path'
import { expect, test } from './app'

/** Demo mode: Microsoft answers from a stand-in, so nothing leaves the computer. */
test('leaves an Outlook draft', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('listitem', { name: 'Outlook', exact: true }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Outlook' })
  await connect.getByLabel('ID do cliente').fill('app-de-demonstracao')

  const shots = process.env['SHOTS']
  const shoot = async (name: string) => {
    if (!shots) return
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1200, 700]) {
        await electronApp.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size, 900), width)
        await page.emulateMedia({ colorScheme: theme })
        await page.screenshot({ path: join(shots, `${name}-${theme}-${width}.png`) })
      }
    }
    await page.emulateMedia({ colorScheme: null })
  }
  await shoot('outlook-connect')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByLabel('Título da nota').fill('Retorno ao cliente')
  await page.getByLabel('Título da nota').blur()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  const share = page.getByRole('dialog', { name: 'Enviar para…' })
  await expect(share.getByRole('region', { name: 'Prévia do conteúdo' })).toContainText('Assunto: Retorno ao cliente')
  await share.getByRole('button', { name: 'Enviar', exact: true }).click()
  await expect(share).toBeHidden()

  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('tab', { name: 'Histórico' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Retorno ao cliente' }).getByText('Enviado')).toBeVisible()

  // asking again shows the draft that is already there, before anything else is made
  await page.getByRole('button', { name: 'Retorno ao cliente' }).first().click()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  const before = share.getByRole('region', { name: 'Já enviado' })
  await expect(before).toContainText('Outlook')
  await expect(before.getByRole('button', { name: 'Abrir no destino' })).toBeVisible()
  await before.scrollIntoViewIfNeeded()
  await shoot('outlook-again')
})
