import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type Page } from '@playwright/test'
import { docText, markdownToDoc } from '../src/shared/doc'
import { accept, localServer, type LocalServer } from '../test/server'
import { expect, keepKeys, test } from './app'
import { shots } from './shots'

const PASSWORD = 'test-password-only'
let server: LocalServer
test.beforeEach(async () => { server = await localServer() })
test.afterEach(async () => { await server.close() })

/** A second person's app, with its own empty profile. */
async function secondApp() {
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-b-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  await keepKeys(app)
  return { app, page: await app.firstWindow(), async close() { await app.close(); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) } }
}

/** What the screens do not offer yet, or what another test already clicks through. */
async function invoke<T = any>(page: Page, channel: string, input?: unknown): Promise<T> {
  const r = await page.evaluate(([c, i]) => window.acai.invoke(c as string, i), [channel, input] as const) as { ok: boolean; value?: T; error?: { code: string } }
  if (!r.ok) throw new Error(`${channel}: ${r.error?.code}`)
  return r.value as T
}
const texts = async (page: Page): Promise<Record<string, string>> => {
  const out: Record<string, string> = {}
  for (const n of await invoke<{ id: string; title: string }[]>(page, 'notes.list', {})) out[n.title] = docText((await invoke(page, 'notes.get', { id: n.id })).userDoc)
  return out
}
const write = async (page: Page, title: string, text: string) => {
  const note = (await invoke<{ id: string; title: string }[]>(page, 'notes.list', {})).find((n) => n.title === title)!
  await invoke(page, 'notes.setUserDoc', { id: note.id, doc: markdownToDoc(text) })
}

test('two people share a folder through a local server', async ({ electronApp, page }) => {
  test.setTimeout(150_000)
  const ownerLink = server.workspace('Equipe Exemplo', 'ana@example.com')
  await invoke(page, 'share.connect', { url: server.url })
  const ana = await invoke(page, 'share.useLink', { link: ownerLink, name: 'Ana Exemplo', password: PASSWORD })
  const anaSession = await server.api('POST', '/api/v1/auth/login', undefined, { email: 'ana@example.com', password: PASSWORD })
  const invited = await server.api('POST', `/api/v1/workspaces/${ana.workspaces[0].id}/invites`, anaSession.token, { email: 'bia@example.com', role: 'member' })
  await accept(server, invited.link, 'Bia Exemplo')

  const other = await secondApp()
  try {
    const bia = other.page
    await invoke(bia, 'share.connect', { url: server.url })
    await invoke(bia, 'share.signIn', { email: 'bia@example.com', password: PASSWORD })

    // Ana shares a new folder with Bia and writes a note in it
    await page.getByRole('button', { name: 'Pastas da equipe' }).click()
    await page.getByRole('button', { name: 'Compartilhar pasta' }).click()
    const dialog = page.getByRole('dialog', { name: 'Compartilhar pasta' })
    await dialog.getByLabel('Nome da pasta').fill('Produto')
    await dialog.getByRole('combobox', { name: 'Acesso de Bia Exemplo' }).click()
    await page.getByRole('option', { name: 'Edita', exact: true }).click()
    await shots(electronApp, page, 'share-folder')
    await dialog.getByRole('button', { name: 'Compartilhar pasta' }).click()
    await expect(dialog).toBeHidden()
    await page.getByRole('region', { name: 'Produto' }).getByRole('button', { name: 'Nova nota' }).click()
    const title = page.getByLabel('Título da nota')
    await title.fill('Roteiro')
    await title.blur()
    await expect.poll(() => texts(page)).toHaveProperty('Roteiro')
    await write(page, 'Roteiro', 'Primeira versão do roteiro')
    await invoke(page, 'sharedFolders.sync')

    // it arrives in Bia's app, in her own copy of the folder
    await bia.getByRole('button', { name: 'Pastas da equipe' }).click()
    const folder = bia.getByRole('region', { name: 'Produto' })
    await expect(folder.getByText('De Ana Exemplo · você edita')).toBeVisible()
    await folder.getByRole('button', { name: 'Roteiro' }).click()
    expect(await texts(bia)).toEqual({ Roteiro: 'Primeira versão do roteiro' })

    // she comments and mentions Ana
    await bia.getByRole('button', { name: '0 comentários' }).click()
    const comments = bia.getByRole('dialog', { name: 'Comentários' })
    await comments.getByRole('textbox', { name: 'Escreva um comentário' }).fill('Falta o prazo, @Ana Exemplo')
    await comments.getByRole('button', { name: 'Comentar' }).click()
    await expect(comments.getByText('Falta o prazo, @Ana Exemplo')).toBeVisible()
    await shots(other.app, bia, 'comments')
    await bia.keyboard.press('Escape')
    await expect(bia.getByRole('button', { name: '1 comentário' })).toBeVisible()

    await page.getByRole('button', { name: 'Pastas da equipe' }).click()
    await expect(page.getByText('Bia Exemplo em “Roteiro”')).toBeVisible()
    await shots(electronApp, page, 'folders')

    // her change reaches Ana
    await write(bia, 'Roteiro', 'Versão revista pela Bia')
    await invoke(bia, 'sharedFolders.sync')
    await invoke(page, 'sharedFolders.sync')
    expect(await texts(page)).toEqual({ Roteiro: 'Versão revista pela Bia' })

    // both change it with the server away: both versions survive
    await server.stop()
    await write(page, 'Roteiro', 'Ana sem conexão')
    await write(bia, 'Roteiro', 'Bia sem conexão')
    expect((await invoke(bia, 'sharedFolders.sync')).error).toBe('server_offline')
    await server.start()
    await invoke(page, 'sharedFolders.sync')
    await invoke(bia, 'sharedFolders.sync')
    await invoke(page, 'sharedFolders.sync')
    const both = { Roteiro: 'Ana sem conexão', 'Roteiro (minha versão)': 'Bia sem conexão' }
    expect(await texts(page)).toEqual(both)
    expect(await texts(bia)).toEqual(both)

    // Ana takes Bia out: the copies Bia received leave her app, and what she wrote stays
    await page.getByRole('region', { name: 'Produto' }).getByRole('button', { name: 'Gerenciar acesso' }).click()
    const manage = page.getByRole('dialog', { name: 'Gerenciar acesso' })
    await manage.getByRole('combobox', { name: 'Acesso de Bia Exemplo' }).click()
    await page.getByRole('option', { name: 'Sem acesso' }).click()
    await manage.getByRole('button', { name: 'Salvar' }).click()
    await expect(manage).toBeHidden()
    await invoke(bia, 'sharedFolders.sync')
    expect(await texts(bia)).toEqual({ 'Roteiro (minha versão)': 'Bia sem conexão' })
    expect(await invoke(bia, 'sharedFolders.folders')).toEqual([])
    expect(await texts(page)).toEqual(both)

    // with the server away, nothing Ana asks for is shown as done
    await server.stop()
    const card = page.getByRole('region', { name: 'Produto' })
    await card.getByRole('button', { name: 'Gerenciar acesso' }).click()
    // the list of members cannot be asked for, so it is the workspace choice that changes
    await manage.getByRole('combobox', { name: 'Quem tem acesso' }).click()
    await page.getByRole('option', { name: 'Espaço de trabalho inteiro' }).click()
    await manage.getByRole('button', { name: 'Salvar' }).click()
    await expect(card.getByText('A mudança de acesso ainda não foi confirmada', { exact: false })).toBeVisible()
    const [shared] = await invoke<{ folderId: string }[]>(page, 'sharedFolders.folders')
    const note = (await invoke<{ id: string; title: string }[]>(page, 'notes.list', {})).find((n) => n.title === 'Roteiro')!
    await invoke(page, 'notes.removeFromFolder', { ids: [note.id], folderId: shared!.folderId })
    await expect(card.getByText('1 nota tirada daqui ainda pode estar no servidor', { exact: false })).toBeVisible()
    await shots(electronApp, page, 'folder-pending')

    await card.getByRole('button', { name: 'Parar de compartilhar' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Parar de compartilhar' }).click()
    await expect(card.getByText('Parada ainda não confirmada', { exact: false })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Gerenciar acesso' })).toHaveCount(0)
    await shots(electronApp, page, 'folder-stopping')

    // signed out, it still says what is shared
    await invoke(page, 'share.signOut')
    await expect(page.getByRole('region', { name: 'Continuam compartilhadas' }).getByText('Produto')).toBeVisible()
    await shots(electronApp, page, 'folder-signed-out')

    await server.start()
    await invoke(page, 'share.signIn', { email: 'ana@example.com', password: PASSWORD })
    await invoke(page, 'sharedFolders.sync')
    expect(await invoke(page, 'sharedFolders.folders')).toEqual([])
    await expect(page.getByText('Nenhuma pasta compartilhada')).toBeVisible()
  } finally {
    await other.close()
  }
})
