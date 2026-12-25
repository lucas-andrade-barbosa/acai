import { statfsSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Bytes that can still be written where `path` is. A disk that does not say is not taken for a full one. */
export async function room(path: string): Promise<number> {
  try { const s = await statfs(dirname(path)); return s.bavail * s.bsize } catch { return Infinity }
}
/** The same for a folder that exists, at once. */
export function roomNow(folder: string): number {
  try { const s = statfsSync(folder); return s.bavail * s.bsize } catch { return Infinity }
}
