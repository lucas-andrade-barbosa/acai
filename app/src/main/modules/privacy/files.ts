import { readdirSync, rmdirSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { removeTree } from '../../lib/remove'

export interface FileInfo { path: string; rel: string; bytes: number; mtime: number }

/** Every regular file under `root`. Links are not followed, so nothing outside is ever touched. */
export async function walk(root: string): Promise<FileInfo[]> {
  const out: FileInfo[] = []
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const path = join(dir, e.name)
      if (e.isDirectory()) await visit(path)
      else if (e.isFile()) {
        const s = await stat(path).catch(() => null)
        if (s) out.push({ path, rel: relative(root, path), bytes: s.size, mtime: s.mtimeMs })
      }
    }
  }
  await visit(root)
  return out
}

export const totalBytes = (files: { bytes: number }[]): number => files.reduce((n, f) => n + f.bytes, 0)

/** Removes the folders that deleting `path` left empty, never `root` itself. */
export function prune(root: string, path: string): void {
  for (let dir = dirname(path); relative(root, dir) && !relative(root, dir).startsWith('..'); dir = dirname(dir)) {
    try { rmdirSync(dir) } catch { return }
  }
}

/** Deletes what is inside `dir` and keeps the folder, which may be a link: a person can have moved it to another disk. Links inside it go, not what they lead to. Returns how many entries could not be deleted. */
export function emptyDir(dir: string): number {
  let names: string[]
  try { names = readdirSync(dir) } catch { return 0 }
  let failed = 0
  for (const name of names) {
    try { removeTree(join(dir, name), 3) } catch { failed++ }
  }
  return failed
}
