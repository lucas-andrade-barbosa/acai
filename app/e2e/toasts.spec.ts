import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { expect, keys, test } from './app'

const SIZES = [[1280, 800], [420, 480]] as const
const TOASTS = '[aria-live="polite"] > :is([role="status"], [role="alert"])'

async function look(app: ElectronApplication, page: Page, theme: string, [width, height]: readonly [number, number]): Promise<void> {
  await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!) }, [width, height])
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
}

/** What can be pressed and has a part of what shows of it under a notice. */
const covered = (page: Page): Promise<{ toasts: number; pressable: number; under: string[] }> => page.evaluate((selector) => {
  /** The part of an element that is not cut by what scrolls around it, or by the window. */
  const seen = (el: Element) => {
    const r = el.getBoundingClientRect()
    let [left, top, right, bottom] = [Math.max(r.left, 0), Math.max(r.top, 0), Math.min(r.right, innerWidth), Math.min(r.bottom, innerHeight)]
    for (let up = el.parentElement; up; up = up.parentElement) {
      if (getComputedStyle(up).overflowY === 'visible') continue
      const c = up.getBoundingClientRect()
      left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom)
    }
    return { left, top, right, bottom }
  }
  const shows = (r: ReturnType<typeof seen>) => r.right - r.left > 0.5 && r.bottom - r.top > 0.5
  const toasts = [...document.querySelectorAll(selector)]
  const boxes = toasts.map(seen).filter(shows)
  const pressable = [...document.querySelectorAll('button, a[href], input, textarea, select, [contenteditable="true"], [role="button"], [role="option"], [role="menuitem"], [role="combobox"]')]
    .filter((el) => !toasts.some((x) => x.contains(el)) && getComputedStyle(el).visibility !== 'hidden' && shows(seen(el)))
  const under = pressable.filter((el) => { const r = seen(el); return boxes.some((b) => shows({ left: Math.max(r.left, b.left), top: Math.max(r.top, b.top), right: Math.min(r.right, b.right), bottom: Math.min(r.bottom, b.bottom) })) })
  return { toasts: boxes.length, pressable: pressable.length, under: under.map((el) => el.getAttribute('aria-label') ?? el.textContent ?? el.tagName) }
}, TOASTS)

/** Nothing is covered, and `whole` shows from end to end, while several notices are there. */
async function clear(page: Page, name: string, ...whole: Locator[]): Promise<void> {
  // what opens or moves settles first
  await page.waitForTimeout(250)
  const found = await covered(page)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })
  expect(found.toasts, `${name}: several notices show`).toBeGreaterThan(1)
  expect(found.pressable, name).toBeGreaterThan(3)
  expect(found.under, name).toEqual([])
  for (const one of whole) await expect(one).toBeInViewport({ ratio: 1, timeout: 300 })
  expect((await covered(page)).toasts, `${name}: the notices are still there`).toBeGreaterThan(1)
}

/** The smallest windows keep it closed until it is asked for. */
const openSidebar = (page: Page) => page.getByRole('button', { name: `Barra lateral (${keys('Ctrl+S')})` }).click()

test('a notice never covers what can be pressed', async ({ electronApp, page }) => {
  test.setTimeout(240_000)
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  const panel = page.getByRole('complementary', { name: 'Transcrição' })
  await expect(panel.getByRole('log')).toContainText('doze mil reais')
  await page.getByRole('button', { name: 'Encerrar' }).click()
  const goOn = page.getByRole('button', { name: 'Continuar gravação' })
  await expect(goOn).toBeVisible()
  /** The transcript beside the note, open already or not. */
  const open = async () => { if (!await panel.isVisible()) await page.getByRole('button', { name: 'Transcrição', exact: true }).click(); await expect(panel).toBeVisible() }
  const copy = async (times: number) => { for (let i = 0; i < times; i++) await panel.getByRole('button', { name: 'Copiar transcrição' }).click() }

  for (const theme of ['light', 'dark']) for (const size of SIZES) {
    const small = size[0] < 860, name = `${theme}-${size[0]}`
    await look(electronApp, page, theme, size)
    await open()
    await copy(3)
    if (small) await openSidebar(page)
    await page.getByRole('button', { name: 'Conversar', exact: true }).click()
    // in the smallest window this page scrolls, notices or not
    await clear(page, `${name}-chat-page`, ...(small ? [] : [page.getByRole('button', { name: /^Sobre: / })]))
    await page.getByRole('button', { name: 'Voltar', exact: true }).click()

    await expect(goOn.or(panel).first()).toBeVisible()
    await open()
    await copy(4)
    await clear(page, `${name}-panel`)
    if (small) await page.getByRole('button', { name: 'Voltar à nota' }).click(); else await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
    await expect(panel).toBeHidden()
    await clear(page, `${name}-note`, goOn)

    await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
    await copy(3)
    if (small) await page.getByRole('button', { name: 'Voltar à nota' }).click()
    await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
    await clear(page, `${name}-chat`, page.getByRole('textbox', { name: 'Pergunte algo' }), page.getByRole('button', { name: 'Anexar arquivo' }))

    if (small) await page.getByRole('button', { name: 'Voltar à nota' }).click()
    await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
    await copy(3)
    await panel.getByRole('button', { name: 'Mais opções' }).click()
    await page.getByRole('menuitem', { name: 'Excluir transcrição' }).click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toBeVisible()
    await clear(page, `${name}-dialog`, ask)
    await ask.getByRole('button', { name: 'Cancelar' }).click()
    await expect(ask).toBeHidden()
  }
})

test('an error about a field goes when the field is corrected, when its screen is left or when it is closed', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Ferramentas do chat' }).click()
  const address = page.getByLabel('Endereço'), refused = page.locator(TOASTS, { hasText: 'Use um endereço https' })
  const refuse = async () => {
    await page.getByRole('textbox', { name: /^Nome/ }).fill('Tarefas')
    await address.fill('http://exemplo.com/mcp')
    await address.press('Enter')
    await expect(refused).toBeVisible()
  }
  // by itself it would stay for eight seconds: it has to go well before that
  const soon = { timeout: 2500 }
  for (const size of SIZES) {
    await look(electronApp, page, 'light', size)
    await refuse()
    expect((await covered(page)).under).toEqual([])
    await page.screenshot({ path: test.info().outputPath(`error-${size[0]}.png`) })
    await refused.getByRole('button', { name: 'Fechar' }).click()
    await expect(refused).toHaveCount(0, soon)
  }
  await look(electronApp, page, 'light', SIZES[0])

  await refuse()
  await address.fill('https://exemplo.com/mcp')
  await expect(refused).toHaveCount(0, soon)
  await expect(address).toHaveValue('https://exemplo.com/mcp')

  await refuse()
  // one that is left at once, by the program and not by a person, keeps its error
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Conversar', exact: true }).click()
  await expect(refused).toHaveCount(0, soon)
})

/** Makes `channel` fail with `message`, which comes back after a moment, as from a disk. */
const breakIt = (app: ElectronApplication, channel: string, message: string) => app.evaluate(({ ipcMain }, [channel, message]) => {
  type Handler = (e: unknown, channel: string, input: unknown) => unknown
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers, real = handlers.get('acai:invoke')!
  handlers.set('acai:invoke', async (e, asked, input) => {
    if (asked !== channel) return real(e, asked, input)
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    return { ok: false, error: { code: 'made_up', message } }
  })
}, [channel, message] as const)
const TWO_LINES = 'Não foi possível guardar a pasta agora, porque o disco deste computador está cheio e não aceita mais nada.'

test('an error that comes while a dialog is open does not make a click close it', async ({ electronApp, page }) => {
  await breakIt(electronApp, 'notes.saveFolder', TWO_LINES)
  const dialog = page.getByRole('dialog'), name = dialog.getByRole('textbox', { name: 'Nome' }), error = page.locator(TOASTS, { hasText: 'disco deste computador' })
  for (const size of SIZES) {
    await look(electronApp, page, 'light', size)
    if (size[0] < 600) await openSidebar(page)
    await page.getByRole('button', { name: 'Nova pasta' }).click()
    await name.fill('Obras da escola')
    const button = dialog.getByRole('button', { name: 'Criar', exact: true })
    await button.scrollIntoViewIfNeeded()
    const at = (await button.boundingBox())!
    // the lower edge, the first to leave from under the pointer
    const [x, y] = [at.x + at.width / 2, at.y + at.height - 2]
    await page.mouse.click(x, y)
    await expect(error).toBeVisible()
    await page.mouse.click(x, y)
    await page.waitForTimeout(400)
    await page.screenshot({ path: test.info().outputPath(`dialog-error-${size[0]}.png`) })
    await expect(name).toHaveValue('Obras da escola')
    expect((await covered(page)).under).toEqual([])
    // later, a click outside closes it as always
    await page.waitForTimeout(600)
    await page.mouse.click(4, 60)
    await expect(dialog).toHaveCount(0)
    await expect(error).toHaveCount(0, { timeout: 2500 })
  }
})

/** What an import says when it was cut off: a notice that nobody on the screen asked for. */
const notice = (app: ElectronApplication, name: string) => app.evaluate(({ BrowserWindow }, name) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('acai:event', 'imports:interrupted', { names: [name] }) }, name)

test('notices wait for the mouse to be released and for a menu to close', async ({ electronApp, page }) => {
  const shown = page.locator(TOASTS)
  await page.mouse.move(700, 30)
  await page.mouse.down()
  await notice(electronApp, 'aula.mp3')
  await page.waitForTimeout(700)
  await expect(shown).toHaveCount(0)
  await page.mouse.up()
  await expect(shown).toHaveCount(1)
  // nor does one go from under a press, though its eight seconds are over
  const box = (await shown.boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 20)
  await page.mouse.down()
  await page.waitForTimeout(8800)
  await expect(shown).toBeVisible()
  await page.mouse.up()
  await expect(shown).toHaveCount(0)

  await page.getByRole('button', { name: 'Conversar', exact: true }).click()
  await page.getByRole('button', { name: /^Modelo de IA: / }).click()
  const menu = page.locator('[data-menu]')
  await expect(menu).toBeVisible()
  await page.waitForTimeout(300)
  const before = await menu.boundingBox()
  await notice(electronApp, 'aula.mp3')
  await page.waitForTimeout(700)
  await expect(shown).toHaveCount(0)
  expect(await menu.boundingBox()).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(shown).toHaveCount(1)
})

test('a list of choices that was closed holds no notice back', async ({ electronApp, page }) => {
  const shown = page.locator(TOASTS)
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('combobox', { name: 'Tema' }).click()
  await page.getByRole('option', { name: 'Claro' }).click()
  await notice(electronApp, 'aula.mp3')
  await expect(shown).toHaveCount(1)
  await shown.getByRole('button', { name: 'Fechar' }).click()
  await expect(shown).toHaveCount(0, { timeout: 2500 })

  await breakIt(electronApp, 'notes.saveFolder', TWO_LINES)
  await page.getByRole('button', { name: 'Início', exact: true }).click()
  await page.getByRole('button', { name: 'Nova pasta' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Nome' }).fill('Obras')
  await dialog.getByRole('combobox').last().click()
  await page.getByRole('option').last().click()
  await dialog.getByRole('button', { name: 'Criar', exact: true }).click()
  await expect(shown).toContainText('disco deste computador')
  await expect(dialog).toBeVisible()
})

test('notices held back by the menu of mentions all show when it closes', async ({ electronApp, page }) => {
  const shown = page.locator(TOASTS)
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('textbox', { name: 'Minhas notas' }).click()
  await page.keyboard.type('Combinar com @')
  const menu = page.getByRole('listbox', { name: 'Mencionar uma pessoa' })
  await expect(menu).toBeVisible()
  // more than the four that show at once: none is dropped before it could be read
  for (let i = 1; i <= 6; i++) await notice(electronApp, `aula ${i}.mp3`)
  await page.waitForTimeout(700)
  await expect(shown).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(shown).toHaveCount(6)
  await notice(electronApp, 'aula 7.mp3')
  await expect(shown).toHaveCount(4)
})

test('the transcript stays at its end when a notice makes it shorter', async ({ electronApp, page }) => {
  await look(electronApp, page, 'light', SIZES[1])
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  const log = page.getByRole('log', { name: 'Transcrição' })
  await expect(log).toContainText('A Marina revisa os textos até sexta-feira.', { timeout: 15_000 })
  // nothing new comes while it is measured
  await page.getByRole('button', { name: 'Voltar à nota' }).click()
  await page.getByRole('button', { name: 'Pausar' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  // beside the sidebar the lines are narrow, so there are enough of them to scroll
  await openSidebar(page)
  const left = () => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  await log.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect.poll(left).toBeLessThan(2)
  // the panel learns of the scroll a frame later; nobody scrolls and gets a notice within the same one
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))))
  expect(await log.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(40)
  await notice(electronApp, 'aula.mp3')
  await expect(page.locator(TOASTS)).toHaveCount(1)
  await expect.poll(left, { timeout: 2000 }).toBeLessThan(2)
})

test('a notice longer than its place starts at its beginning', async ({ electronApp, page }) => {
  await look(electronApp, page, 'light', SIZES[1])
  await notice(electronApp, 'aula de história da arte moderna no Brasil '.repeat(14))
  const shown = page.locator(TOASTS)
  await expect(shown).toHaveCount(1)
  await page.waitForTimeout(300)
  await page.screenshot({ path: test.info().outputPath('long.png') })
  const [text, place] = [(await shown.boundingBox())!, (await shown.locator('..').boundingBox())!]
  expect(text.height).toBeGreaterThan(place.height)
  expect(text.y).toBeGreaterThanOrEqual(place.y)
  expect(text.y).toBeLessThan(place.y + 20)
})

test('the ring of the focus shows only to who moves with the keyboard', async ({ page }) => {
  await page.evaluate(async () => { for (const name of ['Obras', 'Vendas']) await window.acai.invoke('notes.saveFolder', { name }) })
  const side = page.getByRole('navigation', { name: 'Barra lateral' })
  const folder = side.getByRole('button', { name: 'Obras', exact: true })
  await folder.click()
  await expect(folder).toBeFocused()
  // Chromium takes any key after a click for a sign of the keyboard
  await page.keyboard.press('Shift')
  await expect(folder).toHaveCSS('outline-style', 'none')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(folder).toBeFocused()
  await expect(folder).toHaveCSS('outline-style', 'solid')
  await side.getByRole('button', { name: 'Vendas', exact: true }).click()
  await expect(folder).toHaveCSS('outline-style', 'none')
})

test('the names of the settings pages show whole', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  const nav = page.getByRole('navigation', { name: 'Configurações' })
  await expect(nav.getByRole('button', { name: 'Antes e depois da reunião' })).toBeVisible()
  const cut = await nav.getByRole('button').evaluateAll((all) => all.flatMap((b) => [...b.querySelectorAll('span')]).filter((s) => s.scrollWidth > s.clientWidth && s.clientWidth > 0).map((s) => s.textContent))
  expect(cut).toEqual([])
  await page.screenshot({ path: test.info().outputPath('settings.png') })
})
