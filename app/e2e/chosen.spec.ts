import type { Locator, Page } from '@playwright/test'
import { expect, test } from './app'

type Colour = [number, number, number]
/** What is seen of an element: its own background over everything behind it, and its text over that. */
const seen = (l: Locator) => l.evaluate((el) => {
  const parse = (c: string) => { const n = c.match(/[\d.]+/g)!.map(Number); return { rgb: n.slice(0, 3), a: n[3] ?? 1 } }
  const over = (top: { rgb: number[]; a: number }, under: number[]) => top.rgb.map((v, i) => v * top.a + under[i]! * (1 - top.a))
  const line: Element[] = []
  for (let e: Element | null = el; e; e = e.parentElement) line.unshift(e)
  let back = [0, 0, 0]
  for (const e of line) back = over(parse(getComputedStyle(e).backgroundColor), back)
  return { back, text: over(parse(getComputedStyle(el).color), back) }
}) as Promise<{ back: Colour; text: Colour }>
const light = (c: Colour): number => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
const contrast = (a: Colour, b: Colour): number => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }

const theme = async (page: Page, value: string) => {
  await page.evaluate((v) => window.acai.invoke('app.setSetting', { key: 'app.theme', value: v }), value)
  await expect(page.locator('html')).toHaveAttribute('data-theme', value)
  // colours that change over a moment
  await page.waitForTimeout(300)
}

test('the chosen one of two tabs is told from the other at a glance, in both themes', async ({ page }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.evaluate(async () => {
    const { value } = (await window.acai.invoke('notes.list', {})) as { value: { id: string }[] }
    await window.acai.invoke('notes.setAiDoc', { id: value[0]!.id, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Resumo pronto' }] }] } })
  })
  const places: [string, () => Promise<unknown>][] = [
    ['Notas da IA', async () => {}],
    ['Pessoas', () => page.getByRole('button', { name: 'Pessoas', exact: true }).click()],
    ['Abertas', () => page.getByRole('button', { name: 'Tarefas', exact: true }).click()],
  ]
  for (const [name, go] of places) {
    await go()
    const chosen = page.getByRole('tab', { selected: true }), other = page.getByRole('tab', { selected: false })
    await expect(chosen, name).toHaveCount(1, { timeout: 30_000 })
    for (const value of ['dark', 'light']) {
      await theme(page, value)
      await page.mouse.move(0, 0)
      const a = await seen(chosen), b = await seen(other)
      const found = { back: contrast(a.back, b.back), text: contrast(a.text, a.back), other: contrast(b.text, b.back) }
      const where = `${await chosen.innerText()}, ${value}: ${JSON.stringify(found)}`
      if (process.env.SHOTS) { console.log(where); await page.getByRole('tablist').screenshot({ path: `test-results/shots/tabs-${places.findIndex(([n]) => n === name)}-${value}.png` }) }
      // white on a light grey also has its shadow and its line; in the dark the colour alone has to tell
      expect.soft(found.back, where).toBeGreaterThan(value === 'dark' ? 1.5 : 1.15)
      expect.soft(found.text, where).toBeGreaterThan(7)
      expect.soft(found.other, where).toBeGreaterThan(4.5)
      expect.soft(light(a.text) === light(b.text), `the same text colour. ${where}`).toBe(false)
    }
  }
})

test('the page that is open has the full text colour in the sidebar and in the settings', async ({ page }) => {
  for (const value of ['dark', 'light']) {
    await theme(page, value)
    const ink = await page.evaluate(() => getComputedStyle(document.body).color)
    await page.getByRole('button', { name: 'Tarefas', exact: true }).click()
    await page.mouse.move(600, 5)
    await expect(page.getByRole('navigation').locator('[aria-current=page]').first()).toHaveCSS('color', ink)
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.mouse.move(600, 5)
    await expect(page.locator('nav [aria-current=page]').last()).toHaveCSS('color', ink)
  }
})
