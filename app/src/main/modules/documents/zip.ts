import { crc32, deflateRawSync } from 'node:zlib'

/** Packs files into a ZIP archive, which is what a Word document is. */
export function zip(files: { name: string; data: string | Uint8Array }[]): Buffer {
  const parts: Buffer[] = [], index: Buffer[] = []
  let at = 0
  for (const f of files) {
    const name = Buffer.from(f.name), raw = Buffer.from(f.data as Uint8Array), packed = deflateRawSync(raw)
    // version 2.0, UTF-8 names, deflate, 1 January 1980
    const head = Buffer.alloc(26)
    head.writeUInt16LE(20, 0); head.writeUInt16LE(0x800, 2); head.writeUInt16LE(8, 4); head.writeUInt16LE(0, 6); head.writeUInt16LE(0x21, 8)
    head.writeUInt32LE(crc32(raw), 10); head.writeUInt32LE(packed.length, 14); head.writeUInt32LE(raw.length, 18); head.writeUInt16LE(name.length, 22)
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), head, name, packed)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(at, 10)
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, tail, name)
    at += 30 + name.length + packed.length
  }
  const directory = Buffer.concat(index), end = Buffer.alloc(22)
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, directory, end])
}
