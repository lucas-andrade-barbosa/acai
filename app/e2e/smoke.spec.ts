import { expect, test } from './app'

test('creates a note, names it and finds it on the home page', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const title = page.getByLabel('Título da nota')
  await title.fill('Reunião de teste')
  await title.blur()
  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByRole('button', { name: /Reunião de teste/ })).toBeVisible()
})
test('starts dark, and changes theme and language', async ({ page, electronApp }) => {
  // what Windows draws around the page: the frame's theme, the window behind the page and the outline
  const around = () => electronApp.evaluate(({ BrowserWindow, nativeTheme }) => {
    const win = BrowserWindow.getAllWindows()[0]!
    return { theme: nativeTheme.themeSource, window: win.getBackgroundColor().toLowerCase(), outline: process.platform === 'win32' ? String(win.getAccentColor()).toLowerCase() : null }
  })
  const outline = (colour: string) => (process.platform === 'win32' ? colour : null)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  // while a page starts and no theme is set, it paints nothing of its own over the window: no flash of the light one
  expect(await page.evaluate(() => {
    const html = document.documentElement, body = () => getComputedStyle(document.body).backgroundColor
    const themed = body()
    delete html.dataset.theme
    const bare = body()
    html.dataset.theme = 'dark'
    return { themed, bare }
  })).toEqual({ themed: 'rgb(38, 35, 41)', bare: 'rgba(0, 0, 0, 0)' })
  expect(await around()).toEqual({ theme: 'dark', window: '#262329', outline: outline('#262329') })
  await page.getByRole('button', { name: 'Configurações' }).click()
  const theme = page.getByRole('combobox', { name: 'Tema' })
  await expect(theme).toContainText('Escuro')
  await theme.click()
  await page.getByRole('option', { name: 'Claro' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect.poll(around).toEqual({ theme: 'light', window: '#faf8fb', outline: outline('#faf8fb') })
  await theme.click()
  await page.getByRole('option', { name: 'Igual ao sistema' }).click()
  await expect.poll(async () => (await around()).theme).toBe('system')
  // the page follows the computer again (here, the test says what the computer uses)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.getByRole('combobox', { name: 'Idioma do aplicativo' }).click()
  await page.getByRole('option', { name: 'English' }).click()
  await expect(page.getByRole('heading', { name: 'General' })).toBeVisible()
})
test('the page cannot reach Node', async ({ page }) => {
  expect(await page.evaluate(() => [typeof (globalThis as Record<string, unknown>).require, typeof (globalThis as Record<string, unknown>).process])).toEqual(['undefined', 'undefined'])
})

test('says on every page that the demo records nothing', async ({ page }) => {
  const notice = page.getByRole('note').filter({ hasText: 'Modo de demonstração: nada é gravado de verdade' })
  await expect(notice).toBeVisible()
  await page.getByRole('button', { name: 'Configurações' }).click()
  await expect(notice).toBeVisible()
})
