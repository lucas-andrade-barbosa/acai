// The Açaí logo as vectors, on a 100-unit grid: a berry, a round light and a leaf whose shadow runs on and becomes the dark side of the fruit.
// A thin dark line goes round the fruit and the leaf: thinner on the lit side, fuller on the dark one. It holds the colours on any ground.
// Paths and gradients only (no filter, mask or clip), so every program that reads SVG draws the same thing. `ilustracao` alone also clips.
export const COR = { frutaClara: '#a860cf', polpa: '#6d2e8c', casca: '#2a1038', brilho: '#d6b2eb', folha: '#bfe052', folhaEscura: '#6c981f', traco: '#14031f', tinta: '#231d29', branco: '#ffffff' }
const n = (v) => String(Math.round(v * 1000) / 1000)
const p = ([x, y]) => `${n(x)} ${n(y)}`

const FRUTA = { x: 47, y: 56, r: 40 }
/** a fifth of the fruit, halfway between its centre and its edge, 45 degrees up to the left */
const LUZ = { x: FRUTA.x - 20 * Math.SQRT1_2, y: FRUTA.y - 20 * Math.SQRT1_2, r: 8 }
const circulo = ({ x, y, r }) => `M${n(x - r)} ${n(y)}A${n(r)} ${n(r)} 0 1 1 ${n(x + r)} ${n(y)}A${n(r)} ${n(r)} 0 1 1 ${n(x - r)} ${n(y)}Z`
const volta = (c) => c.slice().reverse()
const curva = (c) => `C${c.slice(1).map(p).join(' ')}`

// ---- leaf: u runs from the base to the tip, v to the lower side, both in lengths of the leaf
const BASE = [54, 31], PONTA = [92, 7]
const L = Math.hypot(PONTA[0] - BASE[0], PONTA[1] - BASE[1]), ex = [(PONTA[0] - BASE[0]) / L, (PONTA[1] - BASE[1]) / L], ey = [-ex[1], ex[0]]
const f = (u, v) => [BASE[0] + (ex[0] * u + ey[0] * v) * L, BASE[1] + (ex[1] * u + ey[1] * v) * L]
const CIMA = [f(0, 0), f(.13, -.27), f(.56, -.37), f(1, 0)], BAIXO = [f(1, 0), f(.84, .21), f(.36, .37), f(0, 0)]
/** the midrib, from the base to the tip; `v1` and `v2` push it to the lower side */
const meio = (v1 = -.1, v2 = -.12) => [f(0, 0), f(.3, v1), f(.68, v2), f(1, 0)]
const NERVO = meio()
export const FOLHA = `M${p(BASE)}${curva(CIMA)}${curva(BAIXO)}Z`
const LAMINA_CIMA = `M${p(BASE)}${curva(CIMA)}${curva(volta(NERVO))}Z`, LAMINA_BAIXO = `M${p(BASE)}${curva(NERVO)}${curva(BAIXO)}Z`
/** a line on the midrib that starts and ends in nothing */
const nervura = (v1, v2) => `M${p(BASE)}${curva(NERVO)}${curva(volta(meio(v1, v2)))}Z`
const veia = (a, m, b, g) => `M${p(f(...a))}Q${p(f(...m))} ${p(f(...b))}Q${p(f(m[0] + g, m[1]))} ${p(f(a[0] + g, a[1]))}Z`
const VEIAS_BAIXO = veia([.2, -.055], [.33, .05], [.45, .105], .035) + veia([.38, -.082], [.51, .015], [.63, .06], .033) + veia([.56, -.088], [.68, -.01], [.79, .025], .028)
const VEIAS_CIMA = veia([.27, -.085], [.27, -.17], [.37, -.225], .032) + veia([.45, -.1], [.46, -.175], [.56, -.225], .03) + veia([.63, -.098], [.65, -.15], [.74, -.178], .025)

// ---- the one shadow: it leaves the base of the leaf, runs down the fruit and dies on its lower edge
const INICIO = [54, 31.3], FIM = (() => { const [x, y] = [-22, 33.6], d = 40 / Math.hypot(x, y); return [FRUTA.x + x * d, FRUTA.y + y * d] })()
const DESCE = [[INICIO, [59, 40], [69.5, 40.5], [74, 48.5]], [[74, 48.5], [79.5, 58.5], [73.5, 72], [61, 81]], [[61, 81], [50.5, 88.5], [38, 92], FIM]]
const SOBE = [[FIM, [41, 87], [54, 78.5], [62.5, 67.5]], [[62.5, 67.5], [70, 57.5], [70.5, 49.5], [65.5, 45]], [[65.5, 45], [61.5, 41.5], [57, 39.5], INICIO]]
// where the shadow meets the upper edge of the fruit, under the leaf
const ALTO = [FRUTA.x + Math.sqrt(1600 - 36 ** 2), 20]
const SOMBRA = `M${p(INICIO)}${DESCE.map(curva).join('')}A40 40 0 1 0 ${p(ALTO)}L60 20Z`
const MEIO_TOM = `M${p(INICIO)}${DESCE.map(curva).join('')}${SOBE.map(curva).join('')}Z`
// the lit skin goes a little under the shadow, so no line of the ground shows between them, and never reaches the dark edge
const SOB = [[FIM, [39, 91], [52, 88], [62.5, 80.5]], [[62.5, 80.5], [75, 71.5], [80.5, 58.5], [75, 48]], [[75, 48], [70, 39], [62, 38], [56, 30]]]
const CLARO = `M${p(FIM)}A40 40 0 0 1 ${p(ALTO)}L${p([56, 30])}${volta(SOB).map((c) => curva(volta(c))).join('')}Z`
export const GEOMETRIA = { FRUTA, LUZ, BASE, PONTA, FOLHA, MEIO_TOM, SOMBRA, NERVO: `M${p(BASE)}${curva(NERVO)}`, CORTE: `M${p(INICIO)}${DESCE.map(curva).join('')}` }

const TOM = {
  claro: { luz: [COR.frutaClara, '#7c37a0'], meio: [COR.polpa, '#572075'], sombra: [COR.casca, '#1e072c'] },
  // on a dark ground the shadow is lighter, so the edge of the fruit still shows
  escuro: { luz: ['#b46cda', '#8d45b3'], meio: ['#8a42b0', '#71308f'], sombra: ['#5a2673', '#481b60'] },
}
// on the lime ground the leaf is darker, so its upper side does not melt into it
const FOLHAS = {
  viva: { cima: ['#e4f79a', COR.folha], baixo: [COR.folhaEscura, '#8db933', '#7aa728'], veiaBaixo: '#dcf28f', veiaCima: '#7da32b', sombra: '#2c4208', nervo: '#fbffe6', pequena: ['#d3ee72', '#83ae2e'] },
  funda: { cima: ['#a9d045', '#8bb42e'], baixo: ['#4c7217', '#628b21', '#567d1b'], veiaBaixo: '#cbe67e', veiaCima: '#587f1d', sombra: '#1f3005', nervo: '#f8ffdc', pequena: ['#93bd35', '#557c1b'] },
}
/** 'claro' also serves the purple ground (Polpa); 'limao' is the lime one */
const tons = (fundo) => ({ ...TOM[fundo === 'escuro' ? 'escuro' : 'claro'], folha: FOLHAS[fundo === 'limao' ? 'funda' : 'viva'] })
/** how thick the line is: full drawing, small drawing, illustration */
export const TRACO = { cheio: 1.15, pequeno: 1.6, ilustracao: .6 }
const tracoFruta = (w) => `<circle cx="${n(FRUTA.x + w * .32)}" cy="${n(FRUTA.y + w * .32)}" r="${n(FRUTA.r + w * .72)}" fill="${COR.traco}"/>`
const tracoFolha = (w, dentro) => `<path d="${FOLHA}" fill="${COR.traco}" stroke="${COR.traco}" stroke-width="${n(w * .85)}" stroke-miterlimit="9" transform="translate(${n(w * .14)} ${n(w * .22)})"/>${dentro}<path d="${FOLHA}" fill="none" stroke="${COR.traco}" stroke-width="${n(w * .3)}" stroke-miterlimit="9"/>`
const lin = (id, a, b, cores) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(a[0])}" y1="${n(a[1])}" x2="${n(b[0])}" y2="${n(b[1])}">${cores.map(([o, c, t]) => `<stop offset="${o}" stop-color="${c}"${t === undefined ? '' : ` stop-opacity="${t}"`}/>`).join('')}</linearGradient>`
const eixo = (r) => [FRUTA.x - r * Math.SQRT1_2, FRUTA.y - r * Math.SQRT1_2]

const LUZ_CHEIA = (id) => `<circle cx="${n(LUZ.x)}" cy="${n(LUZ.y)}" r="${LUZ.r}" fill="url(#${id}-d)"/>`
function pecas(id, fundo) {
  const t = tons(fundo), g = t.folha, par = ([a, b]) => [[0, a], [1, b]]
  return {
    fruta: `<defs>${lin(`${id}-a`, eixo(36), eixo(-22), par(t.luz))}${lin(`${id}-b`, [30, 90], [72, 48], par(t.meio))}${lin(`${id}-c`, [50, 95], [60, 40], par(t.sombra))}${lin(`${id}-d`, eixo(30), eixo(11), [[0, '#ffffff'], [.5, '#fbf3ff'], [1, COR.brilho]])}</defs><path d="${CLARO}" fill="url(#${id}-a)"/><path d="${SOMBRA}" fill="url(#${id}-c)"/><path d="${MEIO_TOM}" fill="url(#${id}-b)"/>`,
    folha: `<defs>${lin(`${id}-e`, f(.5, -.3), f(.5, .23), [[0, g.cima[0]], [.55, g.cima[1]]])}${lin(`${id}-f`, f(.5, -.3), f(.5, .23), [[.38, g.baixo[0]], [.8, g.baixo[1]], [1, g.baixo[2]]])}</defs><path d="${LAMINA_BAIXO}" fill="url(#${id}-f)"/><path d="${nervura(-.03, -.07)}" fill="${g.sombra}" opacity=".3"/><path d="${VEIAS_BAIXO}" fill="${g.veiaBaixo}" opacity=".6"/><path d="${LAMINA_CIMA}" fill="url(#${id}-e)"/><path d="${VEIAS_CIMA}" fill="${g.veiaCima}" opacity=".55"/><path d="${nervura(-.048, -.12)}" fill="${g.nervo}"/>`,
  }
}
/** full drawing, from 41 px; `fundo` is the ground it sits on: 'claro', 'escuro' or 'limao' */
export function simboloCor(id = 'fruta', fundo = 'claro') {
  const { fruta, folha } = pecas(id, fundo), w = TRACO.cheio
  return tracoFruta(w) + fruta + LUZ_CHEIA(id) + tracoFolha(w, folha)
}
const rad = (id, x, y, r, cores) => `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(x)}" cy="${n(y)}" r="${r}">${cores.map(([o, c, t]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${t}"/>`).join('')}</radialGradient>`
const tudo = (g) => `<rect width="100" height="100" fill="url(#${g})"/>`
/** the leaf of the illustration, alone */
export function folhaIlustrada(id = 'folha') {
  return tracoFolha(TRACO.ilustracao, `${pecas(id, 'escuro').folha}<defs>${lin(`${id}-k`, BASE, PONTA, [[0, '#0f2203', .3], [.4, '#0f2203', 0]])}</defs><path d="${FOLHA}" fill="url(#${id}-k)"/>`)
}
/** for covers, from 500 px, on a dark ground: a little volume inside each tone. No glow: the light stays a clean circle */
export function ilustracao(id = 'grande') {
  return `${tracoFruta(TRACO.ilustracao)}${pecas(id, 'escuro').fruta}<defs><clipPath id="${id}-p"><path d="${circulo(FRUTA)}"/></clipPath><clipPath id="${id}-q"><path d="${SOMBRA}"/></clipPath>${rad(`${id}-l`, 31, 38, 34, [[0, '#d9a2f2', .2], [1, '#d79bf5', 0]])}${rad(`${id}-m`, 43, 52, 46, [[.72, '#3a1152', 0], [1, '#3a1152', .34]])}${lin(`${id}-r`, [56, 30], [82, 52], [[0, '#12021c', .6], [1, '#12021c', 0]])}</defs><g clip-path="url(#${id}-p)">${tudo(`${id}-l`)}${tudo(`${id}-m`)}</g><g clip-path="url(#${id}-q)">${tudo(`${id}-r`)}</g>${LUZ_CHEIA(id)}${folhaIlustrada(id)}`
}
/** for 40 px and below: flat tones, no veins, a larger light, a fuller line */
export function simboloPequeno(fundo = 'claro') {
  const t = tons(fundo), w = TRACO.pequeno
  return `${tracoFruta(w)}<path d="${CLARO}" fill="${t.luz[0]}"/><path d="${SOMBRA}" fill="${t.sombra[0]}"/><path d="${MEIO_TOM}" fill="${t.meio[0]}"/><circle cx="${n(LUZ.x)}" cy="${n(LUZ.y)}" r="9.4" fill="#f8effe"/>${tracoFolha(w, `<path d="${LAMINA_BAIXO}" fill="${t.folha.pequena[1]}"/><path d="${LAMINA_CIMA}" fill="${t.folha.pequena[0]}"/>`)}`
}

// ---- one colour: the leaf cuts the fruit, the light and the half tone are holes
const ponto = (c, t) => [0, 1].map((i) => (1 - t) ** 3 * c[0][i] + 3 * (1 - t) ** 2 * t * c[1][i] + 3 * (1 - t) * t * t * c[2][i] + t ** 3 * c[3][i])
const rumo = (c, t) => { const d = [0, 1].map((i) => 3 * (1 - t) ** 2 * (c[1][i] - c[0][i]) + 6 * (1 - t) * t * (c[2][i] - c[1][i]) + 3 * t * t * (c[3][i] - c[2][i])), m = Math.hypot(...d); return [d[0] / m, d[1] / m] }
/** a point of the side of the leaf, `v` units outside it, and the way the side runs there */
const fora = (c, t, v) => { const [x, y] = ponto(c, t), [a, b] = rumo(c, t); return [x + b * v, y - a * v] }
const dentro = ([x, y]) => Math.hypot(x - FRUTA.x, y - FRUTA.y) < FRUTA.r
function trecho(c, v, t0, t1, passos = 6) {
  let d = ''
  const e = 1e-4, h = (t1 - t0) / passos / 3, dv = (t) => { const a = fora(c, t - e, v), b = fora(c, t + e, v); return [(b[0] - a[0]) / (2 * e), (b[1] - a[1]) / (2 * e)] }
  for (let i = 0; i < passos; i++) { const a = t0 + (t1 - t0) * i / passos, b = t0 + (t1 - t0) * (i + 1) / passos, A = fora(c, a, v), B = fora(c, b, v), da = dv(a), db = dv(b); d += curva([A, [A[0] + da[0] * h, A[1] + da[1] * h], [B[0] - db[0] * h, B[1] - db[1] * h], B]) }
  return d
}
/** the t at which the side, moved out by v, crosses the edge of the fruit */
function borda(c, v, de, ate) { for (let i = 0; i < 50; i++) { const m = (de + ate) / 2; if (dentro(fora(c, m, v))) de = m; else ate = m } return de }
function frutaCortada(v) {
  // BAIXO runs from the tip to the base, CIMA from the base to the tip: together, clockwise round the leaf
  const tb = borda(BAIXO, v, 1, 0), tc = borda(CIMA, v, 0, 1)
  return `M${p(fora(CIMA, tc, v))}A40 40 0 1 0 ${p(fora(BAIXO, tb, v))}${trecho(BAIXO, v, tb, 1)}A${n(v)} ${n(v)} 0 0 1 ${p(fora(CIMA, 0, v))}${trecho(CIMA, v, 0, tc)}Z`
}
/** what stays open between the lit skin and the shade: the half tone itself, from just outside the cut */
const fenda = (v) => { const a = p([BASE[0], BASE[1] + v + .9]); return MEIO_TOM.replaceAll(p(INICIO), a) }
export const VAO = 1.2, VAO_PEQUENO = 3
/** `pequeno` is for 40 px and below: a wider cut, a larger light, no midrib */
export const simboloUmaCor = (cor, pequeno = false) => `<path fill="${cor}" fill-rule="evenodd" d="${frutaCortada(pequeno ? VAO_PEQUENO : VAO)}${circulo({ ...LUZ, r: pequeno ? 9.4 : LUZ.r })}${fenda(pequeno ? VAO_PEQUENO : VAO)}"/><path fill="${cor}" fill-rule="evenodd" d="${FOLHA}${pequeno ? '' : nervura(-.03, -.075)}"/>`

/** the app block: the fruit lit on a dark rounded square */
export function bloco(id = 'bloco', pequeno = false) {
  return `<defs>${lin(`${id}-f1`, [50, 0], [50, 100], [[0, '#5a2a76'], [1, '#1f0b2b']])}${lin(`${id}-f2`, [50, 0], [50, 100], [[0, '#ecd6f8', .5], [.5, '#e6cdf5', .12], [1, '#e6cdf5', .08]])}</defs><rect width="100" height="100" rx="22.5" fill="url(#${id}-f1)"/><rect x=".4" y=".4" width="99.2" height="99.2" rx="22.1" fill="none" stroke="url(#${id}-f2)" stroke-width="${pequeno ? 2 : .8}"/><g transform="translate(9.8 7.5) scale(${pequeno ? .84 : .82})">${pequeno ? simboloPequeno('escuro') : simboloCor(id, 'escuro')}</g>`
}
/** the steps of the drawing, for the manual */
export const etapas = (id) => {
  const disco = `<circle cx="47" cy="56" r="40" fill="${COR.frutaClara}"/>`, luz = `<circle cx="${n(LUZ.x)}" cy="${n(LUZ.y)}" r="8" fill="#fff"/>`
  return [`<circle cx="47" cy="56" r="40" fill="${COR.polpa}"/><path d="${FOLHA}" fill="${COR.folhaEscura}"/>`, `${disco}${luz}<path d="${FOLHA}" fill="${COR.folhaEscura}"/>`, `${disco}<path d="${SOMBRA}" fill="${COR.casca}"/>${luz}<path d="${FOLHA}" fill="${COR.folhaEscura}"/>`, simboloCor(id)]
}

// "Açaí" set in Source Serif 4 (600, optical size 20, -15 of spacing) and turned into outlines; 1000 units to the em, baseline at 0
export const PALAVRA = 'M6.7 0V-46.9L108 -61.9H127L229.4 -46.9V0ZM69 0 297.7 -667.4H379.5L607.2 0H475.2L290.4 -563.9H309.8L304.8 -549.3L121.6 0ZM173.7 -204.8V-257.1H464.7V-204.8ZM368.1 0V-46L488.2 -61H531L657 -46V0ZM931.6 14Q857.6 14 803.7 -15.8Q749.7 -45.7 720.6 -101.5Q691.4 -157.3 691.4 -234.6Q691.4 -317 724.4 -374.5Q757.4 -432 813.4 -462.5Q869.3 -493 936.9 -493Q985.9 -493 1026 -474.6Q1066.2 -456.3 1091.8 -425.2Q1117.5 -394 1122.2 -355.7Q1116.2 -333.1 1102.6 -322.1Q1088.9 -311.1 1066.3 -311.1Q1039.3 -311.1 1022.3 -328.1Q1005.4 -345 1001 -380.9L984 -460.6L1043.5 -421Q1019.5 -433.6 996.3 -439Q973.2 -444.3 950.8 -444.3Q915.1 -444.3 884.2 -423.5Q853.4 -402.6 834.9 -359.9Q816.4 -317.2 816.4 -251.6Q816.4 -187.2 836.9 -145.9Q857.4 -104.5 891.8 -84.9Q926.1 -65.2 968.5 -65.2Q992.5 -65.2 1014.5 -70.5Q1036.5 -75.9 1057.4 -89.1Q1078.2 -102.2 1097.3 -124.9L1125.2 -102.3Q1105.9 -65 1078.9 -39.2Q1051.9 -13.3 1015.9 0.3Q979.9 14 931.6 14ZM902 87.3 915.7 -3.7H959.6L949.9 75L925 51Q963.6 54 990.9 64.8Q1018.2 75.7 1033.2 94Q1048.2 112.3 1048.2 138.3Q1048.2 174.3 1017.2 198.7Q986.3 223 925.7 223Q902.7 223 885.8 219.3Q869 215.7 855.7 211.3L864.4 172.1Q877.4 175 889.5 177.2Q901.7 179.4 914.7 179.4Q942.7 179.4 956.4 167.9Q970 156.4 970 137Q970 114.3 953.2 102.7Q936.4 91 902 87.3ZM1310.1 14Q1253.8 14 1215.6 -18.3Q1177.4 -50.7 1177.4 -112.3Q1177.4 -144.6 1191.5 -172.1Q1205.7 -199.6 1244.5 -223.8Q1283.3 -247.9 1356.3 -268.3Q1382.6 -275.9 1408.9 -283.3Q1435.3 -290.6 1461.1 -297.9Q1486.9 -305.3 1513.3 -312.3V-274.3Q1479.9 -264.3 1447.7 -253.8Q1415.6 -243.3 1386.2 -233.6Q1348.1 -221.9 1328.1 -205.1Q1308.1 -188.2 1300.9 -169.1Q1293.8 -149.9 1293.8 -129.6Q1293.8 -92.6 1314.3 -75.8Q1334.8 -58.9 1364.9 -58.9Q1380.9 -58.9 1395.7 -64.1Q1410.6 -69.3 1431.9 -83Q1453.3 -96.7 1487 -122L1499.4 -71.4H1463.8Q1436.4 -43.3 1414.1 -24.3Q1391.7 -5.3 1367.7 4.3Q1343.7 14 1310.1 14ZM1554.3 12Q1508 12 1481.6 -14.5Q1455.1 -41 1452.1 -86V-90.7V-326.3Q1452.1 -373.3 1443.8 -398.6Q1435.4 -424 1416.1 -434.1Q1396.7 -444.3 1364 -444.3Q1346.4 -444.3 1324.9 -441.1Q1303.4 -438 1272.4 -428L1326.9 -463.3L1310.2 -385.5Q1305.5 -350 1288.9 -333.2Q1272.3 -316.4 1248.3 -316.4Q1224.7 -316.4 1210.2 -328.2Q1195.7 -340 1191.7 -361.7Q1201.1 -421.3 1256.6 -457.1Q1312 -493 1402.9 -493Q1461.2 -493 1497.6 -474.6Q1534.1 -456.3 1551.6 -416.8Q1569.1 -377.3 1569.1 -312.3V-94.1Q1569.1 -70.3 1577.3 -59.6Q1585.5 -48.9 1598.8 -48.9Q1609.5 -48.9 1617.5 -54.4Q1625.6 -59.9 1633.9 -70.9L1656.9 -50.9Q1638.9 -16.3 1614.1 -2.2Q1589.3 12 1554.3 12ZM1675.7 0V-41L1777.1 -61H1824.5L1923.2 -41V0ZM1738.8 0Q1739.8 -23 1740.3 -60.5Q1740.8 -98 1741.3 -138.5Q1741.8 -179.1 1741.8 -210.1V-257.2Q1741.8 -298.2 1741.3 -325.8Q1740.8 -353.3 1738.8 -383.3L1668 -392.3V-429.3L1848.5 -493L1864.4 -482.6L1861.4 -342.3V-210.2Q1861.4 -179.1 1861.9 -138.6Q1862.4 -98 1862.9 -60.5Q1863.4 -23 1864.4 0ZM1732 -579.6Q1743.7 -599.7 1756.1 -619.7Q1768.4 -639.7 1783.1 -663.1Q1797.7 -686.4 1816.1 -715.3Q1833 -743.3 1848.2 -754.9Q1863.3 -766.6 1881.6 -766.6Q1898.6 -766.6 1912.9 -754.9Q1927.2 -743.3 1927.2 -720.3Q1927.2 -704.7 1915.9 -688.8Q1904.6 -672.8 1879.7 -651.8Q1855.4 -632.1 1835.5 -615.6Q1815.7 -599.1 1798.3 -584.4Q1781 -569.7 1763.6 -555.3Z'
const CAIXA = { x0: 6.7, x1: 1927.2, topo: 766.6, desce: 223, maiuscula: 667 }

/** the name with capitals `alt` units tall; the ink starts at x */
export const palavra = (x, base, alt, cor) => { const z = alt / CAIXA.maiuscula; return { svg: `<path fill="${cor}" transform="translate(${n(x - CAIXA.x0 * z)} ${n(base)}) scale(${Math.round(z * 1e5) / 1e5})" d="${PALAVRA}"/>`, largura: (CAIXA.x1 - CAIXA.x0) * z, topo: base - CAIXA.topo * z, fundo: base + CAIXA.desce * z } }

const DESENHO = { x0: 6, x1: PONTA[0] + 1, y0: 6, y1: 97.2, fruta: FRUTA.x + FRUTA.r }
// from the fruit to the name: the diameter of the light
export const HORIZONTAL = { alt: 48, base: 81, vao: 16 }, VERTICAL = { alt: 36, vao: 16 }
export function horizontal(simbolo, cor) {
  const w = palavra(DESENHO.fruta + HORIZONTAL.vao, HORIZONTAL.base, HORIZONTAL.alt, cor)
  return { caixa: [DESENHO.x0, DESENHO.y0, DESENHO.fruta + HORIZONTAL.vao + w.largura - DESENHO.x0, Math.max(DESENHO.y1, w.fundo) - DESENHO.y0], corpo: simbolo + w.svg }
}
export function vertical(simbolo, cor) {
  const larg = palavra(0, 0, VERTICAL.alt, cor).largura, topo = palavra(0, 0, VERTICAL.alt, cor).topo
  // centred under the berry itself, not under the leaf
  const x = FRUTA.x - larg / 2, w = palavra(x, DESENHO.y1 + VERTICAL.vao - topo, VERTICAL.alt, cor)
  const x0 = Math.min(DESENHO.x0, x), x1 = Math.max(DESENHO.x1, x + larg)
  return { caixa: [x0, DESENHO.y0, x1 - x0, w.fundo - DESENHO.y0], corpo: simbolo + w.svg }
}
export const svg = ({ caixa, corpo }, attr = '', titulo = 'Açaí') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${caixa.map(n).join(' ')}"${attr}><title>${titulo}</title>${corpo}</svg>`
export const quadro = (corpo) => ({ caixa: [0, 0, 100, 100], corpo })
