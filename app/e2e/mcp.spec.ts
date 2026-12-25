import { createServer } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { expect, test } from './app'

const freePort = (): Promise<number> => new Promise((resolve) => {
  const s = createServer()
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) })
})

test('connects an assistant with the copied text, lets it change a note and takes the change back', async ({ electronApp, page }) => {
  const port = await freePort()
  // the real clipboard belongs to whoever is using this computer
  await electronApp.evaluate(({ clipboard }) => { clipboard.writeText = async (text: string) => { (globalThis as { copied?: string }).copied = text } })
  const id = await page.evaluate(async (port) => {
    await window.acai.invoke('app.setSetting', { key: 'api.port', value: port })
    const made = await window.acai.invoke('notes.create', { title: 'Reforma da escola' }) as { value: { id: string } }
    await window.acai.invoke('notes.setUserDoc', { id: made.value.id, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'O telhado custa 9.500 reais' }] }] } })
    return made.value.id
  }, port)
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Assistentes' }).click()
  const state = page.getByRole('main').getByRole('status')
  await expect(state).toHaveText('Desligada')
  await page.getByRole('switch', { name: 'Permitir que assistentes leiam as notas' }).click()
  await expect(state).toHaveText(`Funcionando em http://127.0.0.1:${port}/mcp`)
  await page.getByLabel('Nome do programa').fill('Claude')
  await page.keyboard.press('Enter')
  const claude = page.getByRole('group', { name: 'Claude' })
  await expect(claude).toContainText('Ainda não pediu nada')
  await claude.getByRole('button', { name: 'Copiar texto' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Assistente que abre programas' }).click()
  await expect(page.getByText('Texto copiado, com a chave')).toBeVisible()

  const copied = await electronApp.evaluate(() => (globalThis as { copied?: string }).copied!)
  const { command, args, env } = (JSON.parse(copied) as { mcpServers: { acai: { command: string; args: string[]; env: Record<string, string> } } }).mcpServers.acai
  await expect(page.locator('main')).not.toContainText(env.ACAI_MCP_TOKEN!)
  // the command for the terminal goes without the key, which is copied apart
  const copy = async (item: string) => { await claude.getByRole('button', { name: 'Copiar texto' }).click(); await page.getByRole('menuitem', { name: item, exact: true }).click() }
  await copy('Claude Code')
  await expect(page.getByText('Comando copiado, sem a chave.')).toBeVisible()
  expect(await electronApp.evaluate(() => (globalThis as { copied?: string }).copied)).not.toContain(env.ACAI_MCP_TOKEN)
  await copy('Só a chave')
  await expect(page.getByText('Chave copiada')).toBeVisible()
  expect(await electronApp.evaluate(() => (globalThis as { copied?: string }).copied)).toBe(env.ACAI_MCP_TOKEN)
  const assistant = new Client({ name: 'e2e', version: '1' })
  await assistant.connect(new StdioClientTransport({ command, args, env }))
  try {
    const ask = async (name: string, input: object) => ((await assistant.callTool({ name, arguments: input as Record<string, unknown> })).content as { text: string }[])[0]!.text
    expect(await ask('find_notes', { words: 'telhado' })).toContain(id)
    expect(await ask('rename_note', { note: id, title: 'Outro nome' })).not.toContain('done')
    const asked = page.getByRole('list', { name: 'O que os assistentes pediram' })
    await expect(asked.getByText('Procurou notas: telhado')).toBeVisible()
    await expect(asked.getByRole('listitem').first()).toContainText('Mudou o título: Reforma da escola · recusado, não pode alterar')
    await ask('find_notes', { person: 'Marina', from: '2026-05-01' })
    await expect(asked.getByRole('listitem').first()).toContainText('Procurou notas · com Marina, desde 01/05/2026')
    await page.getByRole('switch', { name: 'Permitir alterações: Claude' }).click()
    await expect.poll(() => ask('rename_note', { note: id, title: 'Outro nome' })).toContain('done')
    await expect(asked.getByRole('listitem').first()).toContainText('Mudou o título: Outro nome')
    await expect(claude).toContainText('Último pedido em')
    await ask('create_folder', { name: 'Obras' })
    expect(await ask('create_note', { title: 'Lista de compras', text: '- telhas' })).toContain('id')
  } finally { await assistant.close() }

  await expect(page.getByText('Claude alterou "Outro nome".')).toBeVisible()
  await expect(page.getByText('Claude criou a pasta "Obras".')).toBeVisible()
  await expect(page.getByText('Claude criou a nota "Lista de compras".')).toBeVisible()
  await page.getByRole('button', { name: 'Desfazer: Lista de compras, Nota criada' }).click()
  await expect(page.getByRole('button', { name: 'Refazer: Lista de compras, Nota criada' })).toBeVisible()
  await page.getByRole('button', { name: 'Desfazer: Obras, Pasta criada' }).click()
  await expect(page.getByRole('button', { name: 'Refazer: Obras, Pasta criada' })).toBeVisible()
  await page.getByRole('button', { name: 'Desfazer: Outro nome, Título' }).click()
  await expect(page.getByRole('button', { name: 'Refazer: Reforma da escola, Título' })).toBeVisible()
  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByRole('button', { name: /Reforma da escola/ }).first()).toBeVisible()
})
