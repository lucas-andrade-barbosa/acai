import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notesContract } from '@shared/contracts/notes'
import { transferContract, type CsvMapping, type ImportPreview } from '@shared/contracts/transfer'
import { markdownToDoc } from '@shared/doc'
import type { MainModule } from '@main/core/module'
import { apiModule } from '@main/modules/api'
import notesModule from '@main/modules/notes'
import recordingModule from '@main/modules/recording'
import { recordingContract } from '@shared/contracts/recording'
import { transferModule, type Pickers } from '@main/modules/transfer'
import { autoBackup, recoverRestore, swapIn } from '@main/modules/transfer/backup'
import { guessMapping, parseCsv } from '@main/modules/transfer/csv'
import { noteIds } from '@main/modules/transfer/export'
import { parsePerson, scan } from '@main/modules/transfer/import'
import { parseCues, parseTranscriptText, toSrt, toVtt } from '@main/modules/transfer/subtitles'
import { dateFromName, dateOrderOf, decodeText, parseDate, splitFrontMatter, tidyMarkdown } from '@main/modules/transfer/text'
import { CP850, ZipReader, ZipWriter } from '@main/modules/transfer/zip'
import { strings } from '../src/renderer/src/modules/transfer/strings'
import { looksLikeTranscript } from '@shared/looks-like-transcript'
import { SAMPLE } from '@main/modules/notes/sample'
import { testHost } from './helpers'
import profileModule from '@main/modules/profile'
import calendarModule from '@main/modules/calendar'

/** Answers the next dialog with whatever the test put in the queue. */
function fakePickers() {
  const open: string[][] = [], save: (string | null)[] = []
  const pickers: Pickers = { open: async () => open.shift() ?? [], save: async () => save.shift() ?? null }
  return { pickers, open, save }
}
function app(...more: MainModule[]) {
  const dialogs = fakePickers()
  const host = testHost([notesModule, recordingModule, profileModule, transferModule(dialogs.pickers), ...more])
  const service = host.host.ctx('test').use('notes')
  return { ...host, dialogs, service, api: host.client(transferContract), notes: host.client(notesContract) }
}

let t: ReturnType<typeof app>
let dir: string
beforeEach(() => { t = app(); dir = mkdtempSync(join(tmpdir(), 'acai-transfer-')) })
afterEach(async () => { await t.dispose(); rmSync(dir, { recursive: true, force: true }) })

const put = (name: string, content: string | Buffer): string => {
  const path = join(dir, name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
  return path
}
const zipOf = (name: string, files: Record<string, string>): string => {
  const path = join(dir, name)
  const zip = new ZipWriter(path)
  for (const [file, content] of Object.entries(files)) zip.add(file, content)
  zip.finish()
  return path
}
const importPaths = async (on: ReturnType<typeof app>, paths: string[], choices?: (p: ImportPreview) => Record<string, { include: boolean; mapping: CsvMapping; dateOrder: 'dmy' | 'mdy' }>) => {
  on.dialogs.open.push(paths)
  const preview = (await on.api.pickImport({ kind: 'files' }))!
  return { preview, result: await on.api.runImport({ token: preview.token, ...(choices ? { csv: choices(preview) } : {}) }) }
}
const all = (on: ReturnType<typeof app> = t) => on.service.list({ limit: 200 }).map((n) => on.service.get(n.id))
const segments = (noteId: string, on: ReturnType<typeof app> = t) =>
  on.host.db.all<{ speaker: string | null; start_ms: number; end_ms: number; text: string; source: string }>('SELECT * FROM segments WHERE note_id = :noteId ORDER BY start_ms, rowid', { noteId })
const folderNames = (on: ReturnType<typeof app> = t) => {
  const folders = on.service.folders()
  const path = (id: string): string => { const f = folders.find((x) => x.id === id)!; return f.parentId ? `${path(f.parentId)}/${f.name}` : f.name }
  return folders.map((f) => path(f.id)).sort()
}

describe('zip', () => {
  it('reads back what it writes, with accents and large-file fields', async () => {
    for (const limit of [undefined, 64]) {
      const path = join(dir, `${limit ?? 'plain'}.zip`)
      const zip = new ZipWriter(path, limit)
      zip.add('notas/Reunião.md', 'olá '.repeat(100))
      await zip.addStream('dados.bin', [Buffer.alloc(3000, 7), Buffer.from('fim')], { compress: false, sizeHint: 3003 })
      zip.finish()
      const read = ZipReader.open(path)
      expect(read.entries.map((e) => [e.name, e.size])).toEqual([['notas/Reunião.md', 500], ['dados.bin', 3003]])
      expect(read.read(read.find('notas/Reunião.md')!).toString()).toBe('olá '.repeat(100))
      await read.extract(read.find('dados.bin')!, join(dir, 'out.bin'))
      expect(readFileSync(join(dir, 'out.bin')).length).toBe(3003)
    }
  })
  it('refuses names that leave the folder and entries larger than they say', () => {
    expect(() => new ZipWriter(join(dir, 'w.zip')).add('../x', 'x')).toThrow()
    const path = zipOf('slip.zip', { 'AA/evil.md': 'x', 'ok.md': 'y' })
    const bytes = readFileSync(path).toString('latin1').replaceAll('AA/evil.md', '../evil.md')
    const read = ZipReader.open(Buffer.from(bytes, 'latin1'))
    expect([read.entries.map((e) => e.name), read.rejected]).toEqual([['ok.md'], 1])
    expect(() => ZipReader.open(Buffer.from('not a zip'))).toThrow()
    expect(() => ZipReader.open(path, { total: 1 })).toThrow(/too large/)
    // a bomb: declares 4 bytes, inflates to a million
    const bomb = zipOf('bomb.zip', { 'a.txt': 'a'.repeat(1_000_000) })
    const data = readFileSync(bomb)
    const central = data.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))
    data.writeUInt32LE(4, central + 24)
    const lied = ZipReader.open(data)
    expect(() => lied.read(lied.entries[0]!)).toThrow()
  })
  it('knows the DOS code page Windows uses for names', () => {
    expect([...CP850]).toHaveLength(128)
    expect([CP850[0x87 - 128], CP850[0xc6 - 128], CP850[0xe0 - 128]]).toEqual(['ç', 'ã', 'Ó'])
  })
})

describe('reading', () => {
  it('parses quotes, line breaks, BOM and semicolons', () => {
    expect(parseCsv('\uFEFFTítulo;Data;Notas\r\n"Daily; ""time""";05/01/2026;"linha 1\nlinha 2"\r\n\r\n')).toEqual({
      headers: ['Título', 'Data', 'Notas'], rows: [['Daily; "time"', '05/01/2026', 'linha 1\nlinha 2']],
    })
    expect(parseCsv('a,b\n1,"2,3"').rows).toEqual([['1', '2,3']])
    expect(() => parseCsv('a,b\n"open,1')).toThrow()
  })
  it('guesses columns in Portuguese and English', () => {
    expect(guessMapping(['Meeting Title', 'Meeting Date', 'Participants', 'Summary', 'Full Transcript', 'Folder Name'])).toMatchObject(
      { title: 0, date: 1, attendees: 2, summary: 3, transcript: 4, folder: 5, notes: null, tags: null })
    expect(guessMapping(['Data da reunião', 'Título', 'Resumo', 'Minhas anotações', 'Transcrição', 'Pasta', 'Etiquetas', 'Participantes'])).toMatchObject(
      { date: 0, title: 1, summary: 2, notes: 3, transcript: 4, folder: 5, tags: 6, attendees: 7 })
    expect(guessMapping(['x', 'y'])).toMatchObject({ title: null, date: null })
  })
  it('reads dates as they are written, in local time', () => {
    const at = (s: string, order?: 'dmy' | 'mdy') => new Date(parseDate(s, order)!)
    const parts = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]
    expect(parts(at('2026-01-05'))).toEqual([2026, 1, 5, 0, 0])
    expect(parts(at('2026-01-05 14:30'))).toEqual([2026, 1, 5, 14, 30])
    expect(parts(at('05/02/2026 09:15'))).toEqual([2026, 2, 5, 9, 15])
    expect(parts(at('05/02/2026', 'mdy'))).toEqual([2026, 5, 2, 0, 0])
    expect(parts(at('5 de fevereiro de 2026 às 14h05'))).toEqual([2026, 2, 5, 14, 5])
    expect(parts(at('Jan 5, 2026, 3:00 PM'))).toEqual([2026, 1, 5, 15, 0])
    expect(parseDate('2026-01-05T12:00:00Z')).toBe(Date.UTC(2026, 0, 5, 12))
    expect([parseDate('31/02/2026'), parseDate('ontem'), parseDate('')]).toEqual([null, null, null])
    expect([dateOrderOf(['01/02/2026', '13/02/2026']), dateOrderOf(['02/13/2026']), dateOrderOf(['2026-01-01'])]).toEqual(['dmy', 'mdy', null])
    expect(dateFromName('2026-01-05 Daily')!.rest).toBe('Daily')
    expect(new Date(dateFromName('GMT20260105-143000_Recording')!.at).getHours()).toBe(14)
    expect(dateFromName('Plano 2026')).toBeNull()
  })
  it('reads front matter, encodings and people', () => {
    expect(splitFrontMatter('---\ntitle: "A: b"\ntags:\n  - x\n  - y\nPeople: [Ana, "Rui, Jr"]\n---\nbody')).toEqual(
      { data: { title: 'A: b', tags: ['x', 'y'], people: ['Ana', 'Rui, Jr'] }, body: 'body' })
    expect(splitFrontMatter('--- no\ntext').data).toEqual({})
    expect(decodeText(Buffer.from([0x52, 0x65, 0x75, 0x6e, 0x69, 0xe3, 0x6f]))).toBe('Reunião')
    expect(decodeText(Buffer.from('\uFEFFa\r\nb\u2028c', 'utf16le'))).toBe('a\nb\nc')
    expect(parsePerson('Ana Souza <ana@acme.com>')).toEqual({ name: 'Ana Souza', email: 'ana@acme.com' })
    expect(parsePerson('rui@acme.com')).toEqual({ name: '', email: 'rui@acme.com' })
    expect(parsePerson('Rui')).toEqual({ name: 'Rui', email: null })
  })
  it('drops comments outside code only, and never swallows the rest of a note', () => {
    const md = ['a <!-- some --> b', '<!-- whole', 'block -->', '```html', '<!-- kept -->', '![[kept]]', '```', 'use `<!-- kept -->` and `[[kept]]` here', 'open <!-- never closed', 'the end'].join('\n')
    expect(tidyMarkdown(md)).toBe(['a  b', '```html', '<!-- kept -->', '![[kept]]', '```', 'use `<!-- kept -->` and `[[kept]]` here', 'open <!-- never closed', 'the end'].join('\n'))
    const before = Date.now()
    for (const piece of ['<!--', '![[', '[[', '![](', '`', '[']) tidyMarkdown(piece.repeat(200_000))
    expect(Date.now() - before).toBeLessThan(5_000)
  })
  it('says in the export texts that email addresses go along', () => {
    for (const lang of ['pt-BR', 'en'] as const) expect(strings[lang]['transfer.export.about']).toMatch(/e-?mail/i)
  })
  it('reads cues and keeps who spoke', () => {
    const vtt = 'WEBVTT\n\nNOTE x\n\n1\n00:00:01.000 --> 00:00:02.500\n<v Ana Souza>Oi, <i>tudo</i> bem?</v>\n\n00:03.000 --> 00:04.000\nRui: Tudo &amp; você: ótimo\n\n01:00:00.000 --> 01:00:01.000\n<v Ana>um <v Rui>dois\n'
    expect(parseCues(vtt)).toEqual([
      { startMs: 1000, endMs: 2500, speaker: 'Ana Souza', text: 'Oi, tudo bem?' },
      { startMs: 3000, endMs: 4000, speaker: 'Rui', text: 'Tudo & você: ótimo' },
      { startMs: 3_600_000, endMs: 3_601_000, speaker: 'Ana', text: 'um' },
      { startMs: 3_600_000, endMs: 3_601_000, speaker: 'Rui', text: 'dois' },
    ])
    const srt = '1\r\n00:00:00,500 --> 00:00:01,000\r\nSem nome aqui\r\n'
    expect(parseCues(srt)).toEqual([{ startMs: 500, endMs: 1000, speaker: null, text: 'Sem nome aqui' }])
    const lines = parseCues(vtt)
    expect(parseCues(toVtt(lines))).toEqual(lines)
    expect(parseCues(toSrt(lines))).toEqual(lines)
    expect(parseTranscriptText('[00:05] Ana: oi\nRui (00:09): olá')).toEqual([
      { startMs: 5000, endMs: 9000, speaker: 'Ana', text: 'oi' }, { startMs: 9000, endMs: 9000, speaker: 'Rui', text: 'olá' },
    ])
    expect(parseTranscriptText('Ana: oi\nolá')).toEqual([{ startMs: 0, endMs: 0, speaker: 'Ana', text: 'oi' }, { startMs: 1, endMs: 1, speaker: null, text: 'olá' }])
  })
})

describe('import', () => {
  it('turns a folder of Markdown into notes and folders, once', async () => {
    put('vault/Clientes/Acme/Kickoff.md', '---\ndate: 2026-01-05 10:00\nattendees: [Ana Souza <ana@acme.com>, Rui]\ntags: [vendas]\n---\n# Kickoff com a Acme\n\nDecidimos **seguir**.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![[foto.png]] ver [[Outra|a outra]]')
    put('vault/2026-02-03 Daily.md', 'linha um\nlinha dois')
    put('vault/.obsidian/app.md', 'config')
    put('vault/foto.png', 'png')
    put('vault/vazia.md', '  \n')
    const { preview, result } = await importPaths(t, [join(dir, 'vault')])
    expect(preview.counts).toMatchObject({ markdown: 3, ignored: 1 })
    expect(result).toMatchObject({ imported: 2, failed: [], skipped: [{ name: 'vazia.md', reason: 'empty' }] })
    const [daily, kickoff] = all()
    expect([daily!.title, new Date(daily!.createdAt).getMonth(), daily!.source]).toEqual(['Daily', 1, 'import'])
    expect([kickoff!.title, kickoff!.source, kickoff!.people.map((p) => p.name)]).toEqual(['Kickoff com a Acme', 'import', ['Ana Souza', 'Rui']])
    expect(kickoff!.userText).toContain('| 1 | 2 |')
    expect(kickoff!.userText).toContain('ver a outra')
    expect(kickoff!.userText).not.toContain('Kickoff')
    expect(folderNames()).toEqual(['Clientes', 'Clientes/Acme'])
    expect(t.service.tags().map((x) => x.name)).toEqual(['vendas'])
    const again = await importPaths(t, [join(dir, 'vault')])
    expect(again.result).toMatchObject({ imported: 0 })
    expect(again.result.skipped.map((s) => s.reason).sort()).toEqual(['duplicate', 'duplicate', 'empty'])
    expect(all()).toHaveLength(2)
  })
  it('makes transcripts from VTT and SRT, also inside a zip', async () => {
    const vtt = put('2026-03-01 Vendas.vtt', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAna: bom dia\n')
    const zip = zipOf('pacote.zip', { 'a/legenda.srt': '1\n00:00:00,000 --> 00:00:01,000\noi\n', 'ruim.vtt': 'WEBVTT\n', 'x.exe': 'MZ' })
    const { preview, result } = await importPaths(t, [vtt, zip, put('quebrado.zip', 'nada')])
    expect(preview.counts).toMatchObject({ subtitles: 3, ignored: 1 })
    expect(result.imported).toBe(2)
    expect(result.failed.map((f) => f.reason).sort()).toEqual(['bad_zip', 'no_transcript'])
    const vendas = all().find((n) => n.title === 'Vendas')!
    expect(vendas.source).toBe('import')
    expect(segments(vendas.id)).toMatchObject([{ speaker: 'Ana', start_ms: 1000, end_ms: 2000, text: 'bom dia', source: 'import' }])
    expect(t.host.db.all("SELECT 1 FROM segments_fts WHERE segments_fts MATCH 'dia'")).toHaveLength(1)
    expect(folderNames()).toEqual(['a'])
  })
  it('imports a spreadsheet with the mapping the person chose', async () => {
    const csv = put('reunioes.csv', Buffer.from('\uFEFFAssunto;Quando;Quem;Resumo;Transcrição;Pasta;Obs\n"Plano";05/02/2026 14:00;"Ana <ana@acme.com>; Rui";"- ponto um\n- ponto dois";"Ana: vamos\nRui: sim";Clientes/Beta;privado\nDaily;06/02/2026;;;;;\n;;;;;;\n'))
    const { preview, result } = await importPaths(t, [csv], (p) => ({ [p.csv[0]!.key]: { include: true, dateOrder: 'dmy', mapping: { ...p.csv[0]!.mapping, attendees: 2, notes: 6 } } }))
    expect(preview.csv[0]).toMatchObject({ rows: 2, dateOrder: 'dmy', include: true, mapping: { title: 0, date: 1, summary: 3, transcript: 4, folder: 5, attendees: null } })
    expect(result).toMatchObject({ imported: 2, failed: [] })
    const plan = all().find((n) => n.title === 'Plano')!
    expect([plan.userText, plan.aiText, plan.source]).toEqual(['privado', 'ponto um\nponto dois', 'import'])
    expect(plan.people.map((p) => p.name)).toEqual(['Ana', 'Rui'])
    expect(new Date(plan.createdAt).getDate()).toBe(5)
    expect(segments(plan.id).map((s) => [s.speaker, s.text])).toEqual([['Ana', 'vamos'], ['Rui', 'sim']])
    expect(folderNames()).toEqual(['Clientes', 'Clientes/Beta'])
    expect((await importPaths(t, [csv], (p) => ({ [p.csv[0]!.key]: { include: true, dateOrder: 'dmy', mapping: { ...p.csv[0]!.mapping, attendees: 2, notes: 6 } } }))).result.imported).toBe(0)
  })
  it('leaves a page index out when the pages are there, and gives each note its own time', async () => {
    const zip = zipOf('export.zip', {
      'Reuniões/Um 0123456789abcdef0123456789abcdef.md': '# Um\n\nCreated: January 5, 2026\n\ntexto', 'Reuniões/Dois.md': '# Dois\n\nCreated: January 5, 2026\n\noutro', 'indice.csv': 'Name,Created\nUm,2026-01-05\n',
    })
    const { preview, result } = await importPaths(t, [zip])
    expect(preview.csv[0]).toMatchObject({ include: false })
    expect(result.imported).toBe(2)
    const notes = all()
    expect(new Set(notes.map((n) => n.createdAt)).size).toBe(2)
    expect(notes.map((n) => new Date(n.createdAt).getDate())).toEqual([5, 5])
    expect(folderNames()).toEqual(['Reuniões'])
  })
  it('knows what it already imported when the parent folder is chosen afterwards', async () => {
    put('tudo/cliente/Reuniao.md', 'o que se disse')
    put('tudo/cliente/sub/Outra.md', 'mais')
    expect((await importPaths(t, [join(dir, 'tudo', 'cliente')])).result.imported).toBe(2)
    const before = folderNames()
    expect((await importPaths(t, [join(dir, 'tudo')])).result).toMatchObject({ imported: 0, skipped: [{ reason: 'duplicate' }, { reason: 'duplicate' }] })
    expect((await importPaths(t, [join(dir, 'tudo', 'cliente', 'sub')])).result.imported).toBe(0)
    // and nothing is made for what was skipped
    expect(folderNames()).toEqual(before)
  })
  it('knows a spreadsheet again when its columns are chosen differently', async () => {
    const path = put('lista.csv', 'Assunto;Notas;Extra\nRevisão;rever etapas;Comercial\n')
    const choose = (folder: number | null) => (p: ImportPreview) => ({ [p.csv[0]!.key]: { include: true, mapping: { ...p.csv[0]!.mapping, folder }, dateOrder: 'dmy' as const } })
    expect((await importPaths(t, [path], choose(null))).result.imported).toBe(1)
    expect((await importPaths(t, [path], choose(2))).result).toMatchObject({ imported: 0, skipped: [{ reason: 'duplicate' }] })
  })
  it('knows a part of our own export again when the whole of it comes later', async () => {
    seed()
    const dest = join(dir, 'export.zip')
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'en' })
    const zip = ZipReader.open(dest)
    expect(zip.entries.map((e) => e.name).filter((n) => n.startsWith('data/')).sort()).toEqual(['data/1.json', 'data/2.json'])
    for (const e of zip.entries) put(join('export', e.name), zip.read(e))
    const other = app()
    try {
      expect((await importPaths(other, [join(dir, 'export', 'notes')])).result.imported).toBe(2)
      expect((await importPaths(other, [join(dir, 'export')])).result.imported).toBe(0)
    } finally { await other.dispose() }
  })
  it('does not mistake another file with the same text for one imported before', async () => {
    put('solto/Daily.md', 'pauta de sempre')
    put('um/notas/Daily.md', 'pauta de sempre')
    put('dois/cliente/notas/Daily.md', 'pauta de sempre')
    expect((await importPaths(t, [join(dir, 'solto', 'Daily.md')])).result.imported).toBe(1)
    // the earlier one had no folder, and the next two paths share their ending
    expect((await importPaths(t, [join(dir, 'um')])).result.imported).toBe(1)
    expect((await importPaths(t, [join(dir, 'dois')])).result.imported).toBe(1)
    expect((await importPaths(t, [join(dir, 'dois', 'cliente')])).result.imported).toBe(0)
  })
  it('takes equal texts kept in different folders as different notes', async () => {
    put('vault/Acme/Daily.md', 'pauta de sempre')
    put('vault/Beta/Daily.md', 'pauta de sempre')
    expect((await importPaths(t, [join(dir, 'vault')])).result).toMatchObject({ imported: 2, skipped: [] })
    expect((await importPaths(t, [join(dir, 'vault')])).result.imported).toBe(0)
    // picked on its own it is one of the two already here
    expect((await importPaths(t, [join(dir, 'vault', 'Acme', 'Daily.md')])).result.skipped).toMatchObject([{ reason: 'duplicate' }])
  })
  it('imports the other files of a folder that also holds an export', async () => {
    seed()
    const dest = join(dir, 'export.zip')
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'en' })
    const zip = ZipReader.open(dest)
    for (const e of zip.entries) put(join('tudo', e.name), zip.read(e))
    put('tudo/minha.md', '# Minha\n\nnão veio do export')
    put('tudo/attachments/solto.txt', 'também não')
    const other = app()
    try {
      const { preview, result } = await importPaths(other, [join(dir, 'tudo')])
      expect(preview.counts).toMatchObject({ acai: 2, markdown: 1, text: 1 })
      expect(result).toMatchObject({ imported: 4, failed: [] })
      expect((await importPaths(other, [join(dir, 'tudo', 'acai.json')])).result.failed).toEqual([{ name: 'acai.json', reason: 'export_alone' }])
    } finally { await other.dispose() }
  })
  it('reads back an export of more than twenty thousand notes', () => {
    const path = join(dir, 'grande.zip')
    const zip = new ZipWriter(path)
    const notes = Array.from({ length: 20_001 }, (_, i) => ({ record: `data/${i + 1}.json`, markdown: `notes/${i + 1}.md`, files: [] }))
    for (const n of notes) { zip.add(n.record, '{}'); zip.add(n.markdown, 'x') }
    zip.add('acai.json', JSON.stringify({ format: 'acai-export', version: 1, notes, folders: [], tags: [] }))
    zip.finish()
    const staged = scan([path])
    expect([staged.failed, staged.files.length, staged.libraries[0]!.data.notes.length]).toEqual([[], 0, 20_001])
    expect(staged.libraries[0]!.find('data/20001.json')).toBeDefined()
  }, 60_000)
  it('refuses a run for files that were not chosen', async () => {
    await expect(t.api.runImport({ token: 'nope' })).rejects.toMatchObject({ code: 'import_expired' })
    expect(await t.api.pickImport({ kind: 'files' })).toBeNull()
  })
})

/** A library with everything a note can carry. */
function seed(on: ReturnType<typeof app> = t) {
  const top = on.service.saveFolder({ name: 'Clientes' })
  const sub = on.service.saveFolder({ name: 'Acme', parentId: top.id, description: 'conta' })
  const tag = on.service.saveTag({ name: 'vendas', color: '#f00' })
  const note = on.service.create({ title: 'Kickoff: fase 1/2', folderId: sub.id, createdAt: Date.UTC(2026, 0, 5, 15) })
  on.service.update(note.id, { userDoc: markdownToDoc('minhas **notas**'), aiDoc: markdownToDoc('## Decisões\n\n- seguir\n\n![tela](acai-file://attachment/a1)'), status: 'ready' })
  on.service.setPeople(note.id, [{ name: 'Ana', email: 'ana@acme.com' }])
  on.service.setTags(note.id, [tag.id])
  on.host.db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES ('s1', :id, 'mic', 'Ana', 1000, 2000, 'olá a todos')", { id: note.id })
  const attachments = join(on.dir, 'attachments', note.id)
  mkdirSync(attachments, { recursive: true })
  writeFileSync(join(attachments, 'a1.png'), 'PNGDATA')
  on.host.db.run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES ('a1', :id, 'image', 'tela.png', 'image/png', :path, 7, 1)", { id: note.id, path: join(attachments, 'a1.png') })
  on.host.db.run("INSERT INTO tasks (id, note_id, title, segment_id, created_at, updated_at) VALUES ('k1', :id, 'mandar proposta', 's1', 1, 1)", { id: note.id })
  const loose = on.service.create({ title: 'Solta', createdAt: Date.UTC(2026, 0, 6) })
  const trashed = on.service.create({ title: 'Lixo' })
  on.service.trash([trashed.id])
  return { note, loose, sub, top }
}

/** The sound of a recording, kept the way the recorder keeps it. */
function sound(on: ReturnType<typeof app>, noteId: string, id: string, root: 'audio' | 'attachments' = 'audio'): string {
  const path = join(on.dir, root, noteId, `${id}.wav`)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `RIFF${id}`)
  on.host.db.run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES (:id, :noteId, 'audio', 'x.wav', 'audio/wav', :path, 6, 2, '{\"recording\":true}')", { id, noteId, path })
  return path
}

describe('export', () => {
  it('keeps the note that attendees were told and agreed, in the files and through a zip', async () => {
    const { note } = seed()
    t.service.update(note.id, { meta: { told: [{ recording: null, at: Date.UTC(2026, 0, 5, 14), agreedAt: null, imported: false }] } })
    const dest = join(dir, 'told.zip')
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'en' })
    const zip = ZipReader.open(dest)
    const md = zip.entries.filter((e) => e.name.startsWith('notes/')).map((e) => zip.read(e).toString()).join('')
    expect(md.match(/Attendees told \(noted on January 5, 2026/g)).toHaveLength(1)
    const other = app()
    try {
      await importPaths(other, [dest])
      // on the computer that reads it, the mark is not taken for the person's own
      expect(all(other).find((n) => n.title.startsWith('Kickoff'))!.meta.told).toEqual([{ recording: null, at: Date.UTC(2026, 0, 5, 14), agreedAt: null, imported: true }])
    } finally { await other.dispose() }
  })
  it('takes the sound of the recordings only when asked, and an import puts it where sound is kept', async () => {
    const { note } = seed()
    sound(t, note.id, 'w1')
    const [without, withSound] = [join(dir, 'without.zip'), join(dir, 'with.zip')]
    t.dialogs.save.push(without, withSound)
    expect(await t.api.exportAll({ folderId: null, lang: 'pt-BR' })).toMatchObject({ attachments: 1, missing: 0 })
    expect(ZipReader.open(without).entries.map((e) => e.name).filter((n) => n.startsWith('attachments/'))).toEqual([`attachments/${note.id}/a1.png`])
    expect(await t.api.exportAll({ folderId: null, lang: 'pt-BR', audio: true })).toMatchObject({ attachments: 2, missing: 0 })
    const other = app()
    try {
      await importPaths(other, [withSound])
      const file = (id: string) => other.host.db.get<{ path: string; note_id: string }>('SELECT path, note_id FROM attachments WHERE id = :id', { id })!
      expect(file('w1').path).toBe(join(other.dir, 'audio', file('w1').note_id, 'w1.wav'))
      expect(file('a1').path).toBe(join(other.dir, 'attachments', file('a1').note_id, 'a1.png'))
      expect(readFileSync(file('w1').path, 'utf8')).toBe('RIFFw1')
    } finally { await other.dispose() }
  })
  it('writes for a person only finished lines, neither redacted nor hidden, and marks the others in the data', async () => {
    const { note } = seed()
    for (const [key, text, final, redacted, hidden] of [['meia', 'ainda falando', 0, 0, 0], ['tarja', 'tarjada', 1, 1, 0], ['eco', 'repetida', 1, 0, 1]] as const) {
      t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final, redacted, hidden) VALUES (:key, :id, 'mic', 9000, 9500, :text, :final, :redacted, :hidden)", { key, id: note.id, text, final, redacted, hidden })
    }
    const dest = join(dir, 'linhas.zip')
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'pt-BR' })
    const zip = ZipReader.open(dest), read = (start: string) => zip.entries.filter((e) => e.name.startsWith(start)).map((e) => zip.read(e).toString()).join('')
    expect(read('notes/')).toContain('olá a todos')
    expect(read('notes/')).not.toMatch(/ainda falando|tarjada|repetida/)
    expect(read('data/')).toMatch(/ainda falando[^]*tarjada[^]*repetida/)
  })
  it('writes a zip that another computer can read back completely, and only once', async () => {
    const { note } = seed()
    const dest = join(dir, 'export.zip')
    t.dialogs.save.push(dest)
    expect(await t.api.exportAll({ folderId: null, lang: 'pt-BR' })).toMatchObject({ notes: 2, attachments: 1, missing: 0 })
    const zip = ZipReader.open(dest)
    const names = zip.entries.map((e) => e.name)
    expect(names).toContain('acai.json')
    const md = names.find((n) => n.startsWith('notes/Clientes/Acme/'))!
    expect(md).toMatch(/2026-01-05 Kickoff fase 1 2\.md$/)
    const text = zip.read(zip.find(md)!).toString()
    for (const part of ['title: "Kickoff: fase 1/2"', 'folders: ["Clientes/Acme"]', '## Minhas notas', 'minhas **notas**', '## Notas da IA', '## Transcrição', '**Ana** (0:01): olá a todos']) expect(text).toContain(part)

    // on the computer that made it, nothing is new
    expect((await importPaths(t, [dest])).result).toMatchObject({ imported: 0, skipped: [{ reason: 'exists' }, { reason: 'exists' }] })

    const other = app()
    try {
      const { preview, result } = await importPaths(other, [dest])
      expect(preview.counts).toMatchObject({ acai: 2, markdown: 0 })
      expect(result).toMatchObject({ imported: 2, failed: [] })
      const copy = all(other).find((n) => n.title.startsWith('Kickoff'))!
      expect([copy.source, copy.createdAt, copy.userText, copy.aiText, copy.status]).toEqual(['import', note.createdAt, 'minhas notas', 'Decisões\nseguir', 'ready'])
      expect(copy.people.map((p) => p.email)).toEqual(['ana@acme.com'])
      expect(folderNames(other)).toEqual(['Clientes', 'Clientes/Acme'])
      expect(other.service.tags()).toMatchObject([{ name: 'vendas', color: '#f00' }])
      expect(segments(copy.id, other)).toMatchObject([{ speaker: 'Ana', source: 'mic', text: 'olá a todos' }])
      const file = other.host.db.get<{ id: string; path: string }>('SELECT id, path FROM attachments WHERE note_id = :id', { id: copy.id })!
      expect([file.id, readFileSync(file.path, 'utf8'), file.path.startsWith(other.dir)]).toEqual(['a1', 'PNGDATA', true])
      expect(other.host.db.get('SELECT title, segment_id FROM tasks')).toMatchObject({ title: 'mandar proposta', segment_id: 's1' })
      expect((await importPaths(other, [dest])).result.imported).toBe(0)
      // and going back to the first computer duplicates nothing
      const back = join(dir, 'back.zip')
      other.dialogs.save.push(back)
      await other.api.exportAll({ folderId: null, lang: 'en' })
      expect((await importPaths(t, [back])).result.imported).toBe(0)
    } finally { await other.dispose() }
  })
  it('gives attached files their own names, and reads them back with them', async () => {
    const { note } = seed()
    const names = ['Contrato.pdf', 'contrato.PDF', '.env', 'conta\u202Efdp.exe', 'acai.json', 'dados.zip']
    names.forEach((name, i) => {
      const path = join(t.dir, 'attachments', note.id, `f${i}`)
      writeFileSync(path, name)
      t.host.db.run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES (:id, :note, 'file', :name, '', :path, 1, :at)", { id: `f${i}`, note: note.id, name, path, at: i + 2 })
    })
    const dest = join(dir, 'export.zip')
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'pt-BR' })
    const folder = `attachments/${note.id}/`
    expect(ZipReader.open(dest).entries.filter((e) => e.name.startsWith(folder)).map((e) => e.name.slice(folder.length)))
      .toEqual(['a1.png', 'Contrato.pdf', 'contrato (2).PDF', '_.env', 'contafdp.exe', 'acai.json', 'dados.zip'])
    const other = app()
    try {
      expect((await importPaths(other, [dest])).result).toMatchObject({ imported: 2, failed: [] })
      const back = other.host.db.all<{ name: string; path: string }>("SELECT name, path FROM attachments WHERE kind = 'file' ORDER BY created_at")
      expect(back.map((f) => [f.name, readFileSync(f.path, 'utf8')])).toEqual(names.map((n) => [n, n]))
    } finally { await other.dispose() }
  })
  it('says which template a note had when it is not on this computer', async () => {
    const { note, loose } = seed(), dest = join(dir, 'template.zip')
    t.host.db.run("INSERT INTO templates (id, name) VALUES ('mine', 'Meu'), ('acai-team', 'Equipe')")
    t.service.update(note.id, { templateId: 'mine' }); t.service.update(loose.id, { templateId: 'acai-team' })
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'pt-BR' })
    const other = app()
    try {
      other.host.db.run("INSERT INTO templates (id, name) VALUES ('acai-team', 'Equipe')")
      await importPaths(other, [dest])
      const had = (title: string) => { const n = all(other).find((x) => x.title.startsWith(title))!; return [n.templateId, (n.meta['transfer'] as { template?: string }).template] }
      expect([had('Kickoff'), had('Solta')]).toEqual([[null, 'mine'], ['acai-team', undefined]])
    } finally { await other.dispose() }
  })
  it('leaves out a picture that no text shows any more, and nothing else', async () => {
    const { note } = seed()
    const add = (id: string, kind: string) => {
      const path = join(t.dir, 'attachments', note.id, `${id}.bin`)
      writeFileSync(path, id)
      t.host.db.run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES (:id, :note, :kind, :name, 'image/png', :path, 7, 2)", { id, note: note.id, kind, name: `${id}.bin`, path })
    }
    add(crypto.randomUUID(), 'image'); add('som-guardado', 'audio'); add('imagem-anexada', 'file')
    const dest = join(dir, 'sem.zip')
    t.dialogs.save.push(dest)
    expect(await t.api.exportAll({ folderId: null, lang: 'en', audio: true })).toMatchObject({ attachments: 3, missing: 0 })
    expect(ZipReader.open(dest).entries.map((e) => e.name).filter((n) => n.startsWith('attachments/')).sort()).toEqual(['a1.png', 'imagem-anexada.bin', 'som-guardado.bin'].map((f) => `attachments/${note.id}/${f}`))
  })
  it('exports one folder, and never files from outside the app folder', async () => {
    const { note, top } = seed()
    const secret = put('segredo.txt', 'segredo')
    t.host.db.run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES ('a2', :id, 'file', 'x', 'text/plain', :secret, 7, 2)", { id: note.id, secret })
    t.host.db.run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES ('a3', :id, 'file', 'db', 'x', :db, 7, 3)", { id: note.id, db: join(t.dir, 'test.sqlite') })
    const dest = join(dir, 'folder.zip')
    t.dialogs.save.push(dest)
    expect(await t.api.exportAll({ folderId: top.id, lang: 'en' })).toMatchObject({ notes: 1, attachments: 1, missing: 2 })
    expect(ZipReader.open(dest).entries.filter((e) => e.name.startsWith('attachments/'))).toHaveLength(1)
    await expect(t.api.exportAll({ folderId: t.service.saveFolder({ name: 'vazia' }).id, lang: 'en' })).rejects.toMatchObject({ code: 'export_empty' })
  })
  it('leaves redacted lines and those that only repeat the other side out of the files of the zip, and keeps them marked in the data', async () => {
    const { note, loose } = seed()
    const add = (id: string, noteId: string, text: string, mark: 'hidden' | 'redacted') => t.host.db.run(`INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, ${mark}) VALUES (:id, :noteId, 'mic', 1500, 2500, :text, 1)`, { id, noteId, text })
    add('h1', note.id, 'fala repetida', 'hidden'); add('h2', loose.id, 'outra repetida', 'hidden'); add('r1', note.id, 'parte tarjada', 'redacted'); add('r2', loose.id, 'parte tarjada', 'redacted')
    const dest = join(dir, 'export.zip')
    t.dialogs.save.push(dest)
    await t.api.exportAll({ folderId: null, lang: 'pt-BR' })
    const zip = ZipReader.open(dest)
    for (const e of zip.entries.filter((e) => e.name.endsWith('.md'))) expect(zip.read(e).toString(), e.name).not.toMatch(/repetida|tarjada/)
    const other = app()
    try {
      await importPaths(other, [dest])
      expect(other.host.db.all<{ id: string; redacted: number; hidden: number }>('SELECT id, redacted, hidden FROM segments ORDER BY id').map((s) => [s.id, s.redacted, s.hidden])).toEqual([['h1', 0, 1], ['h2', 0, 1], ['r1', 1, 0], ['r2', 1, 0], ['s1', 0, 0]])
    } finally { await other.dispose() }
  })
  it('does not skip notes that share a timestamp', () => {
    t.host.db.tx(() => { for (let i = 0; i < 1001; i++) t.service.create({ createdAt: 5000 }) })
    expect(new Set(noteIds(t.host.ctx('test'), null)).size).toBe(1001)
  })
})

describe('backup and restore', () => {
  const backup = async (audio = false): Promise<string> => {
    const dest = join(dir, 'backup.zip')
    t.dialogs.save.push(dest)
    await t.api.backup({ audio })
    return dest
  }
  const restore = async (on: ReturnType<typeof app>, path: string) => {
    on.dialogs.open.push([path])
    const found = (await on.api.pickBackup())!
    return { found, result: await on.api.restore({ token: found.token }) }
  }

  it('leaves no trace of secrets in the copy', async () => {
    const ctx = t.host.ctx('test')
    ctx.secrets.set('ai.key', 'sk-very-secret-value-123456')
    const stored = Buffer.from('sk-very-secret-value-123456').reverse()
    seed()
    const path = await backup()
    const zip = ZipReader.open(path)
    expect(zip.entries.map((e) => e.name).sort()).toEqual(['acai.sqlite', 'attachments/' + all()[1]!.id + '/a1.png', 'backup.json'].sort())
    const bytes = zip.read(zip.find('acai.sqlite')!)
    expect(bytes.includes(stored)).toBe(false)
    expect(bytes.includes(Buffer.from('ai.key'))).toBe(false)
    expect(bytes.includes(Buffer.from('olá a todos'))).toBe(true)
    // this computer keeps them
    expect(ctx.secrets.get('ai.key')).toBe('sk-very-secret-value-123456')
    expect(readdirSync(t.dir).filter((f) => f.startsWith('tmp-transfer-'))).toEqual([])
  })
  it('includes audio only when asked', async () => {
    mkdirSync(join(t.dir, 'audio'), { recursive: true })
    writeFileSync(join(t.dir, 'audio', 'r.wav'), 'RIFF')
    expect(ZipReader.open(await backup()).find('audio/r.wav')).toBeUndefined()
    expect(ZipReader.open(await backup(true)).find('audio/r.wav')).toBeDefined()
  })
  it('restores on another computer, keeping that computer\'s keys and settings', async () => {
    const { note } = seed()
    t.host.settings.set('profile.name', 'Joana Prado')
    const path = await backup()
    const other = app()
    try {
      const ctx = other.host.ctx('test')
      ctx.secrets.set('ai.key', 'this-computer')
      ctx.settings.set('transfer.autoBackupKeep', 3)
      ctx.settings.set('profile.name', 'Outra pessoa')
      // and so is what a service knows this installation by
      other.host.db.run(`INSERT INTO settings (key, value) VALUES ('ai.chatgpt.host', '"urn:uuid:here"')`)
      other.service.create({ title: 'Só aqui' })
      const { found, result } = await restore(other, path)
      expect(found).toMatchObject({ notes: 2, audio: false, name: 'backup.zip' })
      expect(result.notes).toBe(2)
      // what the person wrote about themselves travels with their data
      expect(ctx.settings.get('profile.name')).toBe('Joana Prado')
      expect(all(other).map((n) => n.title).sort()).toEqual(['Kickoff: fase 1/2', 'Solta'])
      expect(other.service.get(note.id)).toMatchObject({ userText: 'minhas notas', folderIds: [expect.any(String)], tagIds: [expect.any(String)] })
      const hits = (sql: string) => other.host.db.all(sql).length
      expect([hits("SELECT 1 FROM notes_fts WHERE notes_fts MATCH 'decisoes'"), hits("SELECT 1 FROM segments_fts WHERE segments_fts MATCH 'todos'"), hits("SELECT 1 FROM notes_fts WHERE notes_fts MATCH 'aqui'")]).toEqual([1, 1, 0])
      expect([ctx.secrets.get('ai.key'), ctx.settings.get('transfer.autoBackupKeep')]).toEqual(['this-computer', 3])
      expect(other.host.db.get("SELECT value FROM settings WHERE key = 'ai.chatgpt.host'")).toEqual({ value: '"urn:uuid:here"' })
      const file = other.host.db.get<{ path: string }>('SELECT path FROM attachments')!
      expect([file.path, readFileSync(file.path, 'utf8')]).toEqual([join(other.dir, 'attachments', note.id, 'a1.png'), 'PNGDATA'])
      expect(other.host.db.all('PRAGMA foreign_key_check')).toEqual([])
      expect(other.host.db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
      expect(result.safetyCopy).toMatch(/before-restore-.*\.zip$/)
      // and editing afterwards keeps the search index right
      await other.notes.setTitle({ id: note.id, title: 'Renomeada' })
      expect(hits("SELECT 1 FROM notes_fts WHERE notes_fts MATCH 'renomeada'")).toBe(1)
      expect(other.sent.map((s) => s.channel)).toContain('notes:foldersChanged')
    } finally { await other.dispose() }
  })
  it('lets in no assistant of the other computer', async () => {
    await t.dispose()
    t = app(apiModule(() => {}))
    await t.host.start()
    const mcp = t.host.ctx('test')
    t.host.db.run("INSERT INTO api_programs (id, name, writes) VALUES ('p', 'De lá', 1)")
    mcp.settings.set('api.port', 48_317); mcp.settings.set('api.assistants', true)
    t.service.create({ title: 'Nota' })
    const path = await backup()
    const other = app(apiModule(() => {}))
    try {
      await other.host.start()
      other.host.db.run("INSERT INTO api_programs (id, name) VALUES ('q', 'Daqui')")
      await restore(other, path)
      expect(all(other)).toHaveLength(1)
      expect(other.host.db.all('SELECT name FROM api_programs')).toEqual([{ name: 'Daqui' }])
      expect(other.host.ctx('test').settings.get('api.assistants')).toBe(false)
    } finally { await other.dispose() }
  })
  it('puts the notice in no new event by itself, whatever either computer had chosen', async () => {
    await t.dispose()
    for (const here of [true, false]) {
      t = app(calendarModule)
      t.host.settings.set('calendar.notice', true); t.host.settings.set('profile.name', 'Joana Prado')
      const path = await backup()
      const other = app(calendarModule)
      try {
        other.host.settings.set('calendar.notice', here)
        await restore(other, path)
        expect([other.host.settings.get('profile.name'), other.host.settings.get('calendar.notice')]).toEqual(['Joana Prado', false])
      } finally { await other.dispose(); if (here) await t.dispose() }
    }
  })
  it('has no copy made to open a file, and brings none back', async () => {
    seed()
    const copy = join(t.dir, 'attachments', '.opened', 'a1', 'Contrato.pdf')
    mkdirSync(join(copy, '..'), { recursive: true })
    writeFileSync(copy, 'x')
    const path = await backup()
    expect(ZipReader.open(path).entries.map((e) => e.name).filter((n) => /opened/i.test(n))).toEqual([])
    rmSync(join(t.dir, 'attachments', '.opened'), { recursive: true })
    // a backup from before, or one that somebody changed
    const old = join(dir, 'antigo.zip'), zip = ZipReader.open(path), out = new ZipWriter(old)
    for (const e of zip.entries) out.add(e.name, zip.read(e))
    out.add('attachments/.Opened/a1/Contrato.pdf', 'x')
    out.finish()
    await restore(t, old)
    expect(readdirSync(join(t.dir, 'attachments')).filter((n) => /opened/i.test(n))).toEqual([])
  })
  it('can be undone, attachments included', async () => {
    seed()
    const path = await backup()
    const file = t.host.db.get<{ path: string }>('SELECT path FROM attachments')!.path
    writeFileSync(file, 'DEPOIS')
    t.service.create({ title: 'Nova' })
    expect(await t.api.pickSafetyCopy()).toBeNull()
    const { result } = await restore(t, path)
    expect(readFileSync(file, 'utf8')).toBe('PNGDATA')
    expect(ZipReader.open(result.safetyCopy).entries.some((e) => e.name.startsWith('attachments/'))).toBe(true)
    const safety = (await t.api.pickSafetyCopy())!
    await t.api.restore({ token: safety.token })
    expect(all().map((n) => n.title)).toContain('Nova')
    expect(readFileSync(file, 'utf8')).toBe('DEPOIS')
    // a path the window makes up is not a safety copy
    t.host.ctx('test').settings.set('transfer.safetyCopy', path)
    expect(await t.api.pickSafetyCopy()).toBeNull()
  })

  it('removes the sound that nothing shows after a restore, and brings it back when that is undone', async () => {
    const { note } = seed()
    const before = sound(t, note.id, 'w1')
    const path = await backup()
    const gone = t.service.create({ title: 'Nova' })
    const later = [sound(t, note.id, 'w2'), sound(t, gone.id, 'w3'), sound(t, gone.id, 'w4', 'attachments')]
    const loose = join(t.dir, 'audio', 'solto.wav')
    writeFileSync(loose, 'sem nota')
    const { result } = await restore(t, path)
    expect([before, ...later].map((p) => existsSync(p))).toEqual([true, false, false, false])
    expect([existsSync(join(t.dir, 'audio', gone.id)), existsSync(loose), existsSync(join(t.dir, 'restore-journal.json'))]).toEqual([false, true, false])
    // the copy holds what was removed, and no more sound than that
    expect(ZipReader.open(result.safetyCopy).entries.map((e) => e.name).filter((n) => n.startsWith('audio/')).sort()).toEqual([`audio/${note.id}/w2.wav`, `audio/${gone.id}/w3.wav`].sort())
    await t.api.restore({ token: (await t.api.pickSafetyCopy())!.token })
    expect([before, ...later].map((p) => existsSync(p) && readFileSync(p, 'utf8'))).toEqual(['RIFFw1', 'RIFFw2', 'RIFFw3', 'RIFFw4'])
  })
  it('keeps the sound when the restore does not happen', async () => {
    const { path } = await changed()
    const kept = sound(t, t.service.create({ title: 'Outra' }).id, 'w9')
    writeFileSync(path, readFileSync(path).subarray(0, -200))
    await expect(restore(t, path)).rejects.toBeDefined()
    expect(existsSync(kept)).toBe(true)
    // cut short before the rows were in
    const ctx = t.host.ctx('test')
    swapIn(ctx, 'cut', [], '', [kept])
    expect([recoverRestore(ctx), existsSync(kept)]).toEqual([true, true])
  })

  /** A backup with an attachment and audio, then changes on top of it that a failed restore must keep. */
  const changed = async () => {
    seed()
    mkdirSync(join(t.dir, 'audio', 'sub'), { recursive: true })
    writeFileSync(join(t.dir, 'audio', 'sub', 'r.wav'), 'RIFF')
    const path = await backup(true)
    const file = t.host.db.get<{ path: string }>('SELECT path FROM attachments')!.path
    writeFileSync(file, 'DEPOIS')
    t.service.create({ title: 'Nova' })
    return { path, file }
  }
  const untouched = (file: string) => {
    expect(all().map((n) => n.title)).toContain('Nova')
    expect(readFileSync(file, 'utf8')).toBe('DEPOIS')
    expect(existsSync(join(t.dir, 'restore-journal.json'))).toBe(false)
    expect(readdirSync(t.dir).filter((f) => f.startsWith('tmp-transfer-'))).toEqual([])
    // the copy made for a restore that did not happen does not stay
    expect(safetyFiles()).toEqual([])
    expect(t.host.db.writable).toBe(true)
  }
  const safetyFiles = () => (existsSync(join(t.dir, 'backups')) ? readdirSync(join(t.dir, 'backups')).filter((f) => f.startsWith('before-restore')) : [])

  // the other features that write are in restore.test.ts
  it('will not start while something is still being written, and works a moment later', async () => {
    const { path, file } = await changed()
    // words the engine still owes after Stop: the recorder reads idle
    const owed = vi.spyOn(t.host.ctx('test').use('recording'), 'busy').mockReturnValue(true)
    await expect(restore(t, path)).rejects.toMatchObject({ code: 'recording_words' })
    untouched(file)
    owed.mockRestore()
    await restore(t, path)
  })
  it('takes no changes while it restores, and says so', async () => {
    const { path } = await changed()
    t.dialogs.open.push([path])
    const found = (await t.api.pickBackup())!
    const running = t.api.restore({ token: found.token })
    await expect(t.notes.create({ title: 'no meio' })).rejects.toMatchObject({ code: 'restoring' })
    const recording = t.client(recordingContract)
    await expect(recording.start({ noteId: t.service.list({ limit: 1 })[0]!.id })).rejects.toBeDefined()
    expect((await recording.state()).state).toBe('idle')
    expect(await t.api.restoring()).toBe(true)
    await running
    expect(await t.api.restoring()).toBe(false)
    expect(t.sent.filter((s) => s.channel === 'transfer:restoring').map((s) => s.payload)).toEqual([{ active: true }, { active: false }])
    expect(await t.api.safetyCopies()).toMatchObject({ count: 1 })
    await t.notes.create({ title: 'depois' })
  })
  it('gives up when something writes around the hold after the safety copy was started', async () => {
    const { path, file } = await changed()
    const original = ZipWriter.prototype.addStream
    const spy = vi.spyOn(ZipWriter.prototype, 'addStream').mockImplementationOnce(function (this: ZipWriter, ...args) {
      t.host.db.raw.exec("UPDATE notes SET title = 'Nova' WHERE title = 'Nova'")
      return original.apply(this, args)
    })
    try {
      await expect(restore(t, path)).rejects.toMatchObject({ code: 'restore_changed' })
    } finally { spy.mockRestore() }
    untouched(file)
  })
  it('will not restore over a journal it could not settle', async () => {
    const { path } = await changed()
    // a folder stands where the file has to go back to
    const stuck = join(t.dir, 'preso')
    mkdirSync(join(stuck, 'dentro'), { recursive: true })
    const journal = put('copia.txt', 'x')
    writeFileSync(join(t.dir, 'restore-journal.json'), JSON.stringify({ id: 'old', moves: [{ to: stuck, aside: journal, existed: true }] }))
    await expect(restore(t, path)).rejects.toMatchObject({ code: 'restore_incomplete' })
    expect(readFileSync(join(t.dir, 'restore-journal.json'), 'utf8')).toContain('"old"')
    expect(safetyFiles()).toEqual([])
    rmSync(join(t.dir, 'restore-journal.json'))
  })
  it('at the start settles what was cut short, records the undo and drops half-written copies', async () => {
    const ctx = t.host.ctx('test')
    const to = put('alvo.txt', 'antes')
    mkdirSync(join(t.dir, 'backups'), { recursive: true })
    // the copy made for the restore that was killed
    const copy = join(t.dir, 'backups', 'before-restore-2026-01-01-000001.zip')
    writeFileSync(copy, 'copia')
    swapIn(ctx, 'cut', [{ staged: put('novo.txt', 'depois'), to, aside: join(dir, 'aside', '0') }], copy)
    const half = join(t.dir, 'backups', 'before-restore-2026-01-01-000000.zip.part')
    writeFileSync(half, 'metade')
    // written in this very millisecond, or before the clock was set back
    utimesSync(half, new Date(), new Date(Date.now() + 60_000))
    await t.host.start()
    expect(readFileSync(to, 'utf8')).toBe('antes')
    expect(safetyFiles()).toEqual([])
    // killed right after the rows went in: the next start still offers to undo
    swapIn(ctx, 'done', [], 'c.zip')
    t.host.db.run("INSERT INTO transfer_restore (id) VALUES ('done')")
    await t.host.start()
    expect(ctx.settings.get('transfer.safetyCopy')).toBe('c.zip')
    expect(existsSync(join(t.dir, 'restore-journal.json'))).toBe(false)
  })

  it('changes nothing when a file cannot be put in place', async () => {
    const { path, file } = await changed()
    rmSync(join(t.dir, 'audio', 'sub'), { recursive: true })
    writeFileSync(join(t.dir, 'audio', 'sub'), 'a file where a folder is needed')
    await expect(restore(t, path)).rejects.toMatchObject({ code: 'restore_failed' })
    untouched(file)
  })
  it('puts the files back when the database refuses the rows', async () => {
    const { path, file } = await changed()
    t.host.db.raw.exec("CREATE TRIGGER boom BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT, 'boom'); END")
    await expect(restore(t, path)).rejects.toMatchObject({ code: 'restore_failed' })
    untouched(file)
  })
  it('removes nothing when the disk has no room for the copy, or for what the backup holds', async () => {
    const { path, file } = await changed()
    const kept = sound(t, t.service.create({ title: 'Outra' }).id, 'w9')
    const full = (): never => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }) }
    const write = ZipWriter.prototype.addStream
    // everything but the sound still fits
    const copy = vi.spyOn(ZipWriter.prototype, 'addStream').mockImplementation(function (this: ZipWriter, name, ...rest) { return name.startsWith('audio/') ? full() : write.call(this, name, ...rest) })
    await expect(restore(t, path)).rejects.toMatchObject({ code: 'disk_full' })
    expect(copy.mock.calls.some(([name]) => name.startsWith('audio/'))).toBe(true)
    copy.mockRestore()
    untouched(file)
    const read = ZipReader.prototype.extract
    const unpack = vi.spyOn(ZipReader.prototype, 'extract').mockImplementation(function (this: ZipReader, entry, dest) { return entry.name.startsWith('audio/') ? full() : read.call(this, entry, dest) })
    await expect(restore(t, path)).rejects.toMatchObject({ code: 'disk_full' })
    unpack.mockRestore()
    untouched(file)
    expect(readFileSync(kept, 'utf8')).toBe('RIFFw9')
  })
  it('says beforehand how much the copy takes, with the sound it will hold', async () => {
    const { note } = seed()
    const path = await backup()
    const ask = async () => { t.dialogs.open.push([path]); return (await t.api.pickBackup())!.copyBytes }
    const before = await ask()
    writeFileSync(sound(t, note.id, 'w2'), Buffer.alloc(5_000_000, 7))
    const now = await ask()
    expect(now - before).toBeGreaterThanOrEqual(5_000_000)
    const { result } = await restore(t, path)
    const real = statSync(result.safetyCopy).size
    expect(real).toBeGreaterThan(5_000_000)
    expect(real).toBeLessThanOrEqual(now)
  })
  it('does not go on when a recording starts meanwhile', async () => {
    const { path, file } = await changed()
    t.dialogs.open.push([path])
    const found = (await t.api.pickBackup())!
    const running = t.api.restore({ token: found.token })
    vi.spyOn(t.host.ctx('test').use('recording'), 'state').mockReturnValue({ state: 'starting', noteId: 'x', startedAt: null })
    await expect(running).rejects.toMatchObject({ code: 'recording_active' })
    untouched(file)
  })
  it('settles, at the next start, a restore that was cut short', () => {
    const ctx = t.host.ctx('test')
    const swap = (id: string) => {
      const to = put('alvo.txt', 'antes'), fresh = join(dir, 'fresh', 'added.txt')
      rmSync(fresh, { force: true })
      swapIn(ctx, id, [
        { staged: put('novo.txt', 'depois'), to, aside: join(dir, 'aside', '0') },
        { staged: put('mais.txt', 'mais'), to: fresh, aside: join(dir, 'aside', '1') },
      ])
      expect([readFileSync(to, 'utf8'), existsSync(fresh)]).toEqual(['depois', true])
      return { to, fresh }
    }
    let { to, fresh } = swap('cut-before-the-rows')
    expect(recoverRestore(ctx)).toBe(true)
    expect([readFileSync(to, 'utf8'), existsSync(fresh)]).toEqual(['antes', false])
    ;({ to, fresh } = swap('cut-after-the-rows'))
    t.host.db.run("INSERT INTO transfer_restore (id) VALUES ('cut-after-the-rows')")
    expect(recoverRestore(ctx)).toBe(true)
    expect([readFileSync(to, 'utf8'), existsSync(fresh)]).toEqual(['depois', true])
  })
  it('refuses files that are not backups and backups from a newer version', async () => {
    seed()
    for (const bad of [put('x.zip', 'x'), zipOf('y.zip', { 'a.txt': 'a' })]) {
      t.dialogs.open.push([bad])
      await expect(t.api.pickBackup()).rejects.toMatchObject({ code: 'backup_invalid' })
    }
    t.host.db.run("INSERT INTO _migrations (id, applied_at) VALUES ('future/001', 1)")
    const path = await backup()
    t.host.db.run("DELETE FROM _migrations WHERE id = 'future/001'")
    t.dialogs.open.push([path])
    await expect(t.api.pickBackup()).rejects.toMatchObject({ code: 'backup_newer' })
    await expect(t.api.restore({ token: 'nope' })).rejects.toMatchObject({ code: 'import_expired' })
  })
  it('backs up by itself only when turned on, and keeps only the newest', async () => {
    const ctx = t.host.ctx('test')
    const folder = join(dir, 'auto')
    mkdirSync(folder)
    writeFileSync(join(folder, 'meu-arquivo.zip'), 'keep')
    expect(await autoBackup(ctx)).toBe(false)
    ctx.settings.set('transfer.autoBackupDir', folder)
    ctx.settings.set('transfer.autoBackupKeep', 2)
    expect(await autoBackup(ctx)).toBe(false)
    const start = Date.UTC(2026, 0, 1, 12)
    ctx.settings.set('transfer.autoBackup', true)
    // turning it on starts one in the background
    await expect.poll(() => ctx.settings.get('transfer.lastAutoBackupAt')).toBeGreaterThan(0)
    ctx.settings.set('transfer.lastAutoBackupAt', 0)
    for (const day of [0, 1, 2]) expect(await autoBackup(ctx, start + day * 86_400_000)).toBe(true)
    expect(await autoBackup(ctx, start + 2 * 86_400_000 + 1000)).toBe(false)
    const files = readdirSync(folder).sort()
    expect(files).toContain('meu-arquivo.zip')
    expect(files.filter((f) => f.startsWith('acai-backup-auto-2026-01-0'))).toHaveLength(1)
    expect(files).toHaveLength(3)
    ctx.settings.set('transfer.autoBackupDir', join(dir, 'missing'))
    expect(await autoBackup(ctx, start + 9 * 86_400_000)).toBe(false)
    expect(ctx.settings.get('transfer.autoBackupError')).toBe('missing_folder')
    expect(existsSync(join(dir, 'missing'))).toBe(false)
  })
})

describe('the sample note', () => {
  it('is not part of an export of many notes: it did not happen', () => {
    const real = t.host.ctx('test').use('notes').create({ title: 'real' })
    t.host.ctx('test').use('notes').create({ title: 'Exemplo', ...SAMPLE })
    expect(noteIds(t.host.ctx('test'), null)).toEqual([real.id])
  })
})

describe('a transcript handed over as text, such as from the chat', () => {
  const TALK = 'Marina: Fechamos em março.\nRui: Eu mando a lista.\nMarina: Combinado.\nRui: Até sexta.'
  it('becomes a note whose lines are its transcript, whatever the file is called', async () => {
    const { noteId, made } = await t.api.importTranscript({ name: 'Obra 2026-03-04.txt', text: TALK })
    expect(made).toBe(true)
    const note = t.service.get(noteId)
    expect(note).toMatchObject({ title: 'Obra', source: 'import', userDoc: null })
    expect(new Date(note.createdAt).getDate()).toBe(4)
    expect(segments(noteId).map((s) => [s.speaker, s.text])).toEqual([['Marina', 'Fechamos em março.'], ['Rui', 'Eu mando a lista.'], ['Marina', 'Combinado.'], ['Rui', 'Até sexta.']])
  })
  it('keeps the times of VTT and SRT, and is dated as its file', async () => {
    const at = new Date(2025, 5, 2, 10).getTime()
    const vtt = await t.api.importTranscript({ name: 'a.vtt', text: 'WEBVTT\n\n00:00:05.000 --> 00:00:07.000\n<v Ana>Bom dia</v>\n', at })
    expect(segments(vtt.noteId)).toMatchObject([{ speaker: 'Ana', start_ms: 5000, end_ms: 7000, text: 'Bom dia' }])
    expect(t.service.get(vtt.noteId).createdAt).toBe(at)
    const srt = await t.api.importTranscript({ name: 'b.srt', text: '1\n00:01:05,000 --> 00:01:07,000\nTudo certo\n' })
    expect(segments(srt.noteId)).toMatchObject([{ start_ms: 65_000, text: 'Tudo certo' }])
  })
  it('without a name leaves the note untitled, for its title to be written later', async () => {
    const { noteId } = await t.api.importTranscript({ name: '', text: TALK })
    expect(t.service.get(noteId)).toMatchObject({ title: '', titleSource: 'none' })
  })
  it('a second time finds the note already made, also one made by an import', async () => {
    const vtt = 'WEBVTT\n\n00:00:05.000 --> 00:00:07.000\nBom dia\n'
    await importPaths(t, [put('Reunião.vtt', vtt)])
    expect(await t.api.importTranscript({ name: 'Reunião.vtt', text: vtt })).toEqual({ noteId: all()[0]!.id, made: false })
    expect(all()).toHaveLength(1)
  })
  it('makes no note of a text without one line', async () => {
    await expect(t.api.importTranscript({ name: 'a.vtt', text: 'WEBVTT\n\n00:00:05.000 --> 00:00:07.000\n\n' })).rejects.toMatchObject({ code: 'import_no_transcript' })
    await expect(t.api.importTranscript({ name: 'a.txt', text: '  \n' })).rejects.toMatchObject({ code: 'import_no_transcript' })
    expect(all()).toHaveLength(0)
  })
  it('is told from other text', () => {
    expect(looksLikeTranscript(TALK)).toBe(true)
    expect(looksLikeTranscript('WEBVTT\n\n00:05.000 --> 00:07.000\nOi')).toBe(true)
    expect(looksLikeTranscript('1\r\n00:00:05,000 --> 00:00:07,000\r\nOi')).toBe(true)
    expect(looksLikeTranscript('[00:01] Oi\n[00:04] Tudo bem?\n[00:09] Tudo.\n[1:00:12] Vamos')).toBe(true)
    expect(looksLikeTranscript('00:01 Ana: Oi\nmais uma linha\n00:04 Rui: Tudo bem?\n00:09 Ana: Tudo.')).toBe(true)
    expect(looksLikeTranscript('Ana (00:12): Oi\nRui (00:14): Olá\nAna (00:18): Vamos\nRui (00:20): Vamos')).toBe(true)
    // labels are not speakers, and neither is one line with a time in it
    expect(looksLikeTranscript('Data: hoje\nLocal: sala 2\nPreço: 10\nPrazo: sexta\nCor: azul')).toBe(false)
    expect(looksLikeTranscript('A reunião foi às 10:30.\nFalamos do preço.\nFicou tudo certo.\nVoltamos na sexta.\nFim.')).toBe(false)
    expect(looksLikeTranscript('if (a --> 0) {\n  b()\n}\n')).toBe(false)
    expect(looksLikeTranscript('Ana: oi')).toBe(false)
  })
  it('is told quickly from long text with nothing in it', () => {
    const from = performance.now()
    for (const c of ['\n', ' ', '\t', '1 ']) expect(looksLikeTranscript(`${c.repeat(60_000)}x`)).toBe(false)
    expect(performance.now() - from).toBeLessThan(1000)
  })
})
