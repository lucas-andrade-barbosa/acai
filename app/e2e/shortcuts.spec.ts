import { test as plain } from '@playwright/test'
import { expect, keys, launch, mac, newProfile, removeProfile, test } from './app'

// Ctrl+Alt with F1 to F12 belongs to the system on Linux, where other keys are the first choice
const linux = process.platform === 'linux'
const RECORD = linux ? 'Ctrl+Alt+R' : 'Ctrl+Alt+F9', SHOW = linux ? 'Control+Alt+O' : 'ControlOrMeta+Alt+F10'

test('lists every shortcut and changes a global one', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Atalhos' }).click()
  const record = page.getByRole('button', { name: 'Mudar o atalho: Iniciar ou parar a gravação' })
  await expect(record).toHaveText(keys(RECORD))
  await expect(page.getByText('Mostrar ou esconder a barra lateral')).toBeVisible()
  await record.click()
  await page.keyboard.press(SHOW)
  await expect(page.getByText('Já usada em “Abrir o Açaí”.')).toBeVisible()
  // only Windows keyboards have AltGr: a Mac types these with Option, which the unit tests cover
  if (!mac) {
    // AltGr+Q on a Brazilian keyboard, which types a slash
    await record.click()
    await record.dispatchEvent('keydown', { key: '/', code: 'KeyQ', ctrlKey: true, altKey: true })
    await expect(page.getByText('Neste teclado essa combinação digita “/”. Escolha outra.')).toBeVisible()
    await expect(record).toHaveText(keys(RECORD))
    // the same, as Chromium on Windows reports AltGr: with neither Ctrl nor Alt
    await record.click()
    await record.dispatchEvent('keydown', { key: '?', code: 'KeyW', modifierAltGraph: true })
    await expect(page.getByText('Neste teclado essa combinação digita “?”. Escolha outra.')).toBeVisible()
  }
  // Alt with the number pad is how symbols are typed
  await record.click()
  await record.dispatchEvent('keydown', { key: '1', code: 'Numpad1', altKey: true })
  await expect(page.getByText(mac ? 'No Mac, Option com essa tecla digita um símbolo. Junte Cmd ou Control, ou escolha outra.' : /^Alt com o teclado numérico .* Escolha outra\.$/)).toBeVisible()
  await record.click()
  await page.keyboard.press('ControlOrMeta+Shift+F9')
  await expect(record).toHaveText(keys('Ctrl+Shift+F9'))
  await page.getByRole('button', { name: 'Voltar ao padrão: Iniciar ou parar a gravação' }).click()
  await expect(record).toHaveText(keys(RECORD))
})

plain('a chosen shortcut is kept after a restart, and one that cannot be had is said', async () => {
  const profile = newProfile()
  try {
    let app = await launch(profile)
    let page = await app.firstWindow()
    await page.getByRole('button', { name: 'Nova nota' }).waitFor()
    await expect(page.getByText('não funciona:')).toHaveCount(0)
    // written directly, as the page refuses to give two shortcuts the same keys: the second cannot be registered
    await page.evaluate((keys) => window.acai.invoke('app.setSetting', { key: 'shortcuts.keys', value: { show: keys } }), RECORD)
    await app.close()

    app = await launch(profile)
    page = await app.firstWindow()
    await expect(page.getByText('O atalho “Abrir o Açaí” não funciona: a combinação já é de “Iniciar ou parar a gravação”.')).toBeVisible()
    await page.getByRole('button', { name: 'Ver atalhos' }).click()
    await expect(page.getByRole('button', { name: `Mudar o atalho: Abrir o Açaí (${keys(RECORD)})` })).toBeVisible()
    await expect(page.getByText('O Açaí já usa esta combinação em “Iniciar ou parar a gravação”. Escolha outra.')).toBeVisible()
    await app.close()
  } finally { removeProfile(profile) }
})
