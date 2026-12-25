import { expect, test } from './app'
import { connectToCreate } from './calendar-account'

/** Demo mode: the events are kept inside the app; nothing leaves the computer. */
test('changes and deletes an event it created, showing both first', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Calendário' }).click()
  await connectToCreate(page)

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  const create = page.getByRole('dialog', { name: 'Novo evento' })
  await create.getByLabel('Título').fill('Retorno com o cliente')
  await create.getByLabel('Convidados').fill('ana@exemplo.com.br')
  await create.getByRole('button', { name: 'Criar e enviar convites' }).click()
  await expect(create).toBeHidden()

  const shot = async (name: string): Promise<void> => {
    if (!process.env.SHOTS) return
    for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
      await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(350)
      await page.screenshot({ path: `${process.env.SHOTS}/${name}-${scheme}-${width}.png` })
    }
  }
  const coming = page.getByRole('region', { name: 'A seguir' })
  // only what the app created can be changed: the other events of the demo calendar have no such button
  await expect(coming.getByRole('button', { name: /^Editar / })).toHaveCount(1)
  await coming.getByRole('button', { name: 'Editar Retorno com o cliente' }).click()

  const edit = page.getByRole('dialog', { name: 'Editar evento' })
  await expect(edit.getByRole('button', { name: 'Ver mudanças' })).toBeDisabled()
  await edit.getByLabel('Título').fill('Retorno: proposta')
  await edit.getByLabel('Local').fill('Sala 2')
  await edit.getByLabel('Convidados').fill('ana@exemplo.com.br, caio@exemplo.com.br')
  await edit.getByRole('button', { name: 'Ver mudanças' }).click()

  const review = page.getByRole('dialog', { name: 'O que vai mudar' })
  await expect(review.getByRole('list', { name: 'O que vai mudar' })).toContainText('Retorno: proposta')
  await expect(review.getByText('Entram: caio@exemplo.com.br.')).toBeVisible()
  const tell = review.getByRole('switch', { name: 'Avisar os convidados por e-mail' })
  await expect(tell).not.toBeChecked()
  await expect(review.getByRole('status')).toContainText('quem entra agora não recebe convite')
  await shot('edit-review')
  await review.getByRole('button', { name: 'Salvar mudanças' }).click()
  await expect(review).toBeHidden()
  await expect(coming.getByText('Retorno: proposta')).toBeVisible()

  await coming.getByRole('button', { name: 'Editar Retorno: proposta' }).click()
  await expect(edit.getByLabel('Local')).toHaveValue('Sala 2')
  await shot('edit-form')
  await edit.getByRole('button', { name: 'Excluir evento' }).click()
  const remove = page.getByRole('dialog', { name: 'Excluir evento?' })
  await expect(remove.getByRole('switch', { name: 'Avisar os convidados por e-mail' })).not.toBeChecked()
  await shot('edit-delete')
  await remove.getByRole('button', { name: 'Excluir evento' }).click()
  await expect(remove).toBeHidden()
  await expect(coming.getByText('Retorno: proposta')).toBeHidden()
})
