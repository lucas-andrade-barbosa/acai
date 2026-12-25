// Makes the pictures of the README, the card for links and the art of the installers, from the pages in this folder.
//   node design/launch/render.mjs            all of them, from the pictures of the app kept in screens/
//   node design/launch/render.mjs dmg        only those with `dmg` in the file name
//   node design/launch/render.mjs --screens  takes the pictures of the app again first; the app has to be built (`npm run build` in app)
// Needs the programs of the repository installed and a Chromium browser: Edge, or another channel in MARCA_NAVEGADOR.
// ACAI_APP is the folder of another copy of the app to use, built and with its programs.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const here = import.meta.dirname, root = join(here, '..', '..'), app = resolve(process.env.ACAI_APP ?? join(root, 'app'))
const pictures = join(root, 'docs', 'images'), build = join(root, 'app', 'build')
const { chromium } = createRequire(join(app, 'package.json'))('@playwright/test')

const ART = [
  ['hero.html', 2400, 1000, join(pictures, 'hero.png')],
  ['social.html', 1280, 640, join(pictures, 'social-preview.png')],
  ...['note', 'transcript', 'chat', 'connections'].map((name) => [`screen.html?name=${name}`, 1920, 1534, join(pictures, `${name}.png`)]),
  ['widget.html', 1920, 1534, join(pictures, 'widget.png')],
  ['installer.html?piece=install', 164, 314, join(build, 'installerSidebar.bmp')],
  ['installer.html?piece=uninstall', 164, 314, join(build, 'uninstallerSidebar.bmp')],
  ['installer.html?piece=header', 150, 57, join(build, 'installerHeader.bmp')],
  ['dmg.html', 540, 380, join(build, 'mac', 'dmg-background.png')],
  ['dmg.html', 1080, 760, join(build, 'mac', 'dmg-background@2x.png')],
]
// words after the command pick only the pictures whose file has one of them
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))

/** Only what draws the picture: no text, time or profile. */
function bare(png) {
  const parts = [png.subarray(0, 8)]
  for (let at = 8; at < png.length;) {
    const end = at + 12 + png.readUInt32BE(at)
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(png.toString('latin1', at + 4, at + 8))) parts.push(png.subarray(at, end))
    at = end
  }
  return Buffer.concat(parts)
}
/** 24-bit bitmap, the only kind the installer reads. */
async function bmp(page, png) {
  const { width, height, data } = await page.evaluate(async (base64) => {
    const image = new Image()
    image.src = `data:image/png;base64,${base64}`
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return { width: image.width, height: image.height, data: [...context.getImageData(0, 0, image.width, image.height).data] }
  }, png.toString('base64'))
  const row = Math.ceil(width * 3 / 4) * 4, out = Buffer.alloc(54 + row * height)
  out.write('BM'); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10); out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18); out.writeInt32LE(height, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28); out.writeUInt32LE(row * height, 34)
  // rows go from the bottom up, each pixel as blue, green, red
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = (y * width + x) * 4
    out.set([data[from + 2], data[from + 1], data[from]], 54 + (height - 1 - y) * row + x * 3)
  }
  return out
}

if (process.argv.includes('--screens')) await (await import('./screens.mjs')).takeScreens(app, join(here, 'screens'))

const browser = await chromium.launch({ channel: process.env.MARCA_NAVEGADOR ?? 'msedge' })
const page = await browser.newPage()
for (const [source, width, height, file] of ART.filter(([, , , file]) => !only.length || only.some((word) => file.includes(word)))) {
  await page.setViewportSize({ width, height })
  await page.goto(`${pathToFileURL(here).href}/${source}`)
  await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]))
  const png = await page.screenshot({ omitBackground: true })
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, file.endsWith('.bmp') ? await bmp(page, png) : bare(png))
}
await browser.close()
