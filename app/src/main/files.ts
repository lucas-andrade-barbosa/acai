/** Files that leave the app: their names, and writing them whole or not at all. */
import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { AppError } from '@shared/contract'

/** A title or a name as a file or folder name Windows accepts. */
export function fileName(name: string, fallback = '_'): string {
  // eslint-disable-next-line no-control-regex
  const clean = [...name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 100).join('').replace(/^[ .]+|[ .]+$/g, '')
  if (!clean) return fallback
  return /^(con|prn|aux|nul|(com|lpt)[\d¹²³])(\.|$)/i.test(clean) ? `_${clean}` : clean
}

const FAILURES: Record<string, [code: string, message: string]> = {
  ENOSPC: ['disk_full', 'There is not enough room on the disk.'], EDQUOT: ['disk_full', 'There is not enough room on the disk.'],
  EBUSY: ['file_blocked', 'The file could not be written: another program has it open, or this place does not allow it.'],
  EPERM: ['file_blocked', 'The file could not be written: another program has it open, or this place does not allow it.'],
  EACCES: ['file_blocked', 'The file could not be written: another program has it open, or this place does not allow it.'],
  EROFS: ['file_blocked', 'The file could not be written: another program has it open, or this place does not allow it.'],
  EISDIR: ['file_blocked', 'The file could not be written: another program has it open, or this place does not allow it.'],
  ENOENT: ['folder_gone', 'The folder is no longer there.'], ENOTDIR: ['folder_gone', 'The folder is no longer there.'],
}
/** A failure of the file system as a sentence that names no path; anything else passes as it is. */
export function writeFailure(e: unknown): unknown {
  const code = (e as NodeJS.ErrnoException | null)?.code
  if (e instanceof AppError || typeof code !== 'string' || !/^E[A-Z]+$/.test(code)) return e
  const [known, message] = FAILURES[code] ?? ['file_not_written', 'The file could not be written.']
  return new AppError(known, message)
}

/** Writes beside the target and then takes its place, so a failure leaves what was there before and no half file. */
export async function writeWhole(path: string, data: string | Uint8Array): Promise<void> {
  const part = join(dirname(path), `.acai-${randomUUID()}.part`)
  try {
    await writeFile(part, data, { flag: 'wx' })
    await rename(part, path)
  } catch (e) {
    await rm(part, { force: true }).catch(() => {})
    throw writeFailure(e)
  }
}
