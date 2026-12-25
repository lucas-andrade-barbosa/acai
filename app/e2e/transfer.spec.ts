import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { CARET, expect, test } from './app'

let dir: string
test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acai-e2e-files-')) })
test.afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })

/** The system's dialogs cannot be clicked from here, so they answer what the test says. */
const choose = (app: ElectronApplication, paths: string[]) => app.evaluate(({ dialog }, filePaths) => {
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths })) as typeof dialog.showOpenDialog
}, paths)
const saveTo = (app: ElectronApplication, filePath: string) => app.evaluate(({ dialog }, path) => {
  dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog
}, filePath)

const openPage = async (page: Page) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Importar e exportar' }).click()
}
/**
 * A restore copies, unpacks and swaps the whole library, so it takes as long as the disk lets it. Waits for it to end,
 * and fails with what the app said when it did not work.
 */
const restored = async (page: Page) => {
  const done = page.getByRole('region', { name: 'Restaurar um backup' }), failed = page.getByRole('alert')
  await expect(done.or(failed).first()).toBeVisible({ timeout: 30_000 })
  expect(await failed.allInnerTexts()).toEqual([])
  await expect(done).toBeVisible()
}
const files = () => {
  const md = join(dir, 'Planejamento.md')
  writeFileSync(md, '---\ndate: 2026-01-05\n---\n# Planejamento trimestral\n\n- definir metas\n')
  const vtt = join(dir, 'Conversa inicial.vtt')
  writeFileSync(vtt, 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Ana>bom dia a todos\n')
  const csv = join(dir, 'reunioes.csv')
  writeFileSync(csv, 'Assunto;Quando;Participantes;Notas;Extra\nRevisão do funil;06/01/2026 09:00;"Ana <ana@exemplo.com>; Rui";rever etapas;Comercial\n')
  return [md, vtt, csv]
}

test('imports files after showing what will happen, and not twice', async ({ electronApp, page }) => {
  await choose(electronApp, files())
  await openPage(page)
  await page.getByRole('button', { name: 'Escolher arquivos…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Conferir a importação' })
  await expect(dialog.getByText('1 nota em Markdown')).toBeVisible()
  await expect(dialog.getByText('1 transcrição')).toBeVisible()
  // the person says which column holds the folder
  await dialog.getByRole('combobox', { name: 'Pasta' }).click()
  await page.getByRole('option', { name: 'Extra' }).click()
  await expect(dialog.getByText('Comercial')).toBeVisible()
  await dialog.getByRole('button', { name: 'Importar' }).click()
  await expect(page.getByRole('region', { name: 'Importar' }).getByText('3 notas importadas')).toBeVisible()

  await page.getByRole('button', { name: 'Início' }).click()
  for (const title of ['Planejamento trimestral', 'Conversa inicial', 'Revisão do funil']) await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible()

  await openPage(page)
  await page.getByRole('button', { name: 'Escolher arquivos…' }).click()
  await dialog.getByRole('button', { name: 'Importar' }).click()
  await expect(page.getByRole('region', { name: 'Importar' }).getByText('3 itens pulados')).toBeVisible()
})

test('exports one note and the whole library', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const title = page.getByLabel('Título da nota')
  await title.fill('Nota para exportar')
  await title.blur()
  const text = join(dir, 'nota.txt')
  await saveTo(electronApp, text)
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Exportar…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Exportar a nota' })
  // no transcript, so no subtitles are offered
  await expect(dialog.getByRole('radio', { name: 'WebVTT' })).toHaveCount(0)
  await dialog.getByRole('radio', { name: 'Texto' }).check()
  await dialog.getByRole('button', { name: 'Exportar' }).click()
  await expect(page.getByText('Nota exportada')).toBeVisible()
  expect(readFileSync(text, 'utf8')).toContain('Nota para exportar')

  const zip = join(dir, 'tudo.zip')
  await saveTo(electronApp, zip)
  await openPage(page)
  await page.getByRole('button', { name: 'Exportar…' }).click()
  await expect(page.getByRole('region', { name: 'Exportar' }).getByText('1 nota exportada')).toBeVisible()
  expect(existsSync(zip)).toBe(true)
})

test('backs up, restores and turns the automatic backup on', async ({ electronApp, page }) => {
  const create = async (name: string) => {
    await page.getByRole('button', { name: 'Início' }).click()
    await page.getByRole('button', { name: 'Nova nota' }).click()
    const title = page.getByLabel('Título da nota')
    await title.fill(name)
    await title.blur()
  }
  await create('Antes do backup')
  const zip = join(dir, 'backup.zip')
  await saveTo(electronApp, zip)
  await openPage(page)
  await page.getByRole('button', { name: 'Salvar backup…' }).click()
  await expect(page.getByText(/Backup salvo/)).toBeVisible()

  await create('Depois do backup')
  await choose(electronApp, [zip])
  await openPage(page)
  await page.getByRole('button', { name: 'Escolher backup…' }).click()
  const ask = page.getByRole('alertdialog', { name: 'Restaurar este backup?' })
  await expect(ask.getByText(/tem 1 nota\./)).toBeVisible()
  await ask.getByRole('button', { name: 'Restaurar' }).click()
  await restored(page)
  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByRole('button', { name: /Antes do backup/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Depois do backup/ })).toHaveCount(0)

  // and the restore can be undone from the same page
  await openPage(page)
  if (process.env.SHOTS) for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
    await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
    await page.emulateMedia({ colorScheme: scheme })
    await page.getByRole('button', { name: 'Desfazer…' }).scrollIntoViewIfNeeded()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${process.env.SHOTS}/undo-${scheme}-${width}.png` })
  }
  await page.getByRole('button', { name: 'Desfazer…' }).click()
  await ask.getByRole('button', { name: 'Restaurar' }).click()
  await restored(page)
  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByRole('button', { name: /Depois do backup/ })).toBeVisible()

  await choose(electronApp, [dir])
  await openPage(page)
  await page.getByRole('switch', { name: 'Backup automático' }).click()
  await expect(page.getByText(dir, { exact: true })).toBeVisible()
  await expect(page.getByText(/Último:/)).toBeVisible()
})

test('waits for a recording before restoring, and says that deleted text comes back', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const title = page.getByLabel('Título da nota')
  await title.fill('Conversa apagada')
  await title.blur()
  const zip = join(dir, 'backup.zip')
  await saveTo(electronApp, zip)
  await openPage(page)
  await page.getByRole('button', { name: 'Salvar backup…' }).click()
  await expect(page.getByText(/Backup salvo/)).toBeVisible()
  const ask = page.getByRole('alertdialog', { name: 'Restaurar este backup?' })
  await choose(electronApp, [zip])
  await page.getByRole('button', { name: 'Escolher backup…' }).click()
  // nothing was deleted yet, so there is nothing to warn about
  await expect(ask.getByText(/tem 1 nota\./)).toBeVisible()
  await expect(ask.getByText(/apagado de vez/)).toHaveCount(0)
  await ask.getByRole('button', { name: 'Cancelar' }).click()

  await page.evaluate(async () => {
    const { value } = await window.acai.invoke('notes.list', {}) as { value: { id: string }[] }
    const ids = value.map((n) => n.id)
    await window.acai.invoke('notes.trash', { ids })
    await window.acai.invoke('notes.destroy', { ids })
  })
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await expect(page.getByRole('button', { name: 'Gravar' })).toHaveCount(0)
  await openPage(page)
  await page.getByRole('button', { name: 'Escolher backup…' }).click()
  await expect(ask.getByText(/mesmo o que foi apagado de vez: 1 nota\./)).toBeVisible()
  if (process.env.SHOTS) for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
    await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((x) => x.isResizable())!.setSize(w, 840), width)
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${process.env.SHOTS}/returns-${scheme}-${width}.png` })
  }
  await ask.getByRole('button', { name: 'Restaurar' }).click()
  await expect(page.getByText('Há uma gravação em andamento. Pare a gravação e tente de novo.')).toBeVisible()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/refused.png` })
})

test('text typed while a backup is restored goes into a note of its own, which is told until closed', async ({ electronApp, page }) => {
  const zip = join(dir, 'backup.zip')
  await saveTo(electronApp, zip)
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const title = page.getByLabel('Título da nota')
  await title.fill('Plano')
  await title.blur()
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await text.click()
  await page.keyboard.type('no backup')
  const stored = () => page.evaluate(async () => ((await window.acai.invoke('notes.list', {})) as { value: { title: string }[] }).value.map((n) => n.title).sort())
  await expect.poll(() => page.evaluate(async () => {
    const { value } = await window.acai.invoke('notes.list', {}) as { value: { id: string }[] }
    return ((await window.acai.invoke('notes.get', { id: value[0]!.id })) as { value: { userText: string } }).value.userText
  })).toBe('no backup')
  await page.evaluate(() => window.acai.invoke('transfer.backup', { audio: false }))
  await choose(electronApp, [zip])
  await text.click()
  await page.keyboard.press(CARET.lineEnd)
  await page.evaluate(async () => {
    const { value } = await window.acai.invoke('transfer.pickBackup', undefined) as { value: { token: string } }
    // the restore has begun when this is typed
    const restored = window.acai.invoke('transfer.restore', { token: value.token })
    document.execCommand('insertText', false, ' e o que faltou')
    await restored
  })
  const notice = page.getByRole('status').filter({ hasText: 'ficou na nota “Plano (texto recuperado)”' })
  await expect(notice).toBeVisible()
  expect(await stored()).toEqual(['Plano', 'Plano (texto recuperado)'])
  await expect(text).toHaveText('no backup')
  // longer than other notices stay
  await page.waitForTimeout(5500)
  await expect(notice.getByRole('button', { name: 'Fechar' })).toBeVisible()
  await notice.getByRole('button', { name: 'Abrir a nota' }).click()
  await expect(title).toHaveValue('Plano (texto recuperado)')
  await expect(text).toHaveText('no backup e o que faltou')
  await expect(notice).toHaveCount(0)
})
