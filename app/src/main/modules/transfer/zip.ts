/**
 * A small ZIP reader and writer on node:zlib, with ZIP64 for large audio. Entries are read one at a time and sizes are
 * checked before anything is inflated, because the files come from outside.
 */
import { closeSync, createWriteStream, fstatSync, openSync, readSync, writeSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createDeflateRaw, createInflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib'

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50, END64 = 0x06064b50, LOCATOR = 0x07064b50
const UTF8 = 0x0800
const MAX32 = 0xffffffff, MAX16 = 0xffff
const CHUNK = 1 << 20

export class ZipError extends Error {
  constructor(message: string) { super(message); this.name = 'ZipError' }
}

// ---- writing

interface Written { name: Buffer; method: number; crc: number; packed: number; size: number; offset: number; time: number }

export class ZipWriter {
  private fd: number
  private offset = 0
  private entries: Written[] = []
  private names = new Set<string>()
  private open = true

  /** `limit` is where 32-bit fields stop being enough; only tests lower it */
  constructor(path: string, private limit = MAX32) { this.fd = openSync(path, 'w') }

  add(name: string, data: Buffer | string, mtime = Date.now()): void {
    const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    const deflated = deflateRawSync(raw)
    const method = deflated.length < raw.length ? 8 : 0
    const body = method ? deflated : raw
    const entry: Written = { name: this.claim(name), method, crc: crc32(raw), packed: body.length, size: raw.length, offset: this.offset, time: dosTime(mtime) }
    this.write(this.localHeader(entry, raw.length >= this.limit))
    this.write(body)
    this.entries.push(entry)
  }

  /** For content too large to hold in memory. `sizeHint` says whether 64-bit fields are needed. */
  async addStream(name: string, chunks: AsyncIterable<Buffer> | Iterable<Buffer>, opts: { compress: boolean; sizeHint: number; mtime?: number }): Promise<void> {
    // a file opened for this entry reports its errors through the reading below; if writing fails first, nobody reads it
    const file = chunks instanceof Readable ? chunks.on('error', () => {}) : null
    const big = opts.sizeHint >= this.limit - CHUNK * 16
    const entry: Written = { name: this.claim(name), method: opts.compress ? 8 : 0, crc: 0, packed: 0, size: 0, offset: this.offset, time: dosTime(opts.mtime ?? Date.now()) }
    try {
      this.write(this.localHeader(entry, big))
      const source = Readable.from((async function* () {
        for await (const chunk of chunks) { entry.crc = crc32(chunk, entry.crc); entry.size += chunk.length; yield chunk }
      })())
      const sink = async (out: AsyncIterable<Buffer>): Promise<void> => { for await (const chunk of out) { entry.packed += chunk.length; this.write(chunk) } }
      if (opts.compress) await pipeline(source, createDeflateRaw(), sink)
      else await pipeline(source, sink)
      if (!big && (entry.size >= this.limit || entry.packed >= this.limit)) throw new ZipError('entry grew past its declared size')
      // the header was written before the sizes were known
      const header = this.localHeader(entry, big)
      writeSync(this.fd, header, 0, header.length, entry.offset)
    } finally { file?.destroy() }
    this.entries.push(entry)
  }

  finish(): void {
    const start = this.offset
    for (const e of this.entries) {
      const wide = [e.size, e.packed, e.offset].filter((v) => v >= this.limit)
      const extra = Buffer.alloc(wide.length ? 4 + wide.length * 8 : 0)
      if (wide.length) {
        extra.writeUInt16LE(1, 0)
        extra.writeUInt16LE(wide.length * 8, 2)
        wide.forEach((v, i) => extra.writeBigUInt64LE(BigInt(v), 4 + i * 8))
      }
      const cap = (v: number): number => (v >= this.limit ? MAX32 : v)
      const h = Buffer.alloc(46)
      h.writeUInt32LE(CENTRAL, 0)
      h.writeUInt16LE(45, 4)
      h.writeUInt16LE(wide.length ? 45 : 20, 6)
      h.writeUInt16LE(UTF8, 8)
      h.writeUInt16LE(e.method, 10)
      h.writeUInt32LE(e.time, 12)
      h.writeUInt32LE(e.crc >>> 0, 16)
      h.writeUInt32LE(cap(e.packed), 20)
      h.writeUInt32LE(cap(e.size), 24)
      h.writeUInt16LE(e.name.length, 28)
      h.writeUInt16LE(extra.length, 30)
      h.writeUInt32LE(cap(e.offset), 42)
      this.write(Buffer.concat([h, e.name, extra]))
    }
    const size = this.offset - start
    const count = this.entries.length
    const big = count >= MAX16 || size >= this.limit || start >= this.limit
    if (big) {
      const at = this.offset
      const r = Buffer.alloc(56)
      r.writeUInt32LE(END64, 0)
      r.writeBigUInt64LE(44n, 4)
      r.writeUInt16LE(45, 12)
      r.writeUInt16LE(45, 14)
      r.writeBigUInt64LE(BigInt(count), 24)
      r.writeBigUInt64LE(BigInt(count), 32)
      r.writeBigUInt64LE(BigInt(size), 40)
      r.writeBigUInt64LE(BigInt(start), 48)
      const l = Buffer.alloc(20)
      l.writeUInt32LE(LOCATOR, 0)
      l.writeBigUInt64LE(BigInt(at), 8)
      l.writeUInt32LE(1, 16)
      this.write(Buffer.concat([r, l]))
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(END, 0)
    end.writeUInt16LE(big ? MAX16 : count, 8)
    end.writeUInt16LE(big ? MAX16 : count, 10)
    end.writeUInt32LE(big ? MAX32 : size, 12)
    end.writeUInt32LE(big ? MAX32 : start, 16)
    this.write(end)
    this.close()
  }

  /** Releases the file; safe to call twice. */
  close(): void {
    if (this.open) closeSync(this.fd)
    this.open = false
  }

  private claim(name: string): Buffer {
    if (!safeParts(name) || this.names.has(name.toLowerCase())) throw new ZipError(`bad or repeated entry name`)
    this.names.add(name.toLowerCase())
    return Buffer.from(name, 'utf8')
  }
  private localHeader(e: Written, big: boolean): Buffer {
    const extra = Buffer.alloc(big ? 20 : 0)
    if (big) {
      extra.writeUInt16LE(1, 0)
      extra.writeUInt16LE(16, 2)
      extra.writeBigUInt64LE(BigInt(e.size), 4)
      extra.writeBigUInt64LE(BigInt(e.packed), 12)
    }
    const h = Buffer.alloc(30)
    h.writeUInt32LE(LOCAL, 0)
    h.writeUInt16LE(big ? 45 : 20, 4)
    h.writeUInt16LE(UTF8, 6)
    h.writeUInt16LE(e.method, 8)
    h.writeUInt32LE(e.time, 10)
    h.writeUInt32LE(e.crc >>> 0, 14)
    h.writeUInt32LE(big ? MAX32 : e.packed, 18)
    h.writeUInt32LE(big ? MAX32 : e.size, 22)
    h.writeUInt16LE(e.name.length, 26)
    h.writeUInt16LE(extra.length, 28)
    return Buffer.concat([h, e.name, extra])
  }
  private write(data: Buffer): void {
    let done = 0
    while (done < data.length) done += writeSync(this.fd, data, done, data.length - done, this.offset + done)
    this.offset += data.length
  }
}

// ---- reading

export interface ZipEntry {
  /** with forward slashes; already checked not to leave the folder it is extracted into */
  name: string; parts: string[]; size: number; packed: number; crc: number; method: number; offset: number; mtime: number
}
export interface ZipLimits { entries?: number; total?: number }
interface Source { size: number; read(offset: number, length: number): Buffer }

export class ZipReader {
  private constructor(private source: Source, readonly entries: ZipEntry[], readonly rejected: number) {}

  static open(from: string | Buffer, limits: ZipLimits = {}): ZipReader {
    const source = typeof from === 'string' ? fileSource(from) : bufferSource(from)
    const tailSize = Math.min(source.size, 22 + MAX16)
    const tail = source.read(source.size - tailSize, tailSize)
    let at = tail.length - 22
    while (at >= 0 && tail.readUInt32LE(at) !== END) at--
    if (at < 0) throw new ZipError('not a zip file')
    let count = tail.readUInt16LE(at + 10), size = tail.readUInt32LE(at + 12), start = tail.readUInt32LE(at + 16)
    const locatorAt = source.size - tailSize + at - 20
    if (locatorAt >= 0) {
      const locator = source.read(locatorAt, 20)
      if (locator.readUInt32LE(0) === LOCATOR) {
        const record = source.read(wide(locator, 8), 56)
        if (record.readUInt32LE(0) !== END64) throw new ZipError('broken zip64 record')
        count = wide(record, 32); size = wide(record, 40); start = wide(record, 48)
      }
    }
    const maxEntries = limits.entries ?? 100_000
    if (count > maxEntries) throw new ZipError('too many files in the zip')
    if (size > 200_000_000 || start + size > source.size) throw new ZipError('broken zip directory')
    const dir = source.read(start, size)
    const entries: ZipEntry[] = []
    let rejected = 0, total = 0, p = 0
    for (let i = 0; i < count; i++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== CENTRAL) throw new ZipError('broken zip directory')
      const flags = dir.readUInt16LE(p + 8), method = dir.readUInt16LE(p + 10), time = dir.readUInt32LE(p + 12), crc = dir.readUInt32LE(p + 16)
      let packed = dir.readUInt32LE(p + 20), full = dir.readUInt32LE(p + 24), offset = dir.readUInt32LE(p + 42)
      const nameLength = dir.readUInt16LE(p + 28), extraLength = dir.readUInt16LE(p + 30), commentLength = dir.readUInt16LE(p + 32)
      const rawName = dir.subarray(p + 46, p + 46 + nameLength)
      const extra = dir.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength)
      p += 46 + nameLength + extraLength + commentLength
      for (let x = 0; x + 4 <= extra.length; x += 4 + extra.readUInt16LE(x + 2)) {
        if (extra.readUInt16LE(x) !== 1) continue
        let y = x + 4
        const next = (): number => { const v = wide(extra, y); y += 8; return v }
        if (full === MAX32) full = next()
        if (packed === MAX32) packed = next()
        if (offset === MAX32) offset = next()
      }
      const name = decodeName(rawName, !!(flags & UTF8)).replace(/\\/g, '/')
      if (name.endsWith('/')) continue
      const parts = safeParts(name)
      // encrypted or oddly packed entries, and names that would escape, are left out and counted
      if (!parts || flags & 1 || (method !== 0 && method !== 8)) { rejected++; continue }
      total += full
      if (total > (limits.total ?? 4_000_000_000)) throw new ZipError('the zip is too large')
      entries.push({ name: parts.join('/'), parts, size: full, packed, crc, method, offset, mtime: fromDosTime(time) })
    }
    return new ZipReader(source, entries, rejected)
  }

  find(name: string): ZipEntry | undefined { return this.entries.find((e) => e.name === name) }

  /** The whole entry in memory, refused when larger than `max`. */
  read(entry: ZipEntry, max = 100_000_000): Buffer {
    if (entry.size > max) throw new ZipError('entry too large')
    const packed = this.source.read(this.dataStart(entry), entry.packed)
    const data = entry.method === 8 ? inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) }) : packed
    if (data.length !== entry.size || crc32(data) !== entry.crc) throw new ZipError('damaged entry')
    return data
  }

  /** Writes an entry to a file without holding it in memory. */
  async extract(entry: ZipEntry, dest: string): Promise<void> {
    const start = this.dataStart(entry)
    const source = this.source
    const chunks = Readable.from((function* () {
      for (let done = 0; done < entry.packed; done += CHUNK) yield source.read(start + done, Math.min(CHUNK, entry.packed - done))
    })())
    let size = 0, crc = 0
    const check = async function* (data: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
      for await (const chunk of data) {
        size += chunk.length
        if (size > entry.size) throw new ZipError('damaged entry')
        crc = crc32(chunk, crc)
        yield chunk
      }
    }
    if (entry.method === 8) await pipeline(chunks, createInflateRaw(), check, createWriteStream(dest))
    else await pipeline(chunks, check, createWriteStream(dest))
    if (size !== entry.size || crc !== entry.crc) throw new ZipError('damaged entry')
  }

  private dataStart(entry: ZipEntry): number {
    const h = this.source.read(entry.offset, 30)
    if (h.readUInt32LE(0) !== LOCAL) throw new ZipError('damaged entry')
    const start = entry.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28)
    if (start + entry.packed > this.source.size) throw new ZipError('damaged entry')
    return start
  }
}

/** The path's parts, or null when it is absolute, climbs out, or is otherwise unsafe to use as a file name. */
export function safeParts(name: string): string[] | null {
  if (!name || name.startsWith('/') || name.includes('\0') || /^[a-z]:/i.test(name)) return null
  const parts = name.split('/').filter((p) => p !== '' && p !== '.')
  // Windows drops trailing dots and spaces, so ".. " is ".."
  if (!parts.length || parts.some((p) => /^\.\.[. ]*$/.test(p) || p.includes('\\') || p.includes(':'))) return null
  return parts
}

/** Windows' own "compressed folder" writes names in the DOS code page without saying so (850 in Brazil). */
export const CP850 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0'
function decodeName(raw: Buffer, utf8: boolean): string {
  if (utf8) return raw.toString('utf8')
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw) } catch { return [...raw].map((b) => (b < 128 ? String.fromCharCode(b) : CP850[b - 128]!)).join('') }
}

function wide(b: Buffer, at: number): number {
  const v = Number(b.readBigUInt64LE(at))
  if (!Number.isSafeInteger(v)) throw new ZipError('broken zip64 value')
  return v
}
function fileSource(path: string): Source {
  const fd = openSync(path, 'r')
  let size: number
  try { size = fstatSync(fd).size } finally { closeSync(fd) }
  return {
    size,
    // opened per read, so no reader ever has to be closed
    read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > size) throw new ZipError('broken zip file')
      const out = Buffer.alloc(length)
      const handle = openSync(path, 'r')
      try {
        let done = 0
        while (done < length) {
          const n = readSync(handle, out, done, length - done, offset + done)
          if (!n) throw new ZipError('broken zip file')
          done += n
        }
      } finally { closeSync(handle) }
      return out
    },
  }
}
function bufferSource(data: Buffer): Source {
  return {
    size: data.length,
    read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > data.length) throw new ZipError('broken zip file')
      return data.subarray(offset, offset + length)
    },
  }
}
function dosTime(ms: number): number {
  const d = new Date(ms)
  const year = Math.min(2107, Math.max(1980, d.getFullYear()))
  return (((year - 1980) << 25) | ((d.getMonth() + 1) << 21) | (d.getDate() << 16) | (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) >>> 0
}
function fromDosTime(t: number): number {
  if (!t) return 0
  return new Date(1980 + (t >>> 25), ((t >>> 21) & 15) - 1, (t >>> 16) & 31, (t >>> 11) & 31, (t >>> 5) & 63, (t & 31) * 2).getTime()
}
