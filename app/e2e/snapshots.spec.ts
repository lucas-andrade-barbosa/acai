import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from '@playwright/test'
import { expect, removeProfile, test } from './app'

test('puts a picture of a window in the note', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const note = page.locator('.prose-note').first()
  await note.click()
  await page.keyboard.type('Veja a proposta:')
  await page.getByRole('button', { name: 'Mais' }).first().click()
  await page.getByRole('menuitem', { name: 'Adicionar captura de tela' }).click()
  const dialog = page.getByRole('dialog', { name: 'O que você quer mostrar na nota?' })
  await expect(dialog.getByRole('region', { name: 'Telas' }).getByRole('button')).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Proposta do novo site' }).click()
  await expect(dialog).toBeHidden()
  const picture = note.locator('img')
  await expect(picture).toHaveCount(1)
  await expect(picture).toHaveAttribute('alt', 'Captura de tela.png')
  // stored in full size, and still there after coming back
  await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1280)
  await expect(note).toContainText('Veja a proposta:')
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Voltar' }).click()
  await expect.poll(() => page.locator('.prose-note img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1280)
})

test('takes the screen with the app out of the way, and closes the list when the app is locked', async ({ electronApp, page }) => {
  const seen = () => electronApp.evaluate(() => (globalThis as Record<string, unknown>).opacities)
  await electronApp.evaluate(({ BrowserWindow }) => {
    const log = (globalThis as Record<string, unknown>).opacities = [] as number[]
    for (const w of BrowserWindow.getAllWindows()) { const set = w.setOpacity.bind(w); w.setOpacity = (o) => { log.push(o); set(o) } }
  })
  await page.getByRole('button', { name: 'Nova nota' }).click()
  const open = async () => { await page.getByRole('button', { name: 'Mais' }).first().click(); await page.getByRole('menuitem', { name: 'Adicionar captura de tela' }).click() }
  const dialog = page.getByRole('dialog', { name: 'O que você quer mostrar na nota?' })
  await open()
  await dialog.getByRole('region', { name: 'Telas' }).getByRole('button').click()
  await expect(page.locator('.prose-note img')).toHaveCount(1)
  expect(await seen()).toEqual([0, 1])

  await page.evaluate(() => window.acai.invoke('privacy.setPassword', { password: 'uva-passa' }))
  await open()
  await expect(dialog.getByRole('button', { name: 'Orçamento' })).toBeVisible()
  await page.evaluate(() => window.acai.invoke('privacy.lock', undefined))
  await expect(page.getByRole('dialog', { name: 'O Açaí está bloqueado' })).toBeVisible()
  expect(await page.evaluate(() => window.acai.invoke('snapshots.sources', undefined))).toMatchObject({ ok: false, error: { code: 'locked' } })
  await page.evaluate(() => window.acai.invoke('privacy.unlock', { password: 'uva-passa' }))
  await expect(dialog).toBeHidden()
})

test('says at which moment of the recording a picture was taken', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await expect(page.getByRole('group', { name: 'Gravação' })).toContainText('Gravando')
  await page.getByRole('button', { name: 'Mais' }).first().click()
  await page.getByRole('menuitem', { name: 'Adicionar captura de tela' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Orçamento' }).click()
  await expect(page.locator('.prose-note img')).toHaveAttribute('alt', /^Captura de tela 0-\d\d\.png$/)
})

test('sees the real screen', async () => {
  test.skip(process.env.ACAI_TEST_DEVICES !== '1', 'never looks at the screen of somebody\'s computer')
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  delete env.ACAI_FAKE
  const app = await _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  try {
    const page = await app.firstWindow()
    const found = await page.evaluate(async () => {
      type Answer<T> = { ok: boolean; value: T }
      const all = await window.acai.invoke('snapshots.sources', undefined) as Answer<{ id: string; kind: string }[]>
      const screen = all.value.find((s) => s.kind === 'screen')!
      const shot = await window.acai.invoke('snapshots.take', { id: screen.id }) as Answer<{ mime: string; data: Uint8Array }>
      return [all.ok, shot.ok, shot.value.mime, shot.value.data.length > 1000]
    })
    expect(found).toEqual([true, true, 'image/png', true])

    // the app covers its window in one colour: whoever looks at the screen sees it, the picture for the note does not
    await page.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;z-index:999;background:rgb(255,0,255)'; document.body.append(d) })
    await app.evaluate(({ BrowserWindow }) => { const [w] = BrowserWindow.getAllWindows(); w!.setAlwaysOnTop(true); w!.showInactive() })
    const onScreen = () => app.evaluate(async ({ desktopCapturer }) => {
      const [s] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 720 } }), b = s!.thumbnail.toBitmap()
      let n = 0
      for (let i = 0; i < b.length; i += 4) if (b[i]! > 240 && b[i + 1]! < 15 && b[i + 2]! > 240) n++
      return n
    })
    await expect.poll(onScreen).toBeGreaterThan(10_000)
    const inPicture = await page.evaluate(async () => {
      type Answer<T> = { value: T }
      const { value: all } = await window.acai.invoke('snapshots.sources', undefined) as Answer<{ id: string; kind: string }[]>
      const { value: shot } = await window.acai.invoke('snapshots.take', { id: all.find((s) => s.kind === 'screen')!.id }) as Answer<{ mime: string; data: Uint8Array<ArrayBuffer> }>
      const image = await createImageBitmap(new Blob([shot.data], { type: shot.mime }))
      const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')!
      canvas.drawImage(image, 0, 0)
      const { data } = canvas.getImageData(0, 0, image.width, image.height)
      let n = 0
      for (let i = 0; i < data.length; i += 4) if (data[i]! > 240 && data[i + 1]! < 15 && data[i + 2]! > 240) n++
      return n
    })
    expect(inPicture).toBe(0)
    // and it is there again
    await expect.poll(onScreen).toBeGreaterThan(10_000)
  } finally { await app.close(); removeProfile(profile) }
})
