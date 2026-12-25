import { open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** Earlier versions wrote the page of a PDF under this name in the computer's temporary folder, where it stayed if the app closed meanwhile. */
const NAME = /^acai-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.html$/
const START = /^<!doctype html><html lang="[\w-]+"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" /

/** Removes those pages and gives how many there were. The folder belongs to every program, so a file goes only when its name and how it starts are the app's. */
export async function removeOldPages(folder: string): Promise<number> {
  let removed = 0
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !NAME.test(entry.name)) continue
    const path = join(folder, entry.name)
    try {
      if (!(await ours(path))) continue
      await rm(path, { force: true })
      removed++
    } catch { /* in use: the next start tries again */ }
  }
  return removed
}
async function ours(path: string): Promise<boolean> {
  const file = await open(path, 'r')
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(200), 0, 200, 0)
    // empty when the app closed before the first word
    return !bytesRead || START.test(buffer.toString('utf8', 0, bytesRead))
  } finally { await file.close() }
}
