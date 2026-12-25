import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/contract'
import { attachmentsContract, MAX_ATTACHMENT_BYTES } from '@shared/contracts/attachments'
import attachmentsModule from '@main/modules/attachments'
import { asksFirst, plainName } from '@main/modules/attachments/open'
import { Attachments, migrations } from '@main/modules/attachments/service'
import { unusedFiles, versionOf } from '@main/modules/attachments/unused'
import notesModule from '@main/modules/notes'
import { testHost } from './helpers'
import { FOLDER_LINKS, makeLink } from './links'

/** A disk that fills up in the middle of a file, and what would be opened: no program is started. */
const { disk, seen, half } = vi.hoisted(() => {
  const disk = { full: false }
  return { disk, seen: [] as string[], half: (write: () => void) => { write(); if (disk.full) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }) } }
})
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>()
  return { ...fs,
    writeFileSync: (...a: Parameters<typeof fs.writeFileSync>) => half(() => fs.writeFileSync(a[0], disk.full ? 'meio' : a[1], a[2])),
    copyFileSync: (from: string, to: string) => half(() => { if (disk.full) fs.writeFileSync(to, 'meio'); else fs.copyFileSync(from, to) }) }
})
vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>()
  return { ...fs, copyFile: async (from: string, to: string) => { half(() => {}); await fs.copyFile(from, to) } }
})
vi.mock('electron', () => ({
  app: { getPath: () => '' }, BrowserWindow: { getAllWindows: () => [] }, dialog: {},
  protocol: { registerSchemesAsPrivileged() {}, handle() {} }, shell: { openPath: async (path: string) => { seen.push(path); return '' } },
}))

let t: ReturnType<typeof testHost>, files: Attachments
beforeEach(() => { t = testHost([notesModule]); const ctx = t.host.ctx('attachments'); ctx.db.migrate(migrations); files = new Attachments(ctx.db, ctx.paths.attachments, () => {}) })
afterEach(() => { disk.full = false; vi.unstubAllEnvs(); return t.dispose() })
const png = { name: '../../fora.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]), kind: 'image' as const }

it('stores a file under its note, whatever its name says, and removes it', () => {
  const note = t.host.ctx('test').use('notes').create({})
  const a = files.add(note.id, png)
  expect(a.path.startsWith(t.dir)).toBe(true)
  expect(a.path).toMatch(/\.png$/)
  expect([...readFileSync(a.path)]).toEqual([1, 2, 3])
  expect(files.list(note.id)).toHaveLength(1)
  files.remove(a.id)
  expect(existsSync(a.path)).toBe(false)
  expect(() => files.get(a.id)).toThrow()
})
it('refuses big files and unknown notes, and forgets the files of a deleted note', () => {
  const note = t.host.ctx('test').use('notes').create({})
  expect(() => files.add(note.id, { ...png, data: new Uint8Array(MAX_ATTACHMENT_BYTES + 1) })).toThrow(expect.objectContaining({ code: 'attachment_too_big' }))
  expect(() => files.add('nada', png)).toThrow(expect.objectContaining({ code: 'note_not_found' }))
  const a = files.add(note.id, png)
  remove(note.id)
  expect(existsSync(a.path)).toBe(false)
})
it.each(FOLDER_LINKS)('removes a link put where the files of a note go, and nothing it leads to (%s)', (kind) => {
  const outside = join(t.dir, 'outside'), theirs = join(outside, 'relatorio-final.pdf')
  mkdirSync(outside); writeFileSync(theirs, 'x')
  const note = notes().create({}), folder = join(t.host.ctx('test').paths.attachments, note.id)
  mkdirSync(join(folder, '..'), { recursive: true }); makeLink(kind, outside, folder)
  remove(note.id)
  expect(existsSync(folder)).toBe(false)
  // the same among the copies made to be opened
  const copies = join(t.host.ctx('test').paths.attachments, '.opened')
  mkdirSync(copies); makeLink(kind, outside, join(copies, 'a-link'))
  files.sweep()
  expect(readdirSync(copies)).toEqual([])
  // and in the place of their folder
  rmdirSync(copies); makeLink(kind, outside, copies)
  files.sweep()
  expect(existsSync(copies)).toBe(false)
  expect(existsSync(theirs)).toBe(true)
})
const notes = () => t.host.ctx('test').use('notes')
const remove = (id: string) => { notes().trash([id]); notes().destroy([id]); files.forget(id) }
const show = (id: string, attachment: string) => { notes().update(id, { userDoc: { type: 'doc', content: [{ type: 'image', attrs: { src: `acai-file://attachment/${attachment}` } }] } }); files.track(id) }

it('keeps an image that another note shows when its first note is deleted', () => {
  const first = notes().create({}), second = notes().create({}), third = notes().create({})
  const a = files.add(first.id, png), alone = files.add(first.id, png)
  show(first.id, a.id); show(second.id, a.id); show(third.id, a.id)
  notes().trash([second.id])
  remove(first.id)
  expect(files.get(a.id).noteId).toBe(third.id)
  expect(existsSync(files.get(a.id).path)).toBe(true)
  expect(existsSync(alone.path)).toBe(false)
  notes().update(third.id, { userDoc: { type: 'doc', content: [] } }); files.track(third.id)
  remove(third.id)
  expect(files.get(a.id).noteId).toBe(second.id)
  remove(second.id)
  expect(() => files.get(a.id)).toThrow()
  expect(files.sweep()).toBe(1)
  expect(existsSync(a.path)).toBe(false)
})
it('sweeps files left behind, and nothing else', () => {
  const note = notes().create({}), a = files.add(note.id, png)
  const left = join(t.dir, 'attachments', 'nota-apagada')
  mkdirSync(left, { recursive: true })
  writeFileSync(join(left, 'c7f2b0aa-0000-4000-8000-000000000000.png'), 'x')
  expect(files.sweep()).toBe(1)
  expect(existsSync(left)).toBe(false)
  expect(existsSync(a.path)).toBe(true)
})

const pdf = { name: 'Contrato.pdf', mime: 'application/pdf', data: new Uint8Array([4, 5, 6]), kind: 'file' as const }
it('opens a read-only copy with the name the person knows, and lets go of it with the file, the note or the next start', () => {
  const note = notes().create({}), a = files.add(note.id, pdf), b = files.add(note.id, { ...pdf, name: 'Ata.pdf' })
  const copy = files.copyToOpen(a.id), other = files.copyToOpen(b.id)
  expect(basename(copy)).toBe('Contrato.pdf')
  expect([...readFileSync(copy)]).toEqual([4, 5, 6])
  expect(() => writeFileSync(copy, 'x')).toThrow()
  if (process.platform === 'win32') expect(readFileSync(`${copy}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3')
  expect(files.copyToOpen(a.id)).toBe(copy)
  files.remove(a.id)
  expect([existsSync(copy), existsSync(other)]).toEqual([false, true])
  remove(note.id)
  expect(existsSync(other)).toBe(false)
  const again = files.add(notes().create({}).id, pdf), kept = files.copyToOpen(again.id)
  files.sweep()
  expect([existsSync(kept), existsSync(again.path)]).toEqual([false, true])
})
it('keeps the real ending of a name in sight', () => {
  expect(plainName('nota\u202Efdp.exe')).toBe('notafdp.exe')
  expect(plainName('C:\\pasta/relatório: final?.pdf. ')).toBe('C pasta relatório final.pdf')
  expect(plainName(`${'a'.repeat(250)}.docx`)).toMatch(/^a{120}\.docx$/)
  expect(plainName('CON.txt')).toBe('_CON.txt')
  expect(plainName('...')).toBe('arquivo')
  expect(files.add(notes().create({}).id, { ...pdf, name: 'conta\u202Efdp.exe' }).name).toBe('contafdp.exe')
})
it('opens at once only the kinds known as harmless, and names every other one', () => {
  for (const name of ['a.pdf', 'a.PDF', 'a.docx', 'a.xlsx', 'a.pptx', 'a.txt', 'a.csv', 'a.png', 'a.jpeg', 'a.mp3', 'a.mp4', 'a.exe.pdf']) expect(asksFirst(name), name).toBeNull()
  for (const name of ['a.exe', 'a.EXE', 'a.exe.', 'a.exe ', 'a.pdf.lnk', 'planilha.xlsm', 'a.ps1', 'nota\u202Efdp.scr', 'a.url', 'a.iso', 'a.ex\u200Be',
    // shown by programs that also run what is inside, or not known to this app
    'a.html', 'a.svg', 'a.xlsb', 'a.doc', 'a.xls', 'a.ppt', 'a.rtf', 'a.msu', 'a.wsb', 'a.zip', 'a.docm', 'a.inventado', 'a.\u0440df']) expect(asksFirst(name), name).toMatch(/^\../)
  expect(asksFirst('a.XLSB')).toBe('.xlsb')
  for (const name of ['exe', 'LEIAME', '...', '']) expect(asksFirst(name), name).toBe('')
  vi.stubEnv('PATHEXT', '.EXE;.TXT')
  expect([asksFirst('a.txt'), asksFirst('a.pdf')]).toEqual(['.txt', null])
})

it('a file that does not fit on the disk leaves nothing behind and says so', async () => {
  const note = notes().create({}), a = files.add(note.id, pdf), folder = join(t.dir, 'attachments', note.id), before = readdirSync(folder)
  const full = expect.objectContaining({ code: 'disk_full' })
  disk.full = true
  expect(() => files.add(note.id, pdf)).toThrow(full)
  expect(readdirSync(folder)).toEqual(before)
  expect(files.list(note.id)).toHaveLength(1)
  // half a copy is not opened the next time
  expect(() => files.copyToOpen(a.id)).toThrow(full)
  await expect(files.saveTo(a.id, join(t.dir, 'copia.pdf'))).rejects.toEqual(full)
  disk.full = false
  expect([...readFileSync(files.copyToOpen(a.id))]).toEqual([4, 5, 6])
})
it('a file that cannot be listed is not left on the disk', () => {
  const note = notes().create({}), hold = t.host.db.hold(new AppError('restoring', 'wait'))
  expect(() => files.add(note.id, pdf)).toThrow(expect.objectContaining({ code: 'restoring' }))
  hold.release()
  expect(readdirSync(join(t.dir, 'attachments', note.id))).toEqual([])
})
it('says that a stored file is gone, and that a copy cannot go where it was asked', async () => {
  const a = files.add(notes().create({}).id, pdf)
  await expect(files.saveTo(a.id, join(t.dir, 'sem', 'pasta.pdf'))).rejects.toMatchObject({ code: 'folder_gone' })
  await files.saveTo(a.id, join(t.dir, 'copia.pdf'))
  expect([...readFileSync(join(t.dir, 'copia.pdf'))]).toEqual([4, 5, 6])
  rmSync(a.path)
  const gone = expect.objectContaining({ code: 'attachment_not_found' })
  expect(() => files.copyToOpen(a.id)).toThrow(gone)
  await expect(files.saveTo(a.id, join(t.dir, 'outra.pdf'))).rejects.toEqual(gone)
})
it('lets go of the copy even when the stored file cannot be deleted yet', () => {
  const a = files.add(notes().create({}).id, pdf), copy = files.copyToOpen(a.id)
  // stands in for a file another program holds
  rmSync(a.path); mkdirSync(join(a.path, 'preso'), { recursive: true })
  files.remove(a.id)
  expect(existsSync(copy)).toBe(false)
  expect(files.list(a.noteId)).toEqual([])
})
it('gives an older copy its protections again', () => {
  const a = files.add(notes().create({}).id, pdf), copy = files.copyToOpen(a.id)
  chmodSync(copy, 0o666)
  if (process.platform === 'win32') writeFileSync(`${copy}:Zone.Identifier`, '')
  expect(files.copyToOpen(a.id)).toBe(copy)
  expect(() => writeFileSync(copy, 'x')).toThrow()
  if (process.platform === 'win32') expect(readFileSync(`${copy}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3')
})
it('cleans the name of a file that came from a backup or an import', () => {
  const a = files.add(notes().create({}).id, pdf)
  t.host.db.run('UPDATE attachments SET name = :name WHERE id = :id', { id: a.id, name: 'conta\u202Efdp.exe' })
  expect(files.list(a.noteId)[0]!.name).toBe('contafdp.exe')
})

describe('opening from the note', () => {
  let app: ReturnType<typeof testHost>
  beforeEach(() => { app = testHost([notesModule, attachmentsModule]); seen.length = 0 })
  afterEach(() => app.dispose())
  const api = () => app.client(attachmentsContract)
  const add = (name: string) => api().add({ noteId: app.host.ctx('test').use('notes').create({}).id, name, mime: '', data: new Uint8Array([1]) })

  it('hands nothing to Windows before the yes, whatever the kind', async () => {
    const page = await add('proposta.html'), plain = await add('LEIAME'), contract = await add('Contrato.pdf')
    expect(await api().open({ id: page.id })).toEqual({ opened: false, asks: '.html' })
    expect(await api().open({ id: plain.id })).toEqual({ opened: false, asks: '' })
    expect(seen).toEqual([])
    expect(await api().open({ id: contract.id })).toEqual({ opened: true })
    expect(await api().open({ id: plain.id, sure: true })).toEqual({ opened: true })
    expect(seen.map((p) => basename(p))).toEqual(['Contrato.pdf', 'LEIAME'])
  })
  it('has no copy left after a restore', async () => {
    await api().open({ id: (await add('Contrato.pdf')).id })
    expect(existsSync(seen[0]!)).toBe(true)
    app.host.ctx('test').bus.emit('library.restored', {})
    expect(existsSync(seen[0]!)).toBe(false)
  })
})

describe('a file that no text shows', () => {
  const DAY = 86_400_000
  const now = Date.now()
  const db = () => t.host.db
  const picture = (id: string) => ({ type: 'doc' as const, content: [{ type: 'image', attrs: { src: `acai-file://attachment/${id}` } }] })
  const empty = { type: 'doc' as const, content: [] }
  const clear = (id: string) => { notes().update(id, { userDoc: empty, aiDoc: empty }); files.track(id) }
  const kept = (id: string) => db().get('SELECT 1 FROM attachments WHERE id = :id', { id }) !== undefined
  /** The app starts on each of these days; says how many files went. */
  const starts = async (from: number, to: number) => { let gone = 0; for (let d = from; d <= to; d++) gone += await files.checkUnused(true, now + d * DAY); return gone }

  it('goes after seven days on which it was found so, and only when the app starts', async () => {
    const note = notes().create({}), a = files.add(note.id, png), b = files.add(note.id, png)
    show(note.id, b.id)
    // many starts on one day are one day
    expect(await starts(0, 6) + await files.checkUnused(true, now + 6 * DAY) + await files.checkUnused(true, now + 6 * DAY)).toBe(0)
    // a window left open could still undo
    for (const d of [7, 8, 9]) expect(await files.checkUnused(false, now + d * DAY)).toBe(0)
    expect(existsSync(a.path)).toBe(true)
    expect(await files.checkUnused(true, now + 9 * DAY)).toBe(1)
    expect([existsSync(a.path), kept(a.id), existsSync(b.path), kept(b.id)]).toEqual([false, false, true, true])
    expect(db().all('SELECT * FROM attachment_unused')).toEqual([])
  })

  it('waits again from the start once undo, paste or a page brought it back', async () => {
    const first = notes().create({}), second = notes().create({}), a = files.add(first.id, png)
    const back = { undo: () => { show(first.id, a.id); clear(first.id) }, 'paste elsewhere': () => { show(second.id, a.id); clear(second.id) }, 'on screen': () => files.seen(a.id) }
    let day = 0
    for (const [how, bring] of Object.entries(back)) {
      expect(await starts(day, day + 6), how).toBe(0)
      bring()
      day += 7
    }
    // found in a text by the check itself, also when nothing told of the change
    expect(await starts(day, day + 6)).toBe(0)
    notes().update(second.id, { userDoc: picture(a.id) })
    expect(await starts(day + 7, day + 7)).toBe(0)
    notes().update(second.id, { userDoc: empty })
    expect(await starts(day + 8, day + 14)).toBe(0)
    expect(existsSync(a.path)).toBe(true)
  })

  it('does not go because the clock of the computer jumped', async () => {
    const note = notes().create({}), a = files.add(note.id, png)
    // a year ahead for two days, then right again, then years behind and right again
    for (const d of [0, 1, 2, 365, 366]) expect(await starts(d, d)).toBe(0)
    expect(await starts(5, 10)).toBe(0)
    expect(await starts(-4000, -4000)).toBe(0)
    expect(await starts(11, 16)).toBe(0)
    expect(existsSync(a.path)).toBe(true)
    expect(await starts(17, 17)).toBe(1)
  })

  const uses: Record<string, (note: string, id: string) => void> = {
    'the text of the note': (note, id) => notes().update(note, { userDoc: picture(id) }),
    'the notes of the AI': (note, id) => notes().update(note, { aiDoc: picture(id) }),
    'another note': (_note, id) => notes().update(notes().create({}).id, { userDoc: picture(id) }),
    'a note in the trash': (_note, id) => { const other = notes().create({}).id; notes().update(other, { userDoc: picture(id) }); notes().trash([other]) },
    'its own note in the trash': (note, id) => { notes().update(note, { userDoc: picture(id) }); notes().trash([note]) },
    'an older version': (note, id) => db().run("INSERT INTO note_versions (id, note_id, doc, text, created_at) VALUES ('v', :note, :doc, '', 1)", { note, doc: JSON.stringify(picture(id)) }),
    'the uses kept by other notes': (_note, id) => db().run('INSERT INTO attachment_uses (attachment_id, note_id) VALUES (:id, :other)', { id, other: notes().create({}).id }),
    'a template or whatever a later feature keeps': (_note, id) => db().raw.exec(`CREATE TABLE later_things (n INTEGER, body TEXT); INSERT INTO later_things VALUES (1, 'antes ![x](acai-file://attachment/${id}) depois')`),
    'bytes kept by a later feature': (_note, id) => { db().raw.exec('CREATE TABLE later_bytes (body BLOB)'); db().run('INSERT INTO later_bytes VALUES (:body)', { body: Buffer.from(JSON.stringify(picture(id))) }) },
    'the details of another file': (note, id) => files.add(note, { ...png, kind: 'audio', meta: { cover: id } }),
  }
  it.each(Object.keys(uses))('stays while it is in %s', async (where) => {
    const note = notes().create({}), a = files.add(note.id, png), alone = files.add(note.id, png)
    uses[where]!(note.id, a.id)
    expect(await starts(0, 7)).toBe(1)
    expect([existsSync(a.path), kept(a.id), kept(alone.id)]).toEqual([true, true, false])
  })

  it('never takes what is listed beside the text, even a picture attached as a file, unless its feature says it lives in the text', async () => {
    const note = notes().create({})
    const own = (['audio', 'snapshot', 'file'] as const).map((kind) => files.add(note.id, { ...png, kind }))
    const said = files.add(note.id, { ...png, kind: 'snapshot', meta: { onlyInText: true } })
    expect(await starts(0, 7)).toBe(1)
    expect(own.map((a) => existsSync(a.path) && kept(a.id))).toEqual([true, true, true])
    expect(kept(said.id)).toBe(false)
  })

  it('looks once more right before deleting', async () => {
    const note = notes().create({}), a = files.add(note.id, png), b = files.add(note.id, png)
    await starts(0, 6)
    // shown between the look over the whole library and the deletion of each file
    const all = db().all.bind(db())
    vi.spyOn(db(), 'all').mockImplementation(((sql: string, params?: Record<string, never>) => {
      const rows = all(sql, params)
      if (sql.includes('days > :days')) { notes().update(note.id, { userDoc: picture(a.id) }); files.seen(b.id) }
      return rows
    }) as never)
    expect(await files.checkUnused(true, now + 7 * DAY)).toBe(0)
    vi.restoreAllMocks()
    expect([existsSync(a.path), existsSync(b.path)]).toEqual([true, true])
  })

  /** Runs `then` once, when the rows of a table were read and the next table begins. */
  const after = (table: string, then: () => void) => {
    const each = db().each.bind(db())
    let read = false, done = false
    vi.spyOn(db(), 'each').mockImplementation(((sql: string, params?: Record<string, never>) => {
      if (sql.includes(`FROM "${table}"`)) read = true
      else if (read && !done) { done = true; then() }
      return each(sql, params)
    }) as never)
  }
  it('stays when it is put into a text that was read already', async () => {
    const note = notes().create({}), a = files.add(note.id, png), alone = files.add(note.id, png)
    await starts(0, 6)
    after('notes', () => notes().update(note.id, { userDoc: picture(a.id) }))
    // the library is read again, and the other one goes all the same
    expect(await files.checkUnused(true, now + 7 * DAY)).toBe(1)
    vi.restoreAllMocks()
    expect([kept(a.id), existsSync(a.path), kept(alone.id)]).toEqual([true, true, false])
  })
  it('stays when the rows were numbered again meanwhile, or the library never rests', async () => {
    const note = notes().create({}), a = files.add(note.id, png)
    await starts(0, 6)
    const before = versionOf(db())
    db().raw.exec('VACUUM')
    expect(versionOf(db())).not.toBe(before)
    const each = db().each.bind(db())
    const looks = vi.spyOn(db(), 'each').mockImplementation(((sql: string, params?: Record<string, never>) => { if (sql.includes('FROM "notes"')) notes().update(note.id, { title: 'x' }); return each(sql, params) }) as never)
    expect(await files.checkUnused(true, now + 7 * DAY)).toBe(0)
    // each time it is read again begins without a WHERE; on a slow computer one reading takes more than one slice
    expect(looks.mock.calls.filter(([sql]) => sql.includes('FROM "notes"') && !sql.includes('WHERE'))).toHaveLength(3)
    vi.restoreAllMocks()
    expect(await files.checkUnused(true, now + 7 * DAY)).toBe(1)
    expect(kept(a.id)).toBe(false)
  })

  it('reads long tables in slices, every row of them, and lets the app go on in between', async () => {
    const note = notes().create({}), used = Array.from({ length: 40 }, () => files.add(note.id, png)), alone = files.add(note.id, png)
    db().raw.exec('CREATE TABLE later_pairs (a TEXT, b INTEGER, body TEXT, PRIMARY KEY (a, b)) WITHOUT ROWID; CREATE TABLE later_lines (body TEXT)')
    db().tx(() => {
      const body = 'palavras de uma reunião comprida '.repeat(20)
      for (let i = 0; i < 20_000; i++) {
        const id = used[i / 500]?.id ?? ''
        if (i < 10_000) db().run('INSERT INTO later_pairs VALUES (:a, :b, :body)', { a: `g${i % 7}`, b: i, body: body + id })
        else db().run('INSERT INTO later_lines VALUES (:body)', { body: `${body}x_${used[(i - 10_000) / 500 + 20]?.id ?? ''}-y` })
      }
    })
    const each = vi.spyOn(db(), 'each')
    expect([...await unusedFiles(db())]).toEqual([alone.id])
    for (const table of ['later_pairs', 'later_lines']) expect(each.mock.calls.filter(([sql]) => sql.includes(`FROM "${table}"`)).length, table).toBeGreaterThan(1)
    vi.restoreAllMocks()
  })

  it('stays while a restore holds the library, and waits again after it', async () => {
    const note = notes().create({}), a = files.add(note.id, png)
    await starts(0, 6)
    const hold = db().hold(new Error('restoring'))
    expect(await files.checkUnused(true, now + 7 * DAY)).toBe(0)
    files.seen(a.id)
    hold.release()
    // one that begins while the library is being looked over
    const checking = files.checkUnused(true, now + 7 * DAY), begun = db().hold(new Error('restoring'))
    expect(await checking).toBe(0)
    begun.release()
    files.waitAgain()
    expect(await files.checkUnused(true, now + 7 * DAY)).toBe(0)
    expect(existsSync(a.path)).toBe(true)
  })

  it('stays when the library cannot be read to the end', async () => {
    const note = notes().create({}), a = files.add(note.id, png)
    await starts(0, 6)
    const each = db().each.bind(db())
    vi.spyOn(db(), 'each').mockImplementation(((sql: string, params?: Record<string, never>) => { if (sql.includes('"note_versions"')) throw new Error('disk'); return each(sql, params) }) as never)
    await expect(files.checkUnused(true, now + 7 * DAY)).rejects.toThrow('disk')
    vi.restoreAllMocks()
    expect(existsSync(a.path)).toBe(true)
  })
})
