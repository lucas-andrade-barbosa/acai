/**
 * Pictures on their way out of the app. A photo can say where it was taken, so what describes it is removed; the one thing
 * kept is which way up it goes.
 */
export interface Image { data: Buffer; mime: string }
/** Draws a picture again as PNG or JPEG, upright and with nothing but its pixels; null when it cannot be read. */
export type Redraw = (image: Image) => Promise<Image | null>

/** The smallest EXIF block that still says which way up the picture goes. */
function tiff(orientation: number): Buffer {
  const b = Buffer.from('4d4d002a000000080001011200030000000100000000000000000000', 'hex')
  b.writeUInt16BE(orientation, 18)
  return b
}
function orientationIn(exif: Buffer): number {
  const t = exif.toString('latin1', 0, 4) === 'Exif' ? exif.subarray(6) : exif
  const little = t.toString('latin1', 0, 2) === 'II'
  const u16 = (at: number) => (little ? t.readUInt16LE(at) : t.readUInt16BE(at))
  try {
    const ifd = little ? t.readUInt32LE(4) : t.readUInt32BE(4)
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const at = ifd + 2 + i * 12
      if (u16(at) === 0x112) { const v = u16(at + 8); return v >= 1 && v <= 8 ? v : 1 }
    }
  } catch { /* cut short */ }
  return 1
}

function jpeg(b: Buffer): { data: Buffer; turned: number } {
  const kept: Buffer[] = []
  let turned = 1, i = 2
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) throw new Error('not a marker')
    const kind = b[i + 1]!
    if (kind === 0xff) { i++; continue }
    // the end: whatever a camera appended after it, a short video for one, stays behind
    if (kind === 0xd9) break
    const end = i + 2 + b.readUInt16BE(i + 2)
    if (end > b.length) throw new Error('cut short')
    // APP1 is EXIF and XMP, APP13 is what agencies write, FE is a comment; APP0, the colour profile and Adobe's stay
    const described = kind === 0xe1 || (kind >= 0xe3 && kind <= 0xed) || kind === 0xfe || (kind === 0xe2 && b.toString('latin1', i + 4, i + 15) !== 'ICC_PROFILE')
    if (kind === 0xe1 && b.toString('latin1', i + 4, i + 8) === 'Exif') turned = orientationIn(b.subarray(i + 4, end))
    if (!described) kept.push(b.subarray(i, end))
    i = end
    if (kind === 0xda) {
      // the picture itself runs to the next marker; FF00 and the restart markers are part of it
      let at = i
      while (at + 1 < b.length && !(b[at] === 0xff && b[at + 1] !== 0 && !(b[at + 1]! >= 0xd0 && b[at + 1]! <= 0xd7))) at++
      if (at + 1 >= b.length) at = b.length
      kept.push(b.subarray(i, at))
      i = at
    }
  }
  const exif = turned === 1 ? [] : [Buffer.from([0xff, 0xe1, 0, 36]), Buffer.from('Exif\0\0', 'latin1'), tiff(turned)]
  return { data: Buffer.concat([b.subarray(0, 2), ...exif, ...kept, Buffer.from([0xff, 0xd9])]), turned }
}

function png(b: Buffer): { data: Buffer; turned: number } {
  const kept = [b.subarray(0, 8)]
  let turned = 1
  for (let i = 8; i + 12 <= b.length;) {
    const end = i + 12 + b.readUInt32BE(i), type = b.toString('latin1', i + 4, i + 8)
    if (end > b.length) throw new Error('cut short')
    if (type === 'eXIf') turned = orientationIn(b.subarray(i + 8, end - 4))
    if (!['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type)) kept.push(b.subarray(i, end))
    i = end
    if (type === 'IEND') break
  }
  return { data: Buffer.concat(kept), turned }
}

function webp(b: Buffer): { data: Buffer; turned: number } {
  const chunks: Buffer[] = []
  let turned = 1
  for (let i = 12; i + 8 <= b.length;) {
    const size = b.readUInt32LE(i + 4), end = i + 8 + size + (size % 2), type = b.toString('latin1', i, i + 4)
    if (i + 8 + size > b.length) throw new Error('cut short')
    if (type === 'EXIF') turned = orientationIn(b.subarray(i + 8, i + 8 + size))
    else if (type !== 'XMP ') chunks.push(Buffer.from(b.subarray(i, end)))
    i = end
  }
  const extended = chunks.find((c) => c.toString('latin1', 0, 4) === 'VP8X')
  if (extended) {
    // the header says which of those blocks the file has
    extended[8] = extended[8]! & ~0x0c
    if (turned !== 1) {
      extended[8] = extended[8]! | 0x08
      const head = Buffer.from('EXIF\0\0\0\0', 'latin1'), body = tiff(turned)
      head.writeUInt32LE(body.length, 4)
      chunks.push(Buffer.concat([head, body]))
    }
  }
  const body = Buffer.concat(chunks), head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1')
  head.writeUInt32LE(body.length + 4, 4)
  return { data: Buffer.concat([head, body]), turned }
}

/** The picture without what describes it, and how it has to be turned; null when the file cannot be taken apart. */
export function scrub(image: Image): (Image & { turned: number }) | null {
  const b = image.data
  try {
    const out = b.length > 2 && b.readUInt16BE(0) === 0xffd8 ? jpeg(b)
      : b.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n' ? png(b)
      : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? webp(b)
      // neither of these carries a camera's description
      : /^(GIF8|BM)/.test(b.toString('latin1', 0, 4)) ? { data: b, turned: 1 } : null
    return out && { ...out, mime: image.mime }
  } catch { return null }
}

/**
 * The picture as it may leave. `holds` says which kinds the file being written can show, and `upright` that it does not
 * turn pictures by itself. What cannot be made to fit is null, and the caller says so in its place.
 */
export async function outgoing(image: Image, redraw: Redraw, o: { holds?: string[]; upright?: boolean } = {}): Promise<Image | null> {
  const clean = scrub(image)
  if (clean && (!o.holds || o.holds.includes(clean.mime)) && (!o.upright || clean.turned === 1)) return { data: clean.data, mime: clean.mime }
  const drawn = await redraw(clean ?? image).catch(() => null)
  if (drawn) return drawn
  // a picture that stays on its side is better than none
  return clean && (!o.holds || o.holds.includes(clean.mime)) ? { data: clean.data, mime: clean.mime } : null
}
