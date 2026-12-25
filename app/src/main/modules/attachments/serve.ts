import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { Readable } from 'node:stream'

/** What a page may show or play. Anything else, HTML and SVG above all, goes out as plain bytes to save and never as a document. */
const SHOWN = /^(image\/(png|jpeg|gif|webp|avif|bmp)|(audio|video)\/[\w.+-]+)$/i
const inside = (root: string, path: string): boolean => { const r = relative(resolve(root), resolve(path)); return r !== '' && !r.startsWith('..') && !isAbsolute(r) }

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`; null when it cannot be met. */
function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : null
}

/** Answers with a stored file, or a part of it, as long as it lives in one of `roots`. */
export async function serve(file: { path: string; mime: string }, roots: string[], range: string | null): Promise<Response> {
  if (!roots.some((r) => inside(r, file.path))) return new Response(null, { status: 404 })
  const { size } = await stat(file.path)
  const shown = SHOWN.test(file.mime)
  const headers: Record<string, string> = {
    'content-type': shown ? file.mime : 'application/octet-stream', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
    'accept-ranges': 'bytes', 'cache-control': 'max-age=31536000, immutable', ...(shown ? {} : { 'content-disposition': 'attachment' }),
  }
  const part = range ? parseRange(range, size) : { start: 0, end: size - 1 }
  if (!part) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
  headers['content-length'] = String(part.end - part.start + 1)
  if (range) headers['content-range'] = `bytes ${part.start}-${part.end}/${size}`
  const body = size ? Readable.toWeb(createReadStream(file.path, part)) as unknown as ReadableStream : null
  return new Response(body, { status: range ? 206 : 200, headers })
}
