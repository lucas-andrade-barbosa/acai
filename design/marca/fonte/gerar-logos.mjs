// Writes the logo kit in design/marca/logos from logo.mjs. Run from the repository: node design/marca/fonte/gerar-logos.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { COR, bloco, horizontal, ilustracao, quadro, simboloCor, simboloPequeno, simboloUmaCor, svg, vertical } from './logo.mjs'

const pasta = join(import.meta.dirname, '..', 'logos')
for (const d of ['svg', 'png', 'ico']) mkdirSync(join(pasta, d), { recursive: true })

/** writes only what changed: Windows may be holding a file that is open somewhere */
const grava = (arquivo, dados) => { if (!existsSync(arquivo) || !readFileSync(arquivo).equals(Buffer.from(dados))) writeFileSync(arquivo, dados) }
const uma = simboloUmaCor
const GRANDES = [48, 64, 128, 256, 512, 1024, 2048, 4096], PEQUENOS = [16, 20, 24, 32, 40], LOGO = [512, 2048, 4096]
// each file names its own gradients, so two of them can sit in one page
const pecas = {
  'acai-simbolo-cor': [(id) => quadro(simboloCor(id)), GRANDES],
  'acai-simbolo-cor-fundo-escuro': [(id) => quadro(simboloCor(id, 'escuro')), GRANDES],
  'acai-simbolo-cor-fundo-limao': [(id) => quadro(simboloCor(id, 'limao')), [256, 1024]],
  // the fruit for covers and large pictures, on dark grounds
  'acai-fruta-grande': [(id) => quadro(ilustracao(id)), [1024, 2048]],
  'acai-simbolo-uma-cor-escura': [() => quadro(uma(COR.tinta)), [48, 64, 256, 1024, 4096]],
  'acai-simbolo-uma-cor-clara': [() => quadro(uma(COR.branco)), [48, 64, 256, 1024, 4096]],
  // simpler drawings for 40 px and below
  'acai-simbolo-pequeno-cor': [() => quadro(simboloPequeno()), PEQUENOS],
  'acai-simbolo-pequeno-cor-fundo-escuro': [() => quadro(simboloPequeno('escuro')), PEQUENOS],
  'acai-simbolo-pequeno-cor-fundo-limao': [() => quadro(simboloPequeno('limao')), PEQUENOS],
  'acai-simbolo-pequeno-uma-cor-escura': [() => quadro(uma(COR.tinta, true)), PEQUENOS],
  'acai-simbolo-pequeno-uma-cor-clara': [() => quadro(uma(COR.branco, true)), PEQUENOS],
  'acai-bloco': [(id) => quadro(bloco(id)), [96, 128, 256, 512, 1024]],
  'acai-bloco-pequeno': [(id) => quadro(bloco(id, true)), [16, 24, 32, 48, 64]],
}
for (const [nome, monta] of [['horizontal', horizontal], ['vertical', vertical]]) Object.assign(pecas, {
  [`acai-${nome}-cor`]: [(id) => monta(simboloCor(id), COR.tinta), LOGO],
  [`acai-${nome}-cor-fundo-escuro`]: [(id) => monta(simboloCor(id, 'escuro'), COR.branco), LOGO],
  // white name, fruit with the dark shadow
  [`acai-${nome}-cor-fundo-polpa`]: [(id) => monta(simboloCor(id), COR.branco), [512, 2048]],
  [`acai-${nome}-cor-fundo-limao`]: [(id) => monta(simboloCor(id, 'limao'), COR.tinta), [512, 2048]],
  [`acai-${nome}-uma-cor-escura`]: [() => monta(uma(COR.tinta), COR.tinta), LOGO],
  [`acai-${nome}-uma-cor-clara`]: [() => monta(uma(COR.branco), COR.branco), LOGO],
})

const navegador = await chromium.launch({ channel: process.env.MARCA_NAVEGADOR ?? 'chrome' })
const pagina = await navegador.newPage()
async function png(peca, largura) {
  const altura = Math.round(largura * peca.caixa[3] / peca.caixa[2])
  await pagina.setViewportSize({ width: largura, height: altura })
  await pagina.setContent(`<body style="margin:0">${svg(peca, ` width="${largura}" height="${altura}" style="display:block"`)}`)
  return pagina.screenshot({ omitBackground: true })
}
function ico(imagens) {
  const cabeca = Buffer.alloc(6 + 16 * imagens.length)
  cabeca.writeUInt16LE(1, 2); cabeca.writeUInt16LE(imagens.length, 4)
  let onde = cabeca.length
  imagens.forEach(([lado, dados], i) => {
    const at = 6 + 16 * i
    cabeca.set([lado % 256, lado % 256, 0, 0], at)
    cabeca.writeUInt16LE(1, at + 4); cabeca.writeUInt16LE(32, at + 6); cabeca.writeUInt32LE(dados.length, at + 8); cabeca.writeUInt32LE(onde, at + 12)
    onde += dados.length
  })
  return Buffer.concat([cabeca, ...imagens.map(([, dados]) => dados)])
}

for (const [nome, [desenha, tamanhos]] of Object.entries(pecas)) {
  const peca = desenha(nome)
  grava(join(pasta, 'svg', `${nome}.svg`), svg(peca) + '\n')
  for (const t of tamanhos) grava(join(pasta, 'png', `${nome}-${t}.png`), await png(peca, t))
}
// profile picture: the berry centred on the app's light background, safe for a round crop
grava(join(pasta, 'png', 'acai-avatar-512.png'), await png({ caixa: [-32, -34, 164, 164], corpo: `<rect x="-32" y="-34" width="164" height="164" fill="#faf8fb"/>${simboloCor()}` }, 512))
// an icon lands on light and dark bars alike: the drawing for dark grounds shows its edge on both
const quadros = []
for (const lado of [16, 20, 24, 32, 40, 48, 64, 128, 256]) quadros.push([lado, await png(quadro(lado > 40 ? simboloCor('ico', 'escuro') : simboloPequeno('escuro')), lado)])
grava(join(pasta, 'ico', 'acai.ico'), ico(quadros))
grava(join(pasta, 'ico', 'favicon.ico'), ico(quadros.filter(([lado]) => [16, 32, 48].includes(lado))))
await navegador.close()
// pieces that left the kit
const ficam = new Set(['acai-avatar-512.png', ...Object.entries(pecas).flatMap(([nome, [, tamanhos]]) => [`${nome}.svg`, ...tamanhos.map((t) => `${nome}-${t}.png`)])])
for (const d of ['svg', 'png']) for (const a of readdirSync(join(pasta, d))) if (!ficam.has(a)) rmSync(join(pasta, d, a))
console.log('logos prontas em design/marca/logos')
