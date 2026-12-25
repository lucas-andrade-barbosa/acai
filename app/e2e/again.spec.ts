import type { Page } from '@playwright/test'
import { expect, test } from './app'

const more = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'Mais' }).last().click()
  await page.getByRole('menuitem', { name: item }).click()
}
const shots = process.env.ACAI_SHOTS
/** Pictures for whoever reviews the change: `ACAI_SHOTS=<folder>`. */
async function shoot(page: Page, name: string) {
  if (!shots) return
  for (const theme of ['light', 'dark']) for (const width of [1200, 700]) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await page.setViewportSize({ width, height: 800 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${shots}/${name}-${theme}-${width}.png` })
  }
  await page.setViewportSize({ width: 1200, height: 800 })
}

test('transcribes a kept recording again, compares, takes the new one and goes back', async ({ page }) => {
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'recording.keepSound', value: true }))
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  const log = page.getByRole('log', { name: 'Transcrição' })
  await expect(log).toContainText('Quem cuida da revisão', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('group', { name: 'Áudio da gravação' })).toBeVisible()
  const before = await log.innerText()

  // who gets the sound and what it takes are said before anything happens; it starts from the languages in the settings
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'speech.language', value: 'pt,en' }))
  await more(page, 'Transcrever de novo…')
  const ask = page.getByRole('dialog', { name: 'Transcrever de novo' })
  await expect(ask).toContainText('O áudio não sai deste computador.')
  await expect(ask).toContainText('O tempo depende deste computador.')
  const languages = ask.getByRole('combobox', { name: 'Idiomas' })
  await expect(languages).toContainText('Português, Inglês')
  await expect(ask).toContainText('Os modelos deste computador aceitam um idioma só.')
  await ask.getByRole('combobox', { name: 'Quem transcreve' }).click()
  await page.getByRole('option', { name: /Deepgram/ }).click()
  await expect(ask).toContainText('Menos de 1 min de áudio vai para Deepgram.')
  await expect(ask).toContainText('A Deepgram dá preferência aos idiomas marcados.')
  await expect(ask).toContainText(/Custa menos de .+0,01, pelo preço de tabela de dezembro de 2026\./)
  await shoot(page, 'ask')
  await ask.getByRole('button', { name: 'Transcrever' }).click()
  await expect(ask).toBeHidden()

  // nothing changed until the person says so
  await expect(page.getByText('A nova transcrição está pronta.')).toBeVisible({ timeout: 15_000 })
  expect(await log.innerText()).toBe(before)
  await shoot(page, 'ready')
  await page.getByRole('button', { name: 'Comparar' }).click()
  const compare = page.getByRole('dialog', { name: 'Comparar as transcrições' })
  await expect(compare).toContainText('(nova-3)')
  await expect(compare).toContainText('Quem cuida da revisão')
  await shoot(page, 'compare')
  await compare.getByRole('button', { name: 'Decidir depois' }).click()
  await expect(log).not.toContainText('(nova-3)')
  await page.getByRole('button', { name: 'Comparar' }).click()
  await compare.getByRole('button', { name: 'Usar a nova' }).click()
  await expect(log).toContainText('(nova-3)')
  await expect(page.getByRole('button', { name: 'Comparar' })).toBeHidden()
  // a link from the notes to a line that is now part of another one
  await page.getByRole('link', { name: '0:03' }).click()
  await expect(log.locator('[data-target]')).toContainText('(nova-3)')

  await more(page, 'Voltar à transcrição anterior')
  await expect(log).not.toContainText('(nova-3)')
  // a line that is not drawn yet has no `innerText`
  await expect.poll(() => log.innerText()).toBe(before)

  // something deleted meanwhile: the new line with it in it stays out, and the comparison says so
  const noteId = await page.evaluate(async () => ((await window.acai.invoke('notes.list', {})) as { value: { id: string }[] }).value[0]!.id)
  const [first] = await page.evaluate(async (id) => ((await window.acai.invoke('recording.transcript', { noteId: id })) as { value: { id: string }[] }).value.map((l) => l.id), noteId)
  const { undo } = await page.evaluate(async (o) => ((await window.acai.invoke('recording.removeLines', o)) as { value: { undo: string } }).value, { noteId, ids: [first] })
  await page.getByRole('button', { name: 'Comparar' }).click()
  await expect(compare).toContainText('1 trecho novo ficou de fora, porque tinha algo que você excluiu depois.')
  await expect(compare).not.toContainText('(nova-3)')
  await shoot(page, 'cut')
  await page.evaluate((u) => window.acai.invoke('recording.undoRemove', { undo: u }), undo)
  await expect(compare).toContainText('(nova-3)')
  await compare.getByRole('button', { name: 'Decidir depois' }).click()

  // a no throws only the new one away
  await page.getByRole('button', { name: 'Comparar' }).click()
  await compare.getByRole('button', { name: 'Descartar a nova' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Descartar a nova' }).click()
  await expect(compare).toBeHidden()
  await expect(page.getByRole('button', { name: 'Comparar' })).toBeHidden()
  expect(await log.innerText()).toBe(before)
})
