import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

type Rgb = [number, number, number]
const read = (hex: string): { rgb: Rgb; alpha: number } => ({ rgb: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb, alpha: hex.length > 7 ? parseInt(hex.slice(7, 9), 16) / 255 : 1 })
const light = (c: Rgb): number => { const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a: Rgb, b: Rgb): number => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05) }
const block = (css: string, start: string): Record<string, string> => { const from = css.indexOf(start); return Object.fromEntries([...css.slice(from, css.indexOf('}', from)).matchAll(/--([\w-]+): (#[0-9a-f]{6,8})/g)].map((m) => [m[1]!, m[2]!])) }

const app = readFileSync(join(import.meta.dirname, '../src/renderer/src/styles/app.css'), 'utf8')
const web = readFileSync(join(import.meta.dirname, '../../server/src/web/style.ts'), 'utf8')
it.each([
  ['the app in light', block(app, ':root {'), 'bg'], ['the app in dark', block(app, "[data-theme='dark'] {"), 'bg'],
  ['an earlier version in light', block(app, ':root {'), 'raised', 'mark-raised'], ['an earlier version in dark', block(app, "[data-theme='dark'] {"), 'raised', 'mark-raised'],
  ['shared pages in light', block(web, ':root {'), 'raised'], ['shared pages in dark', block(web, 'dark) { :root {'), 'raised'],
  ['shared pages in light, outside a card', block(web, ':root {'), 'bg'], ['shared pages in dark, outside a card', block(web, 'dark) { :root {'), 'bg'],
  ['a table header on shared pages in light', block(web, ':root {'), 'soft', 'mark-soft'], ['a table header on shared pages in dark', block(web, 'dark) { :root {'), 'soft', 'mark-soft'],
] as [string, Record<string, string>, string, string?][])('text, quotes and links can be read on a highlight: %s', (_name, colours, ground, own = 'mark') => {
  const mark = read(colours[own]!), under = read(colours[ground]!).rgb
  const back = under.map((v, i) => mark.rgb[i]! * mark.alpha + v * (1 - mark.alpha)) as Rgb
  for (const ink of ['ink', 'ink-2', 'accent']) expect(contrast(read(colours[ink]!).rgb, back), ink).toBeGreaterThanOrEqual(4.5)
})
it('those two grounds use their own yellow', () => {
  expect(app).toContain('.bg-raised > .prose-note { --mark: var(--mark-raised); }')
  expect(web).toMatch(/\.doc th \{ background: var\(--soft\); --mark: var\(--mark-soft\); \}/)
})
