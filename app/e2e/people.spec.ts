import type { Page } from '@playwright/test'
import { expect, launch, left, newProfile, removeProfile, test } from './app'

type Invoke = { acai: { invoke(c: string, i: unknown): Promise<{ value: unknown }> } }
const invoke = <T>(page: Page, channel: string, input: unknown) =>
  page.evaluate(async ([c, i]) => (await (window as unknown as Invoke).acai.invoke(c as string, i)).value, [channel, input] as const) as Promise<T>
const meet = async (page: Page, title: string, ...people: [string, string | null][]) => {
  const { id } = await invoke<{ id: string }>(page, 'notes.create', { title })
  await invoke(page, 'notes.setPeople', { id, people: people.map(([name, email]) => ({ name, email })) })
  return id
}
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name }).click()

test('edits a person, reached from the list with the keyboard', async ({ page }) => {
  await meet(page, 'Planejamento', ['Márcia Prado', 'marcia@orbita.test'], ['Caio Neves', 'caio@orbita.test'])
  await nav(page, 'Pessoas')
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('marcia')
  const rows = page.getByRole('list', { name: 'Pessoas' }).getByRole('button')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('1 nota')
  await rows.press('Enter')
  await expect(page.getByRole('heading', { name: 'Márcia Prado' })).toBeVisible()
  await page.getByRole('button', { name: 'Editar' }).click()
  const dialog = page.getByRole('dialog', { name: 'Editar pessoa' })
  await dialog.getByLabel('Cargo').fill('Diretora de produto')
  await dialog.getByLabel('LinkedIn').fill('linkedin.com/in/marcia-exemplo')
  await dialog.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByText('Diretora de produto')).toBeVisible()
  await expect(page.getByRole('button', { name: 'LinkedIn' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Sobre' }).fill('Prefere reuniões curtas.')
  await page.getByRole('button', { name: 'Sou eu' }).click()
  await expect(page.getByRole('button', { name: 'Sou eu' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Orbita', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Orbita', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Planejamento/ })).toBeVisible()
  await page.getByRole('button', { name: /Márcia Prado/ }).click()
  await expect(page.getByRole('textbox', { name: 'Sobre' })).toHaveValue('Prefere reuniões curtas.')
})

test('merges duplicates from the notice and one person into another', async ({ page }) => {
  await meet(page, 'Um', ['Ana Lima', 'ana@orbita.test'], ['Bruno Reis', 'bruno@orbita.test'])
  await meet(page, 'Dois', ['Ana Lima', 'ana.lima@pessoal.test'], ['Bruno R.', 'br@pessoal.test'])
  await nav(page, 'Pessoas')
  await expect(page.getByText('1 possível duplicata')).toBeVisible()
  await page.getByRole('button', { name: 'Revisar' }).click()
  await page.getByRole('button', { name: 'Unir: Ana Lima' }).click()
  // it says what happens first, and can be given up
  await expect(page.getByRole('dialog').getByText('Não dá para desfazer.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cancelar' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('1 possível duplicata')).toBeAttached()
  await page.getByRole('button', { name: 'Unir: Ana Lima' }).press('Enter')
  await page.getByRole('group', { name: 'Unir: Ana Lima' }).getByRole('button', { name: 'Unir' }).click()
  await expect(page.getByText('possível duplicata')).toHaveCount(0)
  const list = page.getByRole('list', { name: 'Pessoas' })
  await expect(list.getByRole('button', { name: /Ana Lima/ })).toHaveCount(1)
  await expect(list.getByRole('button', { name: /Ana Lima/ })).toContainText('2 notas')

  await list.getByRole('button', { name: /Bruno R\./ }).click()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Unir com outra pessoa' }).click()
  await page.getByRole('combobox', { name: 'Buscar pessoas' }).fill('bruno reis')
  await expect(page.getByRole('option', { name: /Bruno Reis/ })).toBeVisible()
  await page.keyboard.press('Enter')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Unir' }).click()
  await expect(page.getByRole('heading', { name: 'Bruno Reis', exact: true })).toBeVisible()
  await expect(page.getByText('Também usa: br@pessoal.test')).toBeVisible()
  await expect(page.getByRole('button', { name: /^(Um|Dois)/ })).toHaveCount(2)
})

test('adds and removes attendees of a note with the keyboard, without duplicating anyone', async ({ page }) => {
  await meet(page, 'Antiga', ['Carla Dias', 'carla@orbita.test'], ['Davi', null])
  await meet(page, 'Semanal', ['Davi', null])
  await page.getByRole('button', { name: /Semanal/ }).click()
  const edit = page.getByRole('button', { name: 'Editar participantes' })
  await edit.press('Enter')
  const search = page.getByRole('combobox', { name: 'Nome ou e-mail' })
  await expect(search).toBeFocused()
  await page.keyboard.type('carla')
  await expect(page.getByRole('option', { name: /Carla Dias/ })).toBeVisible()
  await page.keyboard.press('Enter')
  const attendees = page.getByRole('list', { name: 'Participantes' }).getByRole('listitem')
  await expect(attendees).toHaveCount(2)
  await expect(search).toBeFocused()
  await page.keyboard.type('Elisa Melo')
  await expect(page.getByRole('option', { name: 'Adicionar “Elisa Melo”' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(attendees).toHaveCount(3)
  await page.getByRole('button', { name: 'Remover Carla Dias' }).press('Enter')
  await expect(attendees).toHaveCount(2)
  await expect(search).toBeVisible()
  await search.fill('carla')
  await expect(page.getByRole('option', { name: /Carla Dias/ })).toBeVisible()
  await search.press('Enter')
  await expect(attendees).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Carla Dias', exact: true })).toBeVisible()
  const list = await invoke<{ items: { name: string; notes: number }[] }>(page, 'people.list', { sort: 'name' })
  expect(list.items.map((p) => [p.name, p.notes])).toEqual([['Carla Dias', 2], ['Davi', 2], ['Elisa Melo', 1]])
})

test('a mouse at rest over the list, or a quick Enter, does not choose someone else', async ({ page }) => {
  await meet(page, 'Antiga', ['Carla Dias', 'carla@orbita.test'], ['Bia', null])
  await meet(page, 'Semanal', ['Davi', null])
  await page.getByRole('button', { name: /Semanal/ }).click()
  const edit = page.getByRole('button', { name: 'Editar participantes' }), search = page.getByRole('combobox', { name: 'Nome ou e-mail' })
  const attendees = page.getByRole('list', { name: 'Participantes' }).getByRole('listitem')
  await edit.press('Enter')
  await search.fill('carl')
  const second = page.getByRole('option', { name: 'Adicionar “carl”' })
  const box = (await second.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + box.height / 2)
  await expect(second).toHaveAttribute('aria-selected', 'true') // a mouse that moves does choose
  await search.fill('')
  await expect(second).toHaveCount(0)
  await search.fill('carl')
  await expect(second).toBeVisible()
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await expect(attendees).toHaveText([/Carla Dias/, /Davi/])
  // everything typed at once: Enter comes before the results
  await page.evaluate(() => {
    const box = document.querySelector<HTMLInputElement>('[role=combobox]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'Elisa')
    box.dispatchEvent(new Event('input', { bubbles: true }))
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await expect(attendees).toHaveText([/Carla Dias/, /Davi/, /Elisa/])
})

test('chooses between two people with the same name, and keeps both', async ({ page }) => {
  const ids: string[] = []
  for (const jobTitle of ['Cliente', 'Fornecedora']) ids.push((await invoke<{ id: string }>(page, 'people.create', { name: 'Ana', jobTitle, company: jobTitle })).id)
  const note = await meet(page, 'Semanal')
  await page.getByRole('button', { name: /Semanal/ }).click()
  await page.getByRole('button', { name: 'Editar participantes' }).click()
  const attendees = page.getByRole('list', { name: 'Participantes' }).getByRole('listitem')
  for (const [i, company] of ['Fornecedora', 'Cliente'].entries()) {
    await page.getByRole('combobox', { name: 'Nome ou e-mail' }).fill('ana')
    await page.getByRole('option', { name: new RegExp(company) }).click()
    await expect(attendees).toHaveCount(i + 1)
    const { people } = await invoke<{ people: { id: string }[] }>(page, 'notes.get', { id: note })
    expect(people.map((p) => p.id).sort()).toEqual((i ? ids : [ids[1]!]).toSorted())
  }
})

test('shows everyone who attended a note in the trash', async ({ page }) => {
  const id = await meet(page, 'Grande', ...Array.from({ length: 11 }, (_, i): [string, null] => [`Pessoa ${String(i + 1).padStart(2, '0')}`, null]))
  await page.getByRole('button', { name: /Grande/ }).click()
  await invoke(page, 'notes.trash', { ids: [id] })
  const more = page.getByRole('button', { name: /^Mais \d+ participantes$/ })
  await expect(page.getByRole('button', { name: 'Editar participantes' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Pessoa 11' })).toHaveCount(0)
  await more.press('Enter')
  await expect(page.getByRole('button', { name: 'Pessoa 11' })).toBeVisible()
  await page.getByRole('button', { name: 'Mostrar menos' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Pessoa 11' })).toHaveCount(0)
})

test('quitting right after typing about a person or a company loses nothing', async () => {
  test.setTimeout(150_000)
  const profile = newProfile()
  const open = async () => {
    const app = await launch(profile)
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Maximizar' }).waitFor({ timeout: 45_000 })
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await nav(page, 'Pessoas')
    return { app, page }
  }
  // quits in the same breath as the last keystroke, before any timer of the field can run out
  const typeAndQuit = async ({ app, page }: Awaited<ReturnType<typeof open>>, text: string) => {
    const about = page.getByRole('textbox', { name: 'Sobre' })
    await about.fill(text)
    const gone = left(app)
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    await gone
    await app.close().catch(() => {})
  }
  const person = async (page: Page) => page.getByRole('list', { name: 'Pessoas' }).getByRole('button', { name: /Márcia Prado/ }).click()

  const first = await launch(profile)
  const window = await first.firstWindow()
  await window.getByRole('button', { name: 'Maximizar' }).waitFor({ timeout: 45_000 })
  await window.getByRole('dialog').waitFor({ state: 'detached' })
  await meet(window, 'Planejamento', ['Márcia Prado', 'marcia@orbita.test'])
  await nav(window, 'Pessoas')
  await person(window)
  await typeAndQuit({ app: first, page: window }, 'Prefere reuniões curtas.')

  const second = await open()
  await person(second.page)
  await expect(second.page.getByRole('textbox', { name: 'Sobre' })).toHaveValue('Prefere reuniões curtas.')
  await second.page.getByRole('button', { name: 'Orbita', exact: true }).click()
  await typeAndQuit(second, 'Fecha contratos em março.')

  const third = await open()
  await person(third.page)
  await third.page.getByRole('button', { name: 'Orbita', exact: true }).click()
  await expect(third.page.getByRole('textbox', { name: 'Sobre' })).toHaveValue('Fecha contratos em março.')
  await third.app.close()
  removeProfile(profile)
})
