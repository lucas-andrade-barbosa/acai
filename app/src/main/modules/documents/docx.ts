import { imageWidth } from '@shared/doc'
import type { Doc, DocNode } from '@shared/types'
import { zip } from './zip'

export interface Picture { data: Uint8Array; type: 'png' | 'jpg' | 'gif'; width: number; height: number }
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
/** Characters XML does not allow at all are dropped; one of them would make Word refuse the file. */
// eslint-disable-next-line no-control-regex
const xml = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
/** 16 cm, the width of the text on an A4 page with these margins, in the unit Word measures pictures in */
const WIDEST = 5_760_000, TALLEST = 8_000_000, PIXEL = 9525
/** twentieths of a point for each list level */
const STEP = 360

interface Where { level: number; /** numbering for the next paragraph */ num?: number; style?: string }

/** Writes a Word document: headings, lists, tasks, tables, quotes, code, links and pictures as Word's own, so they can be edited there. */
/** `missing` names a picture that could not be put in and has no description of its own. */
export function docToDocx(doc: Doc, o: { title: string; lang: string; missing?: string; picture(src: string): Picture | null }): Buffer {
  const links: string[] = [], media: { name: string; data: Uint8Array }[] = [], starts: { level: number; start: number }[] = []

  const run = (n: DocNode): string => {
    if (n.type === 'hardBreak') return '<w:r><w:br/></w:r>'
    if (n.type !== 'text') return (n.content ?? []).map(run).join('')
    const has = (type: string) => n.marks?.some((m) => m.type === type)
    const href = String(n.marks?.find((m) => m.type === 'link')?.attrs?.href ?? '')
    const linked = /^(https?:|mailto:)/i.test(href)
    const look = [linked && '<w:rStyle w:val="Hyperlink"/>', has('code') && '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>', has('bold') && '<w:b/>', has('italic') && '<w:i/>', has('strike') && '<w:strike/>', has('highlight') && '<w:highlight w:val="yellow"/>', has('underline') && '<w:u w:val="single"/>'].filter(Boolean).join('')
    const pieces = (n.text ?? '').split('\n').map((t) => t.split('\t').map((p) => `<w:t xml:space="preserve">${xml(p)}</w:t>`).join('<w:tab/>')).join('<w:br/>')
    const out = `<w:r>${look && `<w:rPr>${look}</w:rPr>`}${pieces}</w:r>`
    return linked ? `<w:hyperlink r:id="link${links.push(href)}">${out}</w:hyperlink>` : out
  }
  const para = (inner: string, at: Where): string => {
    const props = [at.style && `<w:pStyle w:val="${at.style}"/>`, at.num !== undefined && `<w:numPr><w:ilvl w:val="${Math.min(8, at.level - 1)}"/><w:numId w:val="${at.num}"/></w:numPr>`, at.num === undefined && at.level > 0 && `<w:ind w:left="${at.level * STEP}"/>`].filter(Boolean).join('')
    return `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${inner}</w:p>`
  }
  const text = (n: DocNode | undefined, at: Where, before = ''): string => para(before + (n?.content ?? []).map(run).join(''), at)
  const all = (nodes: DocNode[] | undefined, at: Where): string => (nodes ?? []).map((n) => block(n, at)).join('')
  const items = (list: DocNode, at: Where, num?: number): string => (list.content ?? []).map((item) => {
    const [first, ...rest] = item.content ?? [], inside = { ...at, level: at.level + 1 }
    const box = item.type === 'taskItem' ? `<w:r><w:t xml:space="preserve">${item.attrs?.checked ? '☑' : '☐'} </w:t></w:r>` : ''
    return text(first, { ...inside, ...(num === undefined ? {} : { num }) }, box) + all(rest, inside)
  }).join('')

  const block = (n: DocNode, at: Where): string => {
    switch (n.type) {
      case 'heading': return text(n, { ...at, style: `Heading${Math.min(5, Math.max(1, Number(n.attrs?.level) || 1))}` })
      case 'bulletList': return items(n, at, 1)
      // each numbered list counts on its own
      case 'orderedList': return items(n, at, 1 + starts.push({ level: Math.min(8, at.level), start: Math.max(0, Math.floor(Number(n.attrs?.start ?? 1))) }))
      case 'taskList': return items(n, at)
      case 'blockquote': return all(n.content, { ...at, style: 'Quote' })
      case 'codeBlock': return text(n, { ...at, style: 'Code' })
      case 'horizontalRule': return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr></w:pPr></w:p>'
      case 'image': return image(n, at)
      case 'table': return table(n)
      case 'text': case 'hardBreak': return para(run(n), at)
      default: return n.content?.some((c) => c.type !== 'text' && c.type !== 'hardBreak') ? all(n.content, at) : text(n, at)
    }
  }
  const image = (n: DocNode, at: Where): string => {
    const alt = String(n.attrs?.alt ?? ''), p = o.picture(String(n.attrs?.src ?? ''))
    if (!p) return para(`<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">[${xml(alt || (o.missing ?? 'image'))}]</w:t></w:r>`, at)
    const chosen = (imageWidth(n.attrs?.width) ?? p.width) / p.width
    const scale = Math.min(chosen, WIDEST / (p.width * PIXEL), TALLEST / (p.height * PIXEL))
    const cx = Math.max(1, Math.round(p.width * PIXEL * scale)), cy = Math.max(1, Math.round(p.height * PIXEL * scale))
    const id = media.push({ name: `image${media.length + 1}.${p.type}`, data: p.data })
    return para(`<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${xml(alt) || `image ${id}`}" descr="${xml(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${xml(alt) || `image ${id}`}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="image${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, at)
  }
  const table = (n: DocNode): string => {
    const span = (c: DocNode, k: 'colspan' | 'rowspan') => Math.max(1, Math.floor(Number(c.attrs?.[k] ?? 1)))
    // `below[column]` counts the rows a cell above still covers
    const below: { rows: number; width: number }[] = []
    const cell = (inner: string, width: number, merge = '') => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${width > 1 ? `<w:gridSpan w:val="${width}"/>` : ''}${merge}</w:tcPr>${inner}</w:tc>`
    let widest = 1
    const rows = (n.content ?? []).map((row) => {
      let column = 0, out = ''
      const covered = () => { for (let b = below[column]; b && b.rows > 0; b = below[column]) { b.rows--; out += cell('<w:p/>', b.width, '<w:vMerge/>'); column += b.width } }
      for (const c of row.content ?? []) {
        covered()
        const width = span(c, 'colspan'), tall = span(c, 'rowspan')
        const body = c.type === 'tableHeader' ? (c.content ?? []).map((b) => block({ ...b, ...(b.content ? { content: b.content.map((x) => (x.type === 'text' && !x.marks?.some((m) => m.type === 'bold') ? { ...x, marks: [...(x.marks ?? []), { type: 'bold' }] } : x)) } : {}) }, { level: 0 })).join('') : all(c.content, { level: 0 })
        // a cell must end with a paragraph
        out += cell(/<\/w:p>$|<w:p\/>$/.test(body) ? body : `${body}<w:p/>`, width, tall > 1 ? '<w:vMerge w:val="restart"/>' : '')
        if (tall > 1) below[column] = { rows: tall - 1, width }
        column += width
      }
      covered()
      widest = Math.max(widest, column)
      return `<w:tr>${out || cell('<w:p/>', 1)}</w:tr>`
    }).join('')
    const line = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(line).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${Math.floor(9070 / widest)}"/>`.repeat(widest)}</w:tblGrid>${rows}</w:tbl><w:p/>`
  }

  const body = all(doc.content, { level: 0 })
  const level = (i: number, format: string, label: string) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${label}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(i + 1) * STEP}" w:hanging="${STEP}"/></w:pPr></w:lvl>`
  const levels = [0, 1, 2, 3, 4, 5, 6, 7, 8]
  const numbering = `${HEAD}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels.map((i) => level(i, 'bullet', '•◦▪'[i % 3]!)).join('')}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels.map((i) => level(i, 'decimal', `%${i + 1}.`)).join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${starts.map((s, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${s.level}"><w:startOverride w:val="${s.start}"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`
  const style = (id: string, name: string, p: string, r: string, next = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${next}<w:qFormat/><w:pPr>${p}</w:pPr><w:rPr>${r}</w:rPr></w:style>`
  const styles = `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="${o.lang === 'en' ? 'en-US' : o.lang}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${[40, 30, 26, 24, 22].map((size, i) => style(`Heading${i + 1}`, `heading ${i + 1}`, `<w:keepNext/><w:spacing w:before="${i ? 240 : 0}" w:after="80"/><w:outlineLvl w:val="${i}"/>`, `<w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`, '<w:next w:val="Normal"/>')).join('')}${style('Quote', 'Quote', '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr><w:ind w:left="240"/>', '<w:color w:val="595959"/>')}${style('Code', 'Code', '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/>')}<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`
  const relation = (id: string, type: string, target: string, external = false) => `<Relationship Id="${id}" Type="${type}" Target="${xml(target)}"${external ? ' TargetMode="External"' : ''}/>`
  const relations = (inner: string) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`
  return zip([
    { name: '[Content_Types].xml', data: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: relations(relation('doc', `${REL}/officeDocument`, 'word/document.xml') + relation('core', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml')) },
    { name: 'docProps/core.xml', data: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(o.title)}</dc:title></cp:coreProperties>` },
    { name: 'word/document.xml', data: `${HEAD}<w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>` },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/_rels/document.xml.rels', data: relations(relation('styles', `${REL}/styles`, 'styles.xml') + relation('numbering', `${REL}/numbering`, 'numbering.xml') + links.map((l, i) => relation(`link${i + 1}`, `${REL}/hyperlink`, l, true)).join('') + media.map((m, i) => relation(`image${i + 1}`, `${REL}/image`, `media/${m.name}`)).join('')) },
    ...media.map((m) => ({ name: `word/media/${m.name}`, data: m.data })),
  ])
}

/** Reads the size of a picture from its first bytes; null for kinds Word cannot show. */
export function readPicture(data: Uint8Array): Picture | null {
  const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  const size = (type: Picture['type'], width: number, height: number): Picture | null => (width > 0 && height > 0 ? { data, type, width, height } : null)
  try {
    if (b.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n') return size('png', b.readUInt32BE(16), b.readUInt32BE(20))
    if (b.toString('latin1', 0, 4) === 'GIF8') return size('gif', b.readUInt16LE(6), b.readUInt16LE(8))
    if (b.readUInt16BE(0) !== 0xffd8) return null
    for (let i = 2; i < b.length;) {
      if (b[i] !== 0xff) return null
      const kind = b[i + 1]!
      if (kind === 0xff) { i++; continue }
      if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return size('jpg', b.readUInt16BE(i + 7), b.readUInt16BE(i + 5))
      i += 2 + b.readUInt16BE(i + 2)
    }
  } catch { /* cut short */ }
  return null
}
