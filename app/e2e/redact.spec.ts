import type { Page } from '@playwright/test'
import { expect, test } from './app'

/** A meeting whose words were brought in from a file, with invented personal data in them. */
async function meeting(page: Page): Promise<void> {
  await page.evaluate(() => window.acai.invoke('transfer.importTranscript', { name: 'Cadastro.txt', text: 'Ana: meu CPF é 529.982.247-25, pode anotar.\nBruno: e o telefone é (11) 98765-4321.\nAna: combinado, até quinta.' }))
  await page.getByRole('button', { name: /Cadastro/ }).first().click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
}

test('shows what would leave the transcript, removes it, and takes it back', async ({ page }) => {
  await meeting(page)
  const log = page.getByRole('log', { name: 'Transcrição' })
  await expect(log).toContainText('529.982.247-25')
  const open = async () => {
    await page.getByRole('button', { name: 'Mais opções' }).last().click()
    await page.getByRole('menuitem', { name: 'Remover dados pessoais…' }).click()
  }
  await open()
  const dialog = page.getByRole('dialog', { name: 'Remover dados pessoais da transcrição' })
  await expect(dialog).toContainText('2 falas têm CPF, cartão, telefone ou e-mail.')
  await expect(dialog).toContainText('meu CPF é [CPF], pode anotar.')
  await expect(dialog).toContainText('Não pega tudo')
  // only looking changes nothing
  await dialog.getByRole('button', { name: 'Cancelar' }).click()
  await expect(log).toContainText('529.982.247-25')

  // what only looks like one of these can be left where it is
  await open()
  await dialog.getByRole('checkbox', { name: /Telefone/ }).uncheck()
  await dialog.getByRole('button', { name: 'Remover' }).click()
  await expect(log).toContainText('meu CPF é [CPF], pode anotar.')
  await expect(log).toContainText('e o telefone é (11) 98765-4321.')
  await page.getByRole('button', { name: 'Desfazer' }).click()
  await expect(log).toContainText('529.982.247-25')

  await open()
  await dialog.getByRole('button', { name: 'Remover' }).click()
  await expect(log).toContainText('meu CPF é [CPF], pode anotar.')
  await expect(log).toContainText('e o telefone é [telefone].')
  await expect(log).not.toContainText('98765')
  await page.getByRole('button', { name: 'Desfazer' }).click()
  await expect(log).toContainText('529.982.247-25')
})
