import { expect, test } from './app'

test('shows the text before WhatsApp is opened, and sends nothing itself', async ({ electronApp, page }) => {
  // no browser is opened by the test: what the app would open and copy is kept instead
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    const kept: { channel: string; input: { url?: string; text?: string } }[] = []
    Object.assign(globalThis, { kept })
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: { url?: string; text?: string }) => {
      // a slow save of what was typed: the text is asked for right after it, and must have it
      if (channel === 'notes.setUserDoc') await new Promise((resolve) => setTimeout(resolve, 1500))
      if (channel !== 'app.openExternal' && channel !== 'app.copy') return real(event, channel, input)
      kept.push({ channel, input })
      return { ok: true, value: undefined }
    })
  })
  const kept = () => electronApp.evaluate(() => (globalThis as unknown as { kept: { channel: string; input: { url?: string; text?: string } }[] }).kept)

  await page.getByRole('button', { name: 'Nova nota' }).first().click()
  await page.getByLabel('Título da nota').fill('Kickoff Aurora')
  const editor = page.getByRole('textbox', { name: 'Minhas notas' })
  await editor.click()
  await page.keyboard.type('Entrega combinada para sexta.')
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar pelo WhatsApp…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Enviar pelo WhatsApp' })
  const shown = dialog.getByRole('region', { name: 'Texto que vai' })
  await expect(shown).toContainText('Entrega combinada para sexta.')
  expect(await kept()).toEqual([])
  if (process.env.SHOTS) for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
    await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${process.env.SHOTS}/whatsapp-${scheme}-${width}.png` })
  }
  const text = await shown.innerText()
  await dialog.getByRole('button', { name: 'Abrir o WhatsApp' }).click()
  await expect(dialog).toBeHidden()
  const [opened] = await kept()
  expect(new URL(opened!.input.url!).searchParams.get('text')).toBe(text)

  // a text too long for an address: the title goes in the link and the rest is copied, to be pasted under it
  await page.getByRole('textbox', { name: 'Minhas notas' }).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('Ação combinada com o cliente. '.repeat(80))
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar pelo WhatsApp…' }).click()
  await expect(dialog.getByText(/longo demais.*só o título.*histórico do navegador/)).toBeVisible()
  const whole = await shown.innerText()
  await dialog.getByRole('button', { name: 'Copiar e abrir o WhatsApp' }).click()
  await expect(dialog).toBeHidden()
  const [, copied, long] = await kept()
  expect([copied!.channel, long!.channel]).toEqual(['app.copy', 'app.openExternal'])
  expect(new URL(long!.input.url!).searchParams.get('text')! + copied!.input.text).toBe(whole)
})

test('shows nothing to send while what was typed cannot be saved, and offers no send of a trashed note', async ({ electronApp, page }) => {
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    const fail = { on: true }
    Object.assign(globalThis, { fail })
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) =>
      fail.on && channel === 'notes.setUserDoc' ? { ok: false, error: { code: 'failed', message: 'disk full' } } : real(event, channel, input))
  })

  // a service to send to, so that the other send dialog reads the note too
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('listitem', { name: 'Slack' }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Slack' })
  await connect.getByLabel('Ou o token de um app, para escolher o canal (opcional)').fill('xoxb-demonstracao')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()
  await page.getByRole('button', { name: 'Início' }).click()

  await page.getByRole('button', { name: 'Nova nota' }).first().click()
  await page.getByLabel('Título da nota').fill('Kickoff Aurora')
  await page.getByRole('textbox', { name: 'Minhas notas' }).click()
  await page.keyboard.type('Linha que ainda não foi salva.')
  for (const [name, send] of [['Enviar pelo WhatsApp', 'Abrir o WhatsApp'], ['Enviar para', 'Enviar']] as const) {
    await page.getByRole('button', { name: 'Mais opções' }).click()
    await page.getByRole('menuitem', { name: `${name}…` }).click()
    const dialog = page.getByRole('dialog', { name })
    await expect(dialog.getByRole('alert')).toContainText('ainda não foi salvo')
    const button = dialog.getByRole('button', { name: send, exact: true })
    if (send === 'Enviar') await expect(button).toBeDisabled()
    else await expect(button).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
  await electronApp.evaluate(() => { (globalThis as unknown as { fail: { on: boolean } }).fail.on = false })

  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Mover para a lixeira' }).click()
  await page.getByRole('button', { name: 'Lixeira' }).click()
  await page.getByText('Kickoff Aurora').first().click()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  // open first: asked before that, it would have no items at all
  await expect(page.getByRole('menu')).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Enviar pelo WhatsApp…' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()

  // what leaves the computer is named on the privacy page
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Privacidade', exact: true }).click()
  await expect(page.getByText(/WhatsApp, se você enviar por ele/)).toBeVisible()
})
