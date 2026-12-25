import { createServer } from 'node:net'
import { expect, test } from './app'

const freePort = (): Promise<number> => new Promise((resolve) => {
  const s = createServer()
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) })
})

test('turns the API on, shows the token, lets a script in and keeps others out', async ({ electronApp, page }) => {
  const port = await freePort()
  const url = `http://127.0.0.1:${port}/v1/notes`
  const state = page.getByRole('main').getByRole('status')
  // the real clipboard belongs to whoever is using this computer
  await electronApp.evaluate(({ clipboard }) => {
    clipboard.writeText = async (text: string) => { (globalThis as { copied?: string }).copied = text }
  })
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'API local' }).click()
  await expect(state).toHaveText('Desligada')
  await expect(page.getByRole('switch', { name: 'Permitir alterações' })).toBeDisabled()
  const field = page.getByLabel('Porta', { exact: true })
  await field.fill(String(port))
  await field.press('Enter')
  await page.getByRole('switch', { name: 'Ligar a API local' }).click()
  await expect(state).toHaveText(`Funcionando em http://127.0.0.1:${port}`)

  await page.getByRole('button', { name: 'Mostrar' }).click()
  const token = await page.getByTestId('api-token').innerText()
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  expect((await fetch(url)).status).toBe(401)
  expect((await fetch(url, { headers })).status).toBe(200)
  const post = () => fetch(url, { method: 'POST', headers, body: JSON.stringify({ title: 'Criada por um script', externalId: 'e2e' }) })
  expect((await post()).status).toBe(403)
  await page.getByRole('switch', { name: 'Permitir alterações' }).click()
  await expect.poll(async () => (await post()).status).toBe(201)

  await page.getByRole('button', { name: 'Copiar token' }).click()
  await expect(page.getByText('Token copiado')).toBeVisible()
  expect(await electronApp.evaluate(() => (globalThis as { copied?: string }).copied)).toBe(token)

  await page.getByRole('button', { name: 'Gerar novo' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Gerar novo' }).click()
  await expect(page.getByTestId('api-token')).not.toHaveText(token)
  expect((await fetch(url, { headers })).status).toBe(401)

  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByRole('button', { name: /Criada por um script/ })).toBeVisible()

  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'API local' }).click()
  await page.getByRole('switch', { name: 'Ligar a API local' }).click()
  await expect(state).toHaveText('Desligada')
  await expect.poll(() => fetch(url, { headers }).then(() => 'open', () => 'closed')).toBe('closed')
})
