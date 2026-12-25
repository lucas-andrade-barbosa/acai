import { inflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Parts } from '@shared/contracts/documents'
import { docToMarkdown, docToPlain, markdownToDoc } from '@shared/doc'
import { docToHtml } from '@shared/html'
import type { Doc, DocNode } from '@shared/types'
import { clock } from '@shared/text'
import { compose, fileName } from '@main/modules/documents/compose'
import { docToDocx, readPicture, type Picture } from '@main/modules/documents/docx'
import { Copies, spokenLines } from '@main/modules/documents/service'
import { outgoing, scrub } from '@main/modules/documents/pictures'
import { parseTranscriptText } from '@main/modules/transfer/subtitles'
import { tidyMarkdown } from '@main/modules/transfer/text'
import { migrations, Versions } from '@main/modules/documents/versions'
import notesModule from '@main/modules/notes'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
beforeEach(() => { t = testHost([notesModule, { id: 'recording', migrations: RECORDING_MIGRATIONS, setup() {} }]) })
afterEach(() => t.dispose())
const ctx = () => t.host.ctx('test')
const notes = () => ctx().use('notes')
/** these notes have no files: `copy-files.test.ts` is about those */
const copies = () => new Copies(ctx().db, notes, () => ({ copies: async () => ({ place() {}, drop() {} }) }), () => 'pt-BR')
const doc = (text: string): Doc => markdownToDoc(text)
const ALL: Parts = { userNotes: true, aiNotes: true, people: true, transcript: true }
const say = (noteId: string, start: number, text: string, speaker: string | null = null, id = crypto.randomUUID() as string) => {
  ctx().db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES (:id, :noteId, 'system', :speaker, :start, :end, :text)", { id, noteId, speaker, start, end: start + 900, text })
  return id
}

describe('what leaves the app', () => {
  it('puts the chosen parts in one document, without links back into the app', () => {
    const id = notes().create({ title: 'Semanal' }).id
    notes().setPeople(id, [{ name: 'Ana Souza', email: 'ana@orbita.test' }, { name: 'rui@orbita.test', email: 'rui@orbita.test' }])
    notes().update(id, { userDoc: doc('# Meu título\n\nlembrar'), aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Decidido ' }, { type: 'text', text: '1:05', marks: [{ type: 'link', attrs: { href: `acai:/note/${id}?panel=transcript&line=x` } }] }] }] } })
    const lines = [{ startMs: 0, endMs: 800, speaker: 'Ana', source: 'system' as const, text: 'oi' }, { startMs: 900, endMs: 1800, speaker: 'Ana', source: 'system' as const, text: 'tudo bem' }, { startMs: 65000, endMs: 66000, speaker: null, source: 'mic' as const, text: 'sim' }]
    const md = docToMarkdown(compose(notes().get(id), lines, ALL, 'pt-BR', clock))
    expect(md).toMatch(/^# Semanal\n\n.+\n\n\*\*Participantes:\*\* Ana Souza, rui\n\n## Notas da IA\n\nDecidido\n\n## Minhas notas\n\n### Meu título\n\nlembrar\n\n## Transcrição\n\n\*\*Ana\*\* \(0:00\): oi tudo bem\n\n\*\*Eu\*\* \(1:05\): sim$/)
    expect(md).not.toContain('acai:')
    // one part alone needs no title
    expect(docToMarkdown(compose(notes().get(id), lines, { ...ALL, aiNotes: false, transcript: false, people: false }, 'en', clock))).toMatch(/\n\n## Meu título\n\nlembrar$/)
  })
  it('shows no times for a transcript that came without them', () => {
    const lines = parseTranscriptText('Ana: oi\nRui: tudo bem\nAna: sim').map((l) => ({ ...l, source: 'system' as const }))
    const said = (l: typeof lines) => docToPlain(compose(notes().create({ title: 'a' }), l, ALL, 'pt-BR', clock)).split('\n\n').slice(2)
    expect(said(lines)).toEqual(['Ana: oi', 'Rui: tudo bem', 'Ana: sim'])
    expect(said(lines.map((l, i) => ({ ...l, startMs: i * 2000, endMs: i * 2000 + 900 })))).toEqual(['Ana (0:00): oi', 'Rui (0:02): tudo bem', 'Ana (0:04): sim'])
  })
  it('keeps spaces outside marks, where Markdown needs them', () => {
    const bold = (text: string) => ({ type: 'text', text, marks: [{ type: 'bold' }] })
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, bold(' b '), bold(' '), { type: 'text', text: 'c' }] }] })).toBe('a **b**  c')
  })
  it('makes file names Windows accepts', () => {
    expect(fileName('Plano: 50/50 "final"?')).toBe('Plano 50 50 final')
    expect(fileName('CON')).toBe('_CON')
    expect(fileName('...')).toBe('_')
    expect([...fileName('ação 🍇'.repeat(60))].length).toBeLessThanOrEqual(100)
  })
  it('writes HTML that cannot carry anything but text', () => {
    const evil: Doc = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }, { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }, { type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://a.test/"onclick="x' } }] }] },
      { type: 'image', attrs: { src: 'https://a.test/x.png', alt: '"><img src=x onerror=alert(1)>' } },
      { type: 'orderedList', attrs: { start: '1" onclick="x' }, content: [] }, { type: 'desconhecido', content: [{ type: 'text', text: 'fica' }] },
    ] }
    const html = docToHtml(evil)
    expect(html).not.toMatch(/<script|javascript:|<img|"onclick|" onclick/)
    expect(html).toContain('fica')
    const size = (width: unknown) => docToHtml({ type: 'doc', content: [{ type: 'image', attrs: { src: 'x', alt: 'a', width } }] }, () => 'data:,')
    expect([size(300), size('1" onload="x'), size(null)]).toEqual(['<img src="data:," alt="a" width="300">', '<img src="data:," alt="a">', '<img src="data:," alt="a">'])
    expect(docToHtml(doc('==a=='))).toBe('<p><mark>a</mark></p>')
  })
  it('writes lists, tasks and tables as HTML', () => {
    expect(docToHtml(doc('5. a\n   - b\n\n- [x] c\n\n| d |\n|---|\n| e |'))).toBe('<ol start="5"><li><p>a</p><ul><li><p>b</p></li></ul></li></ol><ul style="list-style:none;padding-left:4px"><li><p>☑ c</p></li></ul><table><tbody><tr><th><p>d</p></th></tr><tr><td><p>e</p></td></tr></tbody></table>')
  })
})

/** Reads the files of a ZIP through its directory, as Word does. */
function unzip(b: Buffer): Record<string, string> {
  const end = b.lastIndexOf('PK\x05\x06', undefined, 'latin1'), out: Record<string, string> = {}
  let at = b.readUInt32LE(end + 16)
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    const name = b.toString('utf8', at + 46, at + 46 + b.readUInt16LE(at + 28)), start = b.readUInt32LE(at + 42)
    const data = start + 30 + b.readUInt16LE(start + 26) + b.readUInt16LE(start + 28)
    out[name] = inflateRawSync(b.subarray(data, data + b.readUInt32LE(at + 20))).toString('utf8')
    at += 46 + b.readUInt16LE(at + 28)
  }
  return out
}
/** Every tag closes, in order. */
function wellFormed(xml: string): void {
  const open: string[] = []
  for (const [, close, name, self] of xml.replace(/^<\?.*?\?>\s*/, '').matchAll(/<(\/?)([\w:]+)(?:\s+[\w:]+="[^"<]*")*\s*(\/?)>/g)) {
    if (self) continue
    if (close) expect(open.pop()).toBe(name); else open.push(name!)
  }
  expect(open).toEqual([])
  expect(xml.replace(/^<\?.*?\?>\s*/, '').replace(/<\/?[\w:]+(?:\s+[\w:]+="[^"<]*")*\s*\/?>/g, '')).not.toMatch(/[<>]/)
}
describe('Word documents', () => {
  const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const picture = (): Picture | null => readPicture(PIXEL)
  const write = (d: Doc) => unzip(docToDocx(d, { title: 'A & B', lang: 'pt-BR', picture }))
  it('holds every kind of block, well formed', () => {
    const files = write(doc('# T\n\n**n** *i* ~~r~~ `c` [l](https://a.test/?a=1&b=2)\n\n- a\n  - b\n    texto\n- [x] t\n\n3. x\n4. y\n\n1. z\n\n> q\n\n```\nif (a < b) {\n\tc\n}\n```\n\n---\n\n| h |\n|---|\n| c |\n\n![f](acai-file://attachment/1)'))
    for (const [name, xml] of Object.entries(files)) if (/\.(xml|rels)$/.test(name)) wellFormed(xml)
    const body = files['word/document.xml']!
    for (const part of ['Heading1', '<w:b/>', '<w:i/>', '<w:strike/>', 'Consolas', 'r:id="link1"', '☑ ', '"Quote"', '"Code"', '<w:tbl>', 'r:embed="image1"', '&#60; b', '<w:tab/>']) expect(body).toContain(part)
    expect(files['word/_rels/document.xml.rels']).toContain('https://a.test/?a=1&#38;b=2')
    expect(files['word/numbering.xml']).toContain('<w:startOverride w:val="3"/>')
    expect(Object.keys(files)).toContain('word/media/image1.png')
  })
  it('shows highlights and gives pictures the size they have in the note', () => {
    const image = (width: number | null) => write({ type: 'doc', content: [{ type: 'image', attrs: { src: 'acai-file://attachment/1', width } }] })['word/document.xml']
    expect(image(300)).toContain('<wp:extent cx="2857500" cy="2857500"/>')
    expect(image(4000)).toContain('<wp:extent cx="5760000" cy="5760000"/>')
    expect(image(null)).toContain('<wp:extent cx="9525" cy="9525"/>')
    expect(write(doc('==a=='))['word/document.xml']).toContain('<w:highlight w:val="yellow"/>')
  })
  it('counts each numbered list on its own', () => {
    const body = write({ type: 'doc', content: [...doc('1. a').content!, ...doc('1. b').content!] })['word/document.xml']!
    expect([...body.matchAll(/w:numId w:val="(\d+)"/g)].map((m) => m[1])).toEqual(['2', '3'])
  })
  it('drops characters Word refuses, and keeps emoji', () => {
    expect(write({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a\u0000\u000bb\ud800c🍇' }] }] })['word/document.xml']).toContain('>abc🍇<')
  })
  it('keeps joined cells joined', () => {
    const cell = (text: string, attrs = {}): DocNode => ({ type: 'tableCell', attrs, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
    const body = write({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('a', { rowspan: 2 }), cell('b')] }, { type: 'tableRow', content: [cell('c')] }, { type: 'tableRow', content: [cell('d', { colspan: 2 })] }] }] })['word/document.xml']!
    expect([...body.matchAll(/<w:tr>(.*?)<\/w:tr>/g)].map((r) => r[1]!.match(/<w:tc>/g)!.length)).toEqual([2, 2, 1])
    expect(body).toContain('<w:vMerge w:val="restart"/>')
    expect(body).toContain('<w:gridSpan w:val="2"/>')
  })
  it('reads the size of pictures and refuses other files', () => {
    expect(readPicture(PIXEL)).toMatchObject({ type: 'png', width: 1, height: 1 })
    expect(readPicture(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 30, 1]))).toMatchObject({ type: 'jpg', width: 30, height: 20 })
    for (const bad of [Buffer.alloc(0), Buffer.from('RIFF....WEBP'), Buffer.from([0xff, 0xd8, 0xff])]) expect(readPicture(bad)).toBeNull()
  })
})

describe('versions', () => {
  const start = 1_800_000_000_000, minute = 60_000
  let versions: Versions, id: string
  beforeEach(() => { ctx().db.migrate(migrations); versions = new Versions(ctx().db, () => {}); id = notes().create({ title: 'n' }).id })
  const write = (text: string, at: number) => { notes().update(id, { userDoc: doc(text) }); versions.keep(id, start + at) }
  const texts = () => versions.list(id).map((v) => v.start)
  it('keeps one version for each sitting', () => {
    write('um', 0); write('um dois', minute); write('um dois três', 3 * minute)
    expect(texts()).toEqual(['um dois três'])
    write('um dois três quatro', 20 * minute)
    expect(texts()).toEqual(['um dois três quatro', 'um dois três'])
    expect(versions.list(id)[0]).toMatchObject({ current: true, words: 4 })
  })
  it('starts another during a long sitting', () => {
    for (let m = 0; m <= 25; m++) write(`texto ${'x '.repeat(m)}`, m * minute)
    expect(texts()).toHaveLength(3)
  })
  it('keeps the text from before most of it was deleted at once', () => {
    const long = 'palavra '.repeat(40).trim()
    write(long, 0); write('a', 1000); write('ab', 2000)
    expect(texts()).toEqual(['ab', long.slice(0, 120)])
  })
  it('ignores saves that change nothing, and forgets the oldest beyond the limit', () => {
    write('a', 0); write('a', 30 * minute)
    expect(texts()).toEqual(['a'])
    for (let i = 1; i <= 80; i++) write(`v${i}`, i * 60 * minute)
    expect(texts()).toHaveLength(60)
    expect(texts()[0]).toBe('v80')
  })
  it('goes with the note', () => {
    write('a', 0)
    expect(() => versions.doc('outra', versions.list(id)[0]!.id)).toThrow()
    notes().trash([id]); notes().destroy([id])
    expect(ctx().db.get<{ n: number }>('SELECT count(*) AS n FROM own_note_versions')!.n).toBe(0)
  })
})

describe('duplicating and merging', () => {
  const lines = (id: string) => ctx().db.all<{ id: string; text: string; start_ms: number }>('SELECT id, text, start_ms FROM segments WHERE note_id = :id ORDER BY start_ms', { id })
  const linked = (id: string, line: string): Doc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ponto', marks: [{ type: 'link', attrs: { href: `acai:/note/${id}?panel=transcript&line=${line}` } }] }] }] })
  it('duplicates a note with its conversation, and links that open the copy', async () => {
    const folder = notes().saveFolder({ name: 'Clientes' }), from = notes().create({ title: 'Acme', folderId: folder.id })
    notes().setPeople(from.id, [{ name: 'Ana', email: 'ana@orbita.test' }])
    const line = say(from.id, 0, 'oi')
    notes().update(from.id, { userDoc: doc('texto'), aiDoc: linked(from.id, line), startedAt: 5 })
    const to = await copies().duplicate(from.id)
    expect(to).toMatchObject({ title: 'Acme (cópia)', folderIds: [folder.id], startedAt: 5, userText: 'texto' })
    expect(to.people.map((p) => p.name)).toEqual(['Ana'])
    const [copied] = lines(to.id)
    expect(copied!.id).not.toBe(line)
    expect(to.aiDoc).toEqual(linked(to.id, copied!.id))
    expect(notes().get(from.id).trashedAt).toBeNull()
  })
  it('merges in the order things happened and moves the originals to the trash', async () => {
    const a = notes().create({ title: 'Manhã', createdAt: 1000 }), b = notes().create({ title: 'Tarde', createdAt: 2000 }), c = notes().create({ title: 'Vazia', createdAt: 3000 })
    notes().setPeople(a.id, [{ name: 'Ana', email: 'ana@orbita.test' }]); notes().setPeople(b.id, [{ name: 'Ana', email: 'ana@orbita.test' }, { name: 'Rui', email: 'rui@orbita.test' }])
    say(a.id, 0, 'bom dia'); say(a.id, 5000, 'até logo')
    const line = say(b.id, 100, 'boa tarde')
    notes().update(a.id, { userDoc: doc('um') }); notes().update(b.id, { userDoc: doc('dois'), aiDoc: linked(b.id, line) })
    const to = await copies().merge([c.id, b.id, a.id])
    expect(to).toMatchObject({ title: 'Manhã', createdAt: 1000 })
    expect(docToMarkdown(to.userDoc)).toBe('# Manhã\n\num\n\n# Tarde\n\ndois')
    expect(to.people.map((p) => p.name).sort()).toEqual(['Ana', 'Rui'])
    expect(lines(to.id).map((l) => [l.start_ms, l.text])).toEqual([[0, 'bom dia'], [5000, 'até logo'], [6000, 'boa tarde']])
    expect(to.aiDoc).toEqual(linked(to.id, lines(to.id)[2]!.id))
    for (const n of [a, b, c]) expect(notes().get(n.id).trashedAt).not.toBeNull()
  })
})

it('keeps who speaks and what is hidden in a copy, and lets no hidden line out', async () => {
  const id = notes().create({ title: 'Obra' }).id
  const shown = say(id, 0, 'O frete sai na quinta', 'Marina'), echo = say(id, 1000, 'eco do frete')
  ctx().db.run("UPDATE segments SET voice = 'n:1:rec', named = 1 WHERE id = :shown", { shown })
  ctx().db.run("UPDATE segments SET voice = 'r:rec', hidden = 1 WHERE id = :echo", { echo })
  ctx().db.run("INSERT INTO voice_names (note_id, source, voice, name) VALUES (:id, 'system', 'n:1:rec', 'Marina')", { id })
  const other = notes().create({ title: 'Jardim' }).id
  say(other, 0, 'outra conversa')
  const of = (note: string) => ctx().db.all<{ text: string; voice: string | null; named: number; hidden: number }>('SELECT text, voice, named, hidden FROM segments WHERE note_id = :note ORDER BY start_ms', { note })
  const lines = [{ text: 'O frete sai na quinta', voice: 'n:1:rec', named: 1, hidden: 0 }, { text: 'eco do frete', voice: 'r:rec', named: 0, hidden: 1 }]
  const copy = await copies().duplicate(id)
  expect(of(copy.id)).toEqual(lines)
  const merged = await copies().merge([id, other])
  expect(of(merged.id).slice(0, 2)).toEqual(lines)
  for (const note of [copy.id, merged.id]) expect(ctx().db.all('SELECT voice, name FROM voice_names WHERE note_id = :note', { note })).toEqual([{ voice: 'n:1:rec', name: 'Marina' }])
  expect(spokenLines(ctx().db, copy.id).map((l) => l.text)).toEqual(['O frete sai na quinta'])
})

const one = (node: DocNode): Doc => ({ type: 'doc', content: [node] })
const t_ = (text: string, type?: string): DocNode => ({ type: 'text', text, ...(type ? { marks: [{ type }] } : {}) })
const pp = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content })
/** what an import does with a file of this app */
const back = (md: string) => markdownToDoc(tidyMarkdown(md, { tables: true }))

describe('Markdown that leaves the app', () => {
  const texts = ['# not a heading', '- not a list', '+ nor this', '1986. a year', '2) two', '> not a quote', '---', '***', '___', '| a |', '-|', '[x] not a task', '**not bold** and *not italic*',
    '~~kept~~', '`not code`', '``` not a fence', '<img src=https://t.test/x.png>', '<!-- not a comment -->', '&amp; stays', '[a](https://a.test) is text', '![a](https://a.test/x.png)', '[[not a wiki link]]', 'C:\\Users\\ana_b\\*', 'ends in \\', 'x!', 'title #', '==not marked==', 'a==1 && b==2', '=====', 'x ==', '== y', 'snake_case', '_x_']
  it.each(texts)('keeps %j as the text it is, wherever it stands', (text) => {
    for (const doc of [
      one(pp(t_(text))), one(pp(t_('a '), t_(text, 'bold'), t_(' z'))), one({ type: 'heading', attrs: { level: 2 }, content: [t_(text)] }),
      one({ type: 'bulletList', content: [{ type: 'listItem', content: [pp(t_(text))] }] }),
      one({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [pp(t_(text))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [pp(t_(text))] }] }] }),
    ]) expect(back(docToMarkdown(doc, { escape: true }))).toEqual(doc)
  })
  it('leaves no live HTML', () => {
    expect(docToMarkdown(one(pp(t_('<img src=x> <script>'))), { escape: true })).not.toMatch(/(^|[^\\])<[a-z]/)
  })
  it('cannot be broken out of by the code itself', () => {
    const doc = one({ type: 'codeBlock', attrs: { language: null }, content: [t_('a\n```\n<img src=x>\n````\nb')] })
    expect(back(docToMarkdown(doc, { escape: true }))).toEqual(doc)
    const inline = one(pp(t_('a '), t_('x ` y `` <!-- z -->', 'code'), t_(' b')))
    expect(back(docToMarkdown(inline, { escape: true }))).toEqual(inline)
  })
  it('keeps a whole note through an import, tables and all', () => {
    const doc = markdownToDoc('## Plano\n\n- [x] feito\n  - dentro\n\n5. cinco\n\n> citação\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nx()\n```\n\n**forte** [site](https://a.test/p) 🍇 שלום')
    expect(back(docToMarkdown(doc, { escape: true }))).toEqual(doc)
  })
  it('keeps highlighted text beside every other mark, and only its words inside a word', () => {
    const many = (...types: string[]) => types.map((type) => ({ type }))
    const doc = one(pp(t_('a '), t_('b == c', 'highlight'), t_(' '), { type: 'text', text: 'd', marks: many('bold', 'highlight') }, t_('e', 'highlight'), t_('. ')
      , { type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://a.test/?a=1' } }, { type: 'highlight' }] }, t_(' fim')))
    expect(back(docToMarkdown(doc, { escape: true }))).toEqual(doc)
    expect(docToMarkdown(one(pp(t_('des'), t_('taca', 'highlight'), t_('do'))), { escape: true })).toBe('destacado')
    expect(docToMarkdown(one(pp(t_('um ', 'highlight'), { type: 'text', text: 'dois', marks: many('highlight', 'underline') })))).toBe('==um dois==')
  })
  it('is as written for the model', () => {
    expect(docToMarkdown(one(pp(t_('a_b * c [d]'))))).toBe('a_b * c [d]')
  })
})

describe('plain text', () => {
  it('keeps bullets, numbers, done marks and where links lead', () => {
    const doc = markdownToDoc('- um\n  - dois\n\n3. três\n\n- [x] feito\n- [ ] falta\n\nver o [site](https://a.test/p) e <x>')
    expect(docToPlain(doc)).toBe('- um\n  - dois\n\n3. três\n\n- [x] feito\n- [ ] falta\n\nver o site (https://a.test/p) e <x>')
  })
})

describe('pictures that leave', () => {
  const segment = (kind: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, kind, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body])
  /** an EXIF block that says the picture is turned, and where it was taken */
  const exif = (orientation: number) => {
    const b = Buffer.from('4d4d002a000000080001011200030000000100000000000000000000', 'hex')
    b.writeUInt16BE(orientation, 18)
    return Buffer.concat([b, Buffer.from('GPS -23.55 -46.63')])
  }
  const jpg = (orientation: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), exif(orientation)])), segment(0xfe, Buffer.from('GPS in a comment')),
    segment(0xc0, Buffer.from([8, 0, 2, 0, 3, 1, 1, 0x11, 0])), segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd9]), Buffer.from('GPS video appended')])
  it('take off where a photo was taken, and keep which way up it goes', () => {
    const turned = scrub({ data: jpg(6), mime: 'image/jpeg' })!
    expect(turned.data.toString('latin1')).not.toContain('GPS')
    expect(turned.turned).toBe(6)
    expect(scrub(turned)!.turned).toBe(6)
    expect(readPicture(turned.data)).toMatchObject({ type: 'jpg', width: 3, height: 2 })
    expect([...turned.data.subarray(-6)]).toEqual([0x12, 0xff, 0x00, 0x34, 0xff, 0xd9])
    expect(scrub({ data: jpg(1), mime: 'image/jpeg' })!.data.toString('latin1')).not.toContain('Exif')
  })
  it('does the same for PNG and WebP', () => {
    const chunk = (type: string, body: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32BE(body.length); head.write(type, 4, 'latin1'); return Buffer.concat([head, body, Buffer.alloc(4)]) }
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', Buffer.alloc(13, 1)), chunk('eXIf', exif(1)), chunk('tEXt', Buffer.from('GPS')), chunk('IEND', Buffer.alloc(0))])
    expect(scrub({ data: png, mime: 'image/png' })!.data.toString('latin1')).not.toContain('GPS')
    const riff = (type: string, body: Buffer) => { const head = Buffer.alloc(8); head.write(type, 0, 'latin1'); head.writeUInt32LE(body.length, 4); return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]) }
    const inside = Buffer.concat([riff('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), riff('VP8 ', Buffer.from('pixels')), riff('EXIF', exif(6)), riff('XMP ', Buffer.from('GPS'))])
    const webp = Buffer.concat([riff('RIFF', Buffer.concat([Buffer.from('WEBP'), inside]))])
    const out = scrub({ data: webp, mime: 'image/webp' })!
    expect(out.data.toString('latin1')).not.toContain('GPS')
    expect([out.turned, out.data.readUInt32LE(4), out.data[20]]).toEqual([6, out.data.length - 8, 0x08])
  })
  it('are drawn again when the file being written cannot hold them as they are', async () => {
    const drawn = { data: Buffer.from('png'), mime: 'image/png' }
    const word = { holds: ['image/png', 'image/jpeg', 'image/gif'], upright: true }
    const redraw = async () => drawn
    expect(await outgoing({ data: jpg(6), mime: 'image/jpeg' }, redraw, word)).toBe(drawn)
    expect(await outgoing({ data: Buffer.from('ftypavif'), mime: 'image/avif' }, redraw)).toBe(drawn)
    expect((await outgoing({ data: jpg(1), mime: 'image/jpeg' }, redraw, word))!.mime).toBe('image/jpeg')
    // nothing that could still say where it was taken goes out
    expect(await outgoing({ data: Buffer.from('ftypavif GPS'), mime: 'image/avif' }, async () => null)).toBeNull()
  })
  it('are named in a Word file when they cannot be put in', () => {
    const file = unzip(docToDocx(one({ type: 'image', attrs: { src: 'x', alt: null } }), { title: 't', lang: 'pt-BR', missing: 'Imagem', picture: () => null }))
    expect(file['word/document.xml']).toContain('[Imagem]')
  })
})

describe('what was noted about telling the participants', () => {
  const mark = (recording: number | null, agreedAt: number | null = null) => ({ recording, at: Date.UTC(2026, 0, 5, 14), agreedAt, imported: false })
  const make = (title: string, startedAt: number, told: unknown) => {
    const { id } = notes().create({ title })
    notes().update(id, { startedAt, meta: { told } })
    return id
  }
  it('leaves the document with the participants switched off', () => {
    const id = make('a', 1, [mark(Date.UTC(2026, 0, 5, 13), Date.UTC(2026, 0, 5, 15))])
    const written = (parts: Parts) => docToPlain(compose(notes().get(id), [], parts, 'en', clock))
    expect(written(ALL)).toContain('attendees told (noted on')
    expect(written(ALL)).toContain('and agreed (noted on')
    expect(written({ ...ALL, people: false })).not.toMatch(/told|agreed/)
  })
  it('goes with a copy and with each conversation of a merge', async () => {
    const a = make('a', 100, [mark(100, 200)]), b = make('b', 500, [mark(null)])
    expect((await copies().duplicate(a)).meta.told).toEqual([mark(100, 200)])
    expect((await copies().merge([a, b])).meta.told).toEqual([mark(100, 200), mark(500)])
  })
  it('keeps one mark for one conversation, and tells apart meetings that were never started', async () => {
    const bare = (title: string, createdAt: number) => {
      const { id } = notes().create({ title, createdAt })
      notes().update(id, { meta: { told: [mark(null)] } })
      return id
    }
    expect((await copies().merge([bare('a', 1000), bare('b', 2000)])).meta.told).toEqual([mark(1000), mark(2000)])
    const c = make('c', 100, [mark(100)])
    expect((await copies().merge([c, (await copies().duplicate(c)).id])).meta.told).toEqual([mark(100)])
  })
  it('keeps an agreement when a merged note is merged again', async () => {
    const a = make('a', 100, [mark(100, 200)]), b = notes().create({ title: 'b' }).id
    const m = (await copies().merge([a, b])).id
    // noted afterwards about the other conversation, in a note that starts when the first one did
    notes().update(m, { meta: { ...notes().get(m).meta, told: [mark(100, 200), mark(null)] } })
    const again = (await copies().merge([m, notes().create({ title: 'c' }).id])).meta.told as { recording: number; agreedAt: number | null }[]
    expect(again.map((x) => x.agreedAt)).toContain(200)
    expect(again).toHaveLength(2)
    expect(new Set(again.map((x) => x.recording)).size).toBe(2)
  })
  it('says whether something is left to note in a copy or a merge', async () => {
    const noted = () => make('a', 100, [mark(100)]), other = () => make('b', 500, [mark(500)])
    expect((await copies().merge([noted(), other()])).meta.untold).toBeUndefined()
    expect((await copies().duplicate(noted())).meta.untold).toBeUndefined()
    const half = await copies().merge([noted(), notes().create({ title: 'c' }).id])
    expect(half.meta.untold).toBe(true)
    expect((await copies().merge([half.id, other()])).meta.untold).toBe(true)
    // recorded twice and noted once
    const two = noted()
    for (const at of [100, 900]) ctx().db.run('INSERT INTO recording_sessions (id, note_id, started_at, offset_ms, seen_at) VALUES (:sid, :id, :at, 0, :at)', { sid: `${two}${at}`, id: two, at })
    expect((await copies().duplicate(two)).meta.untold).toBe(true)
  })
})
