import type { Page } from '@playwright/test'
import { fakeAiServer } from '../test/fakes/ai-server'
import { expect, test } from './app'
import { shots } from './shots'

const invoke = <T>(page: Page, channel: string, input: unknown): Promise<T> => page.evaluate(async ([c, i]) => {
  const r = await window.acai.invoke(c as string, i) as { ok: boolean; value: unknown }
  return r.value
}, [channel, input] as const) as Promise<T>

test('prepares a meeting from the home page, by keyboard, and says when there are no notes', async ({ page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Preparar Kickoff do projeto Aurora' }).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Nenhuma nota anterior' })).toBeVisible()
  // turning it on says what goes and to whom first
  const auto = page.getByRole('switch', { name: 'Preparar sozinho as reuniões do dia' })
  // off until the app knows which AI is in use, and a key pressed before that does nothing
  await expect(auto).toBeEnabled()
  await auto.press('Space')
  await expect(page.getByRole('alertdialog')).toContainText('enviados para fake')
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await expect(auto).not.toBeChecked()
})

test('says who is coming, and where each thing is from', async ({ electronApp, page }) => {
  const note = await invoke<{ id: string }>(page, 'notes.create', { title: 'Proposta do Aurora' })
  await invoke(page, 'notes.setPeople', { id: note.id, people: [{ name: 'Marina Alves', email: 'marina@cliente.com.br' }] })
  const { items } = await invoke<{ items: { id: string; name: string }[] }>(page, 'people.list', { query: 'marina' })
  await invoke(page, 'people.save', { id: items[0]!.id, jobTitle: 'Diretora de projetos', about: 'Prefere falar de manhã' })
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Preparar Kickoff do projeto Aurora' }).click()
  const coming = page.getByRole('region', { name: 'Quem vem' }), marina = coming.getByRole('listitem').filter({ hasText: 'Marina Alves' }), rui = coming.getByRole('listitem').filter({ hasText: 'Rui Prado' })
  await expect(coming.getByRole('listitem')).toHaveCount(2)
  await expect(marina).toContainText('Convite: marina@cliente.com.br · organiza · disse que vai')
  await expect(marina).toContainText('Diretora de projetos')
  await expect(marina).toContainText('1 nota anterior:')
  await expect(rui).toContainText('Nenhuma nota anterior com esta pessoa.')
  await shots(electronApp, page, 'brief-people')
  await marina.getByRole('button', { name: /Proposta do Aurora/ }).click()
  await expect(page.getByRole('textbox', { name: 'Minhas notas' })).toBeVisible()
  await page.getByRole('button', { name: 'Voltar', exact: true }).click()
  await marina.getByRole('button', { name: 'Abrir Marina Alves' }).click()
  await expect(page.getByText('Prefere falar de manhã')).toBeVisible()
})

test('suggests a follow-up below the notes, keeps what was typed and shows the draft step', async ({ page }) => {
  const note = await invoke<{ id: string }>(page, 'notes.create', { title: 'Kickoff com a Marina' })
  await invoke(page, 'notes.setPeople', { id: note.id, people: [{ name: 'Marina Alves', email: 'marina@cliente.com.br' }] })
  await page.getByRole('button', { name: /Kickoff com a Marina/ }).first().click()
  await page.getByRole('textbox', { name: 'Minhas notas' }).fill('Mandar a proposta na sexta.')
  const block = page.getByRole('region', { name: 'Mensagem de acompanhamento' })
  await block.getByRole('button', { name: 'Sugerir mensagem' }).click()
  await expect(block.getByRole('textbox', { name: 'Mensagem', exact: true })).toHaveValue(/Mandar a proposta/)
  await block.getByRole('textbox', { name: 'Assunto' }).fill('Próximos passos')
  await block.getByRole('button', { name: 'Levar para um rascunho' }).click()
  await expect(page.getByRole('dialog')).toContainText('Nenhum serviço que faça rascunhos')
  await expect(page.getByRole('dialog').getByRole('alert')).toBeHidden()
  await page.getByRole('button', { name: 'Cancelar' }).click()

  // the note changes: the draft step says so too
  await page.getByRole('textbox', { name: 'Minhas notas' }).fill('A proposta fica para o mês que vem.')
  await expect(block.getByRole('status').filter({ hasText: 'A nota mudou' })).toBeVisible()
  await block.getByRole('button', { name: 'Levar para um rascunho' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('A nota mudou depois')
})

test('says when a note did not fit whole in the model', async ({ page }) => {
  const server = await fakeAiServer(() => ({ text: JSON.stringify({ subject: 'Piloto', body: 'Obrigado pela conversa.' }) }))
  try {
    await invoke(page, 'ai.setUrl', { provider: 'custom', url: server.url }); await invoke(page, 'ai.setModel', { tier: 'smart', model: 'custom/pequeno' })
    const note = await invoke<{ id: string }>(page, 'notes.create', { title: 'Piloto com a Marina' })
    await invoke(page, 'notes.setPeople', { id: note.id, people: [{ name: 'Marina Alves', email: 'marina@cliente.com.br' }] })
    await invoke(page, 'notes.setUserDoc', { id: note.id, doc: { type: 'doc', content: Array.from({ length: 40 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Ponto ${i}: ${'detalhe do piloto na escola '.repeat(12)}` }] })) } })
    await page.getByRole('button', { name: /Piloto com a Marina/ }).first().click()
    const block = page.getByRole('region', { name: 'Mensagem de acompanhamento' })
    await block.getByRole('button', { name: 'Sugerir mensagem' }).click()
    await expect(block.getByRole('status').filter({ hasText: 'não couberam inteiras' })).toBeVisible()
  } finally { await server.close() }
})
