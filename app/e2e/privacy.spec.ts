import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import { expect, test } from './app'

const exports = mkdtempSync(join(tmpdir(), 'acai-e2e-export-'))
// stands in for the folder dialog; the app reads it only in fake mode
process.env.ACAI_PRIVACY_EXPORT_DIR = exports
test.afterAll(() => rmSync(exports, { recursive: true, force: true, maxRetries: 5 }))

const invoke = (page: Page, channel: string, input?: unknown) => page.evaluate(([c, i]) => window.acai.invoke(c as string, i), [channel, input])
const settings = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}
const lockScreen = (page: Page) => page.getByRole('dialog', { name: 'O Açaí está bloqueado' })
const focusOnLockScreen = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]'))
async function setPassword(page: Page, password: string): Promise<void> {
  await settings(page, 'Bloqueio do app')
  await page.getByLabel('Nova senha', { exact: true }).fill(password)
  await page.getByLabel('Repita a nova senha').fill(password)
  await page.getByRole('button', { name: 'Ativar bloqueio' }).click()
  await expect(page.getByRole('button', { name: 'Bloquear agora' })).toBeVisible()
}

test('shows where the data is and exports it without passwords', async ({ page }) => {
  await invoke(page, 'notes.create', { title: 'Reunião de orçamento' })
  await settings(page, 'Seus dados')
  await expect(page.getByText(/acai\.sqlite/)).toBeVisible()
  await page.getByRole('button', { name: 'Escolher pasta' }).click()
  await expect(page.getByText('1 nota exportada para:')).toBeVisible()
  const [folder] = readdirSync(exports)
  expect(folder).toMatch(/^Acai-\d{4}-\d{2}-\d{2}$/)
  expect(readdirSync(join(exports, folder!, 'notas'))[0]).toContain('Reunião de orçamento.md')
  expect(readFileSync(join(exports, folder!, 'data.json'), 'utf8')).not.toContain('"secrets"')
  expect(existsSync(join(exports, folder!, 'data.json'))).toBe(true)
})

test('asks before a shorter retention rule and keeps the person\'s notice', async ({ electronApp, page }) => {
  // the person's real clipboard is left alone
  await electronApp.evaluate(({ clipboard }) => { clipboard.writeText = (async (text: string) => { (globalThis as Record<string, unknown>).copied = text }) as typeof clipboard.writeText })
  await settings(page, 'Privacidade')
  const rule = page.getByRole('combobox', { name: 'Apagar transcrições' })
  await rule.click()
  await page.getByRole('option', { name: 'Após 1 mês' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Salvar esta regra?' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await expect(rule).toHaveText(/Nunca/)
  await rule.click()
  await page.getByRole('option', { name: 'Após 1 mês' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Salvar' }).click()
  await expect(rule).toHaveText(/Após 1 mês/)
  // a longer rule deletes nothing, so it is saved without asking
  await rule.click()
  await page.getByRole('option', { name: 'Após 1 ano' }).click()
  await expect(rule).toHaveText(/Após 1 ano/)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)

  const notice = page.getByLabel('Texto do aviso')
  await expect(notice).toHaveValue(/inteligência artificial/)
  await notice.fill('Pessoal, vou transcrever. Tudo bem?')
  await page.getByRole('button', { name: 'Início' }).click()
  await settings(page, 'Privacidade')
  await expect(notice).toHaveValue('Pessoal, vou transcrever. Tudo bem?')
  await page.getByRole('button', { name: 'Copiar' }).click()
  await expect.poll(() => electronApp.evaluate(() => (globalThis as Record<string, unknown>).copied)).toBe('Pessoal, vou transcrever. Tudo bem?')
  await page.getByRole('button', { name: 'Restaurar padrão' }).click()
  await expect(notice).toHaveValue(/inteligência artificial/)
  await page.getByRole('combobox', { name: 'Idioma do aviso' }).click()
  await page.getByRole('option', { name: 'English' }).click()
  await expect(notice).toHaveValue(/AI notes app/)
})

test('locks over an open dialog, keeps keys and focus on the lock screen, and unlocks', async ({ page }) => {
  await setPassword(page, 'uva-passa')
  await settings(page, 'Seus dados')
  await page.getByRole('button', { name: 'Apagar tudo' }).click()
  const erase = page.getByRole('dialog', { name: 'Apagar todos os dados?' })
  await expect(erase).toBeVisible()
  await invoke(page, 'privacy.lock')
  await expect(lockScreen(page)).toBeVisible()
  await expect(page.locator('#root')).toHaveAttribute('inert', '')

  const password = page.getByLabel('Senha', { exact: true })
  await expect(password).toBeFocused()
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press(i < 4 ? 'Tab' : 'Shift+Tab')
    expect(await focusOnLockScreen(page)).toBe(true)
  }
  // the app's shortcuts and Escape do nothing behind the screen
  await page.keyboard.press('ControlOrMeta+[')
  await page.keyboard.press('ControlOrMeta+s')
  await page.keyboard.press('Escape')

  await password.fill('errada')
  await password.press('Enter')
  await expect(lockScreen(page).getByRole('alert')).toHaveText('Senha incorreta.')
  await password.fill('uva-passa')
  await password.press('Enter')
  await expect(lockScreen(page)).toHaveCount(0)
  await expect(page.locator('#root')).not.toHaveAttribute('inert')
  // nothing moved while it was locked: the dialog, the page and the sidebar are as they were
  await expect(erase).toBeVisible()
  await erase.getByRole('button', { name: 'Cancelar' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Seus dados' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Barra lateral' })).toBeVisible()

  await page.getByRole('button', { name: 'Bloquear', exact: true }).click()
  await expect(lockScreen(page)).toBeVisible()
})

test('starts locked, and a forgotten password only leads to deleting everything', async ({}) => {
  // it starts the app twice
  test.slow()
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const launch = () => _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  let app: ElectronApplication = await launch()
  try {
    let page = await app.firstWindow()
    await invoke(page, 'notes.create', { title: 'Segredo do cliente' })
    await setPassword(page, 'uva-passa')
    await app.close()

    app = await launch()
    page = await app.firstWindow()
    await expect(lockScreen(page)).toBeVisible()
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    // the password stored before the restart still opens it
    await page.getByLabel('Senha', { exact: true }).fill('uva-passa')
    await page.getByRole('button', { name: 'Desbloquear' }).click()
    await expect(lockScreen(page)).toHaveCount(0)
    await invoke(page, 'privacy.lock')

    await page.getByRole('button', { name: 'Esqueci a senha' }).click()
    const confirm = lockScreen(page).getByRole('button', { name: 'Apagar tudo' })
    await expect(confirm).toBeDisabled()
    await page.getByLabel('Digite APAGAR para confirmar').fill('apagar')
    // deleting takes as long as the disk needs, many seconds at times: here, until the test lets it go on
    await app.evaluate(({ session }) => {
      const pages = session.defaultSession, real = pages.clearStorageData.bind(pages)
      const held = new Promise<void>((go) => { (globalThis as { goOn?: () => void }).goOn = go })
      pages.clearStorageData = async (options) => { await held; await real(options) }
    })
    await confirm.click()
    await expect(lockScreen(page).getByText('Apagando tudo…')).toBeVisible()
    await expect(confirm).toBeDisabled()
    // the end of it is that the app starts anew
    const anew = page.waitForEvent('load')
    await app.evaluate(() => (globalThis as { goOn?: () => void }).goOn!())
    await anew

    await expect(lockScreen(page)).toHaveCount(0)
    await expect(page.getByText('Nenhuma nota ainda')).toBeVisible()
    await expect(page.getByText('Segredo do cliente')).toHaveCount(0)
    expect(app.windows()).toHaveLength(1)
  } finally {
    await app.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('offers to hide sensitive values from the AI, and says when there is no connection', async ({ page }) => {
  await settings(page, 'Privacidade')
  const hide = page.getByRole('switch', { name: 'Ocultar CPF, cartão, telefone e e-mail' })
  await expect(hide).not.toBeChecked()
  await hide.click()
  await expect(hide).toBeChecked()
  await expect.poll(async () => ((await invoke(page, 'app.settings')) as { value: Record<string, unknown> }).value['privacy.maskSensitive']).toBe(true)

  const offline = page.getByRole('status').filter({ hasText: 'Sem conexão com a rede' })
  await expect(offline).toHaveCount(0)
  await page.context().setOffline(true)
  await expect(offline).toBeVisible()
  await page.context().setOffline(false)
  await expect(offline).toHaveCount(0)
})

test('keeps what was noted about one meeting apart after a merge, with a way to note the other', async ({ page }) => {
  const ids = await page.evaluate(async () => {
    const make = async (title: string) => ((await window.acai.invoke('notes.create', { title })) as { value: { id: string } }).value.id
    const a = await make('Primeira'), b = await make('Segunda')
    await window.acai.invoke('privacy.setTold', { noteId: a, what: 'told' })
    await window.acai.invoke('documents.merge', { ids: [a, b] })
    return [a, b]
  })
  expect(ids).toHaveLength(2)
  await page.getByRole('button', { name: /Primeira/ }).first().click()
  await expect(page.getByText(/Conversa de .* · Avisados · anotado em/)).toBeVisible()
  await page.getByRole('button', { name: 'Avisei as pessoas' }).click()
  await expect(page.getByText(/Avisados · anotado em/)).toHaveCount(2)
})

test('offers nothing more to note when both merged meetings were noted', async ({ page }) => {
  await page.evaluate(async () => {
    const make = async (title: string) => {
      const id = ((await window.acai.invoke('notes.create', { title })) as { value: { id: string } }).value.id
      await window.acai.invoke('privacy.setTold', { noteId: id, what: 'told' })
      return id
    }
    await window.acai.invoke('documents.merge', { ids: [await make('Terceira'), await make('Quarta')] })
  })
  await page.getByRole('button', { name: /Terceira/ }).first().click()
  await expect(page.getByText(/Conversa de .* · Avisados · anotado em/)).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Avisei as pessoas' })).toHaveCount(0)
})

