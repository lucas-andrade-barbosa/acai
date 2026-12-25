/** The one way the connecting features reach the network, so tests and demo mode can answer in its place. */
export type Http = (url: string, init?: RequestInit) => Promise<Response>

export const realHttp: Http = (url, init = {}) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(30_000) })

/** Reads a response body without letting a wrong or hostile address fill memory. */
export async function readText(res: Response, maxBytes = 20_000_000): Promise<string> {
  if (!res.body) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    if (size > maxBytes) throw new Error('The answer is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
