// Writes Açaí's icons and the berry of the recording bar, all from the brand's master drawing. The pictures of the installer come from design/launch.
// Run: node scripts/make-icons.mjs (needs Google Chrome, or another Playwright channel in MARCA_NAVEGADOR)
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { quadro, simboloCor, simboloPequeno, simboloUmaCor, svg } from '../../design/marca/fonte/logo.mjs'

const root = join(import.meta.dirname, '..'), brand = join(root, '..', 'design', 'marca'), icons = join(root, 'resources', 'icons')
for (const dir of [icons, join(root, 'build')]) mkdirSync(dir, { recursive: true })

const browser = await chromium.launch({ channel: process.env.MARCA_NAVEGADOR ?? 'chrome' })
const page = await browser.newPage()
async function draw(width, height, body) {
  await page.setViewportSize({ width, height })
  await page.setContent(`<style>*{margin:0}svg{display:block}</style>${body}`)
  await page.evaluate(() => document.fonts.ready)
  return page.screenshot({ omitBackground: true })
}
// the drawing for dark grounds: its edge shows on light and dark bars alike
const berry = (size) => (size > 40 ? simboloCor('berry', 'escuro') : simboloPequeno('escuro'))
const icon = (size, body = berry(size)) => draw(size, size, svg(quadro(body), ` width="${size}" height="${size}"`))
/** the berry with the red dot that says a recording goes on */
const recording = `<defs><mask id="dot"><rect width="100" height="100" fill="#fff"/><circle cx="74" cy="74" r="30"/></mask></defs><g mask="url(#dot)">${simboloPequeno('escuro')}</g><circle cx="74" cy="74" r="24" fill="#d43d51"/>`

copyFileSync(join(brand, 'logos', 'ico', 'acai.ico'), join(root, 'build', 'icon.ico'))
writeFileSync(join(root, 'build', 'icon.png'), await icon(512))
writeFileSync(join(icons, 'icon.png'), await icon(256))
for (const [name, body] of [['tray', simboloPequeno('escuro')], ['tray-rec', recording]]) {
  writeFileSync(join(icons, `${name}.png`), await icon(16, body))
  writeFileSync(join(icons, `${name}@2x.png`), await icon(32, body))
}
// macOS takes a "Template" picture, black on nothing, and paints it itself for a light or dark menu bar. With no red to say that a
// recording goes on, the dot is large and stands clear of the fruit
const black = simboloUmaCor('#000', true)
const blackRecording = `<defs><mask id="clear"><rect width="100" height="100" fill="#fff"/><circle cx="72" cy="72" r="36"/></mask></defs><g mask="url(#clear)">${black}</g><circle cx="72" cy="72" r="26" fill="#000"/>`
for (const [name, body] of [['trayTemplate', black], ['tray-recTemplate', blackRecording]]) {
  writeFileSync(join(icons, `${name}.png`), await icon(18, body))
  writeFileSync(join(icons, `${name}@2x.png`), await icon(36, body))
}
writeFileSync(join(root, 'src', 'renderer', 'src', 'modules', 'widget', 'berry.svg'), svg(quadro(simboloPequeno('escuro'))) + '\n')
await browser.close()
