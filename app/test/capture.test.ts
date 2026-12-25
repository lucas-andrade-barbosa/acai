import { describe, expect, it, vi } from 'vitest'
import { captureContract } from '@shared/contracts/capture'
import { notesContract } from '@shared/contracts/notes'
import { recordingContract } from '@shared/contracts/recording'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { defineModule, type Ctx } from '@main/core/module'
import type { FakeSource } from '@main/modules/recording/fake'
import { loudness, SilenceWatch } from '@main/modules/recording/level'
import { testHost } from './helpers'

const tone = (peak: number, n = 1600) => Int16Array.from({ length: n }, (_, i) => Math.round(peak * Math.sin(i / 5)))

describe('levels', () => {
  it('silence is nothing, quiet speech still shows and full scale is full', () => {
    expect(loudness(new Int16Array(1600))).toBe(0)
    expect(loudness(new Int16Array(0))).toBe(0)
    expect(loudness(tone(300))).toBeGreaterThan(0.2)
    expect(loudness(tone(300))).toBeLessThan(loudness(tone(6000)))
    expect(loudness(tone(32767))).toBe(1)
  })
})
describe('a muted microphone', () => {
  it('is told once after a while and once when sound is back', () => {
    const watch = new SilenceWatch(500)
    const heard = [...Array<Int16Array>(8).fill(new Int16Array(1600)), tone(20), tone(20)].map((p) => watch.hear(p))
    expect(heard).toEqual([null, null, null, null, true, null, null, null, false, null])
  })
  it('is not confused with a quiet room', () => {
    const watch = new SilenceWatch(200)
    expect(Array.from({ length: 20 }, () => watch.hear(tone(3)))).toEqual(Array(20).fill(null))
  })
})
describe('the sound test', () => {
  it('ends when it is turned off at once, and gives way to a recording', async () => {
    const t = testHost([notes, recording]), count = (channel: string) => t.sent.filter((s) => s.channel === `capture:${channel}`).length
    try {
      await t.host.start()
      const c = t.client(captureContract), rec = t.client(recordingContract), note = await t.client(notesContract).create({})
      await Promise.all([c.test({ on: true }), c.test({ on: false })])
      expect(count('testEnded')).toBe(1)
      const before = count('testLevels')
      await new Promise((done) => setTimeout(done, 300))
      expect(count('testLevels')).toBe(before)
      await c.test({ on: true })
      await vi.waitFor(() => expect(count('testLevels')).toBeGreaterThan(before))
      await rec.start({ noteId: note.id })
      expect(count('testEnded')).toBe(2)
      await expect(c.test({ on: true })).rejects.toMatchObject({ code: 'capture_busy' })
      await rec.stop()
    } finally { await t.dispose() }
  })
  it('gives way to a recording that another feature starts', async () => {
    let use!: Ctx['use']
    const t = testHost([notes, recording, defineModule({ id: 'other', setup(ctx) { use = ctx.use } })])
    try {
      await t.host.start()
      const note = use('notes').create()
      await t.client(captureContract).test({ on: true })
      await use('recording').start(note.id)
      expect(t.sent.filter((s) => s.channel === 'capture:testEnded')).toHaveLength(1)
      expect(use('recording').state().state).toBe('recording')
      await use('recording').stop('user')
    } finally { await t.dispose() }
  })
  it('tells what goes wrong while it runs, and why it ended', async () => {
    const t = testHost([notes, recording])
    try {
      await t.host.start()
      const sound = (globalThis as unknown as { acaiSound: FakeSource }).acaiSound, sent = (name: string) => t.sent.filter((s) => s.channel === `capture:${name}`).map((s) => s.payload)
      await t.client(captureContract).test({ on: true })
      sound.report('mic', 'mic_lost'); sound.report('system', 'system_busy'); sound.report('mic', null)
      expect(sent('testFaults')).toEqual([{ mic: 'lost', system: null }, { mic: 'lost', system: 'busy' }, { mic: null, system: 'busy' }])
      sound.end('mic_stopped')
      await vi.waitFor(() => expect(sent('testEnded')).toEqual([{ code: 'mic_stopped' }]))
    } finally { await t.dispose() }
  })
})
