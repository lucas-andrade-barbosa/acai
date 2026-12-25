/** What the person chose (files, a folder, zips) seen as one list of files with their folders. */
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { ZipError, ZipReader, type ZipEntry } from './zip'

export interface SourceFile {
  /** what the person sees in the result: the file's name with its folders */
  label: string
  dir: string[]
  /** without the extension */
  name: string
  /** lower case, with the dot */
  ext: string
  size: number
  mtime: number
  read(max: number): Buffer
  /** where it is on this computer, with the place inside a zip; only ever stored as a hash */
  origin: string
}

export class TooLarge extends Error {
  constructor() { super('file too large'); this.name = 'TooLarge' }
}

/** far above any library: these files are listed here and read one at a time from disk */
const MAX_FILES = 500_000
const MAX_UNPACKED = 200_000_000_000
const skipped = (part: string): boolean => part.startsWith('.') || part === '__MACOSX' || part === 'node_modules'

function describe(parts: string[], size: number, mtime: number, origin: string, read: (max: number) => Buffer): SourceFile {
  const file = parts.at(-1)!
  const ext = extname(file)
  return { label: parts.join('/'), dir: parts.slice(0, -1), name: ext ? file.slice(0, -ext.length) : file, ext: ext.toLowerCase(), size, mtime, origin, read }
}

export function diskFile(path: string, parts = [basename(path)]): SourceFile {
  const st = lstatSync(path)
  return describe(parts, st.size, st.mtimeMs, path, (max) => {
    if (st.size > max) throw new TooLarge()
    return readFileSync(path)
  })
}

/** A text that was handed over with a name and has no place on this computer. */
export function textFile(name: string, text: string, mtime: number): SourceFile {
  const data = Buffer.from(text, 'utf8')
  return describe([basename(name)], data.length, mtime, `text:${name}`, (max) => { if (data.length > max) throw new TooLarge(); return data })
}

/** Every file under a folder, without following links out of it. */
export function folderFiles(root: string): { files: SourceFile[]; ignored: number } {
  const files: SourceFile[] = []
  let ignored = 0
  const walk = (path: string, parts: string[]): void => {
    if (parts.length > 20) return
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (skipped(entry.name)) continue
      const next = join(path, entry.name)
      if (entry.isDirectory()) walk(next, [...parts, entry.name])
      else if (entry.isFile() && files.length < MAX_FILES) {
        try { files.push(diskFile(next, [...parts, entry.name])) } catch { ignored++ }
      } else ignored++
    }
  }
  walk(root, [])
  return { files, ignored }
}

export function zipFiles(from: string | Buffer, mtime: number, origin = typeof from === 'string' ? from : ''): { files: SourceFile[]; ignored: number } {
  const zip = ZipReader.open(from, { entries: MAX_FILES, total: typeof from === 'string' ? MAX_UNPACKED : 2_000_000_000 })
  const wanted = zip.entries.filter((e) => !e.parts.some(skipped))
  const file = (e: ZipEntry): SourceFile => describe(e.parts, e.size, e.mtime || mtime, `${origin}\n${e.parts.join('/')}`, (max) => {
    if (e.size > max) throw new TooLarge()
    return zip.read(e, max)
  })
  return { files: wanted.map(file), ignored: zip.rejected }
}

export const isZipError = (e: unknown): boolean => e instanceof ZipError || (e as { code?: string }).code?.startsWith('Z_') === true
