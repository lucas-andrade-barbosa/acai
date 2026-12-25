import { createHash } from 'node:crypto'
import { SCRIPT } from '../recording/fake'
import type { Computer } from './auto'
import { MODELS, type Model } from './models'
import type { Reader } from './reader'

const content = (id: string, bytes: number): Buffer => Buffer.alloc(bytes, id)
/** An ordinary computer, whatever the demo runs on. */
export const FAKE_COMPUTER: Computer = { memory: 8 * 1024 ** 3, threads: 8, card: true, free: 100 * 1024 ** 3 }
/** Small stand-ins for the models, so a download can be tried without the network. */
export const FAKE_MODELS: Model[] = MODELS.map((m, i) => ({ ...m, bytes: 400_000 * (i + 1), sha256: createHash('sha256').update(content(m.id, 400_000 * (i + 1))).digest('hex') }))
export const fakeFetch = (async (url: string, init?: RequestInit) => {
  const m = FAKE_MODELS.find((x) => x.url === url)!, all = content(m.id, m.bytes)
  const from = Number(/\d+/.exec(new Headers(init?.headers).get('range') ?? '')?.[0] ?? 0)
  // a test that looks at a download while it goes on asks for a slower one
  const pace = Number(process.env.ACAI_FAKE_DOWNLOAD_MS ?? 60)
  let at = from
  return new Response(new ReadableStream({
    async pull(c) {
      await new Promise((done) => setTimeout(done, pace))
      if (at >= all.length) return c.close()
      c.enqueue(new Uint8Array(all.subarray(at, at += 40_000)))
    },
  }), { status: from ? 206 : 200 })
}) as unknown as typeof fetch

/** Answers with the script's lines, one for each stretch. A model that was asked for by name signs what it reads. */
export class FakeReader implements Reader {
  readonly drafts = false
  private n = 0
  constructor(private model?: string) {}
  async read(pcm: Int16Array) { return { language: 'pt', pieces: [{ startMs: 0, endMs: pcm.length / 16, text: `${SCRIPT[this.n++ % SCRIPT.length]!.text}${this.model ? ` (${this.model})` : ''}` }] } }
}
