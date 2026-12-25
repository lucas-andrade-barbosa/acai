import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, keys, launch, left, mac, newProfile, removeProfile, test } from './app'

const visible = () => ({ BrowserWindow }: typeof import('electron')) => BrowserWindow.getAllWindows()[0]!.isVisible()
/** The window's own button: at the start the lock screen, which has the same ones, covers the app until it knows there is no lock. */
const windowButton = (page: Page, name: string) => page.locator('#root').getByRole('button', { name })
/** A real press of the page's close button. On a Mac the button belongs to the system, out of the page's reach. */
const closeWindow = (app: ElectronApplication, page: Page): Promise<unknown> => mac
  ? app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0]!.close(), 0) })
  : windowButton(page, 'Fechar').click()
type TrayItem = { label?: string; click?: () => void }
/** A test run draws no real tray icon; the menu it would have is kept for the test to use. */
const clickTray = (app: ElectronApplication, label: string) => app.evaluate((_electron, label) => {
  const item = (globalThis as unknown as { acaiTray: { menu: TrayItem[] } }).acaiTray.menu.find((i) => i.label === label)!
  setTimeout(() => item.click!(), 0)
}, label)

test('closing the window keeps the app running in the tray', async ({ page, electronApp }) => {
  // the first start on a cold machine can take a while; nothing after it may
  await expect.poll(() => electronApp.evaluate(visible()), { timeout: 30_000 }).toBe(true)
  // a real press of the mouse. A hidden page now and then sleeps until it is seen again, and the click waits for the page: nothing
  // is asked of either before the window is back
  const pressed = closeWindow(electronApp, page)
  pressed.catch(() => {})
  await expect.poll(() => electronApp.evaluate(visible())).toBe(false)
  // the app is still there, and the tray brings it back with the same page
  await clickTray(electronApp, 'Abrir o Açaí')
  await expect.poll(() => electronApp.evaluate(visible())).toBe(true)
  await pressed
  await expect(page.getByRole('button', { name: 'Nova nota' })).toBeVisible()
})

test('quitting from the tray really ends the app', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Nova nota' }).waitFor()
  const closed = left(electronApp)
  await clickTray(electronApp, 'Sair do Açaí')
  await closed
})

test('with close-to-tray off, closing the window quits', async ({ page, electronApp }) => {
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'desktop.closeToTray', value: false }))
  const closed = left(electronApp)
  await closeWindow(electronApp, page).catch(() => {})
  await closed
})

test('Windows ending the session stops the app properly', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Nova nota' }).waitFor()
  const closed = left(electronApp)
  // what Windows sends on shutdown and sign-out
  await electronApp.evaluate(({ BrowserWindow }) => { setTimeout(() => (BrowserWindow.getAllWindows()[0] as NodeJS.EventEmitter).emit('session-end'), 0) })
  await closed
})

test('a page that crashes is loaded again', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Nova nota' }).waitFor()
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer())
  await expect.poll(() => electronApp.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]!.webContents
    if (contents.isCrashed() || contents.isLoading()) return false
    return contents.executeJavaScript("document.body.innerText.includes('Nova nota')") as Promise<boolean>
    // asking while the page is being replaced fails; ask again
  }).catch(() => false), { timeout: 20_000 }).toBe(true)
})

test('a sidebar made wide still leaves room in a narrow window', async ({ page, electronApp }) => {
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'app.sidebarWidth', value: 360 }))
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ width: 420, height: 700 }))
  const handle = page.getByRole('separator', { name: 'Largura da barra lateral' })
  // there is no room beside the page: it waits closed until it is asked for
  await expect(handle).toHaveCount(0)
  await page.getByRole('button', { name: `Barra lateral (${keys('Ctrl+S')})` }).click()
  await expect.poll(async () => (await handle.boundingBox())!.x).toBeLessThan(185)
  const inner = await page.evaluate(() => window.innerWidth)
  for (const name of mac ? [] : ['Minimizar', 'Fechar']) {
    const box = (await windowButton(page, name).boundingBox())!
    expect(box.x).toBeGreaterThan(180)
    expect(box.x + box.width).toBeLessThanOrEqual(inner)
  }
  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Tarefas' }).click()
  await expect(page.getByRole('heading', { name: 'Tarefas' })).toBeVisible()
  await expect(handle).toHaveCount(0)
  // a wide window has it as it was
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ width: 1100, height: 700 }))
  await expect(handle).toBeVisible()
})

test('the remembered place is restored, and a hidden start stays in the tray', async () => {
  const profile = newProfile()
  writeFileSync(join(profile, 'window.json'), JSON.stringify({ x: 60, y: 60, width: 940, height: 720, maximized: false }))
  const app = await launch(profile, ['--hidden'])
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Nova nota' }).waitFor()
    expect(await app.evaluate(visible())).toBe(false)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds())).toMatchObject({ width: 940, height: 720 })
    await clickTray(app, 'Abrir o Açaí')
    await expect.poll(() => app.evaluate(visible())).toBe(true)
  } finally {
    await app.close()
    removeProfile(profile)
  }
})

test('the sidebar is resized from the keyboard and stays that way', async ({ page }) => {
  const handle = page.getByRole('separator', { name: 'Largura da barra lateral' })
  await expect(handle).toHaveAttribute('aria-valuenow', '192')
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', '208')
  await page.keyboard.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', '224')
  // saved before the page is thrown away
  await expect.poll(() => page.evaluate(async () => ((await window.acai.invoke('app.settings', undefined)) as { value: Record<string, unknown> }).value['app.sidebarWidth'])).toBe(224)
  await page.reload()
  await expect(handle).toHaveAttribute('aria-valuenow', '224')
})

test('window and startup settings, and the application menu', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Sistema' }).click()
  const keepOpen = mac ? 'Continuar na barra de menus ao fechar a janela' : 'Continuar na bandeja ao fechar a janela'
  await expect(page.getByRole('switch', { name: keepOpen })).toBeChecked()
  const hidden = page.getByRole('switch', { name: mac ? 'Começar sem abrir a janela' : 'Começar escondido na bandeja' })
  await expect(hidden).toHaveCount(0)
  await page.getByRole('switch', { name: 'Abrir o Açaí junto com o sistema' }).click()
  await expect(hidden).toBeChecked()
  // the knob sits in the middle of its track, as far from the end it is at as from the edges
  const knob = (name: string) => page.getByRole('switch', { name }).evaluate((track) => {
    const t = track.getBoundingClientRect(), k = track.firstElementChild!.getBoundingClientRect()
    return [k.top - t.top, t.bottom - k.bottom, k.left - t.left, t.right - k.right].map(Math.round)
  })
  await expect.poll(() => knob('Abrir o Açaí junto com o sistema')).toEqual([2, 2, 18, 2])
  await page.getByRole('switch', { name: keepOpen }).click()
  await expect.poll(() => knob(keepOpen)).toEqual([2, 2, 2, 18])
  const menu = await electronApp.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label))
  expect(menu).toEqual([...(mac ? ['Açaí'] : []), 'Arquivo', 'Editar', 'Exibir', 'Janela'])
})

test('a new window size is remembered', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).waitFor()
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ width: 900, height: 700 }))
  await expect.poll(async () => electronApp.evaluate(async ({ app }) => {
    const { readFileSync } = process.getBuiltinModule('node:fs')
    try { return (JSON.parse(readFileSync(`${app.getPath('userData')}/window.json`, 'utf8')) as { width: number }).width } catch { return 0 }
  })).toBe(900)
})

test('the notification settings say that reminders need Açaí open, with the switch, and show a pause', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Avisos' }).click()
  const open = page.getByRole('switch', { name: 'Abrir o Açaí junto com o computador' })
  await expect(page.getByText('nada avisa até você abrir')).toBeVisible()
  await open.click()
  await expect(open).toBeChecked()
  await expect(page.getByText('ele abre junto com o computador')).toBeVisible()
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'notifications.pausedUntil', value: Date.now() + 3_600_000 }))
  await expect(page.getByText(/^Avisos pausados até/)).toBeVisible()
  await page.getByRole('button', { name: 'Voltar a avisar' }).click()
  await expect(page.getByText(/^Avisos pausados até/)).toHaveCount(0)
})
