import { docxText } from './docx'
import { pdfText } from './pdf'
import { FileProblem, type FileText, type Limits } from './types'

const LIMITS: Limits = { pages: 500, chars: 2_000_000, unpacked: 60 * 1024 ** 2 }
const starts = (data: Uint8Array, ...bytes: number[]): boolean => bytes.every((b, i) => data[i] === b)

/** What the file is comes from its first bytes; its name only tells an old Word file from a locked one. */
export async function readText(data: Uint8Array<ArrayBuffer>, name: string, limits = LIMITS): Promise<FileText> {
  // a PDF may have a little of something else before it begins
  if (new TextDecoder('latin1').decode(data.subarray(0, 1024)).includes('%PDF-')) return pdfText(data, limits)
  if (starts(data, 0x50, 0x4b)) return docxText(data, limits)
  // Word keeps both its old files and new ones with a password in the same kind of box
  if (starts(data, 0xd0, 0xcf, 0x11, 0xe0)) throw new FileProblem(/\.docx$/i.test(name) ? 'password' : 'old')
  throw new FileProblem('broken')
}
