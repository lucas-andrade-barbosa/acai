import type { Locator, Page } from '@playwright/test'
import { expect, test } from './app'

/** What is said goes on while the person reads: `lines` more, told to every window as the recording does. */
type Say = (from: number, lines: number) => Promise<void>

/** The person scrolls up in the very moment a line comes: the list is drawn again before the page hears of the scroll. */
async function readsWhile(page: Page, list: Locator, latest: Locator, say: Say) {
  const fromEnd = () => list.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
  await say(0, 40)
  await expect(list.getByText('frase 39.')).toHaveCount(1)
  await expect.poll(fromEnd).toBeLessThan(24)
  for (let n = 40; n < 46; n++) {
    await list.evaluate((el) => {
      const off = window.acai.on('recording:line', () => { off(); el.scrollTop = 0 })
    })
    await say(n, 1)
    await expect(list.getByText(`frase ${n}.`)).toHaveCount(1)
    await expect(latest, `line ${n}`).toBeVisible({ timeout: 5000 })
    expect(await list.evaluate((el) => el.scrollTop), `line ${n}`).toBe(0)
    // and back to the newest, which is followed again
    await latest.click()
    await expect.poll(fromEnd).toBeLessThan(24)
  }
  // also when the list gets shorter in that moment, as when a notice comes over it
  await list.evaluate((el) => { el.scrollTop = 0; el.style.maxHeight = `${el.clientHeight - 40}px` })
  await expect(latest).toBeVisible({ timeout: 5000 })
  expect(await list.evaluate((el) => el.scrollTop)).toBe(0)
  await latest.click()
  await expect.poll(fromEnd).toBeLessThan(24)
  await list.evaluate((el) => { el.style.maxHeight = `${el.clientHeight - 40}px` })
  await page.waitForTimeout(300)
  expect(await fromEnd()).toBeLessThan(24)
  // words further up that get shorter as a line comes, as when a sentence is corrected, are not the person scrolling
  for (let n = 46; n < 49; n++) {
    await list.evaluate((el, by) => {
      const off = window.acai.on('recording:line', () => { off(); requestAnimationFrame(() => { (el.children[5] as HTMLElement).style.marginTop = `${by}px` }) })
    }, (n - 45) * -20)
    await say(n, 1)
    await expect(list.getByText(`frase ${n}.`)).toHaveCount(1)
    await page.waitForTimeout(300)
    expect(await fromEnd(), `line ${n}`).toBeLessThan(24)
  }
}

for (const where of ['panel beside the icon', 'transcript in the note'] as const) {
  test(`scrolling up holds in the ${where}, also as a new line comes`, async ({ page, electronApp }) => {
    await electronApp.evaluate(({ screen }) => { screen.getCursorScreenPoint = () => ({ x: -9999, y: -9999 }) })
    await page.getByRole('button', { name: 'Nova nota' }).click()
    await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
    await page.getByRole('button', { name: 'Gravar' }).click()
    await expect.poll(() => electronApp.windows().filter((w) => w.url().includes('#/widget')).length).toBe(2)
    const small = (end: string) => electronApp.windows().find((w) => w.url().endsWith(end))!
    const noteId = await page.evaluate(async () => ((await window.acai.invoke('recording.state', undefined)) as { value: { noteId: string } }).value.noteId)
    // later than all that the demonstration says, and so always last
    const say: Say = (from, lines) => electronApp.evaluate(({ BrowserWindow }, a) => {
      for (let n = a.from; n < a.from + a.lines; n++) {
        const line = { id: `x${n}`, noteId: a.noteId, source: n % 2 ? 'mic' : 'system', speakerId: null, speaker: null, startMs: 1e6 + n * 1000, endMs: 1e6 + n * 1000 + 900, text: `frase ${n}.`, final: true, redacted: false }
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('acai:event', 'recording:line', line)
      }
    }, { from, lines, noteId })
    if (where === 'transcript in the note') return readsWhile(page, page.getByRole('log', { name: 'Transcrição' }), page.getByRole('button', { name: 'Ir para o fim' }), say)
    await small('#/widget').getByRole('button').click()
    const panel = small('#/widget-panel')
    await expect(panel.getByRole('button', { name: 'Manter aberto' })).toHaveAttribute('aria-pressed', 'true')
    await readsWhile(panel, panel.getByRole('log'), panel.getByRole('button', { name: 'Ir para o mais recente' }), say)
  })
}
