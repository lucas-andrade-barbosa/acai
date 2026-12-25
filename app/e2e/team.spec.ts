import { randomUUID } from 'node:crypto'
import { accept, localServer, type LocalServer } from '../test/server'
import { expect, test } from './app'

const PASSWORD = 'test-password-only'
let server: LocalServer
test.beforeEach(async () => { server = await localServer() })
test.afterEach(async () => { await server.close() })

test('takes a recipe a colleague offers after reading it, hears of a newer one, and offers a template', async ({ page }) => {
  const invite = server.workspace('Equipe Exemplo', 'ana@example.com')
  const connected = await page.evaluate(async ({ url, link, password }) => {
    await window.acai.invoke('share.connect', { url })
    return window.acai.invoke('share.useLink', { link, name: 'Ana Exemplo', password })
  }, { url: server.url, link: invite, password: PASSWORD }) as { value: { workspaces: { id: string }[] } }
  const workspace = connected.value.workspaces[0]!.id
  const { token } = await server.api('POST', '/api/v1/auth/login', undefined, { email: 'ana@example.com', password: PASSWORD })
  const { link } = await server.api('POST', `/api/v1/workspaces/${workspace}/invites`, token, { email: 'bia@example.com', role: 'member' })
  const bia = (await accept(server, link, 'Bia Exemplo')).token
  const id = randomUUID()
  const offer = (prompt: string, base: number) => server.api('PUT', `/api/v1/workspaces/${workspace}/offers/${id}`, bia,
    { kind: 'recipe', itemId: 'r1', name: 'Riscos da obra', audience: 'workspace', base, text: { description: 'Para engenharia', prompt, scope: 'note' } })
  await offer(`Liste os riscos${'\n'.repeat(12)}e diga quem cuida de cada um`, 0)

  await page.getByRole('button', { name: 'Configurações', exact: true }).click()
  await page.getByRole('button', { name: 'Receitas', exact: true }).click()
  // the name stands between two marks that nobody sees
  await expect(page.getByText(/De .Bia Exemplo/)).toBeVisible()
  await page.getByRole('button', { name: 'Ver: Riscos da obra' }).click()
  const dialog = page.getByRole('dialog', { name: 'Riscos da obra' })
  await expect(dialog.getByText('bia@example.com')).toBeVisible()
  await expect(dialog.getByText('Liste os riscos')).toBeVisible()
  // what stands far below is not missed
  await expect(dialog.getByText('11 linhas em branco')).toBeVisible()
  await expect(dialog.getByText('e diga quem cuida de cada um')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('read.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Pegar uma cópia' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Editar: Riscos da obra' })).toBeVisible()
  await expect(page.getByText(/De .Bia Exemplo. · você tem uma cópia/)).toBeVisible()

  // a newer version is said, and waits
  await offer('Liste só os riscos graves', 1)
  await page.getByRole('button', { name: 'Notas da IA', exact: true }).click()
  await page.getByRole('button', { name: 'Receitas', exact: true }).click()
  await expect(page.getByText(/De .Bia Exemplo. · há uma versão mais nova/)).toBeVisible()
  await page.getByRole('button', { name: 'Ver: Riscos da obra' }).click()
  await expect(dialog.getByText('Liste só os riscos graves')).toBeVisible()
  await dialog.getByRole('button', { name: 'Trocar a minha cópia' }).click()
  await expect(page.getByText(/De .Bia Exemplo. · você tem uma cópia/)).toBeVisible()

  // a template of one's own, from the keyboard
  await page.getByRole('button', { name: 'Notas da IA', exact: true }).click()
  await page.getByRole('button', { name: 'Novo modelo' }).click()
  await page.getByRole('dialog').getByLabel('Nome', { exact: true }).fill('Visita técnica')
  await page.getByRole('dialog').getByRole('button', { name: 'Salvar' }).click()
  await page.getByRole('button', { name: 'Oferecer à equipe: Visita técnica' }).focus()
  await page.keyboard.press('Enter')
  const offering = page.getByRole('dialog', { name: 'Oferecer à equipe' })
  await expect(offering.getByRole('combobox', { name: 'Quem vê' })).toContainText('Todo o espaço')
  await page.screenshot({ path: test.info().outputPath('offer.png'), animations: 'disabled' })
  await offering.getByRole('button', { name: 'Oferecer', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Oferecido à equipe: Visita técnica' })).toBeVisible()
  await expect(page.getByText('Você oferece')).toBeVisible()
  expect((await server.api('GET', '/api/v1/offers', bia) as { name: string }[]).map((o) => o.name)).toContain('Visita técnica')
  await page.screenshot({ path: test.info().outputPath('list.png'), animations: 'disabled' })

  await page.getByRole('button', { name: 'Tirar da equipe: Visita técnica' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Tirar' }).click()
  await expect(page.getByRole('button', { name: 'Oferecer à equipe: Visita técnica' })).toBeVisible()
  expect((await server.api('GET', '/api/v1/offers', bia) as { name: string }[]).map((o) => o.name)).toEqual(['Riscos da obra'])
})
