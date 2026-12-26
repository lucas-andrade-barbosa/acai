import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatContract } from '@shared/contracts/chat'
import { enhanceContract } from '@shared/contracts/enhance'
import { recordingContract } from '@shared/contracts/recording'
import { transferContract } from '@shared/contracts/transfer'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import { defineModule, type MainModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import { migrations as attachmentTables } from '@main/modules/attachments/service'
import { calendarModule } from '@main/modules/calendar'
import { callsModule } from '@main/modules/calls/calls'
import chatModule from '@main/modules/chat'
import enhanceModule from '@main/modules/enhance'
import libraryModule from '@main/modules/library'
import notesModule from '@main/modules/notes'
import { notificationsModule } from '@main/modules/notifications/notifications'
import oauthModule from '@main/modules/oauth'
import { privacyModule } from '@main/modules/privacy/privacy'
import recordingModule from '@main/modules/recording'
import { FakeRecogniser } from '@main/modules/recording/fake'
import type { Hearing, Recogniser } from '@main/modules/recording/ports'
import transcribe from '@main/modules/transcribe'
import { transferModule } from '@main/modules/transfer'
import { updatesModule } from '@main/modules/updates/updates'
import { createBackup, inspectBackup, restoreBackup, swapIn } from '@main/modules/transfer/backup'
import { ZipReader, ZipWriter } from '@main/modules/transfer/zip'
import { fakeAiServer, type Reply } from './fakes/ai-server'
import { testHost } from './helpers'

/** Another feature that writes on its own, for as long as the test says. */
let busyWith: () => string | null = () => null
const writer = defineModule({ id: 'writer', settings: { 'app.language': z.string().default('pt-BR') }, setup() {}, busy: () => busyWith() })

/** nobody is ever in a call */
const calls = callsModule(() => ({
  users: async () => ({ users: [], whole: true }), ask: () => () => {}, copy: () => {}, locale: () => 'pt-BR', bootedAt: () => 0, now: () => Date.now(),
  times: { everyMs: 60_000, slowMs: 60_000, sureMs: 60_000, awayMs: 60_000, silentMs: 60_000 },
}))

function app(...more: MainModule[]) {
  const open: string[][] = [], save: string[] = []
  const t = testHost([
    notesModule, libraryModule, aiModule, enhanceModule, chatModule, recordingModule, oauthModule, calendarModule({ http: async () => new Response('', { status: 503 }) }),
    notificationsModule(() => ({ show: () => true, openUrl: () => {}, screenLocked: () => false, inFront: () => false, locale: () => 'pt-BR', now: () => Date.now() })),
    privacyModule(() => ({
      pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: () => Date.now(),
    })),
    transferModule({ open: async () => open.shift() ?? [], save: async () => save.shift() ?? null }), writer,
    updatesModule((ctx) => ({ api: null, fetch, version: '0.1.0', platform: 'win32', dir: join(ctx.paths.userData, 'updates'), runInstaller: async () => {}, quit: () => {}, openPage: async () => {}, firstLook: 0, now: () => Date.now() })),
    ...more,
  ])
  return { ...t, open, save, db: t.host.db, notes: t.host.ctx('test').use('notes'), api: t.client(transferContract) }
}
let t: ReturnType<typeof app>
let dir: string
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(() => { busyWith = () => null; t = app(); dir = mkdtempSync(join(tmpdir(), 'acai-restore-')) })
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await t.dispose(); await server?.close(); server = null; rmSync(dir, { recursive: true, force: true }) })

const until = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 8000 })
const backup = async (on = t, audio = false): Promise<string> => {
  const dest = join(dir, `backup-${readdirSync(dir).length}.zip`)
  on.save.push(dest)
  await on.api.backup({ audio })
  return dest
}
const pick = async (path: string, on = t) => { on.open.push([path]); return (await on.api.pickBackup())! }
const restore = async (path: string, on = t) => on.api.restore({ token: (await pick(path, on)).token })
const copies = (on = t) => (existsSync(join(on.dir, 'backups')) ? readdirSync(join(on.dir, 'backups')) : [])
const say = (noteId: string, id: string, text: string) => t.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:id, :noteId, 'mic', 0, 9000, :text)", { id, noteId, text })
const connect = async (script: Reply[]) => {
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { custom: server.url })
  t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
  t.host.settings.set('ai.localWindow', 100_000)
}
const meeting = () => {
  const { id } = t.notes.create({ title: 'Escola' })
  say(id, 's1', 'O piloto começa dia doze de março com quarenta alunos.')
  t.notes.update(id, { aiDoc: markdownToDoc('notas de antes'), status: 'ready' })
  return id
}
const ai = (id: string) => docToMarkdown(t.notes.get(id).aiDoc).trim()
const LONG = `### Piloto\n${'- Começa em doze de março com quarenta alunos da escola\n'.repeat(12)}`

describe('a restore waits for what is still being written', () => {
  it('for the last words of a recording that already stopped', async () => {
    const path = await backup()
    let ears: Hearing | undefined
    vi.spyOn(FakeRecogniser.prototype, 'open').mockImplementation(async (on: Parameters<Recogniser['open']>[0]) => {
      ears = on as never
      return { push: () => {}, flush: () => new Promise<void>(() => {}), close: async () => {} }
    })
    const { id } = t.notes.create({ title: 'Reunião' })
    const recording = t.client(recordingContract)
    await recording.start({ noteId: id })
    await expect(restore(path)).rejects.toMatchObject({ code: 'recording_active' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const stopped = recording.stop()
    await vi.advanceTimersByTimeAsync(21_000)
    await stopped
    vi.useRealTimers()
    // the app looks idle, and yet
    expect((await recording.state()).state).toBe('idle')
    await expect(restore(path)).rejects.toMatchObject({ code: 'recording_words' })
    ;(ears as unknown as { heard(h: unknown): void }).heard({ key: 'a', side: 'mic', text: 'Palavras do fim.', startMs: 0, endMs: 900, final: true })
    expect((await recording.transcript({ noteId: id })).map((s) => s.text)).toEqual(['Palavras do fim.'])
    expect(copies()).toEqual([])
  })

  it('for notes the AI is writing, and then goes on', async () => {
    const id = meeting(), path = await backup()
    t.notes.update(id, { title: 'Mudou' })
    // the answer is not over until the test says so, however long the restore takes to be refused
    let finish!: () => void
    await connect([{ text: LONG, slowMs: 5, hold: new Promise<void>((resolve) => { finish = resolve }) }, { text: 'Título' }])
    const enhance = t.client(enhanceContract)
    await enhance.run({ noteId: id })
    await until(() => expect(ai(id)).toContain('Piloto'))
    await expect(restore(path)).rejects.toMatchObject({ code: 'enhance_writing' })
    finish()
    await until(async () => expect((await enhance.state({ noteId: id })).phase).toBe('idle'))
    expect(t.notes.get(id)).toMatchObject({ status: 'ready', title: 'Mudou' })
    await restore(path)
    expect([t.notes.get(id).title, ai(id)]).toEqual(['Escola', 'notas de antes'])
  })

  it('and takes no new AI job while it runs, so none stays "writing"', async () => {
    const id = meeting(), path = await backup()
    await connect([{ text: LONG }])
    const enhance = t.client(enhanceContract), { token } = await pick(path)
    const running = t.api.restore({ token })
    await expect(enhance.run({ noteId: id })).rejects.toMatchObject({ code: 'restoring' })
    await running
    expect((await enhance.state({ noteId: id })).phase).toBe('idle')
    expect([t.notes.get(id).status, server!.seen.length]).toEqual(['ready', 0])
  })

  it('for a chat answer', async () => {
    meeting()
    const path = await backup()
    await connect([{ text: LONG, slowMs: 40 }])
    const chat = t.client(chatContract)
    const { threadId } = await chat.send({ text: 'Quando começa?', scope: { kind: 'all' } })
    await expect(restore(path)).rejects.toMatchObject({ code: 'chat_answering' })
    await chat.stop({ id: threadId })
    await restore(path)
    expect(await chat.threads({})).toEqual([])
  })

  it('for an import', async () => {
    const path = await backup()
    mkdirSync(join(dir, 'notas'))
    for (let i = 0; i < 40; i++) writeFileSync(join(dir, 'notas', `n${i}.md`), `texto ${i}`)
    t.open.push([join(dir, 'notas')])
    const { token } = (await t.api.pickImport({ kind: 'folder' }))!
    const chosen = await pick(path)
    const importing = t.api.runImport({ token })
    await expect(t.api.restore({ token: chosen.token })).rejects.toMatchObject({ code: 'import_running' })
    expect((await importing).imported).toBe(40)
  })

  it('asks every feature again right before anything is replaced, and changes nothing if one is writing', async () => {
    const path = await backup()
    t.notes.create({ title: 'Nova' })
    let asked = 0, meanwhile: string[] = []
    busyWith = () => { if (!asked++) return null; meanwhile = copies(); return 'writer_busy' }
    await expect(restore(path)).rejects.toMatchObject({ code: 'writer_busy' })
    expect(t.notes.list({}).map((n) => n.title)).toEqual(['Nova'])
    // an app killed at this moment leaves only a part, which the next start clears away
    expect(meanwhile).toEqual([expect.stringMatching(/^before-restore-.*\.zip\.part$/)])
    expect(copies()).toEqual([])
  })
})

describe('what a restore leaves', () => {
  it('no notes half-written by the AI, when the backup was made in the middle of it', async () => {
    const id = meeting()
    await connect([{ text: LONG, slowMs: 40 }, { text: 'Título' }])
    await t.client(enhanceContract).run({ noteId: id })
    await until(() => expect(ai(id)).toContain('Piloto'))
    const path = await backup()
    await until(async () => expect((await t.client(enhanceContract).state({ noteId: id })).phase).toBe('idle'))
    // the notes are not written again by themselves with no AI connected
    vi.spyOn(t.host.ctx('test').use('ai'), 'ready').mockReturnValue(false)
    await restore(path)
    expect([t.notes.get(id).status, ai(id)]).toEqual(['ready', 'notas de antes'])
  })

  it('a chat answer caught halfway as stopped, and a recording as interrupted', async () => {
    const id = meeting()
    t.db.run("INSERT INTO chat_threads (id, title, scope, created_at, updated_at) VALUES ('c', 'x', '{\"kind\":\"all\"}', 1, 1)")
    t.db.run("INSERT INTO chat_messages (id, thread_id, role, content, created_at, meta) VALUES ('m', 'c', 'assistant', 'meia', 1, '{\"state\":\"writing\"}')")
    t.db.run("INSERT INTO recording_sessions (id, note_id, started_at, offset_ms, seen_at) VALUES ('r', :id, 1, 0, 2)", { id })
    t.notes.update(id, { status: 'recording' })
    await restore(await backup())
    expect((await t.client(chatContract).get({ id: 'c' })).messages[0]!.meta).toMatchObject({ state: 'stopped' })
    expect(await t.client(recordingContract).state()).toMatchObject({ state: 'idle', interrupted: [id] })
    expect(t.notes.get(id).status).toBe('paused')
  })

  it('no copy of a restore that was killed before its rows were in', async () => {
    mkdirSync(join(t.dir, 'backups'))
    const safety = join(t.dir, 'backups', 'before-restore-2026-01-01-000000.zip')
    writeFileSync(safety, 'cópia')
    writeFileSync(`${safety}.part.part`, 'metade')
    swapIn(t.host.ctx('test'), 'cut', [], safety)
    await t.host.start()
    expect(copies()).toEqual([])
  })
})

describe('what goes into a backup', () => {
  const LOCAL = ['api_programs', 'api_requests', 'attachment_unused', 'calendar_unconfirmed', 'notifications_sent', 'privacy_lock', 'privacy_scrub', 'secrets', 'share_account', 'share_links', 'share_stopped', 'stoplink_open', 'team_folders', 'transfer_restore']
  /** The tables of every feature there is, also of those added later, without starting any of them. */
  const library = async () => {
    const found = import.meta.glob<{ default: MainModule }>('../src/main/modules/*/index.ts')
    // one that cannot load outside Electron has no tables, or the first test below says so; attachments is the one that has, so its own are added
    const loaded = await Promise.all(Object.values(found).map((load) => load().then((m) => m.default, () => null)))
    return testHost([defineModule({ id: 'attachments', migrations: attachmentTables, setup() {} }), ...loaded.flatMap((m) => (m ? [defineModule({ id: m.id, ...(m.migrations ? { migrations: m.migrations } : {}), ...(m.settings ? { settings: m.settings } : {}), setup() {} })] : []))])
  }
  type Library = Awaited<ReturnType<typeof library>>
  let here: Library
  beforeEach(async () => { here = await library() })
  afterEach(() => here.dispose())
  const tables = (on: Library) => on.host.db.all<{ name: string }>("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations'").map((r) => r.name).sort()
  const columns = (on: Library, table: string) => on.host.db.all<{ name: string; type: string; pk: number }>(`PRAGMA table_info("${table}")`)
  /** One row in every table, pointing at each other where the tables do. */
  const fill = (on: Library, mark: string) => {
    const value = (table: string, column: string): string | number => {
      const to = on.host.db.all<{ from: string; table: string; to: string | null }>(`PRAGMA foreign_key_list("${table}")`).find((f) => f.from === column)
      if (to && to.table !== table) return value(to.table, to.to ?? columns(on, to.table).find((c) => c.pk)!.name)
      const type = columns(on, table).find((c) => c.name === column)!.type
      return /INT/i.test(type) ? 1 : `${mark}-${table}-${column}`
    }
    on.host.db.raw.exec('PRAGMA foreign_keys = OFF')
    for (const table of tables(on)) {
      on.host.db.run(`DELETE FROM "${table}"`)
      const cols = columns(on, table).filter((c) => !on.host.db.all<{ from: string; table: string }>(`PRAGMA foreign_key_list("${table}")`).some((f) => f.from === c.name && f.table === table))
      on.host.db.run(`INSERT INTO "${table}" (${cols.map((c) => `"${c.name}"`).join(', ')}) VALUES (${cols.map((c) => `:${c.name}`).join(', ')})`, Object.fromEntries(cols.map((c) => [c.name, value(table, c.name)])))
    }
    on.host.db.raw.exec('PRAGMA foreign_keys = ON')
  }
  const rows = (on: Library, table: string) => JSON.stringify(on.host.db.all(`SELECT * FROM "${table}"`))

  it('counts every table of the app', () => {
    const written = readdirSync(join(import.meta.dirname, '../src/main'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
      .flatMap((f) => [...readFileSync(join(import.meta.dirname, '../src/main', f), 'utf8').matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/g)].map((m) => m[1]!))
    expect([...new Set(written)].filter((name) => name !== '_migrations').sort()).toEqual(tables(here))
  })

  it('holds every table and brings it back, but the ones that stay on each computer', async () => {
    fill(here, 'daqui')
    const path = join(dir, 'tudo.zip')
    await createBackup(here.host.ctx('test'), path, { audio: false })
    const zip = ZipReader.open(path), file = join(dir, 'copy.sqlite')
    writeFileSync(file, zip.read(zip.find('acai.sqlite')!))
    for (const table of ['secrets', 'privacy_lock']) expect(readFileSync(file).includes(`daqui-${table}-`), table).toBe(false)
    const copy = new DatabaseSync(file)
    for (const table of tables(here)) expect(copy.prepare(`SELECT count(*) AS n FROM "${table}"`).get(), table).toEqual({ n: LOCAL.includes(table) ? 0 : 1 })
    copy.close()
    const other = await library()
    try {
      fill(other, 'de-la')
      const kept = Object.fromEntries(LOCAL.map((table) => [table, rows(other, table)]))
      await restoreBackup(other.host.ctx('test'), path)
      for (const table of tables(here)) {
        if (table === 'transfer_restore') expect(rows(other, table)).not.toBe(kept[table])
        // it stays only as long as its account does, and the backup has another one
        else if (table === 'calendar_unconfirmed') expect(rows(other, table)).toBe('[]')
        // a link waits for the person again: what they did here before is not in the notes that came back
        else if (table === 'share_links') expect(JSON.parse(rows(other, table))).toEqual((JSON.parse(kept[table]!) as object[]).map((r) => ({ ...r, older: 7, given: 0, carried: 0, program: 0, waited: 0, agreed: '' })))
        else if (LOCAL.includes(table)) expect(rows(other, table), table).toBe(kept[table])
        // the paths are moved to the other computer
        else if (table === 'attachments') expect(rows(other, table)).toContain('"id":"daqui-attachments-id"')
        else if (table === 'settings') expect(rows(other, table)).toContain(JSON.parse(rows(here, table))[0].key)
        // everything of a rule, but switched off: the restored history does not know what it sent since
        else if (table === 'automation_rules') expect(JSON.parse(rows(other, table))).toEqual((JSON.parse(rows(here, table)) as object[]).map((r) => ({ ...r, enabled: 0, paused: 'restored' })))
        else expect(rows(other, table), table).toBe(rows(here, table))
      }
    } finally { await other.dispose() }
  })

  it('holds no event that waits for a service, and a restore leaves those of this computer alone', async () => {
    const waiting = (title: string) => {
      t.db.run('DELETE FROM calendar_unconfirmed')
      t.db.run("INSERT INTO calendar_unconfirmed (request_id, account_id, calendar_id, title, starts_at, ends_at, tried_at) VALUES (:title, 'conta', 'c', :title, 1, 2, 3)", { title })
    }
    t.db.run("INSERT INTO calendar_accounts (id, kind, name, created_at) VALUES ('conta', 'google', 'ana@exemplo.com.br', 1)")
    waiting('consulta-antiga')
    const path = await backup()
    const zip = ZipReader.open(path)
    expect(zip.read(zip.find('acai.sqlite')!).includes('consulta-antiga')).toBe(false)
    waiting('consulta-de-agora')
    await restore(path)
    expect(t.db.all('SELECT title FROM calendar_unconfirmed')).toEqual([{ title: 'consulta-de-agora' }])
  })

  it('gives an event that waits for a service back when the restore that took its account away is undone', async () => {
    const waiting = (id: string, title = id) => t.db.run("INSERT INTO calendar_unconfirmed (request_id, account_id, calendar_id, title, starts_at, ends_at, tried_at) VALUES (:id, 'conta', 'c', :title, 1, 2, 3)", { id, title })
    const there = () => t.db.all<{ title: string }>('SELECT title FROM calendar_unconfirmed ORDER BY title').map((r) => r.title)
    const without = await backup()
    t.db.run("INSERT INTO calendar_accounts (id, kind, name, created_at) VALUES ('conta', 'google', 'ana@exemplo.com.br', 1)")
    waiting('consulta'); waiting('retorno')
    const { safetyCopy } = await restore(without)
    expect(there()).toEqual([])
    const undo = async () => t.api.restore({ token: (await t.api.pickSafetyCopy())!.token })
    await undo()
    expect(there()).toEqual(['consulta', 'retorno'])

    // what is here when the same copy is restored again is newer than it
    t.db.run("DELETE FROM calendar_unconfirmed WHERE request_id = 'consulta'")
    t.db.run("UPDATE calendar_unconfirmed SET title = 'retorno, de novo' WHERE request_id = 'retorno'")
    waiting('outra')
    await restore(safetyCopy)
    expect(there()).toEqual(['consulta', 'outra', 'retorno, de novo'])

    // elsewhere the same file is a backup like any other
    const moved = join(dir, 'levada.zip')
    writeFileSync(moved, readFileSync(safetyCopy))
    t.db.run('DELETE FROM calendar_unconfirmed')
    await restore(moved)
    expect(there()).toEqual([])
  })

  it('says which dictations come back, also with a backup older than dictation', async () => {
    const add = (id: string) => here.host.db.run('INSERT INTO dictation_history (id, created_at, text) VALUES (:id, 1, :id)', { id })
    here.host.db.run("INSERT INTO notes (id, title, created_at, updated_at) VALUES ('n', 'x', 1, 1)")
    add('fica'); add('some')
    const make = async (name: string) => { const path = join(dir, name); await createBackup(here.host.ctx('test'), path, { audio: false }); return path }
    const path = await make('com.zip')
    here.host.db.run("DELETE FROM dictation_history WHERE id = 'some'")
    expect((await inspectBackup(here.host.ctx('test'), path)).returns.dictations).toBe(1)
    const old = app()
    try {
      old.db.run("INSERT INTO notes (id, title, created_at, updated_at) VALUES ('n', 'x', 1, 1)")
      expect((await inspectBackup(here.host.ctx('test'), await backup(old))).returns).toMatchObject({ notes: 0, dictations: 0 })
    } finally { await old.dispose() }
  })

  it('leaves the microphone choices of this computer alone', async () => {
    t.host.settings.set('recording.enabled', true)
    t.host.settings.set('recording.microphone', 'headset')
    t.host.settings.set('enhance.title', false)
    const path = await backup(), other = app()
    try {
      await restore(path, other)
      expect([other.host.settings.get('recording.enabled'), other.host.settings.get('recording.microphone'), other.host.settings.get('enhance.title')]).toEqual([false, 'default', false])
    } finally { await other.dispose() }
  })

  it('leaves alone which speech model this computer uses, whoever chose it', async () => {
    const here = app(transcribe), other = app(transcribe)
    try {
      here.host.settings.set('speech.auto', { model: 'light', over: true }); other.host.settings.set('speech.auto', { model: 'precise', over: true })
      await restore(await backup(other), here)
      expect([here.host.settings.get('speech.auto'), here.host.settings.has('speech.model')]).toEqual([{ model: 'light', over: true }, false])
      other.host.settings.set('speech.model', 'balanced')
      await restore(await backup(other), here)
      expect([here.host.settings.get('speech.auto'), here.host.settings.has('speech.model')]).toEqual([{ model: 'light', over: true }, false])
      here.host.settings.set('speech.model', 'precise')
      await restore(await backup(other), here)
      expect(here.host.settings.get('speech.model')).toBe('precise')
    } finally { await here.dispose(); await other.dispose() }
  })

  it('leaves alone whether this computer asks about calls while recording is off', async () => {
    const here = app(calls), other = app(calls), stored = (on: typeof here) => on.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'calls.whileOff'")?.value
    const choose = (on: typeof here, value: boolean | null) => (value === null ? on.db.run("DELETE FROM settings WHERE key = 'calls.whileOff'") : on.host.settings.set('calls.whileOff', value))
    try {
      for (const mine of [false, true, null]) for (const theirs of [false, true, null]) {
        choose(other, theirs); choose(here, mine)
        await restore(await backup(other), here)
        expect([mine, theirs, stored(here)]).toEqual([mine, theirs, mine === null ? undefined : String(mine)])
      }
      // a backup from before calls were asked about at all, of someone who had recording off
      t.host.settings.set('recording.enabled', false)
      const old = await backup()
      for (const mine of [false, null]) {
        choose(here, mine)
        await restore(old, here)
        expect(stored(here)).toBe(mine === null ? undefined : 'false')
      }
      // recording was turned off here before the update, which wrote the no down. It does so once, so a restore must not take it away
      here.host.settings.set('recording.enabled', false)
      here.db.run("DELETE FROM _migrations WHERE id LIKE 'calls/%'"); here.db.migrate(calls.migrations!)
      expect(stored(here)).toBe('false')
      choose(other, true)
      for (const path of [old, await backup(other)]) { await restore(path, here); expect([here.host.settings.get('calls.whileOff'), here.host.settings.get('recording.enabled')]).toEqual([false, false]) }
    } finally { await here.dispose(); await other.dispose() }
  })

  it('does not bring the choice of test versions to another computer, nor take it from this one', async () => {
    const path = await backup(), other = app()
    try {
      other.host.settings.set('updates.beta', true)
      await restore(path, other)
      expect(other.host.settings.get('updates.beta')).toBe(true)
      await restore(await backup(other))
      expect(t.host.settings.get('updates.beta')).toBe(false)
    } finally { await other.dispose() }
  })

  it('does not hold the words of text deleted before it was made', async () => {
    const { id } = t.notes.create({ title: 'Some' })
    say(id, 'a', 'jabuticabeira '.repeat(40))
    const has = async () => { const zip = ZipReader.open(await backup()); return zip.read(zip.find('acai.sqlite')!).includes('jabuticabeira') }
    expect(await has()).toBe(true)
    t.notes.trash([id]); t.notes.destroy([id])
    expect(await has()).toBe(false)
  })
})

describe('what was deleted for good', () => {
  const NOTHING = { notes: 0, transcripts: 0, chats: 0, people: 0, companies: 0, dictations: 0, audio: 0 }
  it('is told before a backup brings it back', async () => {
    const gone = t.notes.create({ title: 'Some' }).id, kept = t.notes.create({ title: 'Fica' }).id, hidden = t.notes.create({ title: 'Tarjada' }).id, whole = t.notes.create({ title: 'Inteira' }).id
    say(gone, 'g1', 'segredo'); say(kept, 'k1', 'uma'); say(kept, 'k2', 'duas'); say(hidden, 'h1', 'nome'); say(whole, 'w1', 'fica')
    t.db.run("INSERT INTO chat_threads (id, title, scope, created_at, updated_at) VALUES ('c', 'x', '{\"kind\":\"all\"}', 1, 1)")
    t.db.run("INSERT INTO companies (id, name, about, created_at) VALUES ('e', 'Acme', 'cliente', 1)")
    t.db.run("INSERT INTO people (id, name, about, created_at) VALUES ('p', 'Ana', 'gosta de café', 1)")
    mkdirSync(join(t.dir, 'audio'), { recursive: true })
    for (const name of ['a.wav', 'b.wav']) writeFileSync(join(t.dir, 'audio', name), 'RIFF')
    const path = await backup(t, true)
    expect((await pick(path)).returns).toEqual(NOTHING)

    t.notes.trash([gone]); t.notes.destroy([gone])
    t.db.run("DELETE FROM segments WHERE note_id = :kept", { kept })
    t.db.run("UPDATE segments SET redacted = 1, text = '' WHERE id = 'h1'")
    await t.client(chatContract).remove({ id: 'c' })
    t.db.run("DELETE FROM people WHERE id = 'p'"); t.db.run("DELETE FROM companies WHERE id = 'e'")
    rmSync(join(t.dir, 'audio', 'a.wav'))
    expect((await pick(path)).returns).toEqual({ notes: 1, transcripts: 2, chats: 1, people: 1, companies: 1, dictations: 0, audio: 1 })

    // on a computer that never had it, nothing comes "back"
    const other = app()
    try { expect((await pick(path, other)).returns).toEqual(NOTHING) } finally { await other.dispose() }
  })
  it('does not ask about lines that only repeat the other side, and reads a backup that does not know of them', async () => {
    const { id } = t.notes.create({ title: 'Eco' })
    say(id, 'e1', 'fala repetida')
    t.db.run("UPDATE segments SET hidden = 1 WHERE id = 'e1'")
    const path = await backup()
    t.db.run("UPDATE segments SET hidden = 0 WHERE id = 'e1'")
    // a library from before the column has nothing that uses it either
    t.db.raw.exec('DROP TRIGGER IF EXISTS removed_speech_repeated; ALTER TABLE segments DROP COLUMN hidden')
    const older = await backup()
    t.db.raw.exec('ALTER TABLE segments ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0')
    t.db.run("DELETE FROM segments WHERE id = 'e1'")
    expect((await pick(path)).returns).toEqual(NOTHING)
    expect((await pick(older)).returns).toEqual({ ...NOTHING, transcripts: 1 })
  })
})

describe('a restore that cannot go on says why, and changes nothing', () => {
  const library = () => JSON.stringify([t.db.all('SELECT * FROM notes'), copies()])
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  /** flips one byte in the middle of an entry's stored bytes */
  const damage = (path: string, name: string) => {
    const zip = readFileSync(path)
    const at = zip.indexOf(name) + name.length
    zip[at + 40] = zip[at + 40]! ^ 0xff
    writeFileSync(path, zip)
  }
  const file = () => {
    mkdirSync(join(t.dir, 'attachments'), { recursive: true })
    writeFileSync(join(t.dir, 'attachments', 'a.txt'), Array.from({ length: 500 }, (_, i) => `linha ${i}`).join('\n'))
  }

  it('a damaged database, when the backup is chosen', async () => {
    meeting()
    const path = await backup()
    damage(path, 'acai.sqlite')
    await expect(pick(path)).rejects.toMatchObject({ code: 'backup_invalid' })
  })
  it('a damaged attachment, when it is restored', async () => {
    meeting(); file()
    const path = await backup()
    const before = library()
    damage(path, 'attachments/a.txt')
    await expect(restore(path)).rejects.toMatchObject({ code: 'backup_invalid' })
    expect(library()).toBe(before)
  })
  /** the disk fills up when the entry of this name is about to be written, after its file was opened */
  const fillAt = (name: string) => {
    const writer = ZipWriter.prototype as unknown as { write(data: Buffer): void; names: Set<string> }
    const write = writer.write
    vi.spyOn(writer, 'write').mockImplementation(function (this: typeof writer, data: Buffer) {
      if (this.names.has(name)) throw full()
      write.call(this, data)
    })
  }
  it.each(['unpacking the backup', 'writing the safety copy'])('no room left while %s', async (when) => {
    meeting(); file()
    const path = await backup()
    const { token } = await pick(path)
    const before = library()
    if (when.startsWith('unpacking')) vi.spyOn(ZipReader.prototype, 'extract').mockRejectedValue(full())
    else fillAt('acai.sqlite')
    await expect(t.api.restore({ token })).rejects.toMatchObject({ code: 'disk_full' })
    expect(library()).toBe(before)
  })
  it('no room left while the backup is looked at', async () => {
    const path = await backup()
    vi.spyOn(ZipReader.prototype, 'extract').mockRejectedValue(full())
    await expect(pick(path)).rejects.toMatchObject({ code: 'disk_full' })
  })
})
