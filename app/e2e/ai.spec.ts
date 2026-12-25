import { fakeAiServer } from '../test/fakes/ai-server'
import { expect, test } from './app'

test('connects a server on this computer, tests it and picks a model', async ({ page }) => {
  const server = await fakeAiServer([{ status: 401, message: 'wrong key' }, { text: 'OK' }])
  try {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('button', { name: 'Inteligência artificial' }).click()
    await expect(page.getByText('Modo de demonstração: as respostas são de exemplo.')).toBeVisible()
    await page.getByRole('button', { name: 'Ver outras opções' }).click()
    await page.getByRole('button', { name: 'Conectar Outro servidor compatível' }).click()
    await page.getByLabel('Endereço do servidor').fill(server.url)
    await page.getByLabel('Chave de API').fill('chave-de-teste')
    await page.getByRole('button', { name: 'Salvar e testar' }).click()
    await expect(page.getByText('recusou a chave')).toBeVisible()
    await page.getByRole('button', { name: 'Testar', exact: true }).click()
    await expect(page.getByText(/Funcionou/)).toBeVisible()
    expect(server.seen.at(-1)!.headers.authorization).toBe('Bearer chave-de-teste')
    await page.getByRole('button', { name: 'Fechar', exact: true }).last().click()
    await page.getByRole('button', { name: 'Notas e conversas' }).click()
    await page.getByLabel('Buscar modelo ou digitar o nome').fill('gemma')
    await page.getByRole('button', { name: 'gemma4:e4b', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Notas e conversas' })).toHaveText('gemma4:e4b')
  } finally { await server.close() }
})
