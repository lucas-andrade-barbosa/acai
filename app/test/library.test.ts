import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { libraryContract, MARK_CLOSE, MARK_OPEN } from '@shared/contracts/library'
import { notesContract } from '@shared/contracts/notes'
import { markdownToDoc } from '@shared/doc'
import libraryModule from '@main/modules/library'
import notesModule from '@main/modules/notes'
import { setSystemLocale } from '@main/language'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
beforeEach(() => { t = testHost([notesModule, libraryModule]) })
afterEach(() => t.dispose())
const notes = () => t.client(notesContract)
const library = () => t.client(libraryContract)
const service = () => t.host.ctx('test').use('library')
const say = (noteId: string, startMs: number, text: string, speaker: string | null = null, source = 'mic') =>
  t.host.db.run('INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES (:id, :noteId, :source, :speaker, :startMs, :endMs, :text)', { id: `${noteId}-${startMs}`, noteId, source, speaker, startMs, endMs: startMs + 1000, text })

describe('search', () => {
  it('one note with many matching lines does not hide the others', async () => {
    const loud = await notes().create({ title: 'longa' })
    for (let i = 0; i < 200; i++) say(loud.id, i * 1000, 'prazo')
    const others = []
    for (let i = 0; i < 10; i++) { const n = await notes().create({ title: `n${i}` }); say(n.id, 0, 'falamos bastante sobre o novo prazo de entrega do projeto'); others.push(n.id) }
    const hits = await library().search({ query: 'prazo' })
    expect(hits.map((h) => h.note.id).sort()).toEqual([loud.id, ...others].sort())
    expect(hits.find((h) => h.note.id === loud.id)!.passages).toHaveLength(3)
    expect(new Set(service().search('prazo', { limit: 30 }).map((h) => h.noteId)).size).toBe(11)
    expect(service().search('prazo', { scope: { kind: 'note', noteId: loud.id }, limit: 30 })).toHaveLength(30)
  })
  it('stays fast with a pasted page as the query', async () => {
    const n = await notes().create({ title: 'a' })
    for (let i = 0; i < 300; i++) say(n.id, i, `a palavra${i} ficou`)
    const start = performance.now()
    await library().search({ query: 'a '.repeat(250) })
    service().search(Array.from({ length: 1000 }, (_, i) => `palavra${i}`).join(' '))
    expect(performance.now() - start).toBeLessThan(1000)
  })
  it('keeps short words and numbers that mean something', async () => {
    const n = await notes().create({ title: 'n' })
    say(n.id, 0, 'abrimos vaga no comercial'); say(n.id, 1000, 'abrimos vaga no RH'); say(n.id, 2000, 'a meta caiu'); say(n.id, 3000, 'a meta é 15')
    const lines = async (query: string) => (await library().search({ query }))[0]?.passages.map((p) => p.startMs)
    expect(await lines('vaga RH')).toEqual([1000])
    expect(await lines('meta 15')).toEqual([3000])
  })
  it('shows the part of a long line around the word found', async () => {
    const n = await notes().create({ title: 'n' })
    const filler = Array.from({ length: 60 }, (_, i) => `p${i}`).join(' ')
    say(n.id, 0, `${filler} orçamento, fechado ${filler}`)
    const [hit] = await library().search({ query: 'orcamento' })
    const text = hit!.passages[0]!.snippet
    expect(text).toMatch(/^…p54 .*\u0001orçamento\u0002, fechado p0 .*…$/)
    expect(text.split(' ')).toHaveLength(24)
  })
  it('finds words spread over the title, the notes and the conversation', async () => {
    const n = await notes().create({ title: 'Acme' })
    say(n.id, 0, 'olá a todos'); say(n.id, 1000, 'falta assinar o contrato'); say(n.id, 2000, 'o prazo é sexta')
    const other = await notes().create({ title: 'Outra' })
    say(other.id, 0, 'contrato sem relação')
    const titles = async (query: string) => (await library().search({ query })).map((h) => [h.note.title, h.passages.map((p) => p.startMs)])
    expect(await titles('acme contrato')).toEqual([['Acme', [1000]]])
    expect(await titles('contrato prazo')).toEqual([['Acme', [1000, 2000]]])
    expect(await titles('acme prazo contrato inexistente')).toEqual([])
  })
  it('gives the chat the best line of each meeting of a folder first, and of one meeting too', async () => {
    const folder = await notes().saveFolder({ name: 'Clientes' }), ids: string[] = []
    for (let i = 0; i < 10; i++) {
      const n = await notes().create({ title: `n${i}`, folderId: folder.id })
      for (let j = 0; j < 6; j++) say(n.id, j * 1000, `o contrato número ${j} foi lido na parte ${j}`)
      say(n.id, 9000, `contrato e multa por atraso combinados, caso ${i}`)
      ids.push(n.id)
    }
    const question = 'Quais multas por atraso no contrato foram negociadas?'
    const hits = service().search(question, { scope: { kind: 'folder', folderId: folder.id }, limit: 12 })
    expect(hits.filter((h) => h.startMs === 9000).map((h) => h.noteId).sort()).toEqual([...ids].sort())
    expect(hits.slice(0, 10).every((h) => h.startMs === 9000)).toBe(true)
    expect(service().search(question, { scope: { kind: 'note', noteId: ids[0]! }, limit: 4 })[0]!.startMs).toBe(9000)
  })
  it('does not ask for small words, unless there is nothing else', async () => {
    await notes().create({ title: 'Proposta Acme' }); await notes().create({ title: 'Reunião Ana' })
    const said = await notes().create({ title: 'n' })
    say(said.id, 0, 'fechamos o contrato novo'); say(said.id, 1000, 'era para ontem')
    const titles = async (query: string) => (await library().search({ query })).map((h) => h.note.title)
    for (const q of ['proposta da acme', 'proposta para acme', 'the acme', 'proposta com a acme', 'de acme']) expect(await titles(q), q).toEqual(['Proposta Acme'])
    expect(await titles('reunião com ana')).toEqual(['Reunião Ana'])
    expect(await titles('acme com o contrato')).toEqual([])
    expect(await titles('para')).toEqual(['n'])
    await notes().create({ title: 'Proposta da Acme' })
    expect((await titles('proposta da acme'))[0]).toBe('Proposta da Acme')
  })
  it('takes words between quotes exactly as written, in that order', async () => {
    await notes().create({ title: 'Valor de entrada' }); await notes().create({ title: 'Sala de valor' })
    const said = await notes().create({ title: 'n' })
    say(said.id, 0, 'o prazo de entrega mudou'); say(said.id, 1000, 'a entrega de prazo'); say(said.id, 2000, 'prazo de entregas')
    const titles = async (query: string) => (await library().search({ query })).map((h) => h.note.title)
    expect(await titles('"de valor"')).toEqual(['Sala de valor'])
    expect(await titles('“de valor” sala')).toEqual(['Sala de valor'])
    expect(await titles('"de valor" entrada')).toEqual([])
    expect(await titles('"valor" "de entrada"')).toEqual(['Valor de entrada'])
    const [hit] = await library().search({ query: '"prazo de entrega"' })
    expect(hit!.passages.map((p) => p.snippet)).toEqual([`o ${['prazo', 'de', 'entrega'].map((w) => MARK_OPEN + w + MARK_CLOSE).join(' ')} mudou`])
    // the closing quote is not typed yet
    expect(await titles('"de val')).toEqual(['Sala de valor'])
    expect(await titles('"sala d')).toEqual(['Sala de valor'])
  })
  it('a last word of one or two letters never empties the list', async () => {
    await notes().create({ title: 'Proposta Acme' }); await notes().create({ title: 'Proposta Beta' })
    const said = await notes().create({ title: 'n' })
    say(said.id, 0, 'falta a jabuticaba')
    const titles = async (query: string) => (await library().search({ query })).map((h) => h.note.title).sort()
    expect(await titles('pr')).toEqual(['Proposta Acme', 'Proposta Beta'])
    expect(await titles('proposta ac')).toEqual(['Proposta Acme'])
    expect(await titles('proposta zz')).toEqual(['Proposta Acme', 'Proposta Beta'])
    expect(await titles('ja')).toEqual(['n'])
    expect(await titles('jabuticaba q')).toEqual(['n'])
    // only the last one may be unfinished
    expect(await titles('pr acme')).toEqual([])
  })
  it('does not hold the app up in a folder of long meetings', { timeout: 120_000 }, async () => {
    const common = 'cliente projeto reunião então contrato prazo time gente'.split(' ')
    let seed = 7
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const word = () => (random() < 0.25 ? common[Math.floor(random() * 8)]! : `palavra${Math.floor(random() ** 3 * 4000).toString(36)}`)
    const folder = await notes().saveFolder({ name: 'f' })
    for (let i = 0; i < 80; i++) {
      const n = await notes().create({ title: `nota ${i}`, folderId: folder.id })
      const lines = Array.from({ length: 1500 }, (_, k) => [`${n.id}-${k}`, k * 1000, Array.from({ length: 12 }, word).join(' ')])
      t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) SELECT value ->> 0, :id, 'mic', value ->> 1, (value ->> 1) + 1000, value ->> 2 FROM json_each(:lines)", { id: n.id, lines: JSON.stringify(lines) })
    }
    const start = performance.now()
    for (const query of ['cliente', 'cliente contrato', 'cliente projeto reunião então contrato', 'nota 77 palavra1f palavra2']) await library().search({ query, folderId: folder.id })
    service().search('cliente contrato', { scope: { kind: 'folder', folderId: folder.id }, limit: 12 })
    const took = performance.now() - start
    expect(took).toBeLessThan(3000)
  })
  it('ignores symbols, and keeps the words that matter in a long question', async () => {
    const n = await notes().create({ title: 'n' })
    say(n.id, 0, 'o orçamento da jabuticaba')
    expect(await library().search({ query: 'orçamento ❤️' })).toHaveLength(1)
    const question = 'você pode me dizer o que foi que nós e eles por acaso já falamos na semana e no mês com a equipe toda sobre a jabuticaba?'
    expect(question.split(' ').length).toBeGreaterThan(20)
    expect(service().search(question).map((h) => h.noteId)).toEqual([n.id])
  })
  it('shows the word that matters, not the first common one', async () => {
    const n = await notes().create({ title: 'n' })
    say(n.id, 0, `o ${Array.from({ length: 40 }, (_, i) => `p${i}`).join(' ')} zebra fugiu`)
    const [hit] = await library().search({ query: 'o zebra' })
    expect(hit!.passages[0]!.snippet).toContain('\u0001zebra\u0002 fugiu')
    expect(hit!.passages[0]!.snippet).not.toContain('\u0001o\u0002')
  })
  it('understands accents written as separate characters', async () => {
    await notes().create({ title: 'Reunião de orçamento' })
    expect(await library().search({ query: 'reunião orçamento'.normalize('NFD') })).toHaveLength(1)
  })
  it('never finds or exports redacted lines, nor lines of trashed notes', async () => {
    const n = await notes().create({ title: 'n' }), gone = await notes().create({ title: 'g' })
    say(n.id, 0, 'segredo'); say(n.id, 1000, 'livre'); say(gone.id, 0, 'segredo')
    t.host.db.run("UPDATE segments SET redacted = 1 WHERE note_id = :id AND text = 'segredo'", { id: n.id })
    await notes().trash({ ids: [gone.id] })
    expect(await library().search({ query: 'segredo' })).toEqual([])
    expect(service().search('segredo')).toEqual([])
    const md = service().markdown(n.id, { transcript: true })
    expect(md).toContain('livre'); expect(md).not.toContain('segredo')
  })
  it('never finds or exports lines hidden for repeating the other side', async () => {
    const n = await notes().create({ title: 'n' })
    say(n.id, 0, 'eco do frete'); say(n.id, 1000, 'livre')
    t.host.db.run("UPDATE segments SET hidden = 1 WHERE text = 'eco do frete'")
    expect(await library().search({ query: 'frete' })).toEqual([])
    expect(service().search('frete')).toEqual([])
    expect(service().markdown(n.id, { transcript: true })).not.toContain('frete')
    t.host.db.run('UPDATE segments SET hidden = 0')
    expect(await library().search({ query: 'frete' })).toHaveLength(1)
  })
  it.each(['redacted', 'hidden'])('finds no %s line by any of its ways of looking', async (column) => {
    const folder = await notes().saveFolder({ name: 'f' })
    const n = await notes().create({ title: 'Acme', folderId: folder.id })
    say(n.id, 0, 'segredo do cofre'); say(n.id, 1000, 'livre')
    t.host.db.run(`UPDATE segments SET ${column} = 1 WHERE start_ms = 0`)
    // said too often to be listed, so the lines of the note itself are read
    const many = await notes().create({ title: 'n' })
    t.host.db.run("WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < 5100) INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) SELECT 'k' || i, :id, 'mic', i, i, 'cofre' FROM k", { id: many.id })
    for (const filter of [{}, { folderId: folder.id }]) {
      for (const query of ['segredo', 'acme segredo', 'acme cofre', 'acme "do cofre"', 'se']) expect(await library().search({ query, ...filter }), query).toEqual([])
      expect((await library().search({ query: 'acme livre', ...filter })).map((h) => h.passages.map((p) => p.startMs))).toEqual([[1000]])
    }
    expect(service().search('segredo', { scope: { kind: 'folder', folderId: folder.id } })).toEqual([])
  })
  it('ignores accents and case, accepts an unfinished word and marks the match', async () => {
    const n = await notes().create({ title: 'Reunião de orçamento' })
    const [hit] = await library().search({ query: 'REUNIAO orc' })
    expect(hit!.note.id).toBe(n.id)
    expect(hit!.snippet).toBe(`${MARK_OPEN}Reunião${MARK_CLOSE} de ${MARK_OPEN}orçamento${MARK_CLOSE}`)
  })
  it('finds what was said and groups it under its note', async () => {
    const n = await notes().create({ title: 'Semanal' })
    say(n.id, 1000, 'O prazo ficou para sexta'); say(n.id, 9000, 'Então prazo confirmado')
    const [hit, ...rest] = await library().search({ query: 'prazo' })
    expect(rest).toEqual([])
    expect(hit!.passages.map((p) => p.startMs).sort((a, b) => a - b)).toEqual([1000, 9000])
  })
  it('filters by folder with subfolders, tag, person and date', async () => {
    const top = await notes().saveFolder({ name: 'Clientes' }), sub = await notes().saveFolder({ name: 'Acme', parentId: top.id })
    const tag = await notes().saveTag({ name: 'vendas' })
    const inside = await notes().create({ title: 'plano um', folderId: sub.id }), other = await notes().create({ title: 'plano dois' })
    await notes().setTags({ id: other.id, tagIds: [tag.id] })
    const [ana] = await notes().setPeople({ id: other.id, people: [{ name: 'Ana', email: 'ana@acme.com' }] })
    const ids = async (f: object) => (await library().search({ query: 'plano', ...f })).map((h) => h.note.id)
    expect(await ids({ folderId: top.id })).toEqual([inside.id])
    expect(await ids({ tagId: tag.id })).toEqual([other.id])
    expect(await ids({ personId: ana!.id })).toEqual([other.id])
    expect(await ids({ to: 1000 })).toEqual([])
    expect(await ids({ from: Date.now() + 1000 })).toEqual([])
    const [company] = t.host.db.all<{ id: string }>('SELECT id FROM companies')
    expect(await ids({ companyId: company!.id })).toEqual([other.id])
    expect((await library().search({ query: '', tagId: tag.id })).map((h) => h.note.id)).toEqual([other.id])
  })
  it('never returns trashed notes and survives odd input', async () => {
    const n = await notes().create({ title: 'segredo' })
    await notes().trash({ ids: [n.id] })
    expect(await library().search({ query: 'segredo' })).toEqual([])
    for (const query of ['"', 'a"b*', 'AND OR NOT', '(', '***', '', 'title:x', '-x']) await expect(library().search({ query })).resolves.toEqual([])
  })
  it('answers a whole question by its meaningful words, inside the scope', async () => {
    const a = await notes().create({ title: 'Acme' }), b = await notes().create({ title: 'Outra' })
    say(a.id, 0, 'o contrato foi aprovado'); say(b.id, 0, 'o contrato foi recusado')
    expect(service().search('O que decidimos sobre o contrato?').map((h) => h.noteId).sort()).toEqual([a.id, b.id].sort())
    expect(service().search('O que decidimos sobre o contrato?', { scope: { kind: 'note', noteId: a.id } })).toMatchObject([{ noteId: a.id, startMs: 0, snippet: 'o contrato foi aprovado' }])
  })
})

it('writes in the language of the interface, not the one Node reports', async () => {
  const { id } = await notes().create({ title: '' }), node = Intl.DateTimeFormat().resolvedOptions().locale
  try {
    setSystemLocale('en-US'); expect(service().markdown(id, {})).toMatch(/^# Untitled/)
    setSystemLocale('pt-BR'); expect(service().markdown(id, {})).toMatch(/^# Sem título/)
  } finally { setSystemLocale(node) }
})

it('writes a note as Markdown with the parts asked for', async () => {
  const n = await notes().create({ title: 'Semanal' })
  await notes().setPeople({ id: n.id, people: [{ name: 'Ana', email: null }, { name: '', email: 'rui@exemplo.com' }] })
  await notes().setUserDoc({ id: n.id, doc: markdownToDoc('- [ ] ligar, ver [a ata](acai:/note/x)') })
  say(n.id, 0, 'Oi'); say(n.id, 1500, 'tudo bem?'); say(n.id, 65_000, 'Tudo', 'Ana', 'system')
  const md = service().markdown(n.id, { people: true, userNotes: true, aiNotes: true, transcript: true })
  expect(md).toMatch(/^# Semanal\n\n.+ · Ana, rui\n\n/)
  expect(md).toContain('- [ ] ligar, ver a ata\n')
  expect(md).toMatch(/\*\*(Eu|Me)\*\* \(0:00\): Oi tudo bem\?\n\n\*\*Ana\*\* \(1:05\): Tudo/)
  await notes().setTitle({ id: n.id, title: 'Um\ndois' })
  const less = service().markdown(n.id, { transcript: true })
  expect(less).toMatch(/^# Um dois\n/)
  expect(less).not.toContain('ligar'); expect(less).not.toContain('rui')
})

it('pages through notes created at the same moment without skipping any', async () => {
  const s = t.host.ctx('test').use('notes')
  for (let i = 0; i < 5; i++) s.create({ title: `n${i}`, createdAt: 1000 })
  const seen: string[] = []
  for (let page = await notes().list({ limit: 2 }); page.length; page = await notes().list({ limit: 2, before: page.at(-1)!.createdAt, beforeId: page.at(-1)!.id })) seen.push(...page.map((n) => n.id))
  expect(new Set(seen).size).toBe(5)
})

it('never finds a line that is hidden because the microphone only heard the other side again', async () => {
  const n = await notes().create({ title: 'Acme' })
  say(n.id, 0, 'O contrato do frete'); say(n.id, 1500, 'Contrato do frete com seguro')
  t.host.db.run(`UPDATE segments SET hidden = 1 WHERE start_ms = 1500 AND note_id = :id`, { id: n.id })
  const lines = async (query: string) => (await t.client(libraryContract).search({ query })).flatMap((h) => h.passages.map((p) => p.startMs))
  expect(await lines('contrato frete')).toEqual([0])
  expect(await lines('acme contrato')).toEqual([0]) // one word in the title, the other in the conversation
  expect(await lines('acme seguro')).toEqual([])
})
