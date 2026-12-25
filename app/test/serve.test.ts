import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { serve } from '@main/modules/attachments/serve'

const dir = mkdtempSync(join(tmpdir(), 'acai-serve-')), root = join(dir, 'files')
const path = join(root, 'a.wav'), outside = join(dir, 'files-secret')
beforeAll(() => { mkdirSync(root); writeFileSync(path, '0123456789'); writeFileSync(outside, 'x') })
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const get = (range: string | null = null, mime = 'audio/wav') => serve({ path, mime }, [root], range)

it('sends a whole file, and the parts a player asks for', async () => {
  const whole = await get()
  expect([whole.status, whole.headers.get('content-length'), whole.headers.get('content-type'), await whole.text()]).toEqual([200, '10', 'audio/wav', '0123456789'])
  for (const [range, body, header] of [['bytes=2-4', '234', 'bytes 2-4/10'], ['bytes=7-', '789', 'bytes 7-9/10'], ['bytes=-2', '89', 'bytes 8-9/10'], ['bytes=8-99', '89', 'bytes 8-9/10']] as const) {
    const part = await get(range)
    expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, header, body])
  }
  for (const range of ['bytes=10-', 'bytes=5-2', 'bytes=-', 'lines=1-2']) expect((await get(range)).status).toBe(416)
})
it('never sends a page as a document', async () => {
  for (const mime of ['text/html', 'image/svg+xml', 'application/xhtml+xml', '']) {
    const r = await get(null, mime)
    expect(r.headers.get('content-type')).toBe('application/octet-stream')
    expect(r.headers.get('content-disposition')).toBe('attachment')
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    await r.body?.cancel()
  }
})
it('serves only what is inside its folders', async () => {
  expect((await serve({ path: outside, mime: 'audio/wav' }, [root], null)).status).toBe(404)
  expect((await serve({ path: join(root, '..', 'files-secret'), mime: 'audio/wav' }, [root], null)).status).toBe(404)
  expect((await serve({ path: root, mime: 'audio/wav' }, [root], null)).status).toBe(404)
})
