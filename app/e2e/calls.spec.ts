import type { ElectronApplication } from '@playwright/test'
import { expect, test } from './app'

const using = (app: ElectronApplication, name: string | null) => app.evaluate((_e, n) => { (globalThis as { acaiMicUsers?: unknown }).acaiMicUsers = n ? [{ app: n, since: Date.now() }] : [] }, name)

test('offers to record a call and asks when it seems to be over', async ({ page, electronApp }) => {
  await using(electronApp, 'zoom.exe')
  const offer = page.getByRole('complementary', { name: 'Chamada em andamento' })
  await expect(offer).toContainText('Você está em uma chamada no Zoom?')
  await offer.getByRole('button', { name: 'Gravar' }).click()
  const bar = page.getByRole('group', { name: 'Gravação' })
  await expect(bar).toContainText('Gravando')
  await expect(offer).toBeHidden()

  // a reminder to tell the others, with a text for the chat
  await page.getByRole('button', { name: 'Copiar aviso' }).click()
  expect(await electronApp.evaluate(({ clipboard }) => clipboard.readText())).toContain('transcreve esta reunião')
  // two things the person notes, one after the other, and takes back
  await page.getByRole('note').getByRole('button', { name: 'Avisei as pessoas' }).click()
  await expect(page.getByText(/Avisados · anotado em/)).toBeVisible()
  await page.getByRole('note').getByRole('button', { name: 'Concordaram' }).click()
  await expect(page.getByText(/Avisados e de acordo · anotado em/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copiar aviso' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Avisei as pessoas' })).toHaveCount(0)
  // the program is gone, but people still talk: it asks, and goes on until there is an answer
  await using(electronApp, null)
  const over = page.getByRole('complementary', { name: 'Fim da chamada' })
  await expect(over).toContainText('A chamada acabou?')
  await expect(bar).toContainText('Gravando')
  await over.getByRole('button', { name: 'Parar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
  await expect(over).toBeHidden()

  // a second recording of the same note has nothing noted about it yet
  await page.getByRole('button', { name: 'Continuar gravação' }).click()
  await expect(bar).toContainText('Gravando')
  await expect(page.getByText(/Conversa de .* · Avisados e de acordo/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Avisei as pessoas' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Remover a anotação' }).click()
  await expect(page.getByText(/Avisados e de acordo/)).toHaveCount(0)
})

test('asks about a call once', async ({ page, electronApp }) => {
  await using(electronApp, 'zoom.exe')
  const offer = page.getByRole('complementary', { name: 'Chamada em andamento' })
  await offer.getByRole('button', { name: 'Fechar' }).click()
  await expect(offer).toBeHidden()
  // the program lets go of the microphone for less than a call takes to end, and takes it again
  await using(electronApp, null)
  await page.waitForTimeout(500)
  await using(electronApp, 'zoom.exe')
  await page.waitForTimeout(1500)
  await expect(offer).toHaveCount(0)
})

test('leaves people alone when they do not want to be asked', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Áudio' }).click()
  const ask = page.getByRole('switch', { name: 'Perguntar se quero gravar uma chamada' })
  await ask.click()
  await expect(ask).not.toBeChecked()
  await using(electronApp, 'chrome.exe')
  await page.waitForTimeout(1500)
  await expect(page.getByRole('complementary', { name: 'Chamada em andamento' })).toHaveCount(0)
})

test('silences one program from the notice, and brings it back in the settings with the keyboard', async ({ page, electronApp }) => {
  await using(electronApp, 'discord.exe')
  const offer = page.getByRole('complementary', { name: 'Chamada em andamento' })
  await offer.getByRole('button', { name: 'Não avisar para o Discord' }).press('Enter')
  await expect(page.getByText('O Açaí não avisa mais sobre chamadas no Discord.')).toBeVisible()
  await expect(offer).toHaveCount(0)
  // another call there says nothing, but one in another program does
  await using(electronApp, null)
  await page.waitForTimeout(2000)
  await using(electronApp, 'discord.exe')
  await page.waitForTimeout(1500)
  await expect(offer).toHaveCount(0)
  await using(electronApp, 'zoom.exe')
  await expect(offer).toContainText('Zoom')
  await offer.getByRole('button', { name: 'Fechar' }).click()

  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Áudio' }).click()
  const silenced = page.getByRole('combobox', { name: 'Não avisar para' })
  await expect(silenced).toContainText('Discord')
  await silenced.press('Enter')
  await page.getByRole('option', { name: 'Discord' }).press('Enter')
  await page.keyboard.press('Escape')
  await expect(silenced).toContainText('Nenhum programa')
  await using(electronApp, null)
  await page.waitForTimeout(2000)
  await using(electronApp, 'discord.exe')
  await expect(offer).toContainText('Discord')
})
