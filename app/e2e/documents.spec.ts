import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './app'

const call = <T = { id: string }>(page: Page, channel: string, input: unknown = undefined): Promise<T> => page.evaluate(async ([c, i]) => {
  const r = await (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<{ ok: boolean; value: unknown; error?: { message: string } }> } }).acai.invoke(c as string, i)
  if (!r.ok) throw new Error(r.error!.message)
  return r.value
}, [channel, input] as const) as Promise<T>
const doc = (...content: unknown[]) => ({ type: 'doc', content })
const p = (text: string, ...marks: string[]) => ({ type: 'paragraph', content: [{ type: 'text', text, marks: marks.map((type) => ({ type })) }] })
const seed = async (page: Page, title: string, text: string) => {
  await expect(page.getByRole('heading', { name: 'Início' })).toBeVisible()
  const n = await call(page, 'notes.create', { title })
  await call(page, 'notes.setUserDoc', { id: n.id, doc: doc(p(text, 'bold')) })
  return n.id
}
const menu = async (page: Page, item: string) => { await page.getByRole('button', { name: 'Mais opções' }).click(); await page.getByRole('menuitem', { name: item }).click() }
/** Answers the system's windows, which a test cannot click. */
const answer = (app: ElectronApplication, folder: string) => app.evaluate(({ dialog }, folder) => {
  const name = (o: { defaultPath?: string }) => `${folder}/${o.defaultPath!.split(/[\\/]/).pop()!}`
  dialog.showSaveDialog = (async (...a: unknown[]) => ({ canceled: false, filePath: name(a.at(-1) as { defaultPath: string }) })) as typeof dialog.showSaveDialog
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
}, folder)

let folder: string
test.beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'acai-export-')) })
test.afterEach(() => { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }) })

test('exports a note as Word, PDF and Markdown with the parts chosen', async ({ page, electronApp }) => {
  const id = await seed(page, 'Proposta: Acme', 'orçamento aprovado')
  await call(page, 'notes.setPeople', { id, people: [{ name: 'Ana Souza', email: 'ana@orbita.test' }] })
  const image = await page.evaluate(async (noteId) => {
    const c = Object.assign(document.createElement('canvas'), { width: 40, height: 30 }); c.getContext('2d')!.fillRect(0, 0, 40, 30)
    const data = new Uint8Array(await (await new Promise<Blob>((r) => c.toBlob((b) => r(b!)))).arrayBuffer())
    return (await (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<{ value: { id: string } }> } }).acai.invoke('attachments.add', { noteId, name: 'planta.png', mime: 'image/png', data })).value.id
  }, id)
  // Word cannot hold WebP, so this one has to be drawn again on its way out
  const webp = await page.evaluate(async (noteId) => {
    const c = Object.assign(document.createElement('canvas'), { width: 20, height: 10 }); c.getContext('2d')!.fillRect(0, 0, 20, 10)
    const data = new Uint8Array(await (await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/webp'))).arrayBuffer())
    return (await (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<{ value: { id: string } }> } }).acai.invoke('attachments.add', { noteId, name: 'foto.webp', mime: 'image/webp', data })).value.id
  }, id)
  await call(page, 'notes.setUserDoc', { id, doc: doc(p('orçamento aprovado', 'bold'), { type: 'image', attrs: { src: `acai-file://attachment/${image}`, alt: 'planta' } }, { type: 'image', attrs: { src: `acai-file://attachment/${webp}`, alt: 'foto' } }) })
  await answer(electronApp, folder)
  await page.getByRole('button', { name: /Proposta/ }).click()
  await page.keyboard.press('ControlOrMeta+Shift+E')
  const dialog = page.getByRole('dialog', { name: 'Exportar a nota' })
  await dialog.getByRole('switch', { name: 'Participantes' }).click()
  await dialog.getByRole('button', { name: 'Exportar' }).click()
  await expect(page.getByText('Nota exportada')).toBeVisible()
  const word = readFileSync(join(folder, 'Proposta Acme.docx'))
  expect(word.subarray(0, 2).toString()).toBe('PK')
  expect(word.includes('word/media/image1.png')).toBe(true)
  expect(word.includes('word/media/image2.png')).toBe(true)

  await menu(page, 'Exportar…')
  await dialog.getByRole('radio', { name: 'Markdown' }).check()
  await page.keyboard.press('Enter')
  await expect.poll(() => existsSync(join(folder, 'Proposta Acme.md'))).toBe(true)
  await expect(dialog).toHaveCount(0)
  const md = readFileSync(join(folder, 'Proposta Acme.md'), 'utf8')
  expect(md).toContain('**orçamento aprovado**')
  expect(md).not.toContain('Ana Souza')
  const link = /!\[planta\]\((.+)\)/.exec(md)![1]!
  expect(existsSync(join(folder, decodeURIComponent(link)))).toBe(true)

  await menu(page, 'Exportar…')
  await dialog.getByRole('radio', { name: 'PDF' }).check()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0, { timeout: 20_000 })
  const pdf = readFileSync(join(folder, 'Proposta Acme.pdf'))
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  expect(pdf.includes('/Subtype /Image')).toBe(true)
})
test('exports and merges several notes from the list, and merging can be undone', async ({ page, electronApp }) => {
  await seed(page, 'Primeira', 'texto um')
  const second = await seed(page, 'Segunda', 'texto dois')
  await page.evaluate((noteId) => (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<unknown> } }).acai.invoke('attachments.add', { noteId, name: 'Contrato.pdf', mime: 'application/pdf', data: new Uint8Array([1, 2, 3]) }), second)
  await answer(electronApp, folder)
  await page.getByRole('checkbox', { name: 'Selecionar: Primeira' }).click()
  await page.getByRole('checkbox', { name: 'Selecionar: Segunda' }).click()
  await page.getByRole('button', { name: 'Exportar…' }).click()
  await page.getByRole('radio', { name: 'Markdown' }).check()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Notas exportadas')).toBeVisible()
  expect(readdirSync(folder).map((f) => f.slice(11)).sort()).toEqual(['Primeira.md', 'Segunda.md'])
  await page.getByRole('button', { name: 'Juntar notas' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('uma cópia dos arquivos anexados')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Juntar' }).click()
  await expect(page.getByLabel('Título da nota')).toHaveValue('Primeira')
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await expect(text).toContainText('texto um')
  await expect(text).toContainText('texto dois')
  await expect(page.getByRole('list', { name: 'Arquivos anexados' }).getByRole('button', { name: /Contrato\.pdf/ }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Desfazer' }).click()
  await expect(page.getByRole('checkbox', { name: /Selecionar/ })).toHaveCount(2)
})
test('copies a note as Markdown and as formatted text, and duplicates it', async ({ page, electronApp }) => {
  await seed(page, 'Copiada', 'negrito')
  // the computer's own clipboard is left alone
  await electronApp.evaluate(({ clipboard }) => {
    const kept: string[] = (globalThis as unknown as { kept: string[] }).kept = []
    clipboard.writeText = (async (s: string) => { kept.push(s) }) as unknown as typeof clipboard.writeText
    clipboard.write = (async (items: { getType(t: string): Promise<Blob | string> }[]) => { for (const type of ['text/plain', 'text/html']) { const v = await items[0]!.getType(type); kept.push(typeof v === 'string' ? v : await v.text()) } }) as unknown as typeof clipboard.write
  })
  const kept = () => electronApp.evaluate(() => (globalThis as unknown as { kept: string[] }).kept)
  await page.getByRole('button', { name: /Copiada/ }).click()
  await menu(page, 'Copiar como Markdown')
  await expect.poll(async () => (await kept()).length).toBe(1)
  await menu(page, 'Copiar texto formatado')
  await expect.poll(async () => (await kept()).length).toBe(3)
  const [md, plain, html] = await kept()
  expect(md).toMatch(/^# Copiada\n[\s\S]*\*\*negrito\*\*$/)
  expect(plain).toMatch(/^Copiada\n[\s\S]*negrito$/)
  expect(html).toContain('<strong>negrito</strong>')
  await menu(page, 'Duplicar')
  await expect(page.getByLabel('Título da nota')).toHaveValue('Copiada (cópia)')
  await expect(page.getByRole('textbox', { name: 'Minhas notas' })).toHaveText('negrito')
})
test('brings back an earlier version by keyboard, and undoes it', async ({ page }) => {
  const long = 'Um parágrafo longo com tudo o que foi combinado na reunião de segunda-feira.'
  await seed(page, 'Com histórico', long)
  await page.getByRole('button', { name: /Com histórico/ }).click()
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await text.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Só isto')
  await expect.poll(async () => (await call<unknown[]>(page, 'documents.versions', { id: (await call<{ id: string }[]>(page, 'notes.list', {}))[0]!.id })).length).toBe(2)
  await menu(page, 'Histórico das minhas notas')
  const list = page.getByRole('listbox', { name: 'Histórico das minhas notas' })
  await expect(page.getByRole('button', { name: 'Restaurar esta versão' })).toBeDisabled()
  await list.getByRole('option').first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('region', { name: 'Texto da versão' })).toHaveText(long)
  await page.getByRole('button', { name: 'Restaurar esta versão' }).press('Enter')
  await expect(text).toHaveText(long)
  await page.getByRole('button', { name: 'Desfazer' }).click()
  await expect(text).toHaveText('Só isto')
})
