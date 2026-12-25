import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Attachments, migrations } from '@main/modules/attachments/service'
import { Copies } from '@main/modules/documents/service'
import notesModule from '@main/modules/notes'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import { testHost } from './helpers'

/** A disk that has room for some more copies, and what happens while one is being made. */
const disk = vi.hoisted(() => ({ room: Infinity, during: null as (() => void) | null }))
vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>()
  return { ...fs, copyFile: async (from: string, to: string) => {
    if (disk.room-- <= 0) { await fs.writeFile(to, 'meio'); throw Object.assign(new Error(`ENOSPC: no space left, copyfile '${from}'`), { code: 'ENOSPC' }) }
    await fs.copyFile(from, to)
    disk.during?.()
    disk.during = null
  } }
})

let t: ReturnType<typeof testHost>, files: Attachments
beforeEach(() => {
  t = testHost([notesModule, { id: 'recording', migrations: RECORDING_MIGRATIONS, setup() {} }, { id: 'attachments', migrations, setup() {} }])
  const ctx = t.host.ctx('test')
  files = new Attachments(ctx.db, ctx.paths.attachments, () => {})
  ctx.bus.on('note.deleted', ({ id }) => files.forget(id))
})
afterEach(() => { disk.room = Infinity; disk.during = null; return t.dispose() })
const db = () => t.host.ctx('test').db
const notes = () => t.host.ctx('test').use('notes')
const copies = () => new Copies(db(), notes, () => files, () => 'pt-BR')
const attach = (noteId: string, name: string, text = name) => files.add(noteId, { name, mime: 'text/plain', data: Buffer.from(text), kind: 'file', meta: { from: name } })
const attached = (noteId: string) => files.list(noteId).map((f) => [f.name, readFileSync(f.path, 'utf8')])
const forGood = (ids: string[]) => { notes().trash(ids); notes().destroy(ids) }
/** every note, every row and every file, to compare before and after */
const all = () => ({ notes: db().all('SELECT * FROM notes ORDER BY id'), rows: db().all('SELECT * FROM attachments ORDER BY id'), disk: (readdirSync(join(t.dir, 'attachments'), { recursive: true }) as string[]).sort() })
const two = () => {
  const a = notes().create({ title: 'Manhã', createdAt: 1000 }).id, b = notes().create({ title: 'Tarde', createdAt: 2000 }).id
  attach(a, 'Contrato.txt'); attach(b, 'Ata.txt'); attach(b, 'Planta.txt')
  return [a, b] as const
}

it('gives a duplicated note files of its own', async () => {
  const [, from] = two()
  db().run('UPDATE attachments SET created_at = 7')
  const to = (await copies().duplicate(from)).id
  expect(attached(to)).toEqual([['Ata.txt', 'Ata.txt'], ['Planta.txt', 'Planta.txt']])
  expect(files.list(to)[0]).toMatchObject({ mime: 'text/plain', kind: 'file', bytes: 7, createdAt: 7, meta: { from: 'Ata.txt' } })
  files.remove(files.list(to)[0]!.id)
  expect(attached(from)).toHaveLength(2)
  forGood([from])
  expect(attached(to)).toEqual([['Planta.txt', 'Planta.txt']])
  // nothing waits for the next start to be cleaned
  expect(files.sweep()).toBe(0)
})
it('gives a merged note the files of all, which stay when the originals leave the trash', async () => {
  const [a, b] = two()
  const to = (await copies().merge([b, a])).id
  expect(attached(to).map(([name]) => name).sort()).toEqual(['Ata.txt', 'Contrato.txt', 'Planta.txt'])
  // undoing brings the originals back with theirs
  notes().restore([a, b])
  expect([attached(a), attached(b)]).toEqual([[['Contrato.txt', 'Contrato.txt']], [['Ata.txt', 'Ata.txt'], ['Planta.txt', 'Planta.txt']]])
  forGood([a, b])
  expect(attached(to)).toHaveLength(3)
  expect(existsSync(join(t.dir, 'attachments', a))).toBe(false)
})
it('leaves the images of a text to the text', async () => {
  const from = notes().create({ title: 'Obra' }).id
  const image = files.add(from, { name: 'planta.png', mime: 'image/png', data: new Uint8Array([1]), kind: 'image' })
  notes().update(from, { userDoc: { type: 'doc', content: [{ type: 'image', attrs: { src: `acai-file://attachment/${image.id}` } }] } })
  const to = await copies().duplicate(from)
  expect(files.list(to.id)).toEqual([])
  expect(JSON.stringify(to.userDoc)).toContain(image.id)
})
it.each([['duplicated', (_a: string, b: string) => copies().duplicate(b)], ['merged', (a: string, b: string) => copies().merge([a, b])]])('leaves everything as it was when the disk fills up, for notes being %s', async (_what, run) => {
  const [a, b] = two(), before = all()
  disk.room = 1
  await expect(run(a, b)).rejects.toMatchObject({ code: 'disk_full' })
  expect(all()).toEqual(before)
  // with room again it works
  disk.room = Infinity
  await run(a, b)
})
it('leaves everything as it was when a file is missing, and says which', async () => {
  const [a, b] = two()
  rmSync(files.list(b)[1]!.path)
  const before = all()
  await expect(copies().merge([a, b])).rejects.toMatchObject({ code: 'attachment_lost', message: 'Planta.txt' })
  await expect(copies().duplicate(b)).rejects.toMatchObject({ code: 'attachment_lost', message: 'Planta.txt' })
  expect(all()).toEqual(before)
})
it('leaves everything as it was when the originals cannot go to the trash', async () => {
  const [a, b] = two(), before = all()
  db().raw.exec("CREATE TRIGGER stuck BEFORE UPDATE OF trashed_at ON notes BEGIN SELECT RAISE(ABORT, 'stuck'); END")
  await expect(copies().merge([a, b])).rejects.toThrow('stuck')
  expect(all()).toEqual(before)
})
it('takes the files the note has when the copy is made, not when it was asked for', async () => {
  const [, from] = two()
  disk.during = () => { files.remove(files.list(from)[0]!.id); attach(from, 'Nova.txt') }
  const to = (await copies().duplicate(from)).id
  expect(attached(to).map(([name]) => name)).toEqual(['Planta.txt', 'Nova.txt'])
  expect(readdirSync(join(t.dir, 'attachments')).sort()).toEqual(db().all<{ id: string }>('SELECT DISTINCT note_id AS id FROM attachments').map((r) => r.id).sort())
})
it('says a note is gone before copying anything, and cleans what a closed app left', async () => {
  const [a] = two(), before = all()
  await expect(copies().merge([a, 'nada'])).rejects.toMatchObject({ code: 'note_not_found' })
  expect(all()).toEqual(before)
  const waiting = join(t.dir, 'attachments', '1b0a4c1e-0000-4000-8000-000000000000')
  mkdirSync(waiting); writeFileSync(join(waiting, '2c0a4c1e-0000-4000-8000-000000000000.txt'), 'meio')
  expect(files.sweep()).toBe(1)
  expect(all()).toEqual(before)
})
it.each([
  ['duplicated', 'with files still to copy', 2, (_a: string, b: string) => copies().duplicate(b)], ['duplicated', 'after its last file', 1, (_a: string, b: string) => copies().duplicate(b)],
  ['merged', 'with files still to copy', 2, (a: string, b: string) => copies().merge([a, b])], ['merged', 'after the last file', 0, (a: string, b: string) => copies().merge([a, b])],
] as const)('says a note was deleted while being %s, %s, and changes nothing', async (_what, _when, has, run) => {
  const [a, b] = two()
  for (const f of files.list(b).slice(has)) files.remove(f.id)
  let after: unknown
  const rows = () => ({ notes: all().notes, rows: all().rows })
  disk.during = () => { forGood([b]); after = rows() }
  await expect(run(a, b)).rejects.toMatchObject({ code: 'note_deleted_copying' })
  expect(rows()).toEqual(after)
  // the files of the other note, and no copy
  expect(all().disk).toEqual([a, join(a, readdirSync(join(t.dir, 'attachments', a))[0]!)])
})
it('merges the same notes once when asked twice at the same time', async () => {
  const [a, b] = two(), c = notes().create({ title: 'Noite', createdAt: 3000 }).id
  attach(c, 'Foto.txt')
  // the second has a note of its own, which must stay as it is
  const [one, other] = await Promise.allSettled([copies().merge([a, b]), copies().merge([b, c])])
  const done = [one, other].filter((r) => r.status === 'fulfilled'), refused = [one, other].filter((r) => r.status === 'rejected')
  expect([done.length, refused.map((r) => (r.reason as { code: string }).code)]).toEqual([1, ['note_trashed_merging']])
  const merged = done[0]!.value.id, left = one.status === 'fulfilled' ? c : a
  expect(db().all<{ id: string }>('SELECT id FROM notes WHERE trashed_at IS NULL').map((r) => r.id).sort()).toEqual([left, merged].sort())
  expect(attached(left)).toHaveLength(1)
  // no copy of the one that was refused stays behind
  expect(files.sweep()).toBe(0)
  expect(readdirSync(join(t.dir, 'attachments')).sort()).toEqual([a, b, c, merged].sort())
  // asked once more, it is refused before any file is copied
  disk.room = 0
  await expect(copies().merge([b, a])).rejects.toMatchObject({ code: 'note_trashed_merging' })
  disk.room = Infinity
  // brought back, they can be merged again
  notes().restore([a, b])
  await copies().merge([a, b])
})
it('does not merge a note that went to the trash meanwhile', async () => {
  const [a, b] = two()
  let after: ReturnType<typeof all>['notes'] | undefined
  disk.during = () => { notes().trash([b]); after = all().notes }
  await expect(copies().merge([a, b])).rejects.toMatchObject({ code: 'note_trashed_merging' })
  expect(all().notes).toEqual(after)
  expect(files.sweep()).toBe(0)
})
