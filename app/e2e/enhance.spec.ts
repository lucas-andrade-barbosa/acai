import type { Page } from '@playwright/test'
import { fakeAiServer } from '../test/fakes/ai-server'
import { expect, test } from './app'

const noteId = async (page: Page) => (await page.evaluate(() => window.acai.invoke('notes.list', {})) as { value: { id: string }[] }).value[0]!.id
const aiText = async (page: Page, id: string) => (await page.evaluate((i) => window.acai.invoke('notes.get', { id: i }), id) as { value: { aiText: string } }).value.aiText
const LINES = ['orçamento de 9.500 reais', 'contrato até sexta', 'falar com a escola']

test('writes the notes, tries another template and goes back', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Escrever notas' })).toHaveCount(0)
  const id = await noteId(page)
  await page.evaluate(([i, lines]) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: (lines as string[]).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } }), [id, LINES] as const)

  await page.getByRole('button', { name: 'Escrever notas' }).click()
  const options = page.getByRole('button', { name: /^Opções das notas da IA/ })
  await expect(options).toHaveAccessibleName(/A IA escolhe as seções/)
  await expect.poll(() => aiText(page, id)).toContain('Resumo')

  await options.click()
  await page.getByRole('menuitem', { name: 'Reunião de equipe' }).click()
  await expect(options).toHaveAccessibleName(/Reunião de equipe/)
  await expect.poll(() => aiText(page, id)).toContain('Novidades por pessoa')

  await options.click()
  await page.getByRole('menuitem', { name: 'Versões anteriores…' }).click()
  await expect(page.getByRole('dialog')).toContainText('Resumo')
  await page.getByRole('button', { name: 'Usar esta versão' }).click()
  await expect(options).toHaveAccessibleName(/A IA escolhe as seções/)
  expect(await aiText(page, id)).toContain('Resumo')
})

test('trying again after a failure keeps the instruction', async ({ page }) => {
  const server = await fakeAiServer([{ status: 401, message: 'wrong key' }, { text: '- Prazo na sexta' }, { text: 'Prazos' }])
  try {
    await page.evaluate(async (url) => { await window.acai.invoke('ai.setUrl', { provider: 'custom', url }); for (const tier of ['smart', 'fast']) await window.acai.invoke('ai.setModel', { tier, model: 'custom/meu-modelo' }) }, server.url)
    await page.getByRole('button', { name: 'Nova nota' }).click()
    await expect(page.getByLabel('Título da nota')).toBeVisible()
    const id = await noteId(page)
    await page.evaluate(([i, lines]) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: (lines as string[]).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } }), [id, LINES] as const)
    await page.getByRole('button', { name: /^Opções das notas da IA/ }).click()
    await page.getByRole('menuitem', { name: 'Escrever com uma instrução…' }).click()
    await page.getByLabel('Instrução').fill('Foque nos prazos')
    await page.getByRole('dialog').getByRole('button', { name: 'Escrever' }).click()
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect.poll(() => aiText(page, id)).toContain('Prazo na sexta')
    const [first, second] = server.seen.map((r) => JSON.stringify(r.body.messages))
    expect(first).toContain('Foque nos prazos')
    expect(second).toBe(first)
  } finally { await server.close() }
})

test('makes a template and offers it in the note', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Notas da IA' }).click()
  await page.getByRole('button', { name: 'Novo modelo' }).click()
  await page.getByLabel('Nome', { exact: true }).fill('Visita à obra')
  await page.getByLabel('Título da seção 1').fill('Pendências da obra')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('switch', { name: 'Mostrar "Visita à obra" nas notas' })).toBeChecked()
  await page.getByRole('switch', { name: 'Mostrar "Projeto" nas notas' }).click()
  await page.getByRole('button', { name: 'Editar: Reunião de equipe' }).click()
  await expect(page.getByLabel('Título da seção 2')).toHaveValue('Impedimentos')
  await expect(page.getByRole('button', { name: 'Voltar ao original' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancelar' }).click()

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  const id = await noteId(page)
  await page.evaluate((i) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'piso da sala' }] }] } }), id)
  await page.getByRole('button', { name: 'Opções das notas da IA' }).click()
  await expect(page.getByRole('menuitem', { name: 'Projeto', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Visita à obra' }).click()
  await expect.poll(() => aiText(page, id)).toContain('Pendências da obra')
})

test('a folder chooses the template for the notes in it', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova pasta' }).click()
  await page.getByLabel('Nome').fill('Equipe')
  const template = page.getByRole('combobox', { name: 'Modelo das notas da IA' })
  await expect(template).toHaveText('O de sempre')
  await template.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: 'Reunião de equipe' }).click()
  await page.getByRole('button', { name: 'Criar' }).click()
  await expect(page.getByRole('heading', { name: 'Equipe' })).toBeVisible()

  // the choice is there when the folder is edited
  await page.getByRole('main').getByRole('button', { name: 'Opções de Equipe' }).click()
  await page.getByRole('menuitem', { name: 'Editar', exact: true }).click()
  await expect(template).toHaveText('Reunião de equipe')
  await page.keyboard.press('Escape')
  await expect(template).toHaveCount(0)

  const [folder] = (await page.evaluate(() => window.acai.invoke('notes.folders', undefined)) as { value: { id: string }[] }).value
  await page.getByRole('button', { name: 'Nova nota' }).first().click()
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  const id = await noteId(page)
  await page.evaluate(([i, f]) => window.acai.invoke('notes.addToFolder', { ids: [i], folderId: f }), [id, folder!.id] as const)
  await page.evaluate(([i, lines]) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: (lines as string[]).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } }), [id, LINES] as const)
  // which template, and why, before writing and afterwards
  const options = page.getByRole('button', { name: /^Opções das notas da IA/ })
  await expect(options).toHaveAccessibleName(/Reunião de equipe, da pasta Equipe$/)
  await page.getByRole('button', { name: 'Escrever notas' }).click()
  await expect.poll(() => aiText(page, id)).toContain('Novidades por pessoa')
  await expect(options).toHaveAccessibleName(/Reunião de equipe, da pasta Equipe$/)
  await options.click()
  await page.getByRole('menuitem', { name: 'A IA escolhe as seções' }).click()
  await expect(options).toHaveAccessibleName(/A IA escolhe as seções, escolhido por você$/)

  // a folder inside it names what it gets, and can go with the usual one instead
  await page.getByRole('button', { name: 'Nova pasta' }).click()
  await page.getByLabel('Nome').fill('Diária')
  await expect(template).toHaveText('O de sempre')
  await page.getByRole('combobox', { name: 'Dentro de' }).click()
  await page.getByRole('option', { name: 'Equipe' }).click()
  await expect(template).toHaveText('Reunião de equipe, da pasta Equipe')
  await template.click()
  await page.getByRole('option', { name: 'Nenhum, usar o de sempre' }).click()
  await page.getByRole('button', { name: 'Criar' }).click()
  await expect(page.getByRole('heading', { name: 'Diária' })).toBeVisible()
  await page.getByRole('main').getByRole('button', { name: 'Opções de Diária' }).click()
  await page.getByRole('menuitem', { name: 'Editar', exact: true }).click()
  await expect(template).toHaveText('Nenhum, usar o de sempre')
})

test('a rule made with the keyboard chooses the template by type of meeting', async ({ page }) => {
  const key = (k: string) => page.keyboard.press(k)
  const rules = async () => ((await page.evaluate(() => window.acai.invoke('app.settings', undefined)) as { value: Record<string, unknown> }).value['enhance.rules'] as { when: { is: string } }[]).map((r) => r.when.is)
  const pick = async (name: string, option: string) => {
    await page.getByRole('combobox', { name, exact: true }).focus(); await key('Enter')
    const item = page.getByRole('option', { name: option, exact: true })
    await expect(item).toBeVisible()
    // the list opens at the present choice, which can be below the one wanted
    for (let i = 0; i < 15; i++) await key('ArrowUp')
    for (let i = 0; i < 15 && !(await item.getAttribute('data-highlighted').then((x) => x !== null)); i++) await key('ArrowDown')
    await key('Enter')
    await expect(page.getByRole('combobox', { name, exact: true })).toHaveText(option)
  }
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Notas da IA' }).click()
  const add = page.getByRole('button', { name: 'Nova regra' })
  await expect(page.getByText('Nenhuma regra ainda.')).toBeVisible()

  await add.focus(); await key('Enter')
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeDisabled()
  await page.getByLabel('Palavras').focus()
  await page.keyboard.type('daily, reunião semanal')
  await pick('Modelo', 'Reunião de equipe')
  await page.getByLabel('Palavras').focus(); await key('Enter')
  await expect(page.getByText('1. Título com “daily” ou “reunião semanal”')).toBeVisible()

  await add.focus(); await key('Enter')
  await pick('Que reuniões', 'Conforme quem participa')
  await expect(page.getByText('O Açaí ainda não sabe qual é a sua empresa')).toBeVisible()
  await pick('Quem participa', 'Só eu')
  await expect(page.getByText('Sem evento ou sem essa lista, não dá para saber')).toBeVisible()
  await pick('Modelo', 'Projeto')
  await page.getByRole('button', { name: 'Salvar' }).focus(); await key('Enter')
  await expect(page.getByText('2. Reunião sem outras pessoas')).toBeVisible()

  // the order is the person's, and the focus stays with the rule that moved
  await page.getByRole('button', { name: 'Subir regra: reunião sem outras pessoas' }).focus(); await key('Enter')
  await expect(page.getByText('1. Reunião sem outras pessoas')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Editar: reunião sem outras pessoas' })).toBeFocused()
  await expect.poll(rules).toEqual(['who', 'words'])

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByLabel('Título da nota').fill('Daily do produto')
  const id = await noteId(page)
  await page.evaluate(([i, lines]) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: (lines as string[]).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } }), [id, LINES] as const)
  const options = page.getByRole('button', { name: /^Opções das notas da IA/ })
  // typed notes with nobody listed do not say that nobody else was there, so the first rule does not fit
  await expect(options).toHaveAccessibleName(/Reunião de equipe, título com “daily” ou “reunião semanal”$/)

  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Notas da IA' }).click()
  await page.getByRole('button', { name: 'Excluir regra: reunião sem outras pessoas' }).focus(); await key('Enter')
  await expect(page.getByRole('button', { name: /^Editar: título com/ })).toBeFocused()
  await expect.poll(rules).toEqual(['words'])
})

test('the window itself never moves, however long a page of settings is', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Notas da IA' }).click()
  await expect(page.getByRole('button', { name: 'Editar: Sessão de ideias' })).toBeVisible()
  expect(await page.evaluate(() => {
    const root = document.getElementById('root')!
    window.scrollTo(0, 400); root.scrollTop = 400
    return { taller: document.documentElement.scrollHeight - innerHeight, window: scrollY, root: root.scrollTop }
  })).toEqual({ taller: 0, window: 0, root: 0 })
})
test('a template says how it is written, and favourites come first', async ({ page }) => {
  const pick = async (name: string, option: string) => {
    await page.getByRole('combobox', { name, exact: true }).focus(); await page.keyboard.press('Enter')
    await page.getByRole('option', { name: option, exact: true }).click()
  }
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Notas da IA' }).click()
  await page.getByRole('button', { name: 'Editar: Sessão de ideias' }).click()
  await pick('Tamanho', 'Notas curtas')
  await pick('Forma', 'Texto corrido')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByText('notas curtas, texto corrido')).toBeVisible()

  // the star keeps the keyboard when its row changes places, going up and coming back
  const star = page.getByRole('button', { name: 'Favorito: Sessão de ideias' }), edit = page.getByRole('button', { name: /^Editar: / })
  for (const [pressed, first] of [['true', true], ['false', false], ['true', true]] as const) {
    await star.focus(); await page.keyboard.press('Enter')
    await expect(star).toHaveAttribute('aria-pressed', pressed)
    if (first) await expect(edit.first()).toHaveAccessibleName('Editar: Sessão de ideias'); else await expect(edit.first()).not.toHaveAccessibleName('Editar: Sessão de ideias')
    await expect(star).toBeFocused()
  }

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  const id = await noteId(page)
  await page.evaluate(([i, lines]) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: (lines as string[]).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } }), [id, LINES] as const)
  // shown before writing: beside the template that will be used, and in the list
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'enhance.template', value: 'acai-ideas' }))
  const how = page.getByRole('main').getByText('notas curtas, texto corrido')
  await expect(how).toBeVisible()
  await page.getByRole('button', { name: /^Opções das notas da IA/ }).click()
  await expect(page.getByRole('menuitem').nth(1)).toHaveText('Sessão de ideias · notas curtas, texto corrido')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Escrever notas' }).click()
  await expect.poll(() => aiText(page, id)).toContain('orçamento de 9.500 reais')
  await expect(how).toHaveCount(0)

  // a language chosen in the note wins over the template's, and the list does not say otherwise
  const invoke = (name: string, input: unknown) => page.evaluate(([n, i]) => window.acai.invoke(n as string, i), [name, input] as const)
  const { value: all } = await invoke('enhance.templates', undefined) as { value: { id: string; style: object }[] }
  const ideas = all.find((x) => x.id === 'acai-ideas')!
  await invoke('enhance.saveTemplate', { ...ideas, style: { ...ideas.style, language: 'en' } })
  const options = page.getByRole('button', { name: /^Opções das notas da IA/ }), item = page.getByRole('menuitem').nth(1)
  await options.click()
  await expect(item).toHaveText('Sessão de ideias · notas curtas, texto corrido, em inglês')
  await page.keyboard.press('Escape')
  await invoke('enhance.run', { noteId: id, language: 'es' })
  await expect.poll(async () => ((await invoke('notes.get', { id })) as { value: { summaryLanguage: string | null } }).value.summaryLanguage).toBe('es')
  await options.click()
  await expect(item).toHaveText('Sessão de ideias · notas curtas, texto corrido')
})

test('templates are put in order and duplicated with the keyboard', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Notas da IA' }).click()
  const names = () => page.getByRole('button', { name: /^Editar: / }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')!.slice(8)))
  const up = page.getByRole('button', { name: 'Subir modelo: Primeira conversa com cliente' })
  await expect(page.getByRole('button', { name: 'Subir modelo: Conversa individual' })).toBeDisabled()
  await up.focus(); await page.keyboard.press('Enter')
  await expect.poll(async () => (await names()).slice(0, 3)).toEqual(['Conversa individual', 'Primeira conversa com cliente', 'Reunião de equipe'])
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await names())[0]).toBe('Primeira conversa com cliente')
  // it cannot go further up, the keyboard stays where it was, and one more press does nothing
  await expect(up).toBeDisabled()
  await expect(up).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(up).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Favorito: Primeira conversa com cliente' })).toHaveAttribute('aria-pressed', 'false')
  expect((await names())[0]).toBe('Primeira conversa com cliente')
  await expect(page.getByRole('status').filter({ hasText: 'Primeira conversa com cliente agora é o 1º de 10' })).toBeAttached()

  // leaving the copy unsaved leaves nothing behind
  const copy = page.getByRole('button', { name: 'Duplicar: Primeira conversa com cliente' })
  await copy.press('Enter')
  await expect(page.getByLabel('Nome', { exact: true })).toHaveValue('Primeira conversa com cliente (cópia)')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await names()).toHaveLength(10)
  await copy.press('Enter')
  await expect(page.getByLabel('Título da seção 1')).toHaveValue('Quem é o cliente')
  await page.getByLabel('Nome', { exact: true }).fill('Cliente de consultoria')
  await page.getByRole('button', { name: 'Salvar' }).press('Enter')
  await expect.poll(async () => (await names()).slice(0, 3)).toEqual(['Primeira conversa com cliente', 'Cliente de consultoria', 'Conversa individual'])

  // the original goes away while its copy is being edited
  const gone = await page.evaluate(() => window.acai.invoke('enhance.saveTemplate', { name: 'De passagem' })) as { value: { id: string } }
  await page.getByRole('button', { name: 'Duplicar: De passagem' }).press('Enter')
  await page.evaluate((id) => window.acai.invoke('enhance.deleteTemplate', { id }), gone.value.id)
  await page.getByRole('button', { name: 'Salvar' }).press('Enter')
  await expect.poll(async () => (await names()).at(-1)).toBe('De passagem (cópia)')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Esse modelo não existe mais.')).toHaveCount(0)

  // the same order where a template is chosen
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  const id = await noteId(page)
  await page.evaluate((i) => window.acai.invoke('notes.setUserDoc', { id: i, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'proposta' }] }] } }), id)
  await page.getByRole('button', { name: /^Opções das notas da IA/ }).click()
  await expect(page.getByRole('menuitem').nth(1)).toHaveText('Primeira conversa com cliente')
  await expect(page.getByRole('menuitem').nth(2)).toHaveText('Cliente de consultoria')
})
