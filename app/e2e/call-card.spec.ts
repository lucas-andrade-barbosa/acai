import type { ElectronApplication, Page } from '@playwright/test'
import { canHide, drawn, expect, launch, mac, newProfile, pressLast, removeProfile, test } from './app'

const using = (app: ElectronApplication, name: string | null) => app.evaluate((_e, n) => { (globalThis as { acaiMicUsers?: unknown }).acaiMicUsers = n ? [{ app: n, since: Date.now() }] : [] }, name)
/** The small window over the other programs, once it is drawn and takes a press. */
async function cardOf(app: ElectronApplication): Promise<Page> {
  let page: Page | undefined
  await expect.poll(() => (page = app.windows().find((w) => w.url().includes('/call-card'))) !== undefined, { timeout: 15_000 }).toBe(true)
  await expect(page!.getByRole('complementary', { name: 'Pergunta sobre a chamada' })).toBeVisible()
  // a press right after it is shown was meant for something else, and does nothing
  await expect.poll(async () => (await windowOf(app))?.visible).toBe(true)
  await page!.waitForTimeout(800)
  return page!
}
const gone = (app: ElectronApplication) => expect.poll(() => app.windows().some((w) => w.url().includes('/call-card'))).toBe(false)
/** How the small window sits on the screen, as Windows has it. */
const windowOf = (app: ElectronApplication) => app.evaluate(({ BrowserWindow, screen }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/call-card'))
  if (!w) return null
  const b = w.getBounds(), a = screen.getDisplayMatching(b).workArea
  return { visible: w.isVisible(), width: b.width, focused: w.isFocused(), canFocus: w.isFocusable(), top: w.isAlwaysOnTop(), hidden: w.isContentProtected(), height: b.height, right: a.x + a.width - b.x - b.width, fromTop: b.y - a.y, inside: b.width <= a.width && b.height <= a.height }
})

test('a small card over the other programs asks about a call, without taking the keyboard, and records', async ({ page, electronApp }) => {
  await using(electronApp, 'discord.exe')
  const card = await cardOf(electronApp)
  await expect(card.getByText('Você está em uma chamada no Discord?', { exact: true })).toBeVisible()
  await expect(card.getByText('Avise as outras pessoas.')).toBeVisible()
  await expect.poll(async () => (await windowOf(electronApp))?.visible).toBe(true)
  const at = await windowOf(electronApp)
  expect(at).toMatchObject({ focused: false, canFocus: false, top: true, hidden: canHide, inside: true, width: 344 })
  // up to 3 dots more, so that it is a whole number of them at every scale of the screen
  for (const gap of [at!.right - 16, 16 - at!.fromTop]) { expect(gap).toBeGreaterThanOrEqual(0); expect(gap).toBeLessThan(4) }
  // all of what it says fits, with nothing left over
  const content = await card.evaluate(() => ({ height: Math.ceil(document.querySelector('aside > div')!.getBoundingClientRect().height) + 2, sideways: document.documentElement.scrollWidth > window.innerWidth }))
  expect(content.sideways).toBe(false)
  expect(at!.height - content.height).toBeGreaterThanOrEqual(0)
  expect(at!.height - content.height).toBeLessThan(4)
  // both answers are as easy
  const [no, yes] = [await card.getByRole('button', { name: 'Agora não' }).boundingBox(), await card.getByRole('button', { name: 'Gravar', exact: true }).boundingBox()]
  expect([no!.height, Math.round(no!.width)]).toEqual([yes!.height, Math.round(yes!.width)])
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await expect(card.locator('html')).toHaveAttribute('data-theme', theme)
    await card.screenshot({ path: test.info().outputPath(`card-${theme}.png`), animations: 'disabled' })
  }
  await pressLast(card.getByRole('button', { name: 'Gravar', exact: true }))
  await gone(electronApp)
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
})

test('the card and the recording icon never cover each other', async ({ page, electronApp }) => {
  const boxes = () => electronApp.evaluate(({ BrowserWindow }) => Object.fromEntries(['/call-card', '/widget'].map((end) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith(`#${end}`))
    return [end, w?.isVisible() ? w.getBounds() : null]
  })))
  // the person keeps the icon in the card's corner, and has it shown to place it when the call begins
  const spot = await electronApp.evaluate(({ screen }) => { const a = screen.getPrimaryDisplay().workArea; return { x: a.x + a.width - 60, y: a.y + 20 } })
  await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'widget.iconPosition', value }), spot)
  await page.evaluate(() => window.acai.invoke('widget.preview', undefined))
  await expect.poll(async () => (await boxes())['/widget']).not.toBeNull()
  await using(electronApp, 'discord.exe')
  const card = await cardOf(electronApp)
  await expect.poll(async () => (await boxes())['/call-card']).not.toBeNull()
  const { '/call-card': c, '/widget': w } = await boxes()
  expect(c!.x >= w!.x + w!.width || w!.x >= c!.x + c!.width || c!.y >= w!.y + w!.height || w!.y >= c!.y + c!.height).toBe(true)
  // recording: the card has gone, and the icon is alone there
  await pressLast(card.getByRole('button', { name: 'Gravar', exact: true }))
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
  await expect.poll(async () => { const now = await boxes(); return [now['/call-card'], now['/widget'] !== null] }).toEqual([null, true])
})

test('“Agora não” closes both questions and holds for that call', async ({ page, electronApp }) => {
  await using(electronApp, 'zoom.exe')
  const card = await cardOf(electronApp), inside = page.getByRole('complementary', { name: 'Chamada em andamento' })
  await expect(inside).toBeVisible()
  await pressLast(card.getByRole('button', { name: 'Agora não' }))
  await gone(electronApp)
  await expect(inside).toHaveCount(0)
  await using(electronApp, null)
  await page.waitForTimeout(400)
  await using(electronApp, 'zoom.exe')
  await page.waitForTimeout(1500)
  expect(electronApp.windows().some((w) => w.url().includes('/call-card'))).toBe(false)
  // another call
  await using(electronApp, null)
  await page.waitForTimeout(2000)
  await using(electronApp, 'zoom.exe')
  await cardOf(electronApp)
})

test('silences a program from the card and takes it back', async ({ page, electronApp }) => {
  await using(electronApp, 'whatsapp.exe')
  const card = await cardOf(electronApp)
  await pressLast(card.getByRole('button', { name: 'Não perguntar mais para o WhatsApp' }))
  const said = await cardOf(electronApp)
  await expect(said.getByText('O Açaí não pergunta mais sobre chamadas no WhatsApp.')).toBeVisible()
  const silenced = () => page.evaluate(async () => ((await window.acai.invoke('app.settings', undefined)) as { value: Record<string, unknown> }).value['calls.silenced'])
  expect(await silenced()).toEqual(['WhatsApp'])
  await pressLast(said.getByRole('button', { name: 'Desfazer' }))
  await gone(electronApp)
  expect(await silenced()).toEqual([])
})

test('in a browser, says what the calendar knows and otherwise only which browser', async ({ page, electronApp }) => {
  await using(electronApp, 'chrome.exe')
  const card = await cardOf(electronApp)
  await expect(card.getByText('Você está em uma chamada no navegador?')).toBeVisible()
  await expect(card.getByText('O Chrome está usando o microfone.')).toBeVisible()
  await card.screenshot({ path: test.info().outputPath('card-browser.png'), animations: 'disabled' })
  const inside = page.getByRole('complementary', { name: 'Chamada em andamento' })
  await expect(inside).toContainText('navegador (Chrome)')
  await pressLast(card.getByRole('button', { name: 'Agora não' }))
  await gone(electronApp)

  // the invented calendar has a Meet call that starts in a few minutes
  await page.evaluate(() => window.acai.invoke('calendar.connect', { kind: 'google' }))
  await using(electronApp, 'msedge.exe')
  const known = await cardOf(electronApp)
  await expect(known.getByText('Você está em uma chamada no Google Meet?')).toBeVisible()
  await expect(known.getByText('Kickoff do projeto Aurora')).toBeVisible()
  await known.screenshot({ path: test.info().outputPath('card-meeting.png'), animations: 'disabled' })
  await expect(inside).toContainText('Kickoff do projeto Aurora')
})

test('before recording was ever turned on, a yes explains it and the person turns it on', async ({ page, electronApp }) => {
  await electronApp.evaluate(() => { (globalThis as { acaiRecordingOff?: boolean }).acaiRecordingOff = true })
  await using(electronApp, 'discord.exe')
  const card = await cardOf(electronApp)
  await expect(card.getByText('A gravação ainda está desligada')).toBeVisible()
  await pressLast(card.getByRole('button', { name: 'Gravar', exact: true }))
  await gone(electronApp)
  const setup = page.getByRole('dialog', { name: 'Ligar a gravação' })
  await expect(setup).toContainText('o Açaí ouve o seu microfone e o som do computador')
  await expect(page.getByRole('group', { name: 'Gravação' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('setup.png'), animations: 'disabled' })
  // nobody can write the words down yet: it leads to where that is chosen, and the question waits
  await setup.getByRole('button', { name: 'Ligar e continuar' }).click()
  await expect(page.getByRole('heading', { name: 'Transcrição', level: 1 })).toBeVisible()
  await page.getByRole('complementary', { name: 'Chamada em andamento' }).getByRole('button', { name: 'Gravar' }).click()
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
})

test('with everything else ready, turning recording on starts it', async ({ page, electronApp }) => {
  await electronApp.evaluate(() => { (globalThis as { acaiRecordingOff?: boolean }).acaiRecordingOff = true })
  await page.evaluate(() => window.acai.invoke('transcribe.download', { id: 'balanced' }))
  await using(electronApp, 'discord.exe')
  await pressLast((await cardOf(electronApp)).getByRole('button', { name: 'Gravar', exact: true }))
  await page.getByRole('dialog', { name: 'Ligar a gravação' }).getByRole('button', { name: 'Ligar e gravar' }).click()
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
})

test('one switch in the settings ends all of it, and says what is looked at', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Áudio' }).click()
  const watch = page.getByRole('switch', { name: 'Perceber quando entro em uma chamada' })
  await expect(page.getByText(/o Açaí vê no (Windows|macOS|sistema de som do computador) quais programas (estão usando|usam) o microfone/)).toBeVisible()
  await page.getByRole('heading', { name: 'Chamadas' }).evaluate((el) => el.scrollIntoView())
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.screenshot({ path: test.info().outputPath(`settings-${theme}.png`), animations: 'disabled' })
  }
  await electronApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(700, 820) })
  await page.screenshot({ path: test.info().outputPath('settings-700.png'), animations: 'disabled' })
  await watch.click()
  await expect(watch).not.toBeChecked()
  await expect(page.getByRole('switch', { name: 'Perguntar se quero gravar uma chamada' })).toHaveCount(0)
  await using(electronApp, 'zoom.exe')
  await page.waitForTimeout(1500)
  expect(electronApp.windows().some((w) => w.url().includes('/call-card'))).toBe(false)
})

for (const scale of [1.25, 1.5]) {
  test(`the card is whole and of its own size at ${scale * 100}%`, async () => {
    const profile = newProfile(), app = await launch(profile, [`--force-device-scale-factor=${scale}`])
    try {
      const page = await app.firstWindow()
      await drawn(page)
      await using(app, 'ms-teams.exe')
      const card = await cardOf(app)
      await expect.poll(async () => (await windowOf(app))?.visible).toBe(true)
      const wanted = await card.evaluate(() => Math.ceil((document.querySelector('aside > div')!.getBoundingClientRect().height + 2) / 4) * 4), now = (await windowOf(app))!
      expect([Math.abs(now.width - 344) <= 1, Math.abs(now.height - wanted) <= 1, now.inside], JSON.stringify({ now, wanted })).toEqual([true, true, true])
      expect(await card.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
    } finally { await app.close().catch(() => {}); removeProfile(profile) }
  })
}
