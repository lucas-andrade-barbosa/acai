import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { AppError } from '@shared/contract'
import { writeFailure } from '../../files'
import { isFolder, removeTree } from '../../lib/remove'

/** Inside the folder of the files, where "delete everything" also reaches. Backups and exports leave it out. */
export const OPENED = '.opened'

/** Files that are only looked at, read or played, so they open at once. Every other kind asks first: what can run commands changes with each program installed. */
const HARMLESS = new Set(`png jpg jpeg jpe jfif gif webp avif bmp heic heif tif tiff  pdf  txt text log md csv tsv
  mp3 m4a wav ogg oga opus flac aac aif aiff amr  mp4 m4v mov webm mkv avi mpg mpeg 3gp  docx xlsx pptx`.split(/\s+/))

/** A name Windows accepts, without the invisible marks that make `fdp.exe` read as `exe.pdf`, and with its real ending kept. */
export function plainName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\p{Cf}\u0000-\u001f\u007f]/gu, '').replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '')
  const ending = extname(clean).slice(0, 20)
  const base = [...clean.slice(0, clean.length - extname(clean).length)].slice(0, 120).join('').trim()
  if (!base) return `arquivo${ending}`
  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(base) ? `_${base}${ending}` : base + ending
}
/** The name, with a number when `used` has it already: Windows compares names without case. */
export function freeName(name: string, used: Set<string>): string {
  const ending = extname(name), key = (n: string): string => n.normalize('NFC').toLowerCase()
  let free = name
  for (let n = 2; used.has(key(free)); n++) free = `${name.slice(0, name.length - ending.length)} (${n})${ending}`
  used.add(key(free))
  return free
}
/** The ending of a file that is only opened after a yes, empty when it has none. Null when it opens at once. */
export function asksFirst(name: string): string | null {
  const ending = extname(plainName(name)).toLowerCase()
  // this computer may run a kind of file that others only show
  const here = (process.env.PATHEXT ?? '').toLowerCase().split(';')
  return HARMLESS.has(ending.slice(1)) && !here.includes(ending) ? null : ending
}
/** A failure to write as an error that says what is wrong and names no path. */
export function explain(e: unknown): unknown {
  // 13 is SQLite's "database or disk is full"
  return (e as { errcode?: number }).errcode === 13 ? new AppError('disk_full', 'There is not enough room on the disk.') : writeFailure(e)
}
/** Tells Windows and Office that a file came from elsewhere, so they open it with their own protections. */
export function markAsForeign(path: string): void {
  if (process.platform === 'win32') try { writeFileSync(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n') } catch { /* a disk without this kind of mark */ }
}

/** Removes a copy that was opened. One still open in another program is left for the next time. */
function drop(folder: string): void {
  try { removeTree(folder) } catch { /* in use */ }
}

/**
 * Copies made to be opened. The file kept with the note is named by its id; the copy has the person's name for it, and is read-only, so
 * changes made in another program are never lost in a folder nobody knows.
 */
export class Opened {
  constructor(private root: string) {}
  copy(file: { id: string; name: string; path: string }): string {
    const folder = join(this.root, file.id), path = join(folder, plainName(file.name))
    // one from before may still be open in the other program
    if (!existsSync(path)) try {
      mkdirSync(folder, { recursive: true })
      copyFileSync(file.path, path)
    } catch (e) {
      // half a file must not be taken for the whole one next time
      drop(folder)
      throw explain(e)
    }
    chmodSync(path, 0o666)
    markAsForeign(path)
    chmodSync(path, 0o444)
    return path
  }
  /** Removes the copies of files that are gone, or all with no `kept`. */
  clear(kept: (id: string) => boolean = () => false): void {
    // a link in the place of this folder leads to what is not a copy
    if (!isFolder(this.root)) drop(this.root)
    else for (const id of readdirSync(this.root)) if (!kept(id)) drop(join(this.root, id))
  }
}
