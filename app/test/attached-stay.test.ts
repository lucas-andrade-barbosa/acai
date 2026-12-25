import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachmentsContract } from '@shared/contracts/attachments'
import { transferContract } from '@shared/contracts/transfer'
import attachmentsModule from '@main/modules/attachments'
import type { Attachments } from '@main/modules/attachments/service'
import notesModule from '@main/modules/notes'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import { transferModule } from '@main/modules/transfer'
import { testHost } from './helpers'

vi.mock('electron', () => ({ app: { getPath: () => '' }, BrowserWindow: { getAllWindows: () => [] }, dialog: {}, shell: {}, protocol: { registerSchemesAsPrivileged() {}, handle() {} } }))

const DAY = 86_400_000
function app() {
  const open: string[] = [], save: string[] = []
  const host = testHost([notesModule, { id: 'recording', migrations: RECORDING_MIGRATIONS, setup() {} }, attachmentsModule, transferModule({ open: async () => open.splice(0), save: async () => save.shift() ?? null })])
  const files = host.host.ctx('test').use('attachments') as Attachments
  return { ...host, open, save, files, notes: host.host.ctx('test').use('notes'), api: host.client(transferContract), add: host.client(attachmentsContract).add }
}
let t: ReturnType<typeof app>, other: ReturnType<typeof app>, dir: string
beforeEach(() => { t = app(); other = app(); dir = mkdtempSync(join(tmpdir(), 'acai-stay-')) })
afterEach(async () => { await t.dispose(); await other.dispose(); rmSync(dir, { recursive: true, force: true }) })

const bytes = (text: string) => new Uint8Array(Buffer.from(text))
/** A note with an attached PDF, an attached picture and a picture pasted into its text, as the window asks for each. */
async function seed() {
  const note = t.notes.create({ title: 'Obra' }).id
  await t.add({ noteId: note, name: 'Contrato.pdf', mime: 'application/pdf', data: bytes('pdf'), asFile: true })
  await t.add({ noteId: note, name: 'foto.png', mime: 'image/png', data: bytes('foto'), asFile: true })
  const pasted = await t.add({ noteId: note, name: 'colada.png', mime: 'image/png', data: bytes('colada') })
  const show = (on: boolean) => t.notes.update(note, { userDoc: { type: 'doc', content: on ? [{ type: 'image', attrs: { src: `acai-file://attachment/${pasted.id}` } }] : [] } })
  show(true)
  return { note, show }
}
/** The app starts on eight days in a row, well after anything it could have counted before. */
const days = async (on: typeof t, from = 0) => { let gone = 0; for (let d = from; d <= from + 7; d++) gone += await on.files.checkUnused(true, Date.now() + d * DAY); return gone }
/** what is in the list and on the disk */
const kept = (on: typeof t) => on.host.db.all<{ name: string; path: string }>('SELECT name, path FROM attachments ORDER BY name').filter((f) => existsSync(f.path)).map((f) => [f.name, readFileSync(f.path, 'utf8')])
const ATTACHED = [['Contrato.pdf', 'pdf'], ['foto.png', 'foto']]

it('attached files stay after the seven days, and a pasted picture no longer shown goes', async () => {
  const { show } = await seed()
  expect(await days(t)).toBe(0)
  show(false)
  expect(await days(t, 10)).toBe(1)
  expect(kept(t)).toEqual(ATTACHED)
  expect(await days(t, 20)).toBe(0)
})
it('attached files stay after a restore as well', async () => {
  const { show } = await seed()
  show(false)
  const path = join(dir, 'copia.zip')
  t.save.push(path)
  await t.api.backup({ audio: false })
  // on this computer, over a library that counted the days already, and on another one
  await days(t)
  for (const on of [t, other]) {
    on.open.push(path)
    const found = (await on.api.pickBackup())!
    await on.api.restore({ token: found.token })
    expect(kept(on)).toEqual([...ATTACHED, ['colada.png', 'colada']].sort())
    expect(await days(on, 10)).toBe(1)
    expect(kept(on)).toEqual(ATTACHED)
  }
})
it('attached files that came by import stay, whatever the file they came in says about them', async () => {
  const { note, show } = await seed()
  t.host.db.run(`UPDATE attachments SET meta = '{"onlyInText":true}' WHERE kind = 'file'`)
  const path = join(dir, 'exportado.zip')
  t.save.push(path)
  await t.api.exportAll({ folderId: null, lang: 'pt-BR' })
  other.open.push(path)
  const found = (await other.api.pickImport({ kind: 'files' }))!
  expect(await other.api.runImport({ token: found.token })).toMatchObject({ imported: 1, failed: [] })
  expect(await days(other)).toBe(0)
  other.notes.update(other.notes.list({ limit: 1 })[0]!.id, { userDoc: { type: 'doc', content: [] } })
  expect(await days(other, 10)).toBe(1)
  expect(kept(other)).toEqual(ATTACHED)
  show(false)
  expect(await days(t)).toBe(1)
  expect(t.files.list(note).map((f) => f.name).sort()).toEqual(['Contrato.pdf', 'foto.png'])
})
it('a picture in use by another program does not keep the next one from going, nor its opened copy', async () => {
  const note = t.notes.create({}).id
  const [held, next] = [await t.add({ noteId: note, name: 'a.png', mime: 'image/png', data: bytes('a') }), await t.add({ noteId: note, name: 'b.png', mime: 'image/png', data: bytes('b') })]
  const copies = [t.files.copyToOpen(held.id), t.files.copyToOpen(next.id)]
  // stands in for a file another program holds
  rmSync(held.path); mkdirSync(join(held.path, 'preso'), { recursive: true })
  expect(await days(t)).toBe(2)
  expect([existsSync(next.path), ...copies.map((c) => existsSync(c))]).toEqual([false, false, false])
  expect(t.files.list(note)).toEqual([])
})
