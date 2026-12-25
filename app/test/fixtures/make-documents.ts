import { zip } from '@main/modules/documents/zip'

/** A PDF with these words on its pages, one line for each; an empty list is a page without text. `fields` are the form fields of its first page, `extra` goes in its catalogue, and `trailer` at its end. */
export function pdf(pages: string[][], { fields = [], extra = '', trailer = '' }: { fields?: string[]; extra?: string; trailer?: string } = {}): Uint8Array<ArrayBuffer> {
  const form = fields.map((_, i) => `${4 + pages.length * 2 + i} 0 R`).join(' ')
  const objects = [`<< /Type /Catalog /Pages 2 0 R ${fields.length ? `/AcroForm << /Fields [${form}] >>` : ''} ${extra} >>`, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']
  pages.forEach((lines, i) => {
    const body = lines.length ? `BT /F1 12 Tf 14 TL 40 780 Td ${lines.map((l) => `(${l.replace(/[\\()]/g, '\\$&')}) Tj T*`).join(' ')} ET` : '0 0 100 100 re f'
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> ${i === 0 && fields.length ? `/Annots [${form}] ` : ''}/Contents ${5 + i * 2} 0 R >>`, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`)
  })
  for (const f of fields) objects.push(`<< /Type /Annot /Subtype /Widget /Rect [40 700 200 720] ${/\/F \d/.test(f) ? '' : '/F 4'} ${f} >>`)
  let out = '%PDF-1.7\n'
  const at = objects.map((o, i) => { const here = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return here })
  const table = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${table}\n%%EOF`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}
/** the trailer of a PDF that asks for a password */
export const LOCKED = `/ID [<${'00'.repeat(16)}> <${'00'.repeat(16)}>] /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >>`

export const docx = (body: string, more: { name: string; data: string }[] = []): Uint8Array<ArrayBuffer> => new Uint8Array(zip([
  { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
  { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>` }, ...more,
]))
export const par = (text: string, props = ''): string => `<w:p>${props && `<w:pPr>${props}</w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
