import { expect, keys, test } from './app'

test('shows the message before the person’s own mail is opened, and sends nothing itself', async ({ electronApp, page }) => {
  // no browser is opened by the test: what the app would open and copy is kept instead
  await electronApp.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    const kept: { channel: string; input: { url?: string; text?: string } }[] = []
    Object.assign(globalThis, { kept })
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: { url?: string; text?: string }) => {
      if (channel !== 'app.openExternal' && channel !== 'app.copy') return real(event, channel, input)
      kept.push({ channel, input })
      return { ok: true, value: undefined }
    })
  })
  const kept = () => electronApp.evaluate(() => (globalThis as unknown as { kept: { channel: string; input: { url?: string; text?: string } }[] }).kept)
  const shots = async (name: string) => {
    if (process.env.SHOTS) for (const scheme of ['light', 'dark'] as const) for (const width of [1200, 700]) {
      await electronApp.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 840), width)
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(350)
      await page.screenshot({ path: `${process.env.SHOTS}/${name}-${scheme}-${width}.png` })
    }
  }
  const start = async () => {
    await page.getByRole('button', { name: 'Mais opções' }).click()
    await page.getByRole('menuitem', { name: 'Enviar por e-mail…' }).click()
  }

  await page.getByRole('button', { name: 'Nova nota' }).first().click()
  await page.getByLabel('Título da nota').fill('Kickoff Aurora')
  await page.getByRole('textbox', { name: 'Minhas notas' }).click()
  await page.keyboard.type('Entrega combinada para sexta.')
  await start()
  const dialog = page.getByRole('dialog', { name: 'Enviar por e-mail' })
  const shown = dialog.getByRole('region', { name: 'Texto da mensagem' })
  await expect(shown).toContainText('Entrega combinada para sexta.')
  await expect(dialog.getByLabel('Assunto')).toHaveValue('Kickoff Aurora')
  await dialog.getByLabel('Para').fill('ana@exemplo.com.br, caio')
  await expect(dialog.getByRole('alert')).toContainText('caio')
  await expect(dialog.getByRole('button', { name: 'Abrir a mensagem' })).toBeDisabled()
  await dialog.getByLabel('Para').fill('ana@exemplo.com.br, caio@exemplo.com.br')
  await dialog.getByLabel('Assunto').fill('Resumo do kickoff')
  await shots('mail')
  expect(await kept()).toEqual([])
  const text = await shown.innerText()
  await dialog.getByRole('button', { name: 'Abrir a mensagem' }).click()
  await expect(dialog).toBeHidden()
  const [opened] = await kept()
  const url = new URL(opened!.input.url!)
  expect([url.host, url.searchParams.get('to'), url.searchParams.get('su'), url.searchParams.get('body')])
    .toEqual(['mail.google.com', 'ana@exemplo.com.br,caio@exemplo.com.br', 'Resumo do kickoff', text])

  // another mail, which is remembered, and a text too long for an address: it is copied, to be pasted there
  await page.getByRole('textbox', { name: 'Minhas notas' }).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('Ação combinada com o cliente. '.repeat(80))
  await start()
  await dialog.getByRole('combobox', { name: 'Abrir em' }).click()
  await page.getByRole('option', { name: 'Programa de e-mail deste computador' }).click()
  await expect(dialog.getByText(new RegExp(`longo demais para ir pronto.*cole \\(${keys('Ctrl+V').replace('+', '\\+')}\\)`))).toBeVisible()
  await shots('mail-long')
  const whole = await shown.innerText()
  await dialog.getByRole('button', { name: 'Copiar o texto e abrir' }).click()
  await expect(dialog).toBeHidden()
  const [, copied, long] = await kept()
  expect([copied!.channel, long!.channel]).toEqual(['app.copy', 'app.openExternal'])
  expect([copied!.input.text, long!.input.url]).toEqual([whole, 'mailto:?subject=Kickoff%20Aurora'])
  await start()
  await expect(dialog.getByRole('combobox', { name: 'Abrir em' })).toContainText('Programa de e-mail deste computador')
  await page.keyboard.press('Escape')

  // what leaves the computer is named on the privacy page
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Privacidade', exact: true }).click()
  await expect(page.getByText(/Seu e-mail, se você enviar uma nota por ele/)).toBeVisible()
})
