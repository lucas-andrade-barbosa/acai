import { existsSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Attachments } from '@main/modules/attachments/service'
import { testHost } from './helpers'

const page: { open?: (request: { url: string; headers: Headers }) => Promise<Response> } = {}
vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, dialog: {}, net: {}, protocol: { registerSchemesAsPrivileged() {}, handle: (_scheme: string, open: typeof page.open) => { page.open = open } } }))

const DAY = 86_400_000
let t: ReturnType<typeof testHost>, files: Attachments, path: string, id: string
beforeEach(async () => {
  const [{ default: notes }, { default: attachments }] = await Promise.all([import('@main/modules/notes'), import('@main/modules/attachments')])
  t = testHost([notes, attachments])
  files = t.host.ctx('test').use('attachments') as Attachments
  const note = t.host.ctx('test').use('notes').create({});
  ({ id, path } = files.add(note.id, { name: 'x.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]), kind: 'image' }))
  // no text has shown it for a week
  for (let d = 7; d > 0; d--) await files.checkUnused(false, Date.now() - d * DAY)
})
afterEach(async () => { vi.useRealTimers(); await t.dispose() })
const waiting = () => t.host.db.all<{ id: string }>('SELECT attachment_id AS id FROM attachment_unused').map((r) => r.id)

it('removes at the start what no text has shown for long', async () => {
  await t.host.start()
  await vi.waitFor(() => expect(existsSync(path)).toBe(false))
})
it('only looks, once a day, while the app is open', async () => {
  t.host.db.run('DELETE FROM attachment_unused')
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  await t.host.start()
  await vi.waitFor(() => expect(waiting()).toEqual([id]))
  t.host.db.run('UPDATE attachment_unused SET days = 30')
  const look = vi.spyOn(files, 'checkUnused')
  vi.advanceTimersByTime(2 * DAY)
  expect(look.mock.calls).toEqual([[false], [false]])
  await Promise.all(look.mock.results.map((r) => r.value as Promise<number>))
  expect(existsSync(path)).toBe(true)
})
it('starts the wait again when a page shows the file, and after a restore', async () => {
  t.host.db.run('UPDATE attachment_unused SET days = 1')
  const look = vi.spyOn(files, 'checkUnused')
  await t.host.start()
  // nothing waits for the look at the start: it has to be over, or it can count this day after the page showed the file
  await look.mock.results[0]!.value
  await page.open!({ url: `acai-file://attachment/${id}`, headers: new Headers() })
  expect(waiting()).toEqual([])
  await files.checkUnused(false)
  expect(waiting()).toEqual([id])
  t.host.bus.emit('library.restored', {})
  expect(waiting()).toEqual([])
})
it('keeps a file that a page shows while the look is under way, though it was due', async () => {
  t.host.db.run('UPDATE attachment_unused SET days = 1')
  const look = vi.spyOn(files, 'checkUnused')
  await t.host.start()
  await look.mock.results[0]!.value
  t.host.db.run('UPDATE attachment_unused SET days = 30, last_day = last_day - 1')
  const under = files.checkUnused(true)
  await page.open!({ url: `acai-file://attachment/${id}`, headers: new Headers() })
  expect(await under).toBe(0)
  expect(existsSync(path)).toBe(true)
  // it is still in no text, so the wait starts again with this day
  expect(t.host.db.all('SELECT days FROM attachment_unused')).toEqual([{ days: 1 }])
})
