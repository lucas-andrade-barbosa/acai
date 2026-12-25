import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Locator, Page } from '@playwright/test'
import { expect, launch, left, newProfile, removeProfile, test } from './app'

type Invoke = { acai: { invoke(c: string, i: unknown): Promise<{ value: unknown }> } }
const set = (page: Page, key: string, value: unknown) =>
  page.evaluate(async (input) => { await (window as unknown as Invoke).acai.invoke('app.setSetting', input) }, { key, value })
/** Changes a field as typing does, without the cursor going to it, so several can wait to be stored at once. */
const change = (field: Locator, text: string) => field.evaluate((el: HTMLInputElement | HTMLTextAreaElement, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}, text)

test('quitting with a settings field not yet stored keeps it, except half an address', async () => {
  test.setTimeout(180_000)
  const profile = newProfile()
  /** Opens a settings page, lets `type` work there, and quits without leaving the field the cursor is in. */
  const run = async (section: string, type: (main: Locator, page: Page) => Promise<void>) => {
    const app = await launch(profile)
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Maximizar' }).waitFor({ timeout: 45_000 })
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('main').getByRole('button', { name: section }).click()
    await type(page.getByRole('main'), page)
    const gone = left(app)
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    await gone
    await app.close().catch(() => {})
  }

  await run('Transcrição', async (main, page) => {
    await set(page, 'speech.engine', 'openai')
    await set(page, 'speech.address', 'https://speech.example.test/v1')
    await set(page, 'ai.urls', { custom: 'http://127.0.0.1:9/v1' })
    await set(page, 'ai.smart', 'custom/local')
    const address = main.getByLabel('Endereço', { exact: true })
    await expect(address).toBeVisible()
    await change(main.getByLabel('Modelo', { exact: true }), 'large-v3')
    await change(main.getByLabel('Nomes e termos'), 'Marina Prado\nAcme, Acme')
    // cut short, this is somebody else's address
    await address.fill('https://api.openai.co')
    await expect(address).toBeFocused()
  })
  await run('API local', async (main) => {
    await main.getByLabel('Porta', { exact: true }).fill('47123')
  })
  await run('Inteligência artificial', async (main) => {
    await main.getByLabel('Memória do modelo local').fill('16000')
  })

  const db = new DatabaseSync(join(profile, 'acai.sqlite'), { readOnly: true })
  const stored = Object.fromEntries((db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]).map((r) => [r.key, JSON.parse(r.value) as unknown]))
  db.close()
  expect(stored).toMatchObject({
    'speech.address': 'https://speech.example.test/v1', 'speech.addressModel': 'large-v3', 'speech.words': ['Marina Prado', 'Acme'],
    'api.port': 47123, 'ai.localWindow': 16000,
  })
  removeProfile(profile)
})
