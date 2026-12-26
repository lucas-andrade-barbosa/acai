import type { ElectronApplication, Page } from '@playwright/test'
import { canHide, drawn, expect, launch, mac, newProfile, pressLast, removeProfile, test } from './app'

const setting = (page: Page, key: string, value: unknown) => page.evaluate((s) => window.acai.invoke('app.setSetting', s), { key, value })
/** The page of one of the small windows; the panel's is made hidden, a little after the icon. */
const small = async (app: ElectronApplication, hash: string): Promise<Page> => {
  let found: Page | undefined
  await expect.poll(() => !!(found = app.windows().find((w) => w.url().endsWith(hash))), { timeout: 20_000 }).toBe(true)
  return found!
}
type Box = { x: number; y: number; width: number; height: number }
const at = (app: ElectronApplication, hash: string) => app.evaluate(({ BrowserWindow }, end) => {
  const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(end))!
  return { ...win.getBounds(), visible: win.isVisible(), focusable: win.isFocusable(), focused: win.isFocused() }
}, hash)
/** Where the pointer is, as the app sees it: the one of whoever uses this computer is not touched. */
const point = (app: ElectronApplication, to: { x: number; y: number }) => app.evaluate(({ BrowserWindow, screen }, p) => {
  screen.getCursorScreenPoint = () => p
  // on Linux the app goes by what the windows themselves hear
  if (process.platform === 'linux') for (const w of BrowserWindow.getAllWindows()) {
    const b = w.getBounds(), inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
    w.webContents.emit('input-event', {}, { type: inside ? 'mouseMove' : 'mouseLeave' })
  }
}, to)
const middle = (b: Box) => ({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) })
const AWAY = { x: -9999, y: -9999 }
/** The pointer comes over the icon: the page hears it and the app sees where it is. */
const rest = async (app: ElectronApplication, icon: Page) => {
  await point(app, middle(await at(app, '#/widget')))
  await icon.getByRole('button').dispatchEvent('pointerover', { pointerType: 'mouse', bubbles: true })
}
const record = async (page: Page) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
}

test('the recording bar can be shown to be placed, never takes the focus and hides', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Ícone de gravação' }).click()
  await page.getByRole('combobox', { name: 'Formato' }).click()
  await page.getByRole('option', { name: 'Barra completa' }).click()
  const hide = page.getByRole('switch', { name: 'Esconder ao compartilhar a tela' })
  await (canHide ? expect(hide).toBeChecked() : expect(hide).toHaveCount(0))
  const [bar] = await Promise.all([electronApp.waitForEvent('window'), page.getByRole('button', { name: 'Mostrar agora' }).click()])
  await expect(bar.getByRole('toolbar', { name: 'Barra de gravação' })).toBeVisible()
  await expect(bar.getByText('Exemplo')).toBeVisible()
  const flags = await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/widget'))!
    return { onTop: win.isAlwaysOnTop(), focusable: win.isFocusable(), focused: win.isFocused() }
  })
  expect(flags).toEqual({ onTop: true, focusable: false, focused: false })
  await bar.screenshot({ path: 'test-results/shots/widget.png' })
  await pressLast(bar.getByRole('button', { name: 'Esconder até a próxima gravação' }))
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('the bar follows a real recording and keeps a quick note that was still being typed', async ({ page, electronApp }) => {
  await setting(page, 'widget.look', 'bar')
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  const [bar] = await Promise.all([electronApp.waitForEvent('window'), page.getByRole('button', { name: 'Gravar' }).click()])
  await expect(bar.getByRole('toolbar', { name: 'Barra de gravação' })).toBeVisible()
  await expect(bar.getByRole('timer')).not.toHaveText('00:00', { timeout: 15_000 })
  const noteId = await page.evaluate(async () => ((await window.acai.invoke('recording.state', undefined)) as { value: { noteId: string } }).value.noteId)
  await bar.getByRole('button', { name: 'Pausar' }).click()
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Em pausa')
  await bar.getByRole('button', { name: 'Retomar' }).click()
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
  await bar.getByRole('button', { name: 'Anotação rápida' }).click()
  const line = bar.getByRole('textbox', { name: 'Anotação rápida' })
  await expect(line).toBeFocused()
  await line.fill('primeira linha')
  await line.press('Enter')
  // once saved, the bar gives the keyboard back to the meeting
  await expect(line).toHaveCount(0)
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/widget'))!
    return { focusable: win.isFocusable(), focused: win.isFocused(), height: win.getSize()[1] }
  })).toEqual({ focusable: false, focused: false, height: 56 })
  await bar.getByRole('button', { name: 'Anotação rápida' }).click()
  await line.fill('ligar para o fornecedor')
  // ended from the main window, with the line not sent yet
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await expect.poll(() => page.evaluate(async (id) => ((await window.acai.invoke('notes.get', { id })) as { value: { userText: string } }).value.userText, noteId)).toMatch(/\[00:\d\d\] ligar para o fornecedor/)
})

test('the icon opens the live transcript beside it and stays where it is', async ({ page, electronApp }) => {
  await point(electronApp, AWAY)
  await record(page)
  const icon = await small(electronApp, '#/widget'), panel = await small(electronApp, '#/widget-panel')
  const button = icon.getByRole('button', { name: 'Gravando. Transcrição e controles' })
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  const home = await at(electronApp, '#/widget')
  expect(home).toMatchObject({ width: 44, height: 72, visible: true, focusable: false })
  // no words: only the icon and the sound
  await expect(icon.locator('body')).toHaveText('')

  // over a transparent window, the icon keeps a solid colour whatever the pointer does and in both themes
  for (const theme of ['light', 'dark']) {
    await setting(page, 'app.theme', theme)
    await expect(icon.locator('html')).toHaveAttribute('data-theme', theme)
    const seen = () => button.evaluate((el) => { const c = getComputedStyle(el); return { colour: c.backgroundColor, over: c.backgroundImage !== 'none' } })
    await icon.mouse.move(300, 300)
    const colour = theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(55, 51, 60)'
    expect(await seen()).toEqual({ colour, over: false })
    await button.hover()
    expect(await seen()).toEqual({ colour, over: true })
    await icon.screenshot({ path: `test-results/shots/widget-icon-hover-${theme}.png`, omitBackground: true })
    await icon.mouse.move(300, 300)
  }

  await rest(electronApp, icon)
  await expect.poll(async () => (await at(electronApp, '#/widget-panel')).visible).toBe(true)
  const box = await at(electronApp, '#/widget-panel')
  expect(box).toMatchObject({ width: 292, height: 340, focusable: false, focused: false })
  expect(box.x + box.width).toBeLessThanOrEqual(home.x)
  expect(await at(electronApp, '#/widget')).toEqual(home)
  // what the person says on the right, the others on the left, as it is said
  const said = panel.getByRole('log', { name: 'O que está sendo dito' })
  const mine = said.getByRole('article', { name: 'Eu' }).first(), theirs = said.getByRole('article', { name: 'Outros' }).first()
  await expect(mine).toContainText('proposta do novo site', { timeout: 20_000 })
  await expect(theirs).toContainText('orçamento', { timeout: 20_000 })
  const side = (l: typeof mine) => l.locator('p').last().evaluate((el) => { const b = el.getBoundingClientRect(); return b.left > window.innerWidth - b.right })
  expect([await side(mine), await side(theirs)]).toEqual([true, false])

  // on the way from one to the other, and in the panel, it stays; away from both, it goes
  await point(electronApp, middle(box))
  await panel.waitForTimeout(700)
  expect((await at(electronApp, '#/widget-panel')).visible).toBe(true)
  await point(electronApp, AWAY)
  await expect.poll(async () => (await at(electronApp, '#/widget-panel')).visible).toBe(false)
  // nothing that was said is left in the window that nobody sees
  await expect(panel.getByRole('article')).toHaveCount(0)
})

test('the panel is kept open by a click, does what the bar does, and follows the newest line until the person scrolls', async ({ page, electronApp }) => {
  await point(electronApp, AWAY)
  await record(page)
  const icon = await small(electronApp, '#/widget'), panel = await small(electronApp, '#/widget-panel')
  const shown = async () => (await at(electronApp, '#/widget-panel')).visible
  await icon.getByRole('button').click()
  await expect.poll(shown).toBe(true)
  await expect(panel.getByRole('timer')).not.toHaveText('00:00', { timeout: 15_000 })
  await expect(panel.getByRole('button', { name: 'Manter aberto' })).toHaveAttribute('aria-pressed', 'true')

  const list = panel.getByRole('log')
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 40_000 }).toBeGreaterThan(80)
  const fromEnd = () => list.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
  expect(await fromEnd()).toBeLessThan(24)
  await list.evaluate((el) => { el.scrollTop = 0 })
  await panel.getByRole('button', { name: 'Ir para o mais recente' }).waitFor()
  const words = await list.innerText()
  await expect.poll(() => list.innerText()).not.toBe(words)
  expect(await list.evaluate((el) => el.scrollTop)).toBe(0)
  await panel.getByRole('button', { name: 'Ir para o mais recente' }).click()
  await expect.poll(fromEnd).toBeLessThan(24)

  await panel.getByRole('button', { name: 'Pausar' }).click()
  await expect(panel.getByRole('status')).toContainText('nada está sendo gravado nem transcrito')
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Em pausa')
  await panel.getByRole('button', { name: 'Retomar' }).click()
  await panel.getByRole('button', { name: 'Anotação rápida' }).click()
  const line = panel.getByRole('textbox', { name: 'Anotação rápida' })
  await expect(line).toBeFocused()
  await line.fill('primeira linha')
  await line.press('Enter')
  await expect(line).toHaveCount(0)
  await expect(panel.getByText('Anotado')).toBeVisible()
  expect(await at(electronApp, '#/widget-panel')).toMatchObject({ visible: true, focusable: false, focused: false })
  const noteId = await page.evaluate(async () => ((await window.acai.invoke('recording.state', undefined)) as { value: { noteId: string } }).value.noteId)
  await panel.getByRole('button', { name: 'Anotação rápida' }).click()
  await line.fill('ligar para o fornecedor')
  // closed and opened again, the line is still there
  await icon.getByRole('button').click()
  await expect.poll(shown).toBe(false)
  await icon.getByRole('button').click()
  await expect.poll(shown).toBe(true)
  await panel.getByRole('button', { name: 'Anotação rápida' }).click()
  await expect(line).toHaveValue('ligar para o fornecedor')
  await panel.getByRole('button', { name: 'Parar gravação' }).click()
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await expect.poll(() => page.evaluate(async (id) => ((await window.acai.invoke('notes.get', { id })) as { value: { userText: string } }).value.userText, noteId)).toMatch(/primeira linha\n\[00:\d\d\] ligar para o fornecedor/)
})

test('the panel says what is wrong, hides from screen sharing with the icon, and shows nothing of the meeting while the app is locked', async ({ page, electronApp }) => {
  await point(electronApp, AWAY)
  await record(page)
  const icon = await small(electronApp, '#/widget'), panel = await small(electronApp, '#/widget-panel')
  await icon.getByRole('button').click()
  await expect(panel.getByRole('article').first()).toBeVisible({ timeout: 20_000 })
  const hidden = () => electronApp.evaluate(({ BrowserWindow }) => ['#/widget', '#/widget-panel'].map((end) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith(end))!.isContentProtected()))
  expect(await hidden()).toEqual([canHide, canHide])
  await setting(page, 'widget.hideFromSharing', false)
  await expect.poll(hidden).toEqual([false, false])

  const trouble = (code: string | null) => electronApp.evaluate(({ BrowserWindow }, c) => {
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/widget-panel'))!.webContents.send('acai:event', 'recording:changed', { state: 'recording', noteId: null, startedAt: null, elapsedMs: 0, keeping: null, interrupted: [], writing: [], problem: c ? { code: c, source: 'mic' } : null })
  }, code)
  await trouble('mic_silent')
  await expect(panel.getByRole('alert')).toContainText('não chega nenhum som')
  await expect(panel.getByText('Ouvindo')).toHaveCount(0)
  await panel.screenshot({ path: 'test-results/shots/widget-panel-problem.png', omitBackground: true })
  await trouble(null)
  await expect(panel.getByRole('alert')).toHaveCount(0)

  const ask = (channel: string, input?: unknown) => page.evaluate(([c, i]) => window.acai.invoke(c as string, i), [channel, input] as const) as Promise<{ ok: boolean }>
  expect(await ask('privacy.setPassword', { password: 'uma senha de teste' })).toMatchObject({ ok: true })
  expect(await ask('privacy.lock')).toMatchObject({ ok: true })
  await expect(panel.getByRole('status')).toContainText('bloqueado')
  await expect(panel.getByRole('article')).toHaveCount(0)
  // also what is said from here on, for as long as it stays locked
  await panel.waitForTimeout(2500)
  await expect(panel.getByRole('article')).toHaveCount(0)
  expect(await ask('privacy.unlock', { password: 'uma senha de teste' })).toMatchObject({ ok: true })
  await expect(panel.getByRole('article').first()).toBeVisible()
})

test('the panel is seen again only once it has drawn what it has now, and stays out of screen sharing', async ({ page, electronApp }) => {
  await point(electronApp, AWAY)
  await record(page)
  const icon = await small(electronApp, '#/widget'), panel = await small(electronApp, '#/widget-panel')
  // Playwright keeps hidden pages drawing, and on a person's computer they do not
  const real = await panel.context().newCDPSession(panel)
  await real.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  const now = () => electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/widget-panel'))!
    return { id: win.id, visible: win.isVisible(), opacity: win.getOpacity(), hidden: win.isContentProtected() }
  })
  const seen = { visible: true, opacity: 1, hidden: canHide }
  await icon.getByRole('button').click()
  await expect.poll(now).toMatchObject(seen)
  await expect(panel.getByRole('article').first()).toBeVisible({ timeout: 20_000 })
  await electronApp.evaluate(({ BrowserWindow }, mac) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/widget-panel'))!
    const seen = () => { (globalThis as unknown as { first: number[] }).first = [win.getOpacity()] }
    if (!mac) { win.on('show', seen); return }
    // macOS tells of a shown window only when it comes to draw it, which it may not do, so the call that shows it is heard instead
    const show = win.showInactive.bind(win)
    win.showInactive = () => { show(); seen() }
  }, mac)
  await icon.getByRole('button').click()
  await expect.poll(now).toMatchObject({ visible: false })
  await icon.getByRole('button').click()
  await expect.poll(now).toMatchObject(seen)
  // Linux keeps it unseen by its shape, which cannot be asked for
  if (process.platform !== 'linux') expect(await electronApp.evaluate(() => (globalThis as unknown as { first: number[] }).first)).toEqual([0])

  // a page that does not answer is replaced by one that has nothing old to show
  const { id } = await now()
  await icon.getByRole('button').click()
  await expect.poll(now).toMatchObject({ visible: false })
  await electronApp.evaluate(({ BrowserWindow }, id) => { BrowserWindow.fromId(id)!.webContents.executeJavaScript = () => new Promise(() => {}) }, id)
  await icon.getByRole('button').click()
  await expect.poll(async () => { try { return (await now()).id !== id } catch { return false } }).toBe(true)
  await expect.poll(now).toMatchObject(seen)
  await expect((await small(electronApp, '#/widget-panel')).getByRole('article').first()).toBeVisible({ timeout: 20_000 })
})

for (const look of ['icon', 'bar'] as const) {
  test(`a note being typed in the ${look} cannot be read while the app is locked, and is back when it is unlocked`, async ({ page, electronApp }) => {
    await point(electronApp, AWAY)
    await setting(page, 'widget.look', look)
    await record(page)
    const where = await small(electronApp, look === 'icon' ? '#/widget-panel' : '#/widget')
    if (look === 'icon') await (await small(electronApp, '#/widget')).getByRole('button').click()
    await where.getByRole('button', { name: 'Anotação rápida' }).click()
    const line = where.getByRole('textbox', { name: 'Anotação rápida' })
    await line.fill('ligar para o fornecedor')
    const ask = (channel: string, input?: unknown) => page.evaluate(([c, i]) => window.acai.invoke(c as string, i), [channel, input] as const) as Promise<{ ok: boolean }>
    expect(await ask('privacy.setPassword', { password: 'uma senha de teste' })).toMatchObject({ ok: true })
    expect(await ask('privacy.lock')).toMatchObject({ ok: true })
    await expect(line).toHaveValue('')
    await expect(line).toBeDisabled()
    // leaving the window with an empty line closes the line, but this one is not empty
    await where.evaluate(() => window.dispatchEvent(new Event('blur')))
    await where.waitForTimeout(300)
    expect(await ask('privacy.unlock', { password: 'uma senha de teste' })).toMatchObject({ ok: true })
    await expect(line).toHaveValue('ligar para o fornecedor')
    await expect(line).toBeFocused()
  })
}

test('the panel keeps only the newest lines of a long meeting', async ({ page, electronApp }) => {
  await point(electronApp, AWAY)
  await record(page)
  const icon = await small(electronApp, '#/widget'), panel = await small(electronApp, '#/widget-panel')
  await icon.getByRole('button').click()
  await expect(panel.getByRole('article').first()).toBeVisible({ timeout: 20_000 })
  await electronApp.evaluate(async ({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/widget-panel'))!
    const { value } = await webContents.executeJavaScript("window.acai.invoke('recording.state', undefined)") as { value: { noteId: string } }
    for (let i = 0; i < 400; i++) webContents.send('acai:event', 'recording:line', { id: `x${i}`, noteId: value.noteId, source: 'mic', speakerId: null, speaker: null, startMs: 1e6 + i * 1000, endMs: 1e6 + i * 1000 + 900, text: `frase ${i}.`, final: true, redacted: false })
  })
  await expect(panel.getByText('frase 399.')).toHaveCount(1)
  await expect(panel.getByText('frase 0.', { exact: true })).toHaveCount(0)
  expect(await panel.locator('article span').count()).toBe(300)
})

test('a drag moves the icon and opens nothing', async ({ page, electronApp }) => {
  await point(electronApp, AWAY)
  await record(page)
  const icon = await small(electronApp, '#/widget')
  await small(electronApp, '#/widget-panel')
  const { x, y } = await at(electronApp, '#/widget')
  await rest(electronApp, icon)
  await icon.getByRole('button').evaluate((el) => {
    el.setPointerCapture = () => {}
    const send = (type: string, x: number, y: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, screenX: x, screenY: y }))
    send('pointerdown', 500, 500)
    for (let i = 1; i <= 40; i++) send('pointermove', 500 - 3 * i, 500 + i)
    // a touch the system takes over ends without saying where
    send('pointercancel', 0, 0)
  })
  await expect.poll(() => at(electronApp, '#/widget')).toMatchObject({ x: x - 120, y: y + 40, width: 44, height: 72 })
  await point(electronApp, middle(await at(electronApp, '#/widget')))
  await icon.waitForTimeout(600)
  expect((await at(electronApp, '#/widget-panel')).visible).toBe(false)
  await expect.poll(() => page.evaluate(async () => ((await window.acai.invoke('app.settings', undefined)) as { value: Record<string, unknown> }).value['widget.iconPosition'])).toEqual({ x: x - 120, y: y + 40 })
})

for (const scale of [1, 1.25, 1.5, 2]) {
  test(`the panel is whole on the screen from any corner, at ${scale * 100}%`, async () => {
    const profile = newProfile()
    const app = await launch(profile, [`--force-device-scale-factor=${scale}`])
    try {
      const page = await app.firstWindow()
      await drawn(page)
      await page.getByRole('dialog').waitFor({ state: 'detached' })
      await point(app, AWAY)
      const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
      for (const [name, fx, fy] of [['left-top', 0, 0], ['right-top', 1, 0], ['left-bottom', 0, 1], ['right-bottom', 1, 1]] as const) {
        const place = { x: Math.round(area.x + fx * (area.width - 44)), y: Math.round(area.y + fy * (area.height - 72)) }
        await setting(page, 'widget.iconPosition', place)
        await page.evaluate(() => window.acai.invoke('widget.preview', undefined))
        const icon = await small(app, '#/widget'), panel = await small(app, '#/widget-panel')
        await icon.getByRole('button', { name: 'Exemplo. Transcrição e controles' }).click()
        await expect.poll(async () => (await at(app, '#/widget-panel')).visible).toBe(true)
        const i = await at(app, '#/widget'), p = await at(app, '#/widget-panel')
        // Linux counts in whole dots of the screen, and can be one off at 125 and 150%
        expect([i.x - place.x, i.y - place.y].every((d) => Math.abs(d) <= (process.platform === 'linux' ? 1 : 0)), `${name} ${JSON.stringify({ i, place })}`).toBe(true)
        expect(p.x >= area.x && p.y >= area.y && p.x + p.width <= area.x + area.width && p.y + p.height <= area.y + area.height, `${name} ${JSON.stringify({ area, i, p })}`).toBe(true)
        // whole, and of the size meant for it: a window that grows with the scale ends outside the screen
        expect([i.width, i.height, p.width, p.height].map((v, n) => Math.abs(v - [44, 72, 292, 340][n]!) <= 1), `${name} ${JSON.stringify({ i, p })}`).toEqual([true, true, true, true])
        expect(fx ? p.x + p.width <= i.x : p.x >= i.x + i.width, `${name} ${JSON.stringify({ i, p })}`).toBe(true)
        await pressLast(panel.getByRole('button', { name: 'Esconder até a próxima gravação' }))
        await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
      }
    } finally { await app.close().catch(() => {}); removeProfile(profile) }
  })
}
