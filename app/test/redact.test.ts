import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { privacyContract } from '@shared/contracts/privacy'
import { markdownToDoc } from '@shared/doc'
import { defineModule, type MainModule } from '@main/core/module'
import notesModule from '@main/modules/notes'
import { privacyModule, REDACT_UNDO_MS, type PrivacyPorts } from '@main/modules/privacy/privacy'
import { cleaner, planRedaction, redactText } from '@main/modules/privacy/redact'
import { fingerprint } from '@main/fingerprint'
import { FakeSource } from '@main/modules/recording/fake'
import type { Heard } from '@main/modules/recording/ports'
import { Recorder } from '@main/modules/recording/recorder'
import { RECORDING_MIGRATIONS, RecordingStore } from '@main/modules/recording/store'
import type { RecordingState } from '@main/services'
import { testHost } from './helpers'

describe('personal data in a line', () => {
  it('is swapped for what it was, and the rest stays', () => {
    const done = redactText('Meu CPF é 529.982.247-25, o telefone (11) 98765-4321 e o e-mail ana@exemplo.com.br.', 'pt-BR')
    expect(done.text).toBe('Meu CPF é [CPF], o telefone [telefone] e o e-mail [e-mail].')
    expect(done.values.map((v) => v.kind).sort()).toEqual(['CPF', 'EMAIL', 'PHONE'])
    expect(redactText('card 4111 1111 1111 1111 ok', 'en').text).toBe('card [card] ok')
    expect(redactText('nada aqui, só [CPF_1] escrito', 'pt-BR')).toEqual({ text: 'nada aqui, só [CPF_1] escrito', values: [] })
  })
  it('is found again in what was copied from it, however it was written', () => {
    const { values } = redactText('CPF 529.982.247-25, fone +55 11 98765-4321, ana@exemplo.com.br', 'pt-BR')
    const clean = cleaner(values, 'pt-BR')
    expect(clean('CPF: 52998224725; ligar (11) 98765-4321 ou 11987654321; ANA@Exemplo.com.br')).toBe('CPF: [CPF]; ligar [telefone] ou [telefone]; [e-mail]')
    // a longer number that merely contains it is another number
    expect(clean('pedido 9529982247250')).toBe('pedido 9529982247250')
    expect(clean('joana@exemplo.com.br')).toBe('joana@exemplo.com.br')
    // in stored JSON only the words change
    expect(clean('{"at":11987654321,"text":"11 98765 4321"}')).toBe('{"at":11987654321,"text":"[telefone]"}')
    expect(clean({ type: 'doc', content: [{ type: 'text', text: 'CPF 529.982.247-25' }] })).toEqual({ type: 'doc', content: [{ type: 'text', text: 'CPF [CPF]' }] })
  })
})

describe('the same value written another way', () => {
  const clean = (said: string) => cleaner(redactText(said, 'pt-BR').values, 'pt-BR')
  it('is found without its area code, with a zero before it, and with part of it in bold', () => {
    const mobile = clean('meu telefone é (11) 98765-4321')
    expect(mobile('ligar 98765-4321 ou 011 98765-4321 ou +55 (11) 98765-4321')).toBe('ligar [telefone] ou [telefone] ou [telefone]')
    expect(mobile('98765-**4321**')).toBe('[telefone]**')
    expect(mobile({ type: 'paragraph', content: [{ type: 'text', text: 'fone 98765-' }, { type: 'text', text: '43', marks: [{ type: 'bold' }] }, { type: 'text', text: '21 hoje' }] }))
      .toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'fone [telefone]' }, { type: 'text', text: ' hoje' }] })
    expect(clean('o fixo é (21) 3333-4444')('recado no 3333 4444')).toBe('recado no [telefone]')
  })
  it('is found in Markdown, escaped or in italics', () => {
    const said = clean('ana_silva@exemplo.com, (11) 98765-4321, CPF 529.982.247-25')
    expect(said(String.raw`ana\_silva@exemplo.com · 98765\-4321 · 529\.982\.247\-25 · fim\.`)).toBe(String.raw`[e-mail] · [telefone] · [CPF] · fim\.`)
    expect(said('_ana_silva@exemplo.com_ e __ana_silva@exemplo.com__')).toBe('_[e-mail]_ e __[e-mail]__')
    expect(said('maria_ana_silva@exemplo.com')).toBe('maria_ana_silva@exemplo.com')
  })
  it('is not found inside a longer address', () => {
    expect(clean('escreva para ana@exemplo.com')('ana@exemplo.com.br e ana@exemplo.com.')).toBe('ana@exemplo.com.br e [e-mail].')
  })
})

describe('redacting a note', () => {
  let state: RecordingState, live: string | null, t: ReturnType<typeof testHost>
  const ports: PrivacyPorts = {
    pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {},
    idleSeconds: () => 0, onScreenLock: () => () => {}, now: () => Date.now(),
  }
  /** what else is writing, and what was asked to leave the lines deleted a moment ago */
  let writing: 'enhance' | 'ask' | 'imports' | null, amended: string[], link: Record<string, unknown> | null
  const recorder = defineModule({
    id: 'recording', migrations: RECORDING_MIGRATIONS,
    setup(ctx) {
      ctx.provide('recording', {
        state: () => ({ state, noteId: live, startedAt: null }), busy: () => state !== 'idle',
        amend: (_: string, change: (text: string) => string) => { amended.push(change(`apagada ${CPF}`)); return () => { amended.push('volta') } },
      } as never)
    },
  })
  const others = defineModule({ id: 'others', setup(ctx) {
    ctx.provide('enhance', { writing: () => writing === 'enhance' } as never)
    ctx.provide('ask', { reading: () => writing === 'ask' } as never)
    ctx.provide('imports', { writing: () => writing === 'imports' } as never)
    ctx.provide('shareLinks', { get: () => link } as never)
  } })
  beforeEach(() => { state = 'idle'; live = null; writing = null; amended = []; link = null; t = testHost([notesModule, privacyModule(() => ports), recorder, others]) })
  afterEach(async () => { vi.useRealTimers(); await t.dispose() })

  const api = () => t.client(privacyContract)
  /** with everything found ticked, unless told otherwise */
  const apply = async (noteId: string, values?: string[]) => api().redactApply({ noteId, lang: 'pt-BR', values: values ?? (await api().redactPreview({ noteId, lang: 'pt-BR' })).values.map((v) => v.id) })
  const db = () => t.host.db
  const notes = () => t.host.ctx('test').use('notes')
  const CPF = '529.982.247-25'
  const line = (noteId: string, id: string, text: string) => db().run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:id, :noteId, 'mic', 0, 900, :text)", { id, noteId, text })
  /** every place a note's words are copied to, in this set of features */
  const make = (title: string) => {
    const { id } = notes().create({ title })
    line(id, `${id}-1`, `o CPF é ${CPF}, anota`)
    line(id, `${id}-2`, 'sem nada pessoal')
    notes().update(id, { userDoc: markdownToDoc('CPF 52998224725'), aiDoc: markdownToDoc(`O CPF informado foi ${CPF}.`), meta: { resumo: `cpf ${CPF}` } })
    db().run('INSERT INTO note_versions (id, note_id, doc, text, created_at) VALUES (:vid, :id, :doc, :text, 1)', { vid: `${id}-v`, id, doc: JSON.stringify(markdownToDoc(CPF)), text: CPF })
    db().run("INSERT INTO chat_threads (id, title, scope, created_at, updated_at) VALUES (:tid, :title, '{}', 1, 1)", { tid: `${id}-t`, title: `CPF ${CPF}` })
    db().run("INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES (:mid, :tid, 'assistant', :content, 1)", { mid: `${id}-m`, tid: `${id}-t`, content: `O CPF é ${CPF}.` })
    return id
  }
  const everything = () => JSON.stringify(['notes', 'segments', 'note_versions', 'chat_threads', 'chat_messages', 'own_versions'].map((table) => db().all(`SELECT * FROM ${table}`)))
  const digits = /529\D?982\D?247\D?25/

  it('shows what would change without changing it', async () => {
    const id = make('Cadastro'), before = everything()
    const preview = await api().redactPreview({ noteId: id, lang: 'pt-BR' })
    expect(preview.values.map((v) => [v.kind, v.lines.map((l) => [l.before, l.after])])).toEqual([['CPF', [[`o CPF é ${CPF}, anota`, 'o CPF é [CPF], anota']]]])
    expect(preview).toMatchObject({ total: 1, shared: null, sound: false })
    expect(preview.elsewhere).toBeGreaterThanOrEqual(4)
    expect(everything()).toBe(before)
  })
  it('leaves none of the words in any copy or in search, and says the note changed', async () => {
    const id = make('Cadastro'), edited: string[] = []
    t.host.ctx('test').bus.on('note.edited', (e) => { edited.push(e.id) })
    expect(await apply(id)).toMatchObject({ lines: 1 })
    expect(everything()).not.toMatch(digits)
    expect(db().all("SELECT rowid FROM segments_fts WHERE segments_fts MATCH '529'")).toEqual([])
    expect(db().all("SELECT rowid FROM notes_fts WHERE notes_fts MATCH '52998224725'")).toEqual([])
    expect(notes().get(id).meta.resumo).toBe('cpf [CPF]')
    expect(edited).toContain(id)
    expect(db().get('SELECT 1 FROM privacy_scrub')).toBeTruthy()
  })
  it('can be taken back for a minute, without undoing what was written since', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const id = make('Cadastro'), before = everything()
    const first = await apply(id)
    await api().redactUndo({ undo: first.undo! })
    const words = (s: string) => s.replace(/"(updated_at|rev)":\d+/g, '')
    expect(words(everything())).toBe(words(before))
    await expect(api().redactUndo({ undo: first.undo! })).rejects.toMatchObject({ code: 'redact_final' })

    const second = await apply(id)
    notes().update(id, { userDoc: markdownToDoc('escrito depois') })
    await api().redactUndo({ undo: second.undo! })
    expect(notes().get(id).userDoc).toEqual(markdownToDoc('escrito depois'))
    expect(db().get('SELECT text FROM segments WHERE id = :sid', { sid: `${id}-1` })).toEqual({ text: `o CPF é ${CPF}, anota` })

    const third = await apply(id)
    vi.advanceTimersByTime(REDACT_UNDO_MS)
    await expect(api().redactUndo({ undo: third.undo! })).rejects.toMatchObject({ code: 'redact_final' })
  })
  it('keeps the other note\'s own text, and waits for a note that is being recorded', async () => {
    const id = make('Cadastro'), other = make('Outra')
    await apply(id)
    expect(notes().get(other).userDoc).toEqual(markdownToDoc('CPF 52998224725'))
    state = 'recording'; live = other
    await expect(apply(other)).rejects.toMatchObject({ code: 'redact_recording' })
    expect((await api().redactPreview({ noteId: id, lang: 'pt-BR' })).total).toBe(0)
  })
  it('waits while something is being written from the note', async () => {
    const id = make('Cadastro')
    for (const what of ['enhance', 'ask', 'imports'] as const) {
      writing = what
      await expect(apply(id, ['CPF:52998224725'])).rejects.toMatchObject({ code: 'redact_busy' })
    }
    expect(everything()).toMatch(digits)
  })
  it('leaves what the person unticked, in the lines and in the copies', async () => {
    const id = make('Cadastro')
    line(id, `${id}-3`, 'faturamos 2550 3150 no mês')
    line(id, `${id}-4`, `repetido ${CPF}`)
    db().run('UPDATE segments SET hidden = 1 WHERE id = :sid', { sid: `${id}-4` })
    notes().update(id, { userDoc: markdownToDoc('CPF 52998224725, meta 2550 3150') })
    const { values } = await api().redactPreview({ noteId: id, lang: 'pt-BR' })
    expect(values.map((v) => [v.kind, v.lines.length, v.hidden])).toEqual([['CPF', 1, 1], ['PHONE', 1, 0]])
    expect(await apply(id, [values[0]!.id])).toMatchObject({ lines: 2 })
    expect(db().get('SELECT text FROM segments WHERE id = :sid', { sid: `${id}-3` })).toEqual({ text: 'faturamos 2550 3150 no mês' })
    expect(notes().get(id).userDoc).toEqual(markdownToDoc('CPF [CPF], meta 2550 3150'))
  })
  it('says which parts of the note changed, so that a shared page sends them again', async () => {
    const id = make('Cadastro'), fields: string[][] = []
    t.host.ctx('test').bus.on('note.edited', (e) => { fields.push(e.fields) })
    await apply(id)
    expect(fields).toEqual([['userDoc', 'aiDoc', 'transcript']])
  })
  it('tells an open conversation to read again', async () => {
    const id = make('Cadastro'), told = () => t.sent.filter((s) => s.channel === 'chat:threadsChanged').length
    const { undo } = await apply(id)
    expect(told()).toBe(1)
    await api().redactUndo({ undo: undo! })
    expect(told()).toBe(2)
  })
  it('plans a long transcript with many values at once, and lists nothing when applying', () => {
    const { id } = notes().create({ title: 'Longa' })
    db().tx(() => {
      for (let i = 0; i < 3000; i++) line(id, `l${i}`, i % 100 ? `fala número ${i} sem nada pessoal, só conversa sobre o prazo` : `ligar (11) 9${8000 + i / 100}-${4000 + i / 100} amanhã`)
    })
    const note = notes().get(id)
    for (const list of [true, false]) {
      const from = performance.now(), plan = planRedaction(db(), note, 'pt-BR', undefined, list)
      // a second or more for each when every value had a pass of its own
      expect(performance.now() - from).toBeLessThan(1500)
      expect([plan.found.length, plan.lines.length]).toEqual([list ? 30 : 0, 30])
    }
  })
  it('says whether a shared page follows by itself', async () => {
    const id = make('Cadastro'), shared = async () => (await api().redactPreview({ noteId: id, lang: 'pt-BR' })).shared
    expect(await shared()).toBe(null)
    link = { older: false, signedOut: false, held: false, source: 'ai', others: [] }
    expect(await shared()).toBe('updates')
    for (const change of [{ older: true }, { signedOut: true }, { source: null }, { others: [{}] }]) {
      link = { older: false, signedOut: false, held: false, source: 'ai', others: [], ...change }
      expect(await shared()).toBe('check')
    }
    // held because of a program: taking the data out of that text sends it
    link = { older: true, byProgram: true, signedOut: false, held: false, source: 'ai', others: [], differs: ['text'] }
    expect(await shared()).toBe('program')
    // the title it changed has no such data, so it goes on waiting
    link = { ...link, differs: ['title'] }
    expect(await shared()).toBe('check')
    link = { ...link, differs: ['text'], signedOut: true }
    expect(await shared()).toBe('check')
  })
  it('does not call the person’s what was written in the note between a removal and its undo', async () => {
    const id = make('Cadastro'), { undo } = await apply(id), fields: string[][] = []
    t.host.ctx('test').bus.on('note.edited', (e) => { fields.push(e.fields) })
    notes().update(id, { userDoc: markdownToDoc('texto do programa') })
    await api().redactUndo({ undo: undo! })
    expect(fields).toEqual([['aiDoc', 'transcript']])
  })
  it('takes the words from lines deleted a moment ago too', async () => {
    const id = make('Cadastro')
    const { undo } = await apply(id)
    expect(amended).toEqual(['apagada [CPF]'])
    await api().redactUndo({ undo: undo! })
    expect(amended).toEqual(['apagada [CPF]', 'volta'])
  })
  it('says what may be kept of a new line only when the person asked', () => {
    const privacy = t.host.ctx('test').use('privacy')
    expect(privacy.keepable!(`CPF ${CPF}`)).toBe(`CPF ${CPF}`)
    t.host.settings.set('privacy.redactTranscripts', true)
    expect(privacy.keepable!(`CPF ${CPF}`)).toBe('CPF [CPF]')
  })
})

it('waits for the last words of a recording also when another one has begun', async () => {
  const nothing = () => undefined, heard: ((h: Heard) => void)[] = [], CPF = '529.982.247-25'
  let r!: Recorder, written = (): void => {}
  const recording = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup(ctx) {
    r = new Recorder({
      store: new RecordingStore(ctx.db), bus: ctx.bus, log: ctx.log, notes: () => ctx.use('notes'), person: (n: number) => `Pessoa ${n}`, source: () => new FakeSource(true), limits: { flushMs: 20 },
      recogniser: () => ({ open: async (on) => { heard.push(on.heard); return { push: nothing, flush: () => new Promise((done) => { written = done }), close: async () => {} } } }),
      tell: { changed: nothing, levels: nothing, line: nothing, removed: nothing, droppedOn: nothing, amended: () => nothing, restored: nothing, lost: nothing, ended: nothing },
    })
    ctx.provide('recording', r)
  } })
  const t = testHost([notesModule, recording, privacyModule(() => ({
    pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: () => Date.now(),
  }))])
  try {
    const notes = t.host.ctx('test').use('notes'), api = t.client(privacyContract), [first, second, other] = [notes.create({ title: 'um' }).id, notes.create({ title: 'dois' }).id, notes.create({ title: 'três' }).id]
    const say = (final: boolean) => heard[0]!({ key: 'k', side: 'mic', startMs: 0, endMs: 900, text: `meu CPF é ${CPF}`, final })
    const apply = async () => api.redactApply({ noteId: first, lang: 'pt-BR', values: ['CPF:52998224725'] }), lines = () => r.segments(first).map((l) => l.text)
    await r.start(first)
    say(false)
    await r.stop('user')
    const late = written
    // a note that nobody records is not held up
    expect(r.busy()).toBe(true)
    expect(await api.redactPreview({ noteId: other, lang: 'pt-BR' })).toMatchObject({ total: 0 })
    await expect(apply()).rejects.toMatchObject({ code: 'redact_words' })
    await r.start(second)
    expect(r.state()).toMatchObject({ state: 'recording', noteId: second })
    await expect(apply()).rejects.toMatchObject({ code: 'redact_words' })
    await expect(api.redactPreview({ noteId: first, lang: 'pt-BR' })).rejects.toMatchObject({ code: 'redact_words' })
    await expect(api.redactPreview({ noteId: second, lang: 'pt-BR' })).rejects.toMatchObject({ code: 'redact_recording' })
    expect(await api.redactPreview({ noteId: other, lang: 'pt-BR' })).toMatchObject({ total: 0 })
    say(true)
    late()
    await vi.waitFor(() => expect(r.lingers(first)).toBe(false))
    expect(await apply()).toMatchObject({ lines: 1 })
    expect(lines()).toEqual(['meu CPF é [CPF]'])
    const stop = r.stop('user')
    written()
    await stop
  } finally { await t.dispose() }
})

describe('the copies made by every feature', () => {
  /** what is rewritten; every other text in these tables stays as it is */
  const WORDS: Record<string, string[]> = {
    note_versions: ['doc', 'text'], enhance_state: ['pending', 'instructions'], own_versions: ['doc', 'put'], own_note_versions: ['doc', 'text'],
    around_followups: ['data'], api_changes: ['what', 'other'], chat_changes: ['base', 'doc'], tasks: ['title'],
    chat_threads: ['title'], chat_messages: ['content', 'citations', 'meta'], around_briefs: ['data'], deliveries: ['written'], api_requests: ['words', 'filters'],
  }
  const SAID = 'CPF 529.982.247-25 de ana@exemplo.com.br'

  /** a note with one line, in the tables of every feature, without starting any of them */
  const everyTable = async () => {
    const found = import.meta.glob<{ default: MainModule }>('../src/main/modules/*/index.ts')
    const loaded = await Promise.all(Object.values(found).map((load) => load().then((m) => m.default, () => null)))
    const others = loaded.flatMap((m) => (m?.migrations && !['notes', 'privacy', 'recording'].includes(m.id) ? [defineModule({ id: m.id, migrations: m.migrations, setup() {} })] : []))
    const tables = defineModule({ id: 'recording', migrations: RECORDING_MIGRATIONS, setup(ctx) { ctx.provide('recording', { state: () => ({ state: 'idle', noteId: null, startedAt: null }), busy: () => false } as never) } })
    const t = testHost([notesModule, privacyModule(() => ({
      pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: () => Date.now(),
    })), tables, ...others])
    const db = t.host.db
    const { id } = t.host.ctx('test').use('notes').create({ title: 'Cadastro' })
    db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES ('s', :id, 'mic', 0, 1, :text)", { id, text: SAID })
    db.raw.exec('PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON')
    const apply = async () => {
      const api = t.client(privacyContract)
      await api.redactApply({ noteId: id, lang: 'pt-BR', values: (await api.redactPreview({ noteId: id, lang: 'pt-BR' })).values.map((v) => v.id) })
    }
    return { t, db, id, apply }
  }

  it('keeps the notes writer knowing its own text, and leaves what another note sends', async () => {
    const { t, db, id, apply } = await everyTable()
    try {
      const notes = t.host.ctx('test').use('notes')
      notes.update(id, { aiDoc: markdownToDoc('O CPF é 529.982.247-25.') })
      const doc = notes.get(id).aiDoc!
      db.run("INSERT INTO enhance_state (note_id, written, last) VALUES (:id, :print, 'outra')", { id, print: fingerprint(doc) })
      db.run('INSERT INTO note_versions (id, note_id, doc, text, created_at) VALUES (:vid, :id, :doc, :text, 1)', { vid: 'v', id, doc: JSON.stringify(doc), text: 'x' })
      db.run("INSERT INTO enhance_versions (version_id, written, until_ms) VALUES ('v', :print, 0)", { print: fingerprint(doc) })
      db.run("INSERT INTO deliveries (id, key, provider, connection_id, action, note_id, options, include, hash, previewed, status, account, created_at, updated_at, written) VALUES ('d', 'k', 'p', 'c', 'a', 'outra', '{}', '{}', 'h', 0, 'queued', 'conta', 1, 1, :text)", { text: SAID })
      await apply()
      const now = fingerprint(notes.get(id).aiDoc)
      expect(now).not.toBe(fingerprint(doc))
      expect(db.get('SELECT written, last FROM enhance_state')).toEqual({ written: now, last: 'outra' })
      expect(db.get('SELECT written FROM enhance_versions')).toEqual({ written: now })
      expect(db.get('SELECT written FROM deliveries')).toEqual({ written: SAID })
    } finally { await t.dispose() }
  })

  it('loses the words in each, and keeps accounts and recipients', async () => {
    const { t, db, id, apply } = await everyTable()
    try {
      const columns = (table: string) => db.all<{ name: string; type: string; pk: number }>(`PRAGMA table_info("${table}")`)
      for (const table of Object.keys(WORDS)) {
        const row = Object.fromEntries(columns(table).map((c) => [c.name, c.name === 'note_id' ? id : /INT/i.test(c.type) ? 1 : c.pk || /(^|_)(id|key)$/.test(c.name) ? `${table}-${c.name}` : SAID]))
        db.run(`INSERT INTO "${table}" (${Object.keys(row).map((n) => `"${n}"`).join(', ')}) VALUES (${Object.keys(row).map((n) => `:${n}`).join(', ')})`, row)
      }
      await apply()
      for (const [table, words] of Object.entries(WORDS)) {
        const row = db.get<Record<string, unknown>>(`SELECT * FROM "${table}"`)!
        for (const c of columns(table)) {
          if (c.pk || c.name === 'note_id' || /INT/i.test(c.type) || /(^|_)(id|key)$/.test(c.name)) continue
          expect(`${table}.${c.name}: ${row[c.name]}`).toBe(`${table}.${c.name}: ${words.includes(c.name) ? 'CPF [CPF] de [e-mail]' : SAID}`)
        }
        // a column named here that does not exist would pass unnoticed
        expect(words.filter((w) => !columns(table).some((c) => c.name === w))).toEqual([])
      }
    } finally { await t.dispose() }
  })
})
