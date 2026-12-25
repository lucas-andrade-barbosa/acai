/** The notice for participants, before the meeting and as the call begins. Demo mode: nothing leaves the computer. */
import type { Page } from '@playwright/test'
import { expect, test } from './app'
import { connectToCreate } from './calendar-account'

const settings = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name, exact: true }).click()
}
const own = (page: Page) => page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'privacy.consentPt', value: 'Pessoal, vou transcrever.' }))

test('puts the notice in the description of an event, in sight, and takes it out again', async ({ page }) => {
  await own(page)
  await settings(page, 'Calendário')
  await connectToCreate(page)
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  const create = page.getByRole('dialog', { name: 'Novo evento' })
  await create.getByLabel('Título').fill('Retorno com o cliente')
  const text = create.getByLabel('Descrição')
  await expect(text).toHaveValue('')
  await text.fill('Pauta')
  await create.getByRole('button', { name: 'Incluir aviso aos participantes' }).press('Enter')
  await expect(text).toHaveValue('Pauta\n\nPessoal, vou transcrever.')
  await create.getByRole('button', { name: 'Tirar o aviso da descrição' }).press('Enter')
  await expect(text).toHaveValue('Pauta')
  await create.getByRole('button', { name: 'Criar evento' }).click()
  await expect(create).toBeHidden()

  // an event that exists gets it as a change to review, and only when asked
  await page.getByRole('button', { name: 'Editar Retorno com o cliente' }).click()
  const edit = page.getByRole('dialog', { name: 'Editar evento' })
  await expect(edit.getByLabel('Descrição')).toHaveValue('Pauta')
  await edit.getByRole('button', { name: 'Incluir aviso aos participantes' }).click()
  await edit.getByRole('button', { name: 'Ver mudanças' }).click()
  const review = page.getByRole('dialog', { name: 'O que vai mudar' })
  await expect(review.getByRole('list', { name: 'O que vai mudar' })).toContainText('Pessoal, vou transcrever.')
  await review.getByRole('button', { name: 'Salvar mudanças' }).click()
  await expect(review).toBeHidden()

  await settings(page, 'Calendário')
  const always = page.getByRole('switch', { name: 'Começar eventos novos com o aviso aos participantes' })
  await expect(always).not.toBeChecked()
  await always.click()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  await expect(text).toHaveValue('Pessoal, vou transcrever.')
})

test('offers the notice in the question about a call, which stays open, once that is turned on', async ({ page, electronApp }) => {
  await own(page)
  const using = (name: string | null) => electronApp.evaluate((_e, n) => { (globalThis as { acaiMicUsers?: unknown }).acaiMicUsers = n ? [{ app: n, since: Date.now() }] : [] }, name)
  await settings(page, 'Áudio')
  const offer = page.getByRole('switch', { name: 'Oferecer o aviso aos participantes nessa pergunta' })
  await expect(offer).not.toBeChecked()
  await offer.click()
  await using('zoom.exe')
  const card = page.getByRole('complementary', { name: 'Chamada em andamento' })
  await card.getByRole('button', { name: 'Copiar aviso' }).click()
  await expect.poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe('Pessoal, vou transcrever.')
  await card.getByRole('button', { name: 'Gravar' }).click()
  await expect(card).toBeHidden()
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
  // copying is not having told them: that is still for the person to note
  await expect(page.getByRole('note').getByRole('button', { name: 'Avisei as pessoas' })).toBeVisible()
})

test('copies the notice for an event it did not create, and changes nothing there', async ({ page, electronApp }) => {
  await own(page)
  await settings(page, 'Calendário')
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(page.getByRole('switch', { name: 'Mostrar Trabalho (demonstração)' })).toBeChecked()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('region', { name: 'A seguir' }).getByRole('button', { name: /^Kickoff do projeto Aurora/ }).click()
  await page.getByRole('button', { name: /^Hoje,|^Amanhã,/ }).click()
  await page.getByRole('button', { name: 'Copiar aviso aos participantes' }).click()
  await expect.poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe('Pessoal, vou transcrever.')
  await expect(page.getByRole('button', { name: 'Editar evento' })).toHaveCount(0)
})

test('posts the notice by a rule that shows its exact text, and says where and when', async ({ page }) => {
  await own(page)
  const folder = await page.evaluate(async () => (await window.acai.invoke('notes.saveFolder', { name: 'Clientes' }) as { value: { id: string } }).value.id)
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('slack')
  await page.getByRole('listitem', { name: 'Slack' }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Slack' })
  await connect.getByLabel(/token de um app/).fill('xoxb-teste')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()

  await page.getByRole('tab', { name: 'Automações' }).click()
  await page.getByRole('button', { name: 'Nova automação' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova automação' })
  await dialog.getByLabel('Nome').fill('Aviso no canal')
  const choose = async (name: string, option: string | RegExp) => { await dialog.getByRole('combobox', { name }).click(); await page.getByRole('option', { name: option }).click() }
  await choose('Quando', 'A gravação de uma nota de uma pasta começar')
  await choose('Pasta', 'Clientes')
  await choose('Destino', /Slack/)
  await choose('Canal (com token)', '#reunioes')
  await expect(dialog.getByRole('note', { name: 'Texto do aviso' })).toContainText('Pessoal, vou transcrever.')
  await expect(dialog.getByRole('switch', { name: 'Resumo' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Salvar' }).click()
  const rule = page.getByRole('listitem', { name: 'Aviso no canal' })
  await expect(rule).toContainText('Pessoal, vou transcrever.')
  await rule.getByRole('switch', { name: 'Ligar Aviso no canal' }).click()
  await expect(rule.getByRole('switch', { name: 'Ligar Aviso no canal' })).toBeChecked()

  const record = async (title: string) => {
    await page.evaluate(async ([title, folderId]) => { await window.acai.invoke('notes.create', { title: title!, folderId: folderId! }) }, [title, folder])
    await page.getByRole('button', { name: 'Início' }).click()
    await page.getByRole('main').getByText(title).first().click()
    await expect(page.getByLabel('Título da nota')).toHaveValue(title)
    await page.getByRole('button', { name: 'Gravar' }).click()
  }
  await record('Reunião com a Lia')
  // some seconds in, so that a slip posts nothing
  const said = page.getByRole('list', { name: 'Aviso no canal' })
  await expect(said).toContainText(/Aviso publicado em #reunioes às \d\d:\d\d\./, { timeout: 20_000 })
  // posted is not told: that is still for the person to note
  await expect(page.getByRole('note').getByRole('button', { name: 'Avisei as pessoas' })).toBeVisible()
  await page.getByRole('group', { name: 'Gravação' }).getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()

  // another text was never approved: nothing goes, and the bar says so also with the reminder off
  await page.evaluate(async () => {
    await window.acai.invoke('app.setSetting', { key: 'privacy.consentPt', value: 'Outro texto.' })
    await window.acai.invoke('app.setSetting', { key: 'recording.remind', value: false })
  })
  await record('Reunião com o Rui')
  await expect(said).toContainText('O aviso não foi publicado em #reunioes. O texto do aviso mudou.', { timeout: 20_000 })
  await expect(page.getByRole('note').getByRole('button', { name: 'Copiar aviso' })).toBeVisible()
  await page.getByRole('note').getByRole('button', { name: 'Fechar' }).click()
  await expect(said).toHaveCount(0)
})
