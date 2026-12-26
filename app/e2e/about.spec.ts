import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')) as { version: string }
const INSTALLER = Buffer.from('a stand-in for the installer, never run')
let server: Server
let tampered = false

// GitHub on this computer: the app in demo mode talks only to it
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const release = (version: string) => ({ tag_name: `v${version}`, assets: [{ name: `Acai-windows-x64-${version}.exe`, size: INSTALLER.length, digest: `sha256:${createHash('sha256').update(INSTALLER).digest('hex')}`, browser_download_url: `${origin}/installer` }] })
    if (req.url?.endsWith('/releases/latest')) return res.end(JSON.stringify(release('9.0.0')))
    if (req.url?.includes('/releases?')) return res.end(JSON.stringify([release('9.0.0'), release('9.1.0-beta.1')]))
    res.end(tampered ? Buffer.from(INSTALLER).fill(0, 0, 1) : INSTALLER)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  process.env.ACAI_UPDATES_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(async () => {
  delete process.env.ACAI_UPDATES_URL
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

const open = async (page: Page) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Sobre' }).click()
}

test('shows the version and the notices, and updates when asked', async ({ page }) => {
  // the installer the app runs exists only on Windows
  test.skip(process.platform !== 'win32', 'Windows installer')
  await open(page)
  await expect(page.getByText(version, { exact: true })).toBeVisible()
  const auto = page.getByRole('switch', { name: 'Procurar atualizações automaticamente' })
  // it comes turned on, and has already looked
  await expect(auto).toBeChecked()
  await expect(page.getByText('A versão 9.0.0 está disponível')).toBeVisible()
  // the beta choice starts off, says what it means, and looks again when changed
  const beta = page.getByRole('switch', { name: 'Receber versões beta' })
  await expect(beta).not.toBeChecked()
  await expect(page.getByText('Desligar não desinstala nada')).toBeVisible()
  await beta.click()
  await expect(page.getByText('A versão 9.1.0-beta.1 está disponível')).toBeVisible()
  // the question says that it is a test version
  await page.getByRole('main').getByRole('button', { name: 'Baixar' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('Baixar a versão de teste 9.1.0-beta.1?')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar' }).click()
  await beta.click()
  await expect(page.getByText('A versão 9.0.0 está disponível')).toBeVisible()
  await page.getByText('Avisos de terceiros').click()
  await expect(page.getByText('Code copied or adapted from other projects')).toBeVisible()

  const get = page.getByRole('main').getByRole('button', { name: 'Baixar' })
  tampered = true
  await get.click()
  await expect(page.getByRole('main').getByText('O arquivo baixado não confere')).toBeVisible()
  tampered = false
  await get.click()
  await expect(page.getByText('A versão 9.0.0 está pronta para instalar')).toBeVisible()
  await page.getByRole('main').getByRole('button', { name: 'Reiniciar e atualizar' }).click()
  await expect(page.getByRole('main').getByText('Reiniciando para atualizar…')).toBeVisible()
})

test('tells of a new version in one quiet line, which can be put away', async ({ page, electronApp }) => {
  test.skip(process.platform !== 'win32', 'Windows installer')
  const side = page.getByRole('navigation', { name: 'Barra lateral' })
  const line = side.getByRole('button', { name: 'Nova versão' })
  await expect(line).toBeVisible()
  // nothing opened by itself
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await line.click()
  const about = page.getByRole('dialog')
  await expect(about).toContainText('Ele só reinicia quando você mandar.')
  await shots(electronApp, page, 'update-notice')
  await about.getByRole('button', { name: 'Agora não' }).click()
  await expect(line).toHaveCount(0)
  // settings still tell, and starting it there brings the line back
  await open(page)
  await expect(page.getByRole('main').getByText('A versão 9.0.0 está disponível')).toBeVisible()
  await page.getByRole('main').getByRole('button', { name: 'Baixar' }).click()
  await page.getByRole('button', { name: 'Início' }).click()
  const ready = side.getByRole('button', { name: 'Atualizar agora' })
  await ready.click()
  await expect(page.getByRole('dialog')).toContainText('abre de novo sozinho')
  await shots(electronApp, page, 'update-ready')
  await page.keyboard.press('Escape')
  // with the sidebar closed it is a small button on top
  await page.keyboard.press('Control+s')
  await expect(side).toHaveCount(0)
  await page.getByRole('button', { name: 'Atualizar agora' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reiniciar e atualizar' }).click()
  await expect(page.getByText('Reiniciando…')).toBeVisible()
})

test('saves a diagnostics file without personal things', async ({ electronApp, page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'acai-diag-'))
  const file = join(dir, 'diag.txt')
  // stands in for the person choosing where to save
  await electronApp.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, file)
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const title = page.getByLabel('Título da nota')
  await title.fill('Fusão com a Acme')
  await title.blur()
  await open(page)
  await page.getByRole('button', { name: 'Salvar diagnóstico' }).click()
  await expect(page.getByText('Diagnóstico salvo.')).toBeVisible()
  expect(existsSync(file)).toBe(true)
  const text = readFileSync(file, 'utf8')
  for (const part of [`app: ${version}`, 'electron: ', 'notes: 1', 'updates.checkAutomatically: true', 'ready {']) expect(text).toContain(part)
  const modules = text.match(/^modules: (.*)$/m)![1]!.split(', ')
  for (const id of ['about', 'desktop', 'links', 'notes', 'updates']) expect(modules).toContain(id)
  expect(text).not.toContain('Acme')
  expect(text.toLowerCase()).not.toContain(homedir().toLowerCase())
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

/** The browser of the computer is not opened: the addresses it would open are kept. */
const keepLinks = (app: ElectronApplication) => app.evaluate(({ shell }) => { const g = globalThis as unknown as { opened: string[] }; g.opened = []; shell.openExternal = async (url) => { g.opened.push(url) } })
const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)

test('says who made it, signed, with the way to their page', async ({ page, electronApp }) => {
  await keepLinks(electronApp)
  await open(page)
  await expect(page.getByText('Criado por')).toBeVisible()
  await shots(electronApp, page, 'about-author')
  await page.getByRole('button', { name: 'lucas-andrade-barbosa' }).click()
  await expect.poll(() => opened(electronApp)).toEqual(['https://github.com/lucas-andrade-barbosa'])
})

test('opens the website, the privacy policy and the terms in the language of the app', async ({ page, electronApp }) => {
  await keepLinks(electronApp)
  await open(page)
  for (const name of ['Abrir acainotes.com.br', 'Política de privacidade', 'Termos de uso']) await page.getByRole('main').getByRole('button', { name }).click()
  const portuguese = ['https://acainotes.com.br/pt/', 'https://acainotes.com.br/pt/privacy/', 'https://acainotes.com.br/pt/terms/']
  await expect.poll(() => opened(electronApp)).toEqual(portuguese)
  await shots(electronApp, page, 'about-site')
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'app.language', value: 'en' }))
  for (const name of ['Open acainotes.com.br', 'Privacy policy', 'Terms of use']) await page.getByRole('main').getByRole('button', { name }).click()
  await expect.poll(() => opened(electronApp)).toEqual([...portuguese, 'https://acainotes.com.br/', 'https://acainotes.com.br/privacy/', 'https://acainotes.com.br/terms/'])
})
