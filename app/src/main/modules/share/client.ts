import type { z } from 'zod'
import { AppError } from '@shared/contract'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** The address as it will be used. Anything but this computer must be reached over https. */
export function serverAddress(input: string, fake: boolean): string {
  const text = input.trim()
  const url = URL.canParse(text) ? new URL(text) : URL.canParse(`https://${text}`) ? new URL(`https://${text}`) : null
  if (!url || url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new AppError('server_address', 'This is not a server address.')
  const local = LOOPBACK.has(url.hostname)
  if (url.protocol === 'http:' && !local) throw new AppError('server_insecure', 'The address must start with https://.')
  // demo and test runs never leave this computer
  if (fake && !local) throw new AppError('server_address', 'Demo mode only connects to a server on this computer.')
  return url.origin
}

export interface Target { url: string; token: string | null }

/** More than any honest answer: a note with its transcript is a few megabytes. */
const MAX_ANSWER = 32 * 1024 * 1024
const notAcai = (): AppError => new AppError('server_not_acai', 'This address does not answer like an Açaí server.')

async function read(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    const reader = response.body?.getReader()
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_ANSWER) { void reader.cancel(); break }
      chunks.push(value)
    }
  } catch {
    throw new AppError('server_offline', 'The server cannot be reached.')
  }
  if (size > MAX_ANSWER) throw notAcai()
  return Buffer.concat(chunks).toString('utf8')
}

/** One JSON call. The error code of the server arrives as `server_<code>`, which the interface translates. */
export async function call<T>(target: Target, method: string, path: string, body?: unknown, shape?: z.ZodType<T>): Promise<T> {
  const attempt = () => fetch(target.url + path, {
    method,
    // a redirect could carry the token to another host
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: { ...(target.token ? { authorization: `Bearer ${target.token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  let response: Response
  try {
    // a kept-alive connection may have been closed by the server just as it was reused; reading again is safe
    response = await attempt().catch((e: unknown) => { if (method !== 'GET' || (e as Error).name === 'TimeoutError') throw e; return attempt() })
  } catch {
    throw new AppError('server_offline', 'The server cannot be reached.')
  }
  const text = await read(response)
  let data: unknown
  try { data = text ? JSON.parse(text) : undefined } catch { throw notAcai() }
  if (!response.ok) {
    const code = (data as { error?: { code?: unknown } } | undefined)?.error?.code
    if (typeof code !== 'string' || !/^[a-z_]{1,60}$/.test(code)) throw notAcai()
    throw new AppError(`server_${code}`, code)
  }
  if (!shape) return data as T
  const checked = shape.safeParse(data)
  if (!checked.success) throw notAcai()
  return checked.data
}
