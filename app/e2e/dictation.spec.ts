import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

const invoke = (page: Page, channel: string, input?: unknown): Promise<unknown> =>
  page.evaluate(([c, i]) => (window as unknown as { acai: { invoke(c: string, i: unknown): Promise<unknown> } }).acai.invoke(c as string, i), [channel, input] as const)

/** every window opened from here on records, and refuses, any attempt to open a real device */
const forbidDevices = (app: ElectronApplication) => app.context().addInitScript(() => {
  const w = window as unknown as { deviceRequests: number }
  w.deviceRequests = 0
  const refuse = () => { w.deviceRequests++; return Promise.reject(new DOMException('no real devices in tests', 'NotAllowedError')) }
  navigator.mediaDevices.getUserMedia = refuse
  navigator.mediaDevices.getDisplayMedia = refuse
})

const overlayFlags = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/dictation'))
  return win ? { visible: win.isVisible(), onTop: win.isAlwaysOnTop(), focusable: win.isFocusable(), focused: win.isFocused() } : null
})

async function turnOn(page: Page, app: ElectronApplication): Promise<Page> {
  await forbidDevices(app)
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Ditado', exact: true }).click()
  const enable = page.getByRole('switch', { name: 'Ativar o ditado' })
  await expect(enable).not.toBeChecked()
  expect(await overlayFlags(app)).toBeNull()
  const [overlay] = await Promise.all([app.waitForEvent('window'), enable.click()])
  return overlay
}

/** macOS keeps the usual one for itself */
const KEYS = process.platform === 'darwin' ? 'Cmd+Shift+Space' : 'Ctrl+Alt+Space'

test('turns dictation on, teaches it words, dictates and keeps a history', async ({ page, electronApp }) => {
  const overlay = await turnOn(page, electronApp)
  await expect(page.getByText(KEYS, { exact: true })).toBeVisible()
  await expect(page.getByText('É transcrita neste computador; o áudio não sai dele.', { exact: false })).toBeVisible()
  await invoke(page, 'app.setSetting', { key: 'speech.engine', value: 'openai' })
  await expect(page.getByText('é enviado a api.openai.com para ser transcrito', { exact: false })).toBeVisible()
  await invoke(page, 'app.setSetting', { key: 'speech.engine', value: 'local' })
  expect(await overlayFlags(electronApp)).toMatchObject({ visible: false, onTop: true, focusable: false })

  await page.getByRole('combobox', { name: 'Modo' }).click()
  await page.getByRole('option', { name: 'Pressionar para começar e terminar' }).click()
  await expect(page.getByText('Pressione o atalho, fale e pressione de novo.')).toBeVisible()

  await page.getByRole('textbox', { name: 'Nova palavra' }).fill('Açaí')
  await page.getByRole('textbox', { name: 'Nova palavra' }).press('Enter')
  await expect(page.getByRole('list', { name: 'Palavras e nomes' }).getByRole('listitem')).toHaveText(['Açaí'])
  await page.getByRole('textbox', { name: 'Quando eu disser' }).fill('site')
  await page.getByRole('textbox', { name: 'Escrever' }).fill('portal')
  await page.getByRole('textbox', { name: 'Escrever' }).press('Enter')
  await expect(page.getByRole('list', { name: 'Substituições' }).getByRole('listitem')).toHaveCount(1)
  await page.getByRole('switch', { name: 'Arrumar o texto com IA' }).click()
  await expect(page.getByRole('combobox', { name: 'Estilo' })).toBeVisible()

  // the trial box: the whole way through the small window, with a generated sound and a stand-in transcription
  await page.getByRole('button', { name: 'Ditar agora' }).click()
  await expect(overlay.getByText('Ouvindo')).toBeVisible()
  await expect(overlay.getByRole('timer')).toBeVisible()
  expect(await overlayFlags(electronApp)).toMatchObject({ visible: true, onTop: true, focusable: false, focused: false })
  await overlay.screenshot({ path: 'test-results/shots/dictation-overlay-listening.png' })
  await overlay.getByRole('button', { name: 'Terminar' }).click()
  await expect(page.getByRole('textbox', { name: 'Texto do teste' })).toHaveValue('Bom dia, pessoal. Vamos começar pela proposta do novo portal.')
  await expect.poll(async () => (await overlayFlags(electronApp))!.visible).toBe(false)
  await expect(page.getByText('Nenhum ditado guardado.')).toBeVisible()

  // a dictation as the shortcut would do it; keys and clipboard are stand-ins in a test run
  await invoke(page, 'dictation.start', { target: 'paste' })
  await expect(overlay.getByText(`${KEYS} termina · Esc cancela`)).toBeVisible()
  await invoke(page, 'dictation.stop')
  await expect(overlay.getByText('Texto colado.')).toBeVisible()
  await overlay.screenshot({ path: 'test-results/shots/dictation-overlay-done.png' })
  const history = page.getByRole('list', { name: 'Histórico' })
  await expect(history.getByRole('listitem')).toHaveCount(1)
  await expect(history).toContainText('Bom dia, pessoal. Vamos começar pela proposta do novo portal.')
  await history.getByRole('button', { name: 'Copiar' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Copiado' })).toBeVisible()

  // cancelled: nothing is kept
  await invoke(page, 'dictation.start', { target: 'paste' })
  await overlay.getByRole('button', { name: 'Cancelar o ditado' }).click()
  await expect.poll(async () => (await overlayFlags(electronApp))!.visible).toBe(false)
  await expect(history.getByRole('listitem')).toHaveCount(1)

  expect(await overlay.evaluate(() => (window as unknown as { deviceRequests: number }).deviceRequests)).toBe(0)

  await page.getByRole('button', { name: 'Apagar tudo' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apagar tudo' }).click()
  await expect(page.getByText('Nenhum ditado guardado.')).toBeVisible()

  await page.getByRole('switch', { name: 'Ativar o ditado' }).click()
  await expect.poll(() => overlayFlags(electronApp)).toBeNull()
  await page.getByRole('button', { name: 'Atalhos' }).click()
  await expect(page.getByRole('button', { name: /Mudar o atalho: Abrir o Açaí/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mudar o atalho: Ditar' })).toHaveCount(0)
})

test('looks right in both themes and widths', async ({ page, electronApp }) => {
  const overlay = await turnOn(page, electronApp)
  await invoke(page, 'app.setSetting', { key: 'dictation.terms', value: ['Açaí', 'Jabuticaba', 'SQLite', 'Kubernetes', 'Ana Prado'] })
  await invoke(page, 'app.setSetting', { key: 'dictation.replacements', value: [{ from: 'meu email', to: 'maria@example.com' }, { from: 'assinatura', to: 'Um abraço, Maria. Qualquer dúvida é só chamar por aqui.' }] })
  await invoke(page, 'app.setSetting', { key: 'dictation.cleanup', value: true })
  await invoke(page, 'dictation.start', { target: 'paste' })
  await expect(overlay.getByText('Ouvindo')).toBeVisible()
  await invoke(page, 'dictation.stop')
  await expect(page.getByRole('list', { name: 'Histórico' }).getByRole('listitem')).toHaveCount(1)
  // the shortcuts page has the two new rows, named
  await page.getByRole('button', { name: 'Atalhos' }).click()
  await expect(page.getByRole('button', { name: 'Mudar o atalho: Ditar' })).toHaveText(KEYS)
  await expect(page.getByRole('button', { name: 'Mudar o atalho: Colar o último ditado' })).toHaveText('Sem atalho')
  await page.getByRole('button', { name: 'Ditado', exact: true }).click()

  for (const theme of ['light', 'dark']) {
    await invoke(page, 'app.setSetting', { key: 'app.theme', value: theme })
    for (const width of [1200, 700]) {
      await page.setViewportSize({ width, height: 2000 })
      await expect(page.getByRole('heading', { name: 'Ditado', exact: true, level: 1 })).toBeVisible()
      await page.screenshot({ path: `test-results/shots/dictation-settings-${theme}-${width}.png` })
      // nothing runs off the side of a narrow window
      expect(await page.evaluate(() => [...document.querySelectorAll('section *')].filter((e) => e.getBoundingClientRect().right > e.closest('section')!.getBoundingClientRect().right + 1).map((e) => `${e.tagName} ${e.className} | ${e.textContent?.slice(0, 40)}`))).toEqual([])
    }
    await invoke(page, 'dictation.start', { target: 'paste' })
    await expect(overlay.getByText('Ouvindo')).toBeVisible()
    await overlay.screenshot({ path: `test-results/shots/dictation-overlay-listening-${theme}.png` })
    const view = (await invoke(page, 'dictation.view')) as { value: { session: number } }
    await invoke(page, 'dictation.failed', { session: view.value.session, reason: 'microphone_denied' })
    await expect(overlay.getByText('Sem acesso ao microfone.', { exact: false })).toBeVisible()
    await overlay.screenshot({ path: `test-results/shots/dictation-overlay-error-${theme}.png` })
    await overlay.getByRole('button', { name: 'Fechar' }).click()
  }
})

// nothing here opens a device: it only asks which session the small window is in, and what that session would answer
test('the small window is in the one session that may use the microphone', async ({ page, electronApp }) => {
  const overlay = await turnOn(page, electronApp)
  expect(await electronApp.evaluate(({ BrowserWindow, session }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#/dictation'))!.webContents.session === session.fromPartition('sound'))).toBe(true)
  const microphone = (target: Page) => target.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state)
  expect(await microphone(overlay)).toBe('granted')
  expect(await microphone(page)).toBe('denied')
})

test('text written for pasting is kept out of the clipboard history', async ({ page, electronApp }) => {
  // writes to the real clipboard, so only on the machines that are nobody's
  test.skip(process.platform !== 'win32' || !process.env.ACAI_TEST_DEVICES, 'uses the computer\'s clipboard')
  await page.getByRole('button', { name: 'Nova nota' }).waitFor()
  const written = await electronApp.evaluate(async ({ clipboard, ClipboardItem }) => {
    const format = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"'
    await clipboard.write([new ClipboardItem({ 'text/plain': 'ditado', [format]: new Blob([new Uint8Array(4)]) })])
    return { text: await clipboard.readText(), kept: await clipboard.has(format) }
  })
  expect(written).toEqual({ text: 'ditado', kept: true })
  // copied files are given back by this type after a dictation, so it has to be one the system takes
  expect(await electronApp.evaluate(async ({ clipboard, ClipboardItem }) => {
    await clipboard.write([new ClipboardItem({ 'text/uri-list': 'file:///C:/Windows/win.ini' })])
    return clipboard.has('text/uri-list')
  })).toBe(true)
})

test('says what dictation still needs, follows the download and offers the button that solves it', async ({ page, electronApp }) => {
  // the demo has everything it needs: here the test answers for the transcription, and nothing is downloaded
  await electronApp.evaluate(({ ipcMain, BrowserWindow }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<{ value: object }>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    const g = globalThis as unknown as { speech: object; asked: string[]; say(over: object): void }
    const model = (state: string, done: number) => [{ id: 'light', bytes: 60e6, state: 'absent', done: 0 }, { id: 'balanced', bytes: 190e6, state, done }, { id: 'precise', bytes: 574e6, state: 'absent', done: 0 }]
    const base = { engine: 'local', sendsTo: null, gap: 'speech_no_model', model: 'balanced', models: model('absent', 0), auto: null, coming: false, suggested: null, keys: { openai: false, deepgram: false } }
    g.speech = base; g.asked = []
    g.say = (over) => { g.speech = { ...base, ...over }; for (const w of BrowserWindow.getAllWindows()) w.webContents.send('acai:event', 'transcribe:changed', g.speech) }
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => {
      if (channel === 'transcribe.status') return { ok: true, value: g.speech }
      if (channel === 'transcribe.download') { g.asked.push((input as { id: string }).id); g.say({ models: model('downloading', 45e6) }); return { ok: true, value: undefined } }
      const answer = await real(event, channel, input)
      return channel === 'dictation.status' ? { ...answer, value: { ...answer.value, transcription: (g.speech as { gap: string | null }).gap ? 'not_ready' : 'ready' } } : answer
    })
  })
  const say = (over: object) => electronApp.evaluate((_, given) => { (globalThis as unknown as { say(over: object): void }).say(given) }, over)
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Ditado', exact: true }).click()

  await expect(page.getByText('Para ditar, falta baixar o modelo que transforma a sua voz em texto. São 190 MB, uma vez só.')).toBeVisible()
  await shots(electronApp, page, 'dictation-download')
  await page.getByRole('button', { name: 'Baixar agora' }).click()
  await expect(page.getByText('(45 MB de 190 MB). Quando terminar, já dá para ditar.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Baixar agora' })).toHaveCount(0)
  expect(await electronApp.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual(['balanced'])
  await shots(electronApp, page, 'dictation-getting')

  await say({ auto: { model: 'balanced', next: null, state: 'waiting' } })
  await expect(page.getByText('continua sozinho quando houver internet', { exact: false })).toBeVisible()
  await say({ gap: null })
  await expect(page.getByText('transforma a sua voz em texto', { exact: false })).toHaveCount(0)

  await say({ engine: 'deepgram', gap: 'speech_key' })
  await expect(page.getByText('falta a chave do serviço', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Abrir Transcrição' }).click()
  await expect(page.getByRole('heading', { name: 'Transcrição', level: 1 })).toBeVisible()
})
