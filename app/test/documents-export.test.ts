import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Parts } from '@shared/contracts/documents'
import { documentsContract } from '@shared/contracts/documents'
import documents from '@main/modules/documents'
import notesModule from '@main/modules/notes'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import { defineModule } from '@main/core/module'
import { ZipReader } from '@main/modules/transfer/zip'
import { testHost } from './helpers'

const win = vi.hoisted(() => ({ file: '', folder: '', clip: [] as Record<string, string>[], full: false }))
vi.mock('electron', () => ({
  app: { getPath: () => win.folder }, shell: {},
  BrowserWindow: { getAllWindows: () => [] },
  clipboard: { writeText: async () => {}, write: async (items: { data: Record<string, string> }[]) => { win.clip.push(items[0]!.data) } },
  ClipboardItem: class { constructor(public data: Record<string, string>) {} },
  dialog: { showSaveDialog: async () => ({ filePath: win.file }), showOpenDialog: async () => ({ filePaths: [win.folder] }) },
}))
// a disk that fills up leaves part of a file behind
vi.mock('node:fs/promises', async (actual) => {
  const fs = await actual<typeof import('node:fs/promises')>()
  return { ...fs, writeFile: async (...a: Parameters<typeof fs.writeFile>) => {
    if (!win.full) return fs.writeFile(...a)
    await fs.writeFile(a[0], 'half', a[2])
    throw Object.assign(new Error(`ENOSPC: no space left, write '${String(a[0])}'`), { code: 'ENOSPC' })
  } }
})

const attachments = defineModule({ id: 'attachment-rows', migrations: RECORDING_MIGRATIONS, setup() {} })
const PARTS: Parts = { userNotes: true, aiNotes: true, people: true, transcript: false }
let t: ReturnType<typeof testHost>
beforeEach(() => { t = testHost([notesModule, attachments, documents]); win.folder = t.dir; win.full = false; win.clip = [] })
afterEach(() => t.dispose())
const notes = () => t.host.ctx('test').use('notes')
const api = () => t.client(documentsContract)
const note = (title: string, text = 'texto') => {
  const id = notes().create({ title }).id
  notes().update(id, { userDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } })
  return id
}
const out = (name: string) => join(t.dir, name)

describe('writing files', () => {
  it('leaves what was there when the disk fills, and says so without the path', async () => {
    const id = note('a')
    for (const format of ['docx', 'md', 'txt'] as const) {
      win.file = out(`a.${format}`)
      writeFileSync(win.file, 'o que já estava')
      win.full = true
      const failed = await api().export({ ids: [id], format, parts: PARTS }).then(() => null, (e: { code: string; message: string }) => e)
      expect(failed).toMatchObject({ code: 'disk_full' })
      expect(failed!.message).not.toContain(t.dir)
      expect(readFileSync(win.file, 'utf8')).toBe('o que já estava')
      win.full = false
    }
    expect(readdirSync(t.dir).filter((f) => f.endsWith('.part'))).toEqual([])
  })
  it('says when the folder is gone or the place cannot be written', async () => {
    const id = note('a')
    win.file = out('gone/a.md')
    await expect(api().export({ ids: [id], format: 'md', parts: PARTS })).rejects.toMatchObject({ code: 'folder_gone', message: 'The folder is no longer there.' })
    win.file = out('taken.md')
    mkdirSync(win.file)
    await expect(api().export({ ids: [id], format: 'md', parts: PARTS })).rejects.toMatchObject({ code: 'file_blocked' })
  })
  it('writes text and subtitles', async () => {
    const id = note('Semanal')
    t.host.ctx('test').db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES ('s', :id, 'mic', 'Ana', 1000, 2000, 'olá')", { id })
    for (const [format, expected] of [['txt', 'Semanal'], ['vtt', '<v Ana>olá'], ['srt', 'Ana: olá']] as const) {
      win.file = out(`s.${format}`)
      await api().export({ ids: [id], format, parts: PARTS })
      expect(readFileSync(win.file, 'utf8')).toContain(expected)
    }
    await expect(api().export({ ids: [note('sem')], format: 'vtt', parts: PARTS })).rejects.toMatchObject({ code: 'no_transcript' })
    expect(await api().info({ id })).toEqual({ transcript: true })
  })
  it('keeps redacted lines and those that only repeat the other side out of every format', async () => {
    const id = note('Semanal')
    for (const [key, text, hidden, redacted] of [['ok', 'fica', 0, 0], ['eco', 'repetida', 1, 0], ['tarja', 'tarjada', 0, 1]] as const) {
      t.host.ctx('test').db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, hidden, redacted) VALUES (:key, :id, 'mic', 1000, 2000, :text, :hidden, :redacted)", { key, id, text, hidden, redacted })
    }
    for (const format of ['md', 'txt', 'vtt', 'srt', 'docx'] as const) {
      win.file = out(`r.${format}`)
      await api().export({ ids: [id], format, parts: { ...PARTS, transcript: true } })
      const text = format === 'docx' ? ZipReader.open(win.file).entries.filter((e) => e.name.endsWith('.xml')).map((e) => ZipReader.open(win.file).read(e).toString()).join('') : readFileSync(win.file, 'utf8')
      expect(text, format).toContain('fica')
      expect(text, format).not.toMatch(/repetida|tarjada/)
    }
  })
  it('gives a single Markdown file what the app needs to know the note again', async () => {
    const id = note('Semanal')
    win.file = out('s.md')
    await api().export({ ids: [id], format: 'md', parts: PARTS })
    expect(readFileSync(win.file, 'utf8')).toMatch(new RegExp(`^---\\ntitle: "Semanal"\\ndate: ".+"\\nacai_id: "${id}"\\n---\\n\\n# Semanal`))
  })
  it('copies plain text that still shows the list', async () => {
    const id = notes().create({ title: 'a' }).id
    notes().update(id, { userDoc: { type: 'doc', content: [{ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'feito' }] }] }] }] } })
    await api().copy({ id, as: 'rich', parts: PARTS })
    expect(win.clip[0]!['text/plain']).toContain('- [x] feito')
  })
})

describe('many notes', () => {
  it('refuses more than 500 with a reason of its own', async () => {
    await expect(api().export({ ids: Array.from({ length: 501 }, () => 'x'), format: 'md', parts: PARTS })).rejects.toMatchObject({ code: 'too_many_notes' })
  })
  it('says how far it got when asked to stop', async () => {
    const ids = [note('um'), note('dois'), note('três')]
    win.folder = out('muitas')
    mkdirSync(win.folder)
    const send = t.sent.push.bind(t.sent)
    t.sent.push = (...e) => { if (JSON.stringify(e).includes('exportProgress')) void api().stopExport(); return send(...e) }
    expect(await api().export({ ids, format: 'md', parts: PARTS })).toMatchObject({ files: 1, total: 3 })
    expect(readdirSync(win.folder)).toHaveLength(1)
  })
  it('says how far it got when it breaks off', async () => {
    const ids = [note('um'), note('dois')]
    win.folder = out('quebra')
    mkdirSync(win.folder)
    const send = t.sent.push.bind(t.sent)
    t.sent.push = (...e) => { if (JSON.stringify(e).includes('exportProgress')) win.full = true; return send(...e) }
    expect(await api().export({ ids, format: 'md', parts: PARTS })).toMatchObject({ files: 1, total: 2, failed: 'disk_full' })
    expect(readdirSync(win.folder)).toHaveLength(1)
    expect(existsSync(win.folder)).toBe(true)
  })
})
