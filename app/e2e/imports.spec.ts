import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication } from '@playwright/test'
import { expect, test } from './app'

/** Two seconds of a tone at 44.1 kHz in stereo, so that reading it has to change both. */
function sound(): Buffer {
  const rate = 44_100, n = rate * 2, b = Buffer.alloc(44 + n * 4)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22)
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40)
  for (let i = 0; i < n * 2; i++) b.writeInt16LE(Math.round(9000 * Math.sin(Math.floor(i / 2) / 16)), 44 + i * 2)
  return b
}

const picker = (app: ElectronApplication) => (paths: string[]) => app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = (async () => ({ canceled: !paths.length, filePaths: paths })) as never }, paths)

test('imports a sound file, and says so when a file has no sound', async ({ page, electronApp }) => {
  const dir = mkdtempSync(join(tmpdir(), 'acai-import-')), good = join(dir, 'reunião de equipe.wav'), bad = join(dir, 'anotações.mp3')
  try {
    writeFileSync(good, sound())
    writeFileSync(bad, 'this is only text')
    const pick = picker(electronApp), windows = electronApp.windows().length
    // what the page that reads the file can reach
    await electronApp.evaluate(({ app }) => { app.on('web-contents-created', (_e, c) => c.once('did-finish-load', () => { void c.executeJavaScript('[typeof window.acai, Object.keys(window.acaiFile ?? {}).join()].join(" ")').then((r) => { (globalThis as { reach?: string }).reach = r as string }) })) })
    await pick([good])
    await page.getByRole('button', { name: 'Importar áudio ou vídeo' }).click()
    await expect(page.getByLabel('Título da nota')).toHaveValue('reunião de equipe')
    await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
    await expect(page.getByRole('log', { name: 'Transcrição' }).getByRole('article').first()).toBeVisible({ timeout: 20_000 })
    expect(await electronApp.evaluate(() => (globalThis as { reach?: string }).reach)).toBe('undefined size,read,sound')
    // the hidden page that read it is gone
    await expect.poll(() => electronApp.windows().length).toBe(windows)

    await page.getByRole('button', { name: 'Início' }).click()
    await pick([bad, good])
    await page.getByRole('button', { name: 'Importar áudio ou vídeo' }).click()
    await expect(page.getByRole('alert')).toHaveText('Este arquivo não tem um som que possa ser lido.', { timeout: 20_000 })
    await expect(page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancelar a importação de anotações.mp3' }).click()
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

test('imports two hours of sound', async ({ page, electronApp }) => {
  test.setTimeout(240_000)
  const dir = mkdtempSync(join(tmpdir(), 'acai-import-')), long = join(dir, 'assembleia.wav')
  try {
    // 48 kHz, stereo, 8 bits: more than the browser can decode in one piece
    const rate = 48_000, bytes = rate * 2 * 7200, b = Buffer.alloc(44)
    b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22)
    b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(bytes, 40)
    writeFileSync(long, b)
    truncateSync(long, 44 + bytes)
    await picker(electronApp)([long])
    await page.getByRole('button', { name: 'Importar áudio ou vídeo' }).click()
    await expect(page.getByLabel('Título da nota')).toHaveValue('assembleia')
    await page.getByRole('button', { name: 'Início' }).click()
    const files = page.getByRole('region', { name: 'Importação' })
    await expect(files.getByText('assembleia.wav')).toBeVisible()
    await expect(files.getByText('assembleia.wav')).toHaveCount(0, { timeout: 200_000 })
    await expect(files.getByRole('alert')).toHaveCount(0)
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

test('says who gets the sound before a file is chosen', async ({ page, electronApp }) => {
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'speech.engine', value: 'deepgram' }))
  await electronApp.evaluate(({ dialog }) => { dialog.showOpenDialog = (async () => { (globalThis as { asked?: number }).asked = 1; return { canceled: true, filePaths: [] } }) as never })
  const button = page.getByRole('button', { name: 'Importar áudio ou vídeo' }), told = page.getByRole('alertdialog')
  await button.click()
  await expect(told).toContainText('Deepgram')
  await told.getByRole('button', { name: 'Cancelar' }).click()
  await expect(told).toHaveCount(0)
  expect(await electronApp.evaluate(() => (globalThis as { asked?: number }).asked ?? 0)).toBe(0)
  await button.click()
  await told.getByRole('button', { name: 'Continuar' }).click()
  await expect.poll(() => electronApp.evaluate(() => (globalThis as { asked?: number }).asked ?? 0)).toBe(1)
})

test('asks again before a waiting file goes to another service', async ({ page, electronApp }) => {
  const dir = mkdtempSync(join(tmpdir(), 'acai-import-')), good = join(dir, 'conversa.wav')
  try {
    writeFileSync(good, sound())
    await picker(electronApp)([good])
    // chosen while nothing would leave the computer; when its turn comes, it would
    await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'speech.engine', value: 'deepgram' }))
    await page.evaluate(() => window.acai.invoke('imports.choose', { told: null }))
    const files = page.getByRole('region', { name: 'Importação' })
    await expect(files.getByRole('alert')).toContainText('Ele espera você confirmar.')
    await files.getByRole('button', { name: 'Continuar' }).press('Enter')
    const told = page.getByRole('alertdialog')
    await expect(told).toContainText('Deepgram')
    await told.getByRole('button', { name: 'Continuar' }).click()
    await expect(files.getByText('conversa.wav')).toHaveCount(0, { timeout: 20_000 })
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) }
})
