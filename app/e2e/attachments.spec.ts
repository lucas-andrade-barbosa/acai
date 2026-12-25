import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './app'

const call = (page: Page, channel: string, input: unknown) => page.evaluate(async ([c, i]) =>
  (await (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<{ value: { id: string } }> } }).acai.invoke(c as string, i)).value, [channel, input] as const)
/** Opens a file's menu once the one before has gone. */
const menuOf = async (page: Page, name: RegExp) => { await expect(page.getByRole('menu')).toHaveCount(0); await page.getByRole('list', { name: 'Arquivos anexados' }).getByRole('button', { name }).click() }
/** No program is started: what would be opened is written down instead. */
const watchOpened = (app: ElectronApplication) => app.evaluate(({ shell }) => {
  const seen: string[] = []; (globalThis as { opened?: string[] }).opened = seen
  shell.openPath = async (path) => { seen.push(path); return '' }
})
const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as { opened?: string[] }).opened!.map((p) => p.split(/[\\/]/).at(-1)))
const drop = (page: Page, on: string, name: string, type: string) => page.locator(on).evaluate((el, [name, type]) => {
  const data = new DataTransfer(); data.items.add(new File(['conteúdo'], name!, { type: type! }))
  const { x, y } = el.getBoundingClientRect()
  el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, clientX: x + 5, clientY: y + 5 }))
}, [name, type] as const)

test('attaches files to a note, warns before opening a program, and deletes them for good', async ({ page, electronApp }) => {
  const folder = mkdtempSync(join(tmpdir(), 'acai-files-'))
  await watchOpened(electronApp)
  const note = await call(page, 'notes.create', { title: 'Contrato do galpão' })
  await page.getByRole('button', { name: /Contrato do galpão/ }).click()
  const list = page.getByRole('list', { name: 'Arquivos anexados' })
  await expect(page.getByLabel('Título da nota')).toHaveValue('Contrato do galpão')
  await expect(list).toHaveCount(0)

  // from the menu, by keyboard
  writeFileSync(join(folder, 'Contrato.pdf'), 'pdf'); writeFileSync(join(folder, 'instalar.exe'), 'exe'); writeFileSync(join(folder, 'planta.png'), 'png')
  await page.getByRole('button', { name: 'Mais opções', exact: true }).focus()
  await page.keyboard.press('Enter')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Anexar arquivo' }).press('Enter')])
  await chooser.setFiles(['Contrato.pdf', 'instalar.exe', 'planta.png'].map((f) => join(folder, f)))
  await expect(list.getByRole('listitem')).toHaveCount(3)
  expect(await opened(electronApp)).toEqual([])

  // a document opens at once, from the keyboard
  await list.getByRole('button', { name: /Contrato\.pdf/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Abrir' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => opened(electronApp)).toEqual(['Contrato.pdf'])

  // a program only after a yes
  const run = async () => { await menuOf(page, /instalar\.exe/); await page.getByRole('menuitem', { name: 'Abrir' }).click() }
  const ask = page.getByRole('alertdialog', { name: 'Abrir "instalar.exe"?' })
  await run()
  await expect(ask).toContainText('do tipo .exe')
  await ask.getByRole('button', { name: 'Cancelar' }).click()
  await expect(ask).toBeHidden()
  expect(await opened(electronApp)).toEqual(['Contrato.pdf'])
  await run()
  await ask.getByRole('button', { name: 'Abrir mesmo assim' }).click()
  await expect.poll(() => opened(electronApp)).toEqual(['Contrato.pdf', 'instalar.exe'])

  // dropped on the text: a file is attached, a picture goes into the text
  await drop(page, '.prose-note', 'ata.txt', 'text/plain')
  await expect(list.getByRole('button', { name: /ata\.txt/ })).toBeVisible()
  await drop(page, '.prose-note', 'foto.png', 'image/png')
  await expect(page.locator('.prose-note img')).toHaveCount(1)
  await expect(list.getByRole('listitem')).toHaveCount(4)

  // pasted in the text or in the title
  for (const [on, name] of [['.prose-note', 'colado.csv'], ['textarea', 'colado.md']] as const) {
    await page.locator(on).first().evaluate((el, name) => {
      const data = new DataTransfer(); data.items.add(new File(['a;b'], name, { type: 'text/plain' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, name)
    await expect(list.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) })).toBeVisible()
    await menuOf(page, new RegExp(name.replace('.', '\\.')))
    await page.getByRole('menuitem', { name: 'Excluir arquivo' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click()
    await expect(list.getByRole('listitem')).toHaveCount(4)
    // the focus goes on to the file beside it
    await expect(list.getByRole('button', { name: /ata\.txt/ })).toBeFocused()
  }
  // text copied together with its picture stays text, in the title too
  expect(await page.locator('textarea').first().evaluate((el) => {
    const data = new DataTransfer(); data.setData('text/plain', 'total 1200'); data.items.add(new File(['x'], 'image.png', { type: 'image/png' }))
    return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })).toBe(true)

  // too big
  const input = page.locator('#attach-file')
  writeFileSync(join(folder, 'grande.zip'), Buffer.alloc(25 * 1024 * 1024 + 1))
  await input.setInputFiles(join(folder, 'grande.zip'))
  await expect(page.getByText('"grande.zip" é grande demais')).toBeVisible()
  await expect(list.getByRole('listitem')).toHaveCount(4)

  await menuOf(page, /ata\.txt/)
  await page.getByRole('menuitem', { name: 'Excluir arquivo' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(3)

  // in the trash a note keeps its files and takes no more
  await call(page, 'notes.trash', { ids: [note.id] })
  await expect(page.getByText('Esta nota está na lixeira')).toBeVisible()
  await menuOf(page, /Contrato\.pdf/)
  await expect(page.getByRole('menuitem', { name: 'Salvar uma cópia' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Excluir arquivo' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(list.getByRole('listitem')).toHaveCount(3)
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
})

test('keeps the keyboard on the page when the only file is deleted', async ({ page }) => {
  const note = await call(page, 'notes.create', { title: 'Vistoria' })
  await page.getByRole('button', { name: /Vistoria/ }).click()
  await expect(page.getByLabel('Título da nota')).toHaveValue('Vistoria')
  await page.evaluate((noteId) => (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<unknown> } }).acai.invoke('attachments.add', { noteId, name: 'laudo.pdf', mime: 'application/pdf', data: new Uint8Array([1]) }), note.id)
  await page.getByRole('list', { name: 'Arquivos anexados' }).getByRole('button', { name: /laudo\.pdf/ }).press('Enter')
  await page.getByRole('menuitem', { name: 'Excluir arquivo' }).press('Enter')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).press('Enter')
  await expect(page.getByRole('list', { name: 'Arquivos anexados' })).toHaveCount(0)
  // the chip that was beside it
  await expect.poll(() => page.evaluate(() => document.activeElement?.matches('div:has(> time) button'))).toBe(true)
})

test('a file pasted in the text leaves the keyboard where the person is', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await text.click()
  await page.keyboard.type('Ata')
  const left = await text.evaluate(async (el) => {
    let left = 0
    el.addEventListener('blur', () => { left++ })
    const data = new DataTransfer(); data.items.add(new File(['a;b'], 'colado.csv', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 200))
    return left
  })
  expect(left).toBe(0)
  await expect(page.getByRole('list', { name: 'Arquivos anexados' }).getByRole('button', { name: /colado\.csv/ })).toBeVisible()
  await expect(text).toBeFocused()
  await expect(text).toHaveText('Ata')
})
