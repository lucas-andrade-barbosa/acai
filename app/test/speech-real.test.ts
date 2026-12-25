import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sample, tooSlow } from '@main/modules/transcribe/auto'
import { ChunkedRecogniser } from '@main/modules/transcribe/live'
import { WhisperReader } from '@main/modules/transcribe/whisper'
import type { Heard } from '@main/modules/recording/ports'

/** The real program with a real model. Run by .github/workflows/speech.yml, which builds one and fetches the other,
 * and by hand on macOS after scripts/speech-build-mac.mjs. */
const model = process.env.ACAI_TEST_MODEL
describe.skipIf(!model)('the real speech engine', () => {
  const app = join(import.meta.dirname, '..'), said: unknown[] = []
  const log = { info: (...a: unknown[]) => said.push(a), warn: (...a: unknown[]) => said.push(a), error: (...a: unknown[]) => said.push(a), debug: () => undefined } as never
  let dir: string, engine: WhisperReader, speech: Int16Array
  beforeAll(() => {
    // as in the profile of someone whose name has accents
    dir = join(mkdtempSync(join(tmpdir(), 'acai-real-')), 'José Ñandú 测试')
    cpSync(join(app, 'resources/bin'), join(dir, 'bin'), { recursive: true })
    cpSync(model!, join(dir, 'model.bin'))
    const file = readFileSync(join(app, 'native/whisper/sample.wav')), at = file.indexOf('data') + 8
    speech = new Int16Array(file.buffer.slice(file.byteOffset + at, file.byteOffset + at + Math.floor((file.length - at) / 2) * 2))
    engine = new WhisperReader({ program: join(dir, 'bin', process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server'), vad: join(dir, 'bin/speech-activity.bin'), model: () => join(dir, 'model.bin'), gpu: () => true, pidFile: join(dir, 'pid'), log })
    expect(existsSync(join(dir, 'bin/speech-activity.bin'))).toBe(true)
  })
  afterAll(async () => { engine.stop(); await new Promise((done) => setTimeout(done, 1000)); rmSync(join(dir, '..'), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) })

  it('writes down a recording and finds its language', async () => {
    const started = Date.now(), r = await engine.read(speech, { words: [] })
    console.log(JSON.stringify({ seconds: speech.length / 16000, tookMs: Date.now() - started, said }), r)
    expect(r.pieces.map((p) => p.text).join(' ').toLowerCase()).toMatch(/ask not what your country can do for you/)
    expect(r.language).toMatch(/^en/)
  }, 180_000)
  it('is measured with the speech that comes with it', async () => {
    const own = sample(join(dir, 'bin/sample.wav'))!
    expect(own.length / 16_000).toBeCloseTo(11, 0)
    console.log(JSON.stringify({ tooSlow: await tooSlow(async () => { let ms = 0; await engine.read(own, { words: [], took: (t) => { ms = t } }); return ms }, own.length / 16, () => true) }))
  }, 180_000)
  it('writes nothing for silence, and goes on after it', async () => {
    expect((await engine.read(new Int16Array(16_000 * 3), { words: [] })).pieces).toEqual([])
    expect((await engine.read(speech, { words: [], language: 'en', draft: true })).pieces.length).toBeGreaterThan(0)
  }, 180_000)
  it('writes a live conversation down in lines', async () => {
    const heard: Heard[] = []
    const ears = await new ChunkedRecogniser({ reader: engine, language: () => undefined, words: () => [], log }).open({ heard: (h) => heard.push(h), problem: (code) => { /* a computer without a graphics card may take its time */ if (code && code !== 'speech_behind') throw new Error(code) } })
    for (let i = 0; i < speech.length; i += 1600) ears.push('system', speech.subarray(i, i + 1600), 5000 + i / 16)
    await ears.flush()
    await ears.close()
    const lines = heard.filter((h) => h.final)
    expect(lines.map((l) => l.text).join(' ').toLowerCase()).toMatch(/fellow americans.*country/)
    expect(lines[0]!.startMs).toBeGreaterThanOrEqual(5000)
    expect(lines.at(-1)!.endMs).toBeLessThanOrEqual(5000 + speech.length / 16 + 1)
  }, 180_000)
})
