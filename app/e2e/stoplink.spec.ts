import { localServer, type LocalServer } from '../test/server'
import { expect, test } from './app'

let server: LocalServer
test.beforeEach(async () => { server = await localServer() })
test.afterEach(async () => { await server.close() })

test('someone asks to stop through the link, and the person decides', async ({ page }) => {
  const invite = server.workspace('Equipe Exemplo', 'ana@example.com')
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Servidor e conta' }).click()
  await page.getByLabel('Endereço do servidor').fill(server.url)
  await page.getByRole('button', { name: 'Conectar' }).click()
  await page.getByLabel('Link ou código').fill(invite)
  await page.getByLabel('Seu nome').fill('Ana Exemplo')
  await page.getByLabel('Senha').last().fill('test-password-only')
  await page.getByRole('button', { name: 'Entrar com o link' }).click()
  await expect(page.getByText('Equipe Exemplo')).toBeVisible()

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await page.getByRole('button', { name: 'Link para pedir para parar' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Link para pedir para parar' })
  await dialog.getByRole('button', { name: 'Criar o link' }).click()
  const url = (await dialog.getByText(`${server.url}/r/`).textContent())!
  await dialog.getByRole('button', { name: 'Fechar' }).click()

  expect(await (await fetch(url)).text()).toContain('Ana Exemplo')
  await fetch(url, { method: 'POST', headers: { origin: server.url }, redirect: 'manual' })
  const card = page.getByRole('alertdialog', { name: 'Alguém pediu para parar de transcrever' })
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toBeFocused()
  await expect(page.getByRole('button', { name: 'Retomar' })).toBeVisible()
  await expect.poll(async () => (await fetch(url)).text()).toContain('recebeu o pedido')
  await card.screenshot({ path: test.info().outputPath('card.png') })

  await card.getByRole('button', { name: 'Continuar gravando' }).press('Enter')
  await expect(card).toBeHidden()
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible()
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect.poll(async () => (await fetch(url)).status).toBe(404)
})
