import type { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { againContract } from '@shared/contracts/again'
import { privacyContract } from '@shared/contracts/privacy'
import { recordingContract } from '@shared/contracts/recording'
import { defineModule } from '@main/core/module'
import notes from '@main/modules/notes'
import { privacyModule } from '@main/modules/privacy/privacy'
import recording from '@main/modules/recording'
import type { RereadService } from '@main/modules/recording/again'
import type { Read } from '@main/modules/recording/match'
import { head } from '@main/modules/recording/tape'
import { testHost } from './helpers'

vi.mock('electron', async () => ({ powerMonitor: new (await import('node:events')).EventEmitter() as EventEmitter, shell: {} }))

const CPF = '529.982.247-25', DIGITS = /529\D?982\D?247/
const read = (text: string, from: number, to: number): Read => ({ text, startMs: from * 1000, endMs: to * 1000, part: 0 })

describe('personal data taken out of a transcript', () => {
  const choice = { engine: 'deepgram' as const, model: 'nova-3', language: 'pt' }
  const heard: Int16Array[] = []
  let answer: RereadService['read'], id: string
  const app = () => testHost([notes, recording,
    privacyModule(() => ({ pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: () => Date.now() })),
    defineModule({ id: 'ears', setup(ctx) {
      ctx.provide('reread', { pricesOf: '2026-12', options: () => [{ engine: 'deepgram', model: 'nova-3', sendsTo: 'Deepgram', gap: null, perMinute: 0.0043, speed: null }], read: (pcm, c, o) => { heard.push(pcm.slice()); return answer(pcm, c, o) } })
    } })])
  let t: ReturnType<typeof app>
  const api = () => t.client(againContract), rec = () => t.client(recordingContract), privacy = () => t.client(privacyContract)
  const texts = async () => (await rec().transcript({ noteId: id })).map((l) => l.text)
  const says = (...reads: Read[]) => { answer = async () => ({ said: reads, refused: [] }) }
  const ended = () => vi.waitFor(() => expect(t.sent.some((s) => s.channel === 'again:done')).toBe(true))
  const go = async () => { t.sent.length = 0; heard.length = 0; await api().start({ noteId: id, ...choice }); await ended() }
  /** begins, and says this once the test lets it end */
  const reading = async (...said: Read[]) => {
    let finish = (): void => {}
    answer = () => new Promise((done) => { finish = () => done({ said, refused: [] }) })
    t.sent.length = 0
    heard.length = 0
    await api().start({ noteId: id, ...choice })
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    return async () => { finish(); await ended() }
  }
  const redact = async () => {
    const { values } = await privacy().redactPreview({ noteId: id, lang: 'pt-BR' })
    return (await privacy().redactApply({ noteId: id, lang: 'pt-BR', values: values.map((v) => v.id) })).undo!
  }
  const versions = () => t.host.db.get<{ read: string; old: string | null }>('SELECT * FROM transcript_again')
  const marks = () => t.host.db.all('SELECT start_ms AS a, end_ms AS b FROM removed_speech')
  /** whether anything of these seconds reached the engine */
  const sent = (from: number, to: number) => heard[0]!.subarray(from * 16_000, to * 16_000).some((v) => v !== 0)

  beforeEach(async () => {
    t = app()
    await t.host.start()
    id = t.host.ctx('test').use('notes').create({ title: 'Cadastro' }).id
    const folder = join(t.dir, 'audio', id), path = join(folder, 's.wav'), pcm = new Int16Array(16_000 * 30).fill(500)
    mkdirSync(folder, { recursive: true })
    writeFileSync(path, Buffer.concat([head(pcm.byteLength), Buffer.from(pcm.buffer)]))
    t.host.db.run(`INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES ('s', :id, 'audio', 's.wav', 'audio/wav', :path, 0, 0, '{"recording":true,"startMs":0}')`, { id, path })
    for (const [line, from, to, text] of [['a', 0, 5, 'bom dia'], ['b', 6, 12, `meu CPF é ${CPF}`], ['c', 13, 20, 'combinado']] as const) {
      t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, voice) VALUES (:line, :id, 'system', :a, :b, :text, 'r:k')", { line, id, a: from * 1000, b: to * 1000, text })
    }
    says(read('Bom dia.', 0, 5), read(`Meu CPF é ${CPF}.`, 6, 12), read('Combinado.', 13, 20))
  })
  afterEach(() => t.dispose())

  it('leaves the new transcript that waits, however it was written there, and comes back when that is undone', async () => {
    // this engine heard one digit wrong at the time it was said, and wrote it once more elsewhere
    says(read('Bom dia.', 0, 5), read('Meu CPF é 529 982 247 26.', 6, 12), read(`Combinado, ${CPF}.`, 13, 20))
    await go()
    const before = versions(), left = ['Bom dia.', 'meu CPF é [CPF]', 'combinado']
    const undo = await redact()
    expect(JSON.stringify(versions())).not.toMatch(DIGITS)
    expect((await api().compare({ noteId: id })).after.map((l) => l.text)).toEqual(left)
    await privacy().redactUndo({ undo })
    expect(versions()).toEqual(before)
    expect(marks()).toEqual([])
    await redact()
    await api().accept({ noteId: id })
    expect(await texts()).toEqual(left)
  })
  it('is not read again where only the new transcript that waits had it', async () => {
    says(read('Bom dia.', 0, 5), read(`Combinado, ${CPF}.`, 13, 20))
    await go()
    const undo = await redact()
    expect(JSON.stringify(versions())).not.toMatch(DIGITS)
    await go()
    expect([sent(0, 5), sent(6, 12), sent(13, 20)]).toEqual([true, false, false])
    await api().accept({ noteId: id })
    expect(await texts()).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'combinado'])
    await privacy().redactUndo({ undo })
    expect(marks()).toEqual([])
  })
  it('is not read again where only the earlier transcript had it', async () => {
    t.host.db.run("UPDATE segments SET text = :text WHERE id = 'c'", { text: `repito, ${CPF}` })
    says(read('Bom dia.', 0, 5), read(`Meu CPF é ${CPF}.`, 6, 12), read('Combinado.', 13, 20))
    await go()
    await api().accept({ noteId: id })
    await redact()
    await go()
    expect([sent(0, 5), sent(6, 12), sent(13, 20)]).toEqual([true, false, false])
  })
  describe('divided between two lines', () => {
    const halves = [read('Bom dia.', 0, 6), read('Meu CPF é 529.982', 6, 12.4), read('.247-25, combinado.', 12.4, 20)], left = ['Bom dia.', 'meu CPF é [CPF]', 'combinado']
    const HALF = /529\.982|247-25/
    it('leaves the new transcript whole, and both are not read again', async () => {
      says(...halves)
      await go()
      await redact()
      expect(versions()!.read).toContain('Bom dia.')
      expect(versions()!.read).not.toMatch(HALF)
      expect((await api().compare({ noteId: id })).after.map((l) => l.text)).toEqual(left)
      await go()
      expect([sent(0, 5), sent(6, 20)]).toEqual([true, false])
    })
    it('leaves the earlier transcript whole, a hidden line between them or not', async () => {
      await go()
      await api().accept({ noteId: id })
      const old = JSON.parse(versions()!.old!) as { id: string; startMs: number; endMs: number; text: string; hidden?: boolean }[]
      const [first, second, third] = old as [typeof old[0], typeof old[0], typeof old[0]]
      t.host.db.run('UPDATE transcript_again SET old = :old', { old: JSON.stringify([first, { ...second, text: halves[1]!.text }, { ...second, id: 'echo', startMs: 12_100, endMs: 12_300, text: 'eco', hidden: true }, { ...third, text: halves[2]!.text }]) })
      await redact()
      expect(versions()!.old).toContain('bom dia')
      expect(versions()!.old).not.toMatch(HALF)
    })
    it('leaves one that is being read whole', async () => {
      const finish = await reading(...halves)
      await redact()
      await finish()
      expect(versions()!.read).not.toMatch(HALF)
      expect((await api().compare({ noteId: id })).after.map((l) => l.text)).toEqual(left)
    })
    it('leaves whole when a deletion had taken one of the two', async () => {
      says(...halves)
      await go()
      const deleted = await rec().removeLines({ noteId: id, ids: ['c'] })
      await redact()
      await rec().undoRemove({ undo: deleted.undo })
      expect(versions()!.read).not.toMatch(HALF)
    })
  })
  describe('costs the lines that touch it nothing', () => {
    beforeEach(() => {
      t.host.db.run("UPDATE segments SET end_ms = 6000 WHERE id = 'a'")
      t.host.db.run("UPDATE segments SET start_ms = 12000 WHERE id = 'c'")
      says(read('Bom dia.', 0, 6), read(`Meu CPF é ${CPF}.`, 6, 12), read('Combinado.', 12, 20))
    })
    const after = async () => (await api().compare({ noteId: id })).after.map((l) => l.text)
    it('in a new transcript that waits', async () => {
      await go()
      await redact()
      expect(await after()).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'Combinado.'])
      await go()
      expect(await after()).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'Combinado.'])
    })
    it('in the earlier one, on the way back', async () => {
      await go()
      await api().accept({ noteId: id })
      await redact()
      await api().undo({ noteId: id })
      expect(await texts()).toEqual(['bom dia', 'Meu CPF é [CPF].', 'combinado'])
    })
    it('when only the new transcript has them', async () => {
      t.host.db.run("DELETE FROM segments WHERE id IN ('a', 'c')")
      await go()
      await redact()
      expect(await after()).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'Combinado.'])
    })
    it('when only the earlier transcript has them', async () => {
      says(read(`Meu CPF é ${CPF}.`, 6, 12))
      await go()
      await api().accept({ noteId: id })
      expect(await texts()).toEqual([`Meu CPF é ${CPF}.`])
      await redact()
      await api().undo({ noteId: id })
      expect(await texts()).toEqual(['bom dia', 'Meu CPF é [CPF].', 'combinado'])
    })
    it('in one that is being read', async () => {
      const finish = await reading(read('Bom dia.', 0, 6), read(`Meu CPF é ${CPF}.`, 6, 12), read('Combinado.', 12, 20))
      await redact()
      await finish()
      expect(await after()).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'Combinado.'])
    })
  })
  it('leaves the earlier transcript too, and going back to it brings nothing back', async () => {
    await go()
    await api().accept({ noteId: id })
    expect(versions()!.old).toMatch(DIGITS)
    const undo = await redact()
    expect(JSON.stringify(versions())).not.toMatch(DIGITS)
    await privacy().redactUndo({ undo })
    expect(versions()!.old).toMatch(DIGITS)
    await redact()
    await api().undo({ noteId: id })
    expect(await texts()).toEqual(['bom dia', 'Meu CPF é [CPF].', 'combinado'])
    expect(JSON.stringify(versions())).not.toMatch(DIGITS)
  })
  it('is not read again from the sound, not even after the whole transcript was deleted', async () => {
    const undo = await redact()
    expect(marks()).toEqual([{ a: 6000, b: 12_000 }])
    // the line is still there, so nobody is told that it was deleted
    expect(await api().choices({ noteId: id, language: 'pt' })).toMatchObject({ stays: 1, leftOut: 0 })
    await go()
    expect([sent(0, 5), sent(6, 12), sent(13, 20)]).toEqual([true, false, true])
    expect((await api().compare({ noteId: id })).after.map((l) => l.text)).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'Combinado.'])
    await privacy().redactUndo({ undo })
    expect(marks()).toEqual([])
    await go()
    expect(sent(6, 12)).toBe(true)

    await redact()
    await rec().removeLines({ noteId: id })
    await go()
    expect(sent(6, 12)).toBe(false)
    expect(await texts()).toEqual(['Bom dia.', 'Combinado.'])
  })
  it('stays out when a line deleted before comes back afterwards', async () => {
    t.host.db.run("UPDATE segments SET text = :text WHERE id = 'c'", { text: `repito, ${CPF}` })
    await go()
    const deleted = await rec().removeLines({ noteId: id, ids: ['b'] })
    await redact()
    await rec().undoRemove({ undo: deleted.undo })
    expect(await texts()).toEqual(['bom dia', 'meu CPF é [CPF]', 'repito, [CPF]'])
    expect(JSON.stringify(versions())).not.toMatch(DIGITS)
    await go()
    expect([sent(0, 5), sent(6, 12), sent(13, 20)]).toEqual([true, false, false])
  })
  it('stays out of what a deletion took from the new transcript, when that comes back', async () => {
    says(read(`Bom dia, ${CPF}.`, 0, 5), read('Combinado.', 13, 20))
    await go()
    const deleted = await rec().removeLines({ noteId: id, ids: ['a'] })
    await redact()
    await rec().undoRemove({ undo: deleted.undo })
    expect(JSON.stringify(versions())).not.toMatch(DIGITS)
    await go()
    expect([sent(0, 5), sent(6, 12), sent(13, 20)]).toEqual([false, false, true])
    expect((await api().compare({ noteId: id })).after.map((l) => l.text)).toEqual(['bom dia', 'meu CPF é [CPF]', 'Combinado.'])
  })
  it('stays out of a deleted line when an earlier removal of something else is undone', async () => {
    const PHONE = '(11) 98765-4321', only = async (kind: string) => {
      const { values } = await privacy().redactPreview({ noteId: id, lang: 'pt-BR' })
      return (await privacy().redactApply({ noteId: id, lang: 'pt-BR', values: values.filter((v) => v.kind === kind).map((v) => v.id) })).undo!
    }
    t.host.db.run("UPDATE segments SET text = :text WHERE id IN ('b', 'c')", { text: `CPF ${CPF}, fone ${PHONE}` })
    says(read('Bom dia.', 0, 5), read(`O CPF ${CPF} e o fone ${PHONE}.`, 13, 20))
    await go()
    const deleted = await rec().removeLines({ noteId: id, ids: ['c'] })
    const phone = await only('PHONE')
    await only('CPF')
    await privacy().redactUndo({ undo: phone })
    await rec().undoRemove({ undo: deleted.undo })
    expect(JSON.stringify([await texts(), versions()])).not.toMatch(DIGITS)
    await go()
    expect([sent(6, 12), sent(13, 20)]).toEqual([false, false])
  })
  it('comes back to a deleted line when its own removal is undone', async () => {
    t.host.db.run("UPDATE segments SET text = :text WHERE id = 'c'", { text: `repito, ${CPF}` })
    const deleted = await rec().removeLines({ noteId: id, ids: ['c'] })
    await privacy().redactUndo({ undo: await redact() })
    await rec().undoRemove({ undo: deleted.undo })
    expect(await texts()).toEqual(['bom dia', `meu CPF é ${CPF}`, `repito, ${CPF}`])
  })
  it('stays out of what is being read at that moment, and is not read there again', async () => {
    const finish = await reading(read('Bom dia.', 0, 5), read(`Meu CPF é ${CPF}.`, 6, 12), read(`Combinado, ${CPF}.`, 13, 20))
    const undo = await redact()
    await finish()
    expect(versions()!.read).not.toMatch(DIGITS)
    expect((await api().compare({ noteId: id })).after.map((l) => l.text)).toEqual(['Bom dia.', 'meu CPF é [CPF]', 'combinado'])
    says(read('Bom dia.', 0, 5))
    await go()
    expect([sent(0, 5), sent(6, 12), sent(13, 20)]).toEqual([true, false, false])
    await privacy().redactUndo({ undo })
    expect(marks()).toEqual([])
  })
  it('is never written down again when new transcripts are to be kept without it', async () => {
    t.host.settings.set('privacy.redactTranscripts', true)
    await go()
    expect(versions()!.read).not.toMatch(DIGITS)
    await api().accept({ noteId: id })
    expect(await texts()).toEqual(['Bom dia.', 'Meu CPF é [CPF].', 'Combinado.'])
  })
})
