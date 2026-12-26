import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>
export interface Installer { url: string; size: number; sha256: string }

export class DownloadError extends Error {
  constructor(readonly problem: 'download_failed' | 'verify_failed', message: string) { super(message) }
}

/** Release files live on GitHub; redirects from there go to its file hosts. */
export const fromGitHub = (url: URL): boolean =>
  url.protocol === 'https:' && (url.hostname === 'github.com' || url.hostname === 'githubusercontent.com' || url.hostname.endsWith('.githubusercontent.com'))

/** Whether the file on the disk is the installer, byte for byte. Any doubt is a no. */
export async function isInstaller(path: string, installer: Installer): Promise<boolean> {
  try {
    const found = await lstat(path)
    if (!found.isFile() || found.size !== installer.size) return false
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    return hash.digest('hex') === installer.sha256
  } catch { return false }
}

export interface DownloadOptions {
  fetch: Fetch
  allowed(url: URL): boolean
  dir: string
  /** ours, never the server's */
  name: string
  signal: AbortSignal
  onProgress(percent: number): void
  idleMs?: number
}

/** Saves the installer and returns its path, only if every address was allowed and size and SHA-256 are the published ones. */
export async function downloadInstaller(installer: Installer, options: DownloadOptions): Promise<string> {
  const stall = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const alive = (): void => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), options.idleMs ?? 60_000) }
  const signal = AbortSignal.any([options.signal, stall.signal])
  const file = join(options.dir, options.name)
  const part = `${file}.part`
  try {
    alive()
    let url = installer.url
    let response: Response | null = null
    for (let hop = 0; hop < 5 && !response; hop++) {
      const target = URL.canParse(url) ? new URL(url) : null
      if (!target || !options.allowed(target)) throw new DownloadError('download_failed', 'address_not_allowed')
      const answer = await options.fetch(target.href, { redirect: 'manual', signal, headers: { 'User-Agent': 'Acai', Accept: 'application/octet-stream' } })
      const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get('location') : null
      if (next) { url = new URL(next, target).href; await answer.body?.cancel() } else response = answer
    }
    if (!response?.ok || !response.body) throw new DownloadError('download_failed', response ? 'bad_status' : 'redirect_loop')
    await mkdir(options.dir, { recursive: true })
    const hash = createHash('sha256')
    let bytes = 0, percent = 0
    const out = await open(part, 'w')
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        alive()
        bytes += chunk.byteLength
        if (bytes > installer.size) throw new DownloadError('verify_failed', 'larger_than_published')
        hash.update(chunk)
        await out.writeFile(chunk)
        const now = Math.floor((bytes / installer.size) * 100)
        if (now > percent) options.onProgress((percent = now))
      }
    } finally { await out.close() }
    if (bytes !== installer.size) throw new DownloadError('verify_failed', 'size_differs')
    if (hash.digest('hex') !== installer.sha256) throw new DownloadError('verify_failed', 'digest_differs')
    await rename(part, file)
    return file
  } catch (e) {
    await rm(part, { force: true }).catch(() => {})
    throw e instanceof DownloadError ? e : new DownloadError('download_failed', (e as Error).name)
  } finally { clearTimeout(timer) }
}
