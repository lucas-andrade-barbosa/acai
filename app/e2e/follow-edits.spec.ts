import type { Page } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

const invoke = <T>(page: Page, method: string, input?: unknown): Promise<T> => page.evaluate(async ([method, input]) => {
  const { acai } = window as unknown as { acai: { invoke(m: string, i: unknown): Promise<{ ok: boolean; value: unknown; error?: { message: string } }> } }
  const reply = await acai.invoke(method as string, input)
  if (!reply.ok) throw new Error(reply.error!.message)
  return reply.value
}, [method, input] as const) as Promise<T>

test('a folder rule to a CRM can be asked to update when the note changes; it is off at first', async ({ electronApp, page }) => {
  await invoke(page, 'notes.saveFolder', { name: 'Vendas' })
  await invoke(page, 'connectors.connect', { provider: 'hubspot', fields: { token: 'pat-teste' } })
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('tab', { name: 'Automações' }).click()
  await page.getByRole('button', { name: 'Nova automação' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova automação' })
  await dialog.getByLabel('Nome').fill('Vendas para o CRM')
  await dialog.getByRole('combobox', { name: 'Quando' }).click()
  await page.getByRole('option', { name: 'Uma nota entrar em uma pasta' }).click()
  await dialog.getByRole('combobox', { name: 'Pasta' }).click()
  await page.getByRole('option', { name: 'Vendas' }).click()
  await dialog.getByRole('combobox', { name: 'Destino' }).click()
  await page.getByRole('option', { name: /HubSpot/ }).first().click()
  const follow = dialog.getByRole('switch', { name: 'Atualizar quando a nota mudar' })
  await expect(follow).not.toBeChecked()
  await follow.click()
  await dialog.getByRole('switch', { name: 'Participantes' }).click()
  await follow.scrollIntoViewIfNeeded()
  await shots(electronApp, page, 'follow-dialog')
  await dialog.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('listitem', { name: 'Vendas para o CRM' })).toContainText('Atualiza lá quando a nota muda.')
  await shots(electronApp, page, 'follow-rule')
})
