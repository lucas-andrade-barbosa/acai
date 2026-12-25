import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from '@playwright/test'
import { expect, test } from './app'

test('chooses a microphone and checks that both sides are heard', async ({ page }) => {
  const open = async () => {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('button', { name: 'Áudio' }).click()
  }
  await open()
  // nothing is opened before the person says so
  await expect(page.getByRole('button', { name: 'Testar' })).toBeDisabled()
  await page.getByRole('switch', { name: 'Gravar com este computador' }).click()
  await page.getByRole('combobox', { name: 'Microfone' }).click()
  await page.getByRole('option', { name: 'Fone de teste' }).click()
  await page.getByRole('button', { name: 'Testar' }).click()
  const level = (name: string) => page.getByRole('meter', { name }).getAttribute('aria-valuenow').then(Number)
  await expect.poll(() => level('Seu microfone')).toBeGreaterThan(40)
  await expect.poll(() => level('Som do computador')).toBeGreaterThan(40)
  await page.getByRole('button', { name: 'Parar teste' }).click()
  await expect(page.getByRole('button', { name: 'Testar' })).toBeVisible()
  await page.reload()
  await open()
  await expect(page.getByRole('combobox', { name: 'Microfone' })).toContainText('Fone de teste')
})

test('the sound test says what is wrong and offers the way to allow it', async ({ page, electronApp }) => {
  const [system, way] = process.platform === 'darwin' ? ['macOS', 'Abrir Ajustes do Sistema'] : process.platform === 'linux' ? ['sistema', 'Abrir configurações de som'] : ['Windows', 'Abrir privacidade do Windows']
  const sound = (what: 'refuse' | 'report' | 'end') => electronApp.evaluate((_e, what) => {
    const s = (globalThis as unknown as { acaiSound: { refuses: string | null; report(side: string, code: string | null): void; end(code: string): void } }).acaiSound
    if (what === 'refuse') s.refuses = 'mic_denied'
    else { s.refuses = null; if (what === 'report') s.report('system', 'system_lost'); else s.end('mic_stopped') }
  }, what)
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Áudio' }).click()
  const on = page.getByRole('switch', { name: 'Gravar com este computador' })
  if (!await on.isChecked()) await on.click()
  // no side could be opened at all
  await sound('refuse')
  await page.getByRole('button', { name: 'Testar', exact: true }).click()
  await expect(page.getByRole('button', { name: way })).toBeVisible()
  await expect(page.getByText(`O ${system} não deixa o Açaí usar o microfone.`)).toBeVisible()
  // a fault in the middle, and one that ends it
  await sound('report')
  await page.getByRole('button', { name: 'Testar', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Parar teste' })).toBeVisible()
  await expect(page.getByRole('button', { name: way })).toHaveCount(0)
  await sound('report')
  await expect(page.getByText('O som do computador parou de chegar.')).toBeVisible()
  await sound('end')
  await expect(page.getByRole('button', { name: 'Testar', exact: true })).toBeVisible()
  await expect(page.getByText('O microfone não voltou.')).toBeVisible()
})

/**
 * The real path, hidden window and all, with the beeping microphone Chromium has for tests.
 * Only where asked for: opening sound devices is not something a test should do on somebody's computer.
 */
test('hears a microphone through the hidden window', async () => {
  test.skip(process.env.ACAI_TEST_DEVICES !== '1', 'set ACAI_TEST_DEVICES=1 to open sound devices')
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  delete env.ACAI_FAKE
  const app = await _electron.launch({ args: ['--use-fake-device-for-media-stream', '.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  try {
    const page = await app.firstWindow()
    // off at first: neither the list nor the test touches a device
    expect(await page.evaluate(() => window.acai.invoke('capture.microphones', undefined))).toMatchObject({ ok: true, value: [] })
    expect(await page.evaluate(() => window.acai.invoke('capture.test', { on: true }))).toMatchObject({ ok: false, error: { code: 'capture_off' } })
    expect(app.windows()).toHaveLength(1)
    await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'recording.enabled', value: true }))
    await page.evaluate(() => {
      const seen = (window as unknown as { seen: number[] }).seen = []
      window.acai.on('capture:testLevels', (l) => { seen.push((l as { mic: number }).mic as never) })
    })
    const result = await page.evaluate(() => window.acai.invoke('capture.test', { on: true }))
    expect(result).toMatchObject({ ok: true, value: { mic: null } })
    // the test microphone beeps once a second and is quiet in between
    await expect.poll(() => page.evaluate(() => Math.max(0, ...(window as unknown as { seen: number[] }).seen))).toBeGreaterThan(0.3)
    await expect.poll(() => page.evaluate(() => (window as unknown as { seen: number[] }).seen.length)).toBeGreaterThan(5)
    // no other page may listen, and the sound window itself may not use a camera
    const listen = (what: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(what).then((s) => { for (const t of s.getTracks()) t.stop(); return 'open' }, (e: DOMException) => e.name)
    expect(await page.evaluate(listen, { audio: true })).toBe('NotAllowedError')
    const hidden = app.windows().find((w) => w !== page)!
    expect(await hidden.evaluate(listen, { video: true })).toBe('NotAllowedError')
    expect((result as { value: { system: string | null } }).value.system).not.toBe('denied')
    // no other page may deliver sound
    expect(await page.evaluate(() => window.acai.invoke('capture.frames', { mic: null, system: null, atMs: 0 }))).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    await page.evaluate(() => window.acai.invoke('capture.test', { on: false }))
    // turned off before the devices answered: the test ends, and the next one works
    await page.evaluate(() => Promise.all([window.acai.invoke('capture.test', { on: true }), window.acai.invoke('capture.test', { on: false })]))
    // again and again, as quickly as somebody could click
    for (let i = 0; i < 10; i++) {
      expect(await page.evaluate(() => window.acai.invoke('capture.test', { on: true }))).toMatchObject({ ok: true, value: { mic: null } })
      await page.evaluate(() => window.acai.invoke('capture.test', { on: false }))
    }
    type Inside = { acaiCapture: { open_: Record<string, { stream: MediaStream } | undefined>; context: AudioContext | null } }
    const inside = () => app.windows().find((w) => w !== page)!
    // everything is let go of when it is off
    expect(await inside().evaluate(() => { const c = (window as unknown as Inside).acaiCapture; return [Object.keys(c.open_).length, c.context] })).toEqual([0, null])
    // the window's test microphone stops in the middle: it is told, and opened again
    await page.evaluate(() => {
      const w = window as unknown as { seen: number[]; faults: unknown[] }
      w.faults = []
      window.acai.on('capture:testFaults', (f) => { w.faults.push((f as { mic: string | null }).mic) })
    })
    const heard = async () => { await page.evaluate(() => { (window as unknown as { seen: number[] }).seen.length = 0 }); await expect.poll(() => page.evaluate(() => Math.max(0, ...(window as unknown as { seen: number[] }).seen)), { timeout: 20_000 }).toBeGreaterThan(0.3) }
    await page.evaluate(() => window.acai.invoke('capture.test', { on: true }))
    await inside().evaluate(() => { const [track] = (window as unknown as Inside).acaiCapture.open_.mic!.stream.getAudioTracks(); track!.stop(); track!.dispatchEvent(new Event('ended')) })
    await expect.poll(() => page.evaluate(() => (window as unknown as { faults: unknown[] }).faults.slice(0, 2))).toEqual(['lost', null])
    await heard()
    // the hidden window crashes: another one goes on
    await app.evaluate(({ webContents }, url) => { webContents.getAllWebContents().find((w) => w.getURL() === url)!.forcefullyCrashRenderer() }, inside().url())
    await expect.poll(() => page.evaluate(() => (window as unknown as { faults: unknown[] }).faults.length), { timeout: 20_000 }).toBeGreaterThan(3)
    await heard()
    await page.evaluate(() => window.acai.invoke('capture.test', { on: false }))
    // the system says no: an answer with the reason, and nothing left open
    await app.evaluate(({ session }) => {
      const s = session.fromPartition('sound')
      s.setPermissionRequestHandler((_w, _p, allow) => allow(false))
      s.setPermissionCheckHandler(() => false)
    })
    expect(await page.evaluate(() => window.acai.invoke('capture.test', { on: true }))).toMatchObject({ ok: false, error: { code: 'mic_denied' } })
  } finally {
    await app.close()
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* left for the system to clean */ }
  }
})
