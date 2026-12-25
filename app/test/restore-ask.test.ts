/** What the person is told before a restore begins. */
import { beforeEach, expect, it, vi } from 'vitest'
import type { ImportJob } from '@shared/contracts/imports'

const app = vi.hoisted(() => {
  const state = { calls: [] as string[], jobs: [] as unknown[], bodies: [] as string[], errors: [] as unknown[], yes: false }
  const answers: Record<string, () => unknown> = {
    'transfer.pickBackup': () => ({ token: 't', name: 'b.zip', createdAt: 0, notes: 2, returns: {} }),
    'imports.list': () => state.jobs,
    'transfer.restore': () => ({ notes: 2, safetyCopy: '' }),
  }
  ;(globalThis as any).window = {
    location: { hash: '' }, addEventListener: () => {},
    acai: { invoke: async (channel: string) => { state.calls.push(channel); return { ok: true, value: answers[channel]?.() } }, on: () => () => {} },
  }
  return state
})
vi.mock('../src/renderer/src/ui', () => ({
  confirm: async (o: { body: string }) => { app.bodies.push(o.body); return app.yes },
  toast: () => {}, toastError: (e: unknown) => { app.errors.push(e) },
}))

const { restoreBackup } = await import('../src/renderer/src/modules/transfer/store')
const { addStrings } = await import('../src/renderer/src/core/i18n')
const { strings } = await import('../src/renderer/src/modules/transfer/strings')
addStrings(strings)

const job = (name: string, state: ImportJob['state'], code: string | null = null) => ({ noteId: name, name, state, code })
beforeEach(() => { Object.assign(app, { calls: [], jobs: [], bodies: [], errors: [], yes: false }) })

it('names the files whose import a restore will stop, and does nothing when the answer is no', async () => {
  app.jobs = [job('longo.mp3', 'writing', 'speech_offline'), job('b.mp3', 'waiting'), job('ruim.mp3', 'failed', 'import_failed'), job('meio.mp3', 'gaps', 'import_gaps')]
  await restoreBackup()
  expect(app.bodies).toHaveLength(1)
  expect(app.bodies[0]).toMatch(/longo\.mp3 (e|and) b\.mp3/)
  expect(app.bodies[0]).not.toMatch(/ruim|meio/)
  expect(app.calls).not.toContain('transfer.restore')
  expect(app.errors).toEqual([])
})
it('says nothing about imports when none is going on', async () => {
  app.jobs = [job('ruim.mp3', 'failed', 'import_failed')]
  app.yes = true
  await restoreBackup()
  expect(app.bodies[0]).not.toMatch(/importação|import of|\.mp3/)
  expect(app.calls).toContain('transfer.restore')
})
