import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { importsContract } from '@shared/contracts/imports'
import { transferContract } from '@shared/contracts/transfer'
import { defineModule } from '@main/core/module'
import { importsModule } from '@main/modules/imports/imports'
import library from '@main/modules/library'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { transferModule } from '@main/modules/transfer'
import type { SpeechParts } from '@main/services'
import { testHost } from './helpers'

it('a restore waits for words being written, not for a connection, and what it stops goes on when asked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acai-restore-')), zip = join(dir, 'b.zip')
  let parts!: SpeechParts, end = () => undefined as void
  const ears = defineModule({ id: 'ears', settings: { 'app.language': z.string().default('pt-BR') }, setup(ctx) { ctx.provide('transcribe', { ready: () => true, sendsTo: () => null, decode: async () => new Int16Array(64_000), transcribe: async (_p, o) => { parts = o.parts!; await new Promise<void>((ok) => { end = ok }); return { language: null, segments: [] } } }) } })
  const t = testHost([notes, library, recording, ears, importsModule({ choose: async () => ['longo.mp3'] }), transferModule({ open: async () => [zip], save: async () => zip })])
  await t.host.start()
  const imports = t.client(importsContract), transfer = t.client(transferContract), use = t.host.ctx('x').use
  const restore = async () => transfer.restore({ token: (await transfer.pickBackup())!.token })
  try {
    const old = use('notes').create({ title: 'Antiga' })
    const [id] = await imports.choose({ told: null })
    await vi.waitFor(async () => expect((await imports.list())[0]?.state).toBe('writing'))
    parts.read({ endMs: 1000, segments: [{ startMs: 0, endMs: 900, text: 'um' }] })
    await transfer.backup({ audio: false }) // holds the import halfway
    await expect(restore()).rejects.toMatchObject({ code: 'import_transcribing' })
    parts.waiting('speech_offline')
    use('notes').update(old.id, { title: 'Mudou' })
    await restore()
    expect(use('notes').get(old.id).title).toBe('Antiga')
    expect(t.sent.filter((s) => s.channel === 'imports:interrupted').map((s) => s.payload)).toEqual([{ names: ['longo.mp3'] }])
    expect(() => parts.read({ endMs: 2000, segments: [{ startMs: 0, endMs: 900, text: 'tarde' }] })).toThrow()
    end()
    await new Promise((ok) => setTimeout(ok, 30))
    expect(await imports.list()).toMatchObject([{ noteId: id, state: 'failed', kept: true, code: 'import_stopped' }])
    expect(use('recording').segments(id!).map((s) => s.text)).toEqual(['um'])
    await imports.retry({ noteId: id!, told: null })
    await vi.waitFor(async () => expect((await imports.list())[0]?.state).toBe('writing'))
    parts.read({ endMs: 1000, segments: [{ startMs: 0, endMs: 900, text: 'dois' }] })
    await new Promise((ok) => setTimeout(ok, 5)); end()
    await vi.waitFor(() => expect(use('notes').get(id!).status).toBe('ready'))
    expect(use('recording').segments(id!).map((s) => [s.startMs, s.text])).toEqual([[0, 'um'], [1000, 'dois']])
  } finally { await t.dispose(); rmSync(dir, { recursive: true, force: true }) }
})
