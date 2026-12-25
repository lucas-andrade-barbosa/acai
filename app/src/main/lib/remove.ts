/**
 * Removing a folder with everything in it, and nothing that is somewhere else.
 *
 * `fs.rmSync(folder, { recursive: true })` must not be used in this app. On Windows a junction, which anyone can make with
 * `mklink /J`, puts a folder inside another. Node gives the job to C++'s `remove_all`, and Electron is built with libc++
 * (nodejs/node#64453), where only a symbolic link counts as a link: it goes into a junction and deletes what it finds. Seen
 * with Electron 45.8.2 (Node 24.24.0): the files the junction pointed to were gone. The Node one downloads is built with
 * another library and leaves them alone, so tests run by it show nothing wrong.
 */
import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? ''
/** what may pass once another program lets go */
const HELD = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE'])

/** Takes away a file or a link, never what the link points to. */
function unlink(path: string): void {
  try { unlinkSync(path) } catch (e) {
    if (codeOf(e) === 'ENOENT') return
    // some links to folders go only as an empty folder does
    try { rmdirSync(path) } catch { throw e }
  }
}

/**
 * Whether what is at `path` is a folder itself, and not a link to one. Asking `lstat` is not enough on Windows: it takes a
 * junction written with the name of the disk (`\\?\Volume{…}\`) for the folder it leads to. A folder is where its path says;
 * for anything else the listing of the folder above decides, where every kind of link says that it is one. Without a clear
 * yes the answer is no.
 */
export function isFolder(path: string): boolean {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return false
  if (process.platform !== 'win32') return true
  const own = resolve(path), above = dirname(own), name = basename(own)
  try { if (realpathSync.native(own) === join(realpathSync.native(above), name)) return true } catch { /* a disk without a letter */ }
  const found = readdirSync(above, { withFileTypes: true }).filter((e) => e.name.toLowerCase() === name.toLowerCase())
  return found.length > 0 && found.every((e) => e.isDirectory())
}

/** Removes what it can, and hands each failure to `failed`. */
function clear(path: string, failed: (e: unknown) => void): void {
  try {
    // asked right before reading, as another program can put a link in the place of a folder: that leaves it less time, not none
    if (!isFolder(path)) { unlink(path); return }
    for (const e of readdirSync(path, { withFileTypes: true })) {
      const inside = join(path, e.name)
      if (e.isDirectory()) clear(inside, failed)
      else try { unlink(inside) } catch (held) { failed(held) }
    }
    rmdirSync(path)
  } catch (e) { if (codeOf(e) !== 'ENOENT') failed(e) }
}

/**
 * Removes a file, or a folder and all that is in it. A link is removed as a link, also when `path` itself is one. Nothing
 * there is no error. What another program holds stays, the rest goes, and the first failure is thrown; `retries` is how many
 * more times to try, waiting a little longer each time.
 */
export function removeTree(path: string, retries = 0): void {
  for (let tried = 0; ; tried++) {
    const failures: unknown[] = []
    clear(path, (e) => { failures.push(e) })
    if (!failures.length) return
    if (tried >= retries || !HELD.has(codeOf(failures[0]))) throw failures[0]
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (tried + 1) * 100)
  }
}
