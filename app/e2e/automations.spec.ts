import type { Page } from '@playwright/test'
import { expect, test } from './app'

/** What the app's own screens would call; there is no folder screen to click yet. */
const invoke = <T>(page: Page, method: string, input?: unknown): Promise<T> => page.evaluate(async ([method, input]) => {
  const { acai } = window as unknown as { acai: { invoke(m: string, i: unknown): Promise<{ ok: boolean; value: unknown; error?: { message: string } }> } }
  const reply = await acai.invoke(method as string, input)
  if (!reply.ok) throw new Error(reply.error!.message)
  return reply.value
}, [method, input] as const) as Promise<T>

/** Demo mode: the webhook is answered inside the app, so nothing leaves the computer. */
test('creates an automation that stays off until turned on, then sends a note put in its folder', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByLabel('Título da nota').fill('Planejamento da semana')
  await page.getByLabel('Título da nota').blur()
  const folder = await invoke<{ id: string }>(page, 'notes.saveFolder', { name: 'Vendas' })
  const [note] = await invoke<{ id: string }[]>(page, 'notes.list', {})
  await invoke(page, 'notes.setUserDoc', { id: note!.id, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fechar metas.' }] }] } })

  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('zapier')
  await page.getByRole('listitem', { name: 'Zapier' }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Zapier' })
  await connect.getByLabel('Endereço do webhook').fill('https://hooks.exemplo.com.br/x')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()

  await page.getByRole('tab', { name: 'Automações' }).click()
  await page.getByRole('button', { name: 'Nova automação' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova automação' })
  await dialog.getByLabel('Nome').fill('Vendas para o Zapier')
  await dialog.getByRole('combobox', { name: 'Quando' }).click()
  await page.getByRole('option', { name: 'Uma nota entrar em uma pasta' }).click()
  await dialog.getByRole('combobox', { name: 'Pasta' }).click()
  await page.getByRole('option', { name: 'Vendas' }).click()
  await expect(dialog.getByRole('button', { name: 'Salvar' })).toBeDisabled()
  await dialog.getByRole('combobox', { name: 'Destino' }).click()
  await page.getByRole('option', { name: /Zapier.*Enviar para o webhook/ }).click()
  await dialog.getByRole('switch', { name: 'Anotações' }).click()
  await expect(dialog.getByText(/^Envia para Zapier .*: título, data, .*nomes das pastas, .*resumo e suas anotações\. O e-mail dos participantes não é usado\./)).toBeVisible()
  await dialog.getByRole('button', { name: 'Salvar' }).click()
  const rule = page.getByRole('listitem', { name: 'Vendas para o Zapier' })
  const on = rule.getByRole('switch', { name: 'Ligar Vendas para o Zapier' })
  await expect(on).not.toBeChecked()
  await on.click()
  await expect(on).toBeChecked()

  await invoke(page, 'notes.addToFolder', { ids: [note!.id], folderId: folder.id })
  const runs = page.getByRole('region', { name: 'O que as automações fizeram' })
  await expect(runs.getByRole('button', { name: 'Planejamento da semana' })).toBeVisible()
  // the summary was chosen and does not exist: nothing goes until the person says so
  await expect(runs.getByText('Esperando o resumo')).toBeVisible()
  await runs.getByRole('button', { name: 'Enviar agora' }).click()
  await expect(runs.getByText('Enviado')).toBeVisible()

  // many at once wait for a yes
  const ids = await Promise.all(Array.from({ length: 6 }, (_, i) => invoke<{ id: string }>(page, 'notes.create', { title: `Antiga ${i}` })))
  await invoke(page, 'notes.addToFolder', { ids: ids.map((n) => n.id), folderId: folder.id })
  const ask = page.getByRole('dialog', { name: 'Enviar 6 notas de uma vez?' })
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Não enviar' }).click()
  await expect(ask).toBeHidden()
  await expect(runs.getByText('Cancelado')).toHaveCount(6)

  // an event is told only to a webhook, and starts with nothing of the note's text
  await page.getByRole('button', { name: 'Nova automação' }).click()
  await dialog.getByLabel('Nome').fill('Avisar edições')
  await dialog.getByRole('combobox', { name: 'Quando' }).click()
  await page.getByRole('option', { name: 'Uma nota ser editada' }).click()
  await dialog.getByRole('combobox', { name: 'Destino' }).click()
  await expect(page.getByRole('option', { name: /Enviar para o webhook/ })).toHaveCount(0)
  await page.getByRole('option', { name: /Zapier.*Avisar do que aconteceu/ }).click()
  await expect(dialog.getByRole('switch', { name: 'Resumo' })).not.toBeChecked()
  await expect(dialog.getByText(/: título e identificadores da nota e da pasta ou etiqueta\./)).toBeVisible()
  await dialog.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('listitem', { name: 'Avisar edições' })).toContainText('Nota editada')

  if (process.env.SHOTS) {
    const shot = async (name: string) => {
      for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
        await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
        await page.emulateMedia({ colorScheme: scheme })
        await page.waitForTimeout(350)
        await page.screenshot({ path: `${process.env.SHOTS}/${name}-${scheme}-${width}.png` })
      }
    }
    await shot('tab')
    await rule.getByRole('button', { name: 'Editar automação: Vendas para o Zapier' }).click()
    await expect(page.getByRole('dialog', { name: 'Editar automação' })).toBeVisible()
    await shot('edit')
  }
})
