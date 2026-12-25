import type { Page } from '@playwright/test'
import { expect, test } from './app'

type Invoke = { acai: { invoke(c: string, i: unknown): Promise<{ value: unknown }> } }
const invoke = <T>(page: Page, channel: string, input: unknown) =>
  page.evaluate(async ([c, i]) => (await (window as unknown as Invoke).acai.invoke(c as string, i)).value, [channel, input] as const) as Promise<T>
const open = (page: Page) => page.getByRole('navigation').getByRole('button', { name: 'Tarefas' }).click()
const box = (text: string, href?: string) => ({ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: href ? `${text} ` : text }, ...(href ? [{ type: 'text', text: '0:00', marks: [{ type: 'link', attrs: { href } }] }] : [])] }] })
const list = (...items: ReturnType<typeof box>[]) => ({ type: 'doc', content: [{ type: 'taskList', content: items }] })

test('a checkbox typed in a note is ticked, reworded and given away on the page, and the note follows', async ({ page }) => {
  await open(page)
  await expect(page.getByText('Nenhuma tarefa ainda')).toBeVisible()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await expect(page.getByLabel('Título da nota')).toBeFocused()
  await page.keyboard.type('Obra\n[ ] ligar para a loja\nmedir a sala')
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await expect(text.getByRole('checkbox')).toHaveCount(2)
  const { id } = (await invoke<{ id: string }[]>(page, 'notes.list', {}))[0]!
  await invoke(page, 'notes.setPeople', { id, people: [{ name: 'Ana Prado', email: null }] })

  await open(page)
  const first = page.getByRole('checkbox', { name: 'Concluir: ligar para a loja' })
  await expect(first).toBeVisible()
  await page.getByRole('button', { name: 'Editar: medir a sala' }).press('Enter')
  await page.getByRole('textbox', { name: 'Texto da tarefa' }).fill('medir a sala grande')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Editar: medir a sala grande' })).toBeFocused()

  const row = page.getByRole('listitem').filter({ hasText: 'medir a sala grande' })
  await row.getByRole('button', { name: 'Responsável' }).click()
  await page.getByRole('combobox', { name: 'Responsável' }).fill('ana')
  await expect(page.getByRole('option', { name: 'Ana Prado' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(row.getByRole('button', { name: 'Responsável: Ana Prado' })).toBeVisible()
  await row.getByRole('button', { name: 'Prazo' }).click()
  await page.getByLabel('Prazo', { exact: true }).last().fill('2020-03-05')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Atrasadas' })).toContainText('medir a sala grande')

  // the arrows go from task to task, and a ticked one hands the keyboard to the next
  const late = page.getByRole('checkbox', { name: 'Concluir: medir a sala grande' })
  await late.focus()
  await page.keyboard.press('ArrowDown')
  await expect(first).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Space')
  await expect(late).toHaveCount(0)
  await expect(first).toBeFocused()
  await page.getByRole('tab', { name: 'Concluídas' }).click()
  await expect(late).toBeChecked()

  await page.getByRole('button', { name: 'Abrir a nota: Obra' }).click()
  await expect(text.getByRole('checkbox', { name: /medir a sala grande/ })).toBeChecked()
  await expect(text.getByRole('checkbox', { name: /ligar para a loja/ })).not.toBeChecked()
})

test('goes to the moment of the conversation, and deletes from the note', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  const said = page.getByRole('log', { name: 'Transcrição' }).getByRole('article').first()
  await expect(said).toContainText('proposta do novo site')
  const { id } = (await invoke<{ id: string }[]>(page, 'notes.list', {}))[0]!
  await expect.poll(async () => (await invoke<{ final: boolean }[]>(page, 'recording.transcript', { noteId: id })).some((s) => s.final)).toBe(true)
  await page.getByRole('button', { name: 'Encerrar' }).click()
  const [line] = await invoke<{ id: string }[]>(page, 'recording.transcript', { noteId: id })
  await invoke(page, 'notes.setUserDoc', { id, doc: list(box('enviar a proposta', `acai:/note/${id}?panel=transcript&line=${line!.id}`), box('outra coisa')) })

  await open(page)
  await page.getByRole('button', { name: /^Ver na conversa, em/ }).click()
  await expect(page.getByRole('log', { name: 'Transcrição' })).toBeVisible()
  await expect(said).toBeInViewport()

  await open(page)
  await page.getByRole('button', { name: 'Opções: enviar a proposta' }).click()
  await page.getByRole('menuitem', { name: 'Excluir' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click()
  await expect(page.getByText('enviar a proposta')).toHaveCount(0)
  await page.getByRole('button', { name: /^Abrir a nota/ }).click()
  const text = page.getByRole('textbox', { name: 'Minhas notas' })
  await expect(text).toContainText('outra coisa')
  await expect(text).not.toContainText('enviar a proposta')
})
