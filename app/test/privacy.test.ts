import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { privacyContract } from '@shared/contracts/privacy'
import { markdownToDoc } from '@shared/doc'
import { defineModule } from '@main/core/module'
import { Secrets } from '@main/core/secrets'
import notesModule from '@main/modules/notes'
import { safeName } from '@main/modules/privacy/export'
import { AppLock } from '@main/modules/privacy/lock'
import { privacyModule, SCRUB_IDLE_SECONDS, type PrivacyPorts } from '@main/modules/privacy/privacy'
import { scrub } from '@main/modules/privacy/scrub'
import { RECORDING_MIGRATIONS, RecordingStore } from '@main/modules/recording/store'
import { testHost } from './helpers'

const DAY = 86_400_000

/** Another feature with its own tables, a foreign key, both kinds of search index and a credential column. */
const other = defineModule({
  id: 'other',
  migrations: [{
    id: 'other/001', sql: `
      CREATE TABLE other_items (id TEXT PRIMARY KEY, note_id TEXT REFERENCES notes(id), body TEXT, api_key TEXT, tokens INTEGER, raw BLOB);
      CREATE VIRTUAL TABLE other_plain_fts USING fts5(body);
      CREATE VIRTUAL TABLE other_bare_fts USING fts5(body, content='');`,
  }],
  // stands in for the desktop shell's own setting
  settings: { 'desktop.openAtLogin': z.boolean().default(false), 'profile.name': z.string().default(''), 'profile.words': z.array(z.string()).default([]) },
  setup(ctx) { ctx.bus.on('setting.changed', ({ key, value }) => { if (key === 'desktop.openAtLogin') state.login.push(value) }) },
})

/** A recorder that only says what it is doing. */
const recorder = defineModule({
  id: 'recording',
  migrations: RECORDING_MIGRATIONS,
  setup(ctx) { ctx.provide('recording', { state: () => ({ state: state.recording, noteId: null, startedAt: null }), stop: async () => { state.recording = 'idle' } } as never) },
})

let t: ReturnType<typeof testHost>
let out: string
let state: { folder: string | null; idle: number; now: number; recording: 'idle' | 'recording'; screenLock(): void; login: unknown[] }
let ports: PrivacyPorts

beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'acai-export-'))
  state = { folder: out, idle: 0, now: Date.now(), recording: 'idle', screenLock: () => {}, login: [] }
  ports = {
    pickFolder: vi.fn(async () => state.folder), openFolder: vi.fn(async () => {}), clearWebData: vi.fn(async () => {}), relaunch: vi.fn(),
    idleSeconds: () => state.idle, onScreenLock: (fn) => { state.screenLock = fn; return () => {} }, now: () => state.now,
  }
  t = testHost([notesModule, privacyModule(() => ports), other, recorder])
})
afterEach(async () => { vi.useRealTimers(); await t.dispose(); rmSync(out, { recursive: true, force: true }) })

const api = () => t.client(privacyContract)
const db = () => t.host.db
const notes = () => t.host.ctx('test').use('notes')
const locked = () => t.host.ctx('test').use('privacy').locked()
const count = (table: string): number => db().get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n
const found = (word: string): number => db().all('SELECT rowid FROM segments_fts WHERE segments_fts MATCH :word', { word }).length

function note(title: string, ageDays: number, lines: string[] = []): string {
  const { id } = notes().create({ title, createdAt: state.now - ageDays * DAY })
  lines.forEach((text, i) => db().run(`INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:sid, :id, 'mic', :at, :at, :text)`, { sid: `${id}-${i}`, id, at: i * 1000, text }))
  return id
}
function file(dir: 'audio' | 'attachments' | 'logs' | 'backups', name: string, ageDays = 0, body = 'x'): string {
  const path = join(t.dir, dir, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
  const at = new Date(state.now - ageDays * DAY)
  utimesSync(path, at, at)
  return path
}

describe('retention', () => {
  it('previews and then deletes only transcripts of old, settled notes', async () => {
    const old = note('old', 40, ['abacaxi maduro', 'segunda linha'])
    note('recent', 2, ['banana verde'])
    const busy = note('busy', 90, ['caju fresco'])
    notes().update(busy, { status: 'processing' })
    const resumed = note('resumed', 90, ['damasco'])
    notes().update(resumed, { endedAt: state.now - DAY })

    expect(await api().retentionImpact({ kind: 'transcripts', period: '1m' })).toMatchObject({ count: 2, notes: 1 })
    expect(count('segments')).toBe(5)
    const updated: string[] = []
    t.host.bus.on('note.updated', (e) => { updated.push(e.id) })
    expect(await api().setRetention({ kind: 'transcripts', period: '1m' })).toMatchObject({ count: 2, notes: 1 })
    expect(updated).toEqual([old])
    expect([found('abacaxi'), found('banana'), found('caju'), found('damasco')]).toEqual([0, 1, 1, 1])
    expect(t.host.settings.get('privacy.transcriptRetention')).toBe('1m')
    expect(count('notes')).toBe(4)
  })

  it('leaves everything alone on never', async () => {
    note('old', 900, ['algo'])
    file('audio', 'a.wav', 900)
    await t.host.start()
    expect(await api().retentionImpact({ kind: 'transcripts', period: 'never' })).toMatchObject({ count: 0 })
    expect(count('segments')).toBe(1)
    expect(existsSync(join(t.dir, 'audio', 'a.wav'))).toBe(true)
  })

  it('deletes old audio by file time, keeps the audio of a note being recorded and drops emptied folders', async () => {
    const busy = note('busy', 40)
    notes().update(busy, { status: 'recording' })
    const gone = file('audio', 'x/y/old.wav', 10)
    const kept = [file('audio', 'new.wav', 0), file('audio', `${busy}/mic.wav`, 10)]
    expect(await api().setRetention({ kind: 'audio', period: '1w' })).toMatchObject({ count: 1, bytes: 1 })
    expect(existsSync(gone)).toBe(false)
    expect(existsSync(join(t.dir, 'audio', 'x'))).toBe(false)
    expect(kept.map((p) => existsSync(p))).toEqual([true, true])
  })

  it('goes by what a file is: finds sound that an import left among the other files, and nothing else there', async () => {
    const put = (title: string, name: string, kind: string, ageDays: number) => {
      const id = note(title, 40), path = file('attachments', `${id}/${name}`, ageDays)
      db().run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES (:id, :note, :kind, :name, 'x/y', :path, 1, 0, '{}')", { id: `${id}-${name}`, note: id, kind, name, path })
      return { id, path }
    }
    const old = put('old', 'a.wav', 'audio', 10), kept = [put('new', 'b.wav', 'audio', 1), put('picture', 'c.png', 'image', 900), put('busy', 'd.wav', 'audio', 10)]
    notes().update(kept[2]!.id, { status: 'recording' })
    const outside = join(t.dir, 'outside.wav')
    writeFileSync(outside, 'x'); utimesSync(outside, new Date(0), new Date(0))
    db().run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES ('out', :note, 'audio', 'o', 'x/y', :path, 1, 0, '{}')", { note: old.id, path: outside })
    expect(await api().retentionImpact({ kind: 'audio', period: '1w' })).toMatchObject({ count: 1, bytes: 1 })
    expect(await api().setRetention({ kind: 'audio', period: '1w' })).toMatchObject({ count: 1, bytes: 1 })
    expect([old.path, join(t.dir, 'attachments', old.id), ...kept.map((k) => k.path), outside].map((p) => existsSync(p))).toEqual([false, false, true, true, true, true])
  })

  it('postpones the audio sweep while a busy note cannot be told apart by file name', async () => {
    const busy = note('busy', 40)
    notes().update(busy, { status: 'processing' })
    const path = file('audio', 'unnamed.wav', 10)
    expect(await api().setRetention({ kind: 'audio', period: '1d' })).toMatchObject({ count: 0 })
    expect(existsSync(path)).toBe(true)
    notes().update(busy, { status: 'ready' })
    expect(await api().setRetention({ kind: 'audio', period: '1d' })).toMatchObject({ count: 1 })
  })

  it('does not keep audio for ever because a crash left a note "processing", and says so in the preview', async () => {
    const stuck = note('stuck', 40)
    notes().update(stuck, { status: 'processing' })
    const path = file('audio', 'unnamed.wav', 10)
    expect(await api().retentionImpact({ kind: 'audio', period: '1d' })).toMatchObject({ count: 0 })
    state.now += 2 * DAY
    expect(await api().retentionImpact({ kind: 'audio', period: '1d' })).toMatchObject({ count: 1 })
    expect(await api().setRetention({ kind: 'audio', period: '1d' })).toMatchObject({ count: 1 })
    expect(existsSync(path)).toBe(false)
  })

  it('runs at start and every six hours', async () => {
    vi.useFakeTimers()
    note('old', 3, ['um'])
    t.host.settings.set('privacy.transcriptRetention', '1w')
    await t.host.start()
    expect(count('segments')).toBe(1)
    state.now += 5 * DAY
    await vi.advanceTimersByTimeAsync(6 * 3_600_000)
    expect(count('segments')).toBe(0)
  })
})

/** Whether `word` can still be read in the database file or its log. */
const onDisk = (word: string): boolean => ['test.sqlite', 'test.sqlite-wal'].some((name) => existsSync(join(t.dir, name)) && readFileSync(join(t.dir, name)).includes(word))

describe('deleted text', () => {
  const pending = (): boolean => !!db().get('SELECT 1 FROM privacy_scrub')
  const lines = (word: string): string[] => Array.from({ length: 300 }, (_, i) => `linha ${i} com ${word} e mais algumas palavras para ocupar espaço`)
  /** enough text to spread over many pages, written before anything asked for overwriting */
  const written = (write: () => void): void => {
    db().raw.exec('PRAGMA secure_delete = OFF')
    write()
    db().run('DELETE FROM privacy_scrub')
    db().raw.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA secure_delete = ON')
  }
  const start = async (): Promise<void> => { vi.useFakeTimers(); await t.host.start() }
  /** nobody touches the computer for a while */
  const quiet = async (): Promise<void> => {
    state.idle = SCRUB_IDLE_SECONDS
    state.now += SCRUB_IDLE_SECONDS * 1000
    await vi.advanceTimersByTimeAsync(5_000)
  }
  const gone = async (word: string, remove: () => void | Promise<unknown>): Promise<void> => {
    expect(onDisk(word)).toBe(true)
    await start()
    await remove()
    expect(pending()).toBe(true)
    await quiet()
    expect(onDisk(word)).toBe(false)
    expect(pending()).toBe(false)
  }

  it('cannot be read from the file once retention removed a transcript', async () => {
    written(() => { note('antiga', 40, lines('quixaba')); note('recente', 1, ['umbu']) })
    await gone('quixaba', () => api().setRetention({ kind: 'transcripts', period: '1m' }))
    expect(onDisk('umbu')).toBe(true)
  })

  it('cannot be read from the file once a note is deleted for good', async () => {
    let id = ''
    written(() => { id = note('uma', 1, lines('zumbiroxo')) })
    await gone('zumbiroxo', () => { notes().trash([id]); notes().destroy([id]) })
  })

  it('cannot be read from the file once lines, or the whole transcript, are removed by hand', async () => {
    let id = ''
    written(() => { id = note('uma', 1, lines('mangaba')); note('outra', 1, lines('seriguela')) })
    await gone('mangaba', () => { new RecordingStore(db()).remove(id, Array.from({ length: 300 }, (_, i) => `${id}-${i}`)) })
    expect(onDisk('seriguela')).toBe(true)
    new RecordingStore(db()).remove(db().get<{ id: string }>(`SELECT id FROM notes WHERE title = 'outra'`)!.id)
    await quiet()
    expect(onDisk('seriguela')).toBe(false)
  })

  it('cannot be read from the file once an old version of the AI notes or a chat answer is removed', async () => {
    let id = ''
    written(() => {
      id = note('uma', 1)
      db().run(`INSERT INTO note_versions (id, note_id, doc, text, created_at) VALUES ('v1', :id, :text, :text, 1)`, { id, text: lines('cambuci').join(' ') })
      db().run(`INSERT INTO chat_threads (id, scope, created_at, updated_at) VALUES ('c', '{}', 1, 1)`)
      db().run(`INSERT INTO chat_messages (id, thread_id, role, content, created_at) VALUES ('m', 'c', 'assistant', :text, 1)`, { text: lines('grumixama').join(' ') })
    })
    await gone('cambuci', () => { db().run(`DELETE FROM note_versions WHERE id = 'v1'`) })
    db().run(`DELETE FROM chat_threads WHERE id = 'c'`)
    await quiet()
    expect(onDisk('grumixama')).toBe(false)
  })

  it('cannot be read from the file once someone, or what was written about them or a company, is deleted', async () => {
    written(() => {
      for (const id of ['p1', 'p2']) db().run('INSERT INTO people (id, name, about, created_at) VALUES (:id, :id, :about, 1)', { id, about: lines(id === 'p1' ? 'jatoba' : 'baru').join(' ') })
      db().run('INSERT INTO companies (id, name, about, created_at) VALUES (\'c\', \'c\', :about, 1)', { about: lines('cagaita').join(' ') })
    })
    await gone('jatoba', () => { db().run(`DELETE FROM people WHERE id = 'p1'`) })
    db().run(`UPDATE people SET about = about || ' e mais' WHERE id = 'p2'`)
    expect(pending()).toBe(false)
    db().run(`UPDATE people SET about = '' WHERE id = 'p2'`)
    db().run(`DELETE FROM companies WHERE id = 'c'`)
    await quiet()
    expect(onDisk('baru') || onDisk('cagaita')).toBe(false)
  })

  it('marks an edited line, not words still being heard', () => {
    const id = note('uma', 1, ['pitanga'])
    const line = new RecordingStore(db()).lines(id)[0]!
    new RecordingStore(db()).save({ ...line, final: false })
    db().run('DELETE FROM privacy_scrub')
    new RecordingStore(db()).save({ ...line, text: 'pitanga madura', final: false })
    expect(pending()).toBe(false)
    new RecordingStore(db()).save({ ...line, text: 'pitanga madura', final: true })
    new RecordingStore(db()).save({ ...line, text: 'outra coisa', final: true })
    expect(pending()).toBe(true)
  })

  it('waits while a backup is being restored, also on quitting, and deletes no files meanwhile', async () => {
    const id = note('uma', 1, ['pequi'])
    await start()
    new RecordingStore(db()).remove(id)
    const exec = vi.spyOn(db().raw, 'exec')
    const rewritten = (): boolean => exec.mock.calls.some(([sql]) => sql === 'VACUUM')
    const hold = db().hold(new Error('restoring'))
    await quiet()
    expect([rewritten(), pending()]).toEqual([false, true])
    // a quit in the middle of a restore: the modules stop while the database is still closed to changes
    const close = vi.spyOn(db(), 'close').mockImplementation(() => {})
    await t.host.stop()
    expect([rewritten(), pending()]).toEqual([false, true])
    hold.release()
    close.mockRestore()
    exec.mockRestore()
    // the stop above left the file open, and Windows does not remove the folder of an open file
    db().close()
  })
  it('applies retention to what a backup brought back, and not in the middle of the restore', async () => {
    t.host.settings.set('privacy.transcriptRetention', '1m')
    t.host.settings.set('privacy.audioRetention', '1m')
    const id = note('velha', 40, ['pequi'])
    const file = join(t.dir, 'audio', 'velho.wav')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'RIFF')
    utimesSync(file, new Date(state.now - 40 * DAY), new Date(state.now - 40 * DAY))
    const hold = db().hold(new Error('restoring'))
    await start()
    expect(existsSync(file)).toBe(true)
    hold.release()
    t.host.bus.emit('library.restored', {})
    vi.useRealTimers()
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    expect(new RecordingStore(db()).lines(id)).toEqual([])
  })

  it('waits while somebody is typing or recording, and a minute after', async () => {
    const id = note('uma', 1, ['pequi'])
    await start()
    new RecordingStore(db()).remove(id)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pending()).toBe(true)
    state.recording = 'recording'
    await quiet()
    expect(pending()).toBe(true)
    state.recording = 'idle'
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pending()).toBe(true)
    await quiet()
    expect(pending()).toBe(false)
  })

  for (const during of ['idle', 'recording'] as const) {
    it(during === 'idle' ? 'is rewritten on quitting' : 'is left for the next start when quitting during a recording', async () => {
      let id = ''
      written(() => { id = note('uma', 1, lines('jaboticaba')) })
      await t.host.start()
      new RecordingStore(db()).remove(id)
      state.recording = during
      await t.host.stop()
      // closed already: the cleanup must not close it again
      t.host.stop = async () => {}
      expect(onDisk('jaboticaba')).toBe(during === 'recording')
    })
  }

  it('still moves what it could out of the log when the rewrite fails', () => {
    const done: string[] = []
    const broken = { all: () => [], run: () => {}, raw: { exec: (sql: string) => { done.push(sql); if (sql === 'VACUUM') throw new Error('disk full') } } }
    expect(() => scrub(broken as never)).toThrow('disk full')
    expect(done.at(-1)).toBe('PRAGMA wal_checkpoint(TRUNCATE)')
  })

  it('says on the bus that the lock closed or opened', async () => {
    const seen: boolean[] = []
    t.host.bus.on('privacy.lockChanged', (e) => { seen.push(e.locked) })
    await api().setPassword({ password: 'segredo1' })
    await api().lock()
    await api().unlock({ password: 'segredo1' })
    expect(seen).toEqual([false, true, false])
  })
})

describe('delete everything', () => {
  const MARK = 'zebrafantasma'
  const seed = () => {
    const id = note(`Reunião ${MARK}`, 1, [`fala ${MARK}`])
    notes().setUserDoc(id, markdownToDoc(`anotação ${MARK}`))
    notes().setPeople(id, [{ name: `Ana ${MARK}`, email: 'ana@exemplo.test' }])
    notes().setTags(id, [notes().saveTag({ name: MARK }).id])
    notes().addToFolder([id], notes().saveFolder({ name: MARK }).id)
    db().run('INSERT INTO other_items (id, note_id, body) VALUES (1, :id, :body)', { id, body: MARK })
    db().run('INSERT INTO other_plain_fts (body) VALUES (:body)', { body: MARK })
    db().run('INSERT INTO other_bare_fts (rowid, body) VALUES (1, :body)', { body: MARK })
    t.host.secrets.set('ai.key', `sk-${MARK}`)
    t.host.settings.set('privacy.lockIdleMinutes', 30)
    file('audio', 'a/one.wav'); file('attachments', 'two.png'); file('logs', 'main.log'); file('backups', 'before-restore-2026-01-02-030405.zip')
  }

  it('needs the confirmation word', async () => {
    seed()
    await expect(api().eraseAll({ confirmation: 'sim' })).rejects.toMatchObject({ code: 'erase_unconfirmed' })
    expect(count('notes')).toBe(1)
    expect(ports.relaunch).not.toHaveBeenCalled()
  })

  it('empties every table and folder, leaves no trace in the database file and starts again', async () => {
    seed()
    await api().setPassword({ password: 'segredo1' })
    const migrations = count('_migrations')
    await api().eraseAll({ confirmation: ' apagar ' })

    for (const table of ['notes', 'segments', 'people', 'tags', 'folders', 'note_people', 'note_tags', 'note_folders', 'secrets', 'settings', 'other_items', 'privacy_lock', 'privacy_scrub']) expect(count(table), table).toBe(0)
    for (const table of ['notes_fts', 'segments_fts', 'other_plain_fts', 'other_bare_fts']) expect(db().all(`SELECT rowid FROM ${table} WHERE ${table} MATCH :q`, { q: MARK }), table).toEqual([])
    expect(count('_migrations')).toBe(migrations)
    expect(t.host.settings.get('privacy.lockIdleMinutes')).toBe(10)
    for (const dir of ['audio', 'attachments', 'logs', 'backups']) expect(readdirSync(join(t.dir, dir)), dir).toEqual([])
    for (const name of ['test.sqlite', 'test.sqlite-wal']) {
      const path = join(t.dir, name)
      if (existsSync(path)) expect(readFileSync(path).includes(MARK), name).toBe(false)
    }
    expect(ports.clearWebData).toHaveBeenCalled()
    expect(ports.relaunch).toHaveBeenCalledOnce()
    // the app still works on the emptied database
    note('depois', 0, ['nova fala'])
    expect(found('nova')).toBe(1)
    expect(db().get<{ foreign_keys: number }>('PRAGMA foreign_keys')!.foreign_keys).toBe(1)
  })

  it('takes the app off the list of what starts with the computer', async () => {
    await api().eraseAll({ confirmation: 'APAGAR' })
    expect(state.login).toEqual([])
    t.host.settings.set('desktop.openAtLogin', true)
    await api().eraseAll({ confirmation: 'APAGAR' })
    // changed, which is what writes the entry, before the settings are emptied
    expect(state.login).toEqual([true, false])
  })

  it('is the way out of a forgotten password', async () => {
    await api().setPassword({ password: 'segredo1' })
    await api().lock()
    await api().eraseAll({ confirmation: 'DELETE' })
    expect(locked()).toBe(false)
    expect(await api().lockState()).toMatchObject({ enabled: false, locked: false })
  })
})

describe('told and agreed', () => {
  const recorded = (noteId: string, startedAt: number) => db().run('INSERT INTO recording_sessions (id, note_id, started_at, offset_ms, seen_at) VALUES (:sid, :noteId, :startedAt, 0, :startedAt)', { sid: `s${startedAt}`, noteId, startedAt })
  const marks = (id: string) => notes().get(id).meta.told

  it('marks one recording at a time, told first and agreed as a second thing, with the time of each', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1000 })
    const id = note('Reunião', 0)
    notes().update(id, { meta: { outro: 1 } })
    recorded(id, 100)
    expect(await api().latestRecording({ noteId: id })).toBe(100)
    await api().setTold({ noteId: id, what: 'told' })
    expect(marks(id)).toEqual([{ recording: 100, at: 1000, agreedAt: null, imported: false }])
    vi.setSystemTime(2000)
    await api().setTold({ noteId: id, what: 'agreed', recording: 100 })
    expect(marks(id)).toEqual([{ recording: 100, at: 1000, agreedAt: 2000, imported: false }])

    // a later recording has a mark of its own: the earlier agreement says nothing about who joined since
    recorded(id, 3000)
    vi.setSystemTime(4000)
    expect(await api().latestRecording({ noteId: id })).toBe(3000)
    await api().setTold({ noteId: id, what: 'told' })
    expect(marks(id)).toMatchObject([{ recording: 100, agreedAt: 2000 }, { recording: 3000, at: 4000, agreedAt: null }])
    // telling again gives the new time, and what was agreed before it no longer stands
    await api().setTold({ noteId: id, what: 'agreed', recording: 3000 })
    vi.setSystemTime(5000)
    await api().setTold({ noteId: id, what: 'told' })
    expect(marks(id)).toMatchObject([{ recording: 100 }, { recording: 3000, at: 5000, agreedAt: null }])

    await api().setTold({ noteId: id, what: 'remove', recording: 100 })
    await api().setTold({ noteId: id, what: 'remove', recording: 3000 })
    expect(notes().get(id).meta).toEqual({ outro: 1 })
  })
  it('remembers, in a note with no recording of its own, that a removed mark is left to note', async () => {
    const id = note('Reunião', 0)
    const mark = (recording: number) => ({ recording, at: 1, agreedAt: null, imported: false })
    notes().update(id, { meta: { told: [mark(100), mark(200)] } })
    await api().setTold({ noteId: id, what: 'remove', recording: 100 })
    expect(notes().get(id).meta.untold).toBe(true)
    await api().setTold({ noteId: id, what: 'told' })
    expect(notes().get(id).meta.untold).toBeUndefined()
  })
  it('replaces a mark that cannot be read', async () => {
    const id = note('Reunião', 0)
    for (const bad of [true, 'sim', { at: 5 }, [null, { at: 'ontem' }]]) {
      notes().update(id, { meta: { told: bad } })
      await api().setTold({ noteId: id, what: 'told' })
      expect(marks(id)).toMatchObject([{ recording: null, agreedAt: null }])
    }
  })
  it('stays in the export of everything', async () => {
    const id = note('Reunião', 0)
    await api().setTold({ noteId: id, what: 'told' })
    note('Outra', 0)
    const done = (await api().exportAll({ lang: 'pt-BR' }))!
    const files = readdirSync(join(done.path, 'notas')).sort().map((f) => readFileSync(join(done.path, 'notas', f), 'utf8'))
    expect(files.map((f) => f.includes('Participantes avisados (anotado em'))).toEqual([false, true])
    expect(readFileSync(join(done.path, 'data.json'), 'utf8')).toContain('told')
  })
  it('cannot be changed while the app is locked', async () => {
    const id = note('Reunião', 0)
    await api().setPassword({ password: 'segredo1' })
    await api().lock()
    await expect(api().setTold({ noteId: id, what: 'told' })).rejects.toMatchObject({ code: 'locked' })
  })
})

describe('export', () => {
  it('gives attached files the names the person knows, and says in the data which is which', async () => {
    const id = note('Obra', 1)
    for (const [key, kind, name] of [['f1', 'file', 'Contrato.pdf'], ['f2', 'file', 'contrato.pdf'], ['i1', 'image', 'imagem.png']] as const) {
      const path = file('attachments', `${id}/${key}.bin`, 0, key)
      db().run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES (:key, :id, :kind, :name, '', :path, 2, 1)", { key, id, kind, name, path })
    }
    file('attachments', '.opened/f1/Contrato.pdf')
    const done = (await api().exportAll({ lang: 'pt-BR' }))!
    const folder = join(done.path, 'attachments', id)
    expect(readdirSync(join(done.path, 'attachments'))).toEqual([id])
    expect(readdirSync(folder).sort()).toEqual(['Contrato.pdf', 'contrato (2).pdf', 'i1.bin'].sort())
    const rows = (JSON.parse(readFileSync(join(done.path, 'data.json'), 'utf8')) as { attachments: { id: string; file?: string }[] }).attachments
    expect(rows.map((r) => [r.id, r.file && readFileSync(join(done.path, r.file), 'utf8')])).toEqual([['f1', 'f1'], ['f2', 'f2'], ['i1', undefined]])
  })
  it('writes one file per note, the tables without secrets, and the files, never over an older export', async () => {
    const id = note('Preço: fase 1/2?', 1, ['bom dia'])
    notes().setUserDoc(id, markdownToDoc('## Pauta\n\n- item'))
    notes().update(id, { aiDoc: markdownToDoc('Resumo **curto** \\* e [outra nota](acai:/note/x) [✎](acai:/note/x?view=mine)') })
    notes().setPeople(id, [{ name: 'Ana', email: 'ana@exemplo.test' }])
    note('CON', 1); note('CON', 1)
    notes().trash([note('', 1)])
    db().run(`INSERT INTO other_items (id, body, api_key, tokens, raw) VALUES (1, 'visível', 'sk-escondida', 42, x'0102')`)
    t.host.secrets.set('ai.key', 'sk-muito-secreta')
    // in a backup, and in no export: an export is made to be handed on
    t.host.settings.set('profile.name', 'Joana Prado'); t.host.settings.set('profile.words', ['Ipê'])
    await api().setPassword({ password: 'segredo1' })
    file('audio', 'a/one.wav', 0, 'audio'); file('attachments', 'two.txt', 0, 'anexo')
    // the text leaves out what is hidden or redacted; the copy of the database has it, marked
    db().run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, hidden) VALUES ('eco', :id, 'mic', 5000, 6000, 'eco do frete', 1)", { id })
    db().run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, redacted) VALUES ('tarja', :id, 'mic', 7000, 8000, 'parte tarjada', 1)", { id })
    db().run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES ('meia', :id, 'mic', 9000, 9500, 'ainda falando', 0)", { id })

    const done = (await api().exportAll({ lang: 'pt-BR' }))!
    expect(done.notes).toBe(4)
    const files = readdirSync(join(done.path, 'notas')).map((f) => f.slice(11)).sort()
    expect(files).toEqual(['_CON (2).md', '_CON.md', 'Preço fase 1 2.md', 'Sem título.md'].sort())
    const md = readFileSync(join(done.path, 'notas', readdirSync(join(done.path, 'notas')).find((f) => f.includes('Preço'))!), 'utf8')
    for (const part of ['# Preço: fase 1/2?', 'attendees: ["Ana <ana@exemplo.test>"]', '## Minhas notas', '- item', '## Notas da IA', 'Resumo **curto** \\* e outra nota', '## Transcrição', '**Eu**: bom dia']) expect(md).toContain(part)
    expect(md).not.toMatch(/eco do frete|parte tarjada|ainda falando|acai:\//)
    expect(readFileSync(join(done.path, 'notas', readdirSync(join(done.path, 'notas')).find((f) => f.includes('Sem título'))!), 'utf8')).toMatch(/^trashed: "\d{4}-/m)

    const text = readFileSync(join(done.path, 'data.json'), 'utf8')
    const data = JSON.parse(text) as Record<string, Record<string, unknown>[]>
    expect(data.notes).toHaveLength(4)
    expect(data.segments!.map((s) => [s.hidden, s.redacted])).toEqual([[0, 0], [1, 0], [0, 1], [0, 0]])
    expect(Object.keys(data)).not.toContain('secrets')
    expect(Object.keys(data)).not.toContain('privacy_lock')
    expect(data.other_items).toEqual([{ id: '1', note_id: null, body: 'visível', tokens: 42, raw: { base64: 'AQI=' } }])
    for (const secret of ['sk-muito-secreta', 'sk-escondida', 'segredo1', 'Joana', 'profile.']) expect(text).not.toContain(secret)
    expect(readFileSync(join(done.path, 'audio', 'a', 'one.wav'), 'utf8')).toBe('audio')
    expect(readFileSync(join(done.path, 'attachments', 'two.txt'), 'utf8')).toBe('anexo')

    writeFileSync(join(done.path, 'data.json'), 'mine')
    const again = (await api().exportAll({ lang: 'en' }))!
    expect(again.path).toBe(`${done.path}-2`)
    expect(existsSync(join(again.path, 'notes'))).toBe(true)
    expect(readFileSync(join(done.path, 'data.json'), 'utf8')).toBe('mine')
  })

  it('leaves out a picture that no text shows any more', async () => {
    const id = note('Fotos', 1)
    const shown = crypto.randomUUID()
    for (const a of [shown, crypto.randomUUID()]) {
      db().run("INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at) VALUES (:a, :id, 'image', 'x', 'image/png', :path, 1, 1)", { a, id, path: file('attachments', `${id}/${a}.png`) })
    }
    notes().setUserDoc(id, markdownToDoc(`![x](acai-file://attachment/${shown})`))
    const done = (await api().exportAll({ lang: 'en' }))!
    expect(readdirSync(join(done.path, 'attachments', id))).toEqual([`${shown}.png`])
  })

  it('does nothing when the person gives up, and refuses the data folder itself', async () => {
    state.folder = null
    expect(await api().exportAll({ lang: 'pt-BR' })).toBeNull()
    state.folder = t.dir
    await expect(api().exportAll({ lang: 'pt-BR' })).rejects.toMatchObject({ code: 'export_inside_data' })
    state.folder = join(out, 'missing', 'deeper')
    await expect(api().exportAll({ lang: 'pt-BR' })).rejects.toMatchObject({ code: 'export_failed' })
  })

  it('makes names Windows accepts', () => {
    expect(safeName('a<b>c:d"e/f\\g|h?i*j\u0001k', '-')).toBe('a b c d e f g h i j k')
    expect(safeName('  fim...  ', '-')).toBe('fim')
    expect(safeName('..', 'vazio')).toBe('vazio')
    expect(safeName('com1.txt', '-')).toBe('_com1.txt')
    expect(safeName('nul', '-')).toBe('_nul')
    expect(safeName('Contrato', '-')).toBe('Contrato')
    expect([...safeName('🍇'.repeat(200), '-')]).toHaveLength(80)
  })
})

describe('app lock', () => {
  const events = () => t.sent.filter((e) => e.channel === 'privacy:lockChanged').map((e) => (e.payload as { locked: boolean }).locked)

  it('keeps only a salted hash and locks on demand', async () => {
    await expect(api().setPassword({ password: 'abc' })).rejects.toMatchObject({ code: 'password_short' })
    await api().lock()
    expect(locked()).toBe(false)
    await api().setPassword({ password: 'segredo1' })
    const stored = t.host.secrets.get('privacy.password')!
    expect(stored).not.toContain('segredo1')
    expect(Object.keys(JSON.parse(stored) as object).sort()).toEqual(['hash', 'salt'])
    await api().lock()
    expect(locked()).toBe(true)
    expect(await api().unlock({ password: 'errada' })).toMatchObject({ ok: false })
    expect(locked()).toBe(true)
    expect(await api().unlock({ password: 'segredo1' })).toMatchObject({ ok: true, waitMs: 0 })
    expect(locked()).toBe(false)
    expect(events()).toEqual([false, true, false])
  })

  it('refuses what would read or change data while locked', async () => {
    await api().setPassword({ password: 'segredo1' })
    await api().lock()
    for (const call of [
      api().exportAll({ lang: 'en' }), api().setRetention({ kind: 'audio', period: '1d' }), api().openDataFolder(),
      api().setPassword({ password: 'outra', current: 'segredo1' }), api().removePassword({ password: 'segredo1' }),
    ]) await expect(call).rejects.toMatchObject({ code: 'locked' })
    expect(ports.pickFolder).not.toHaveBeenCalled()
  })

  it('asks for the current password to change or remove it', async () => {
    await api().setPassword({ password: 'segredo1' })
    await expect(api().setPassword({ password: 'outra' })).rejects.toMatchObject({ code: 'password_wrong' })
    await api().setPassword({ password: 'outra', current: 'segredo1' })
    await expect(api().removePassword({ password: 'segredo1' })).rejects.toMatchObject({ code: 'password_wrong' })
    await api().removePassword({ password: 'outra' })
    expect(await api().lockState()).toMatchObject({ enabled: false })
  })

  it('slows down wrong tries, and a restart neither unlocks nor forgets the wait', async () => {
    await api().setPassword({ password: 'segredo1' })
    await api().lock()
    for (let i = 0; i < 4; i++) expect((await api().unlock({ password: 'nope' })).waitMs).toBe(0)
    expect((await api().unlock({ password: 'nope' })).waitMs).toBe(30_000)
    expect(await api().unlock({ password: 'segredo1' })).toMatchObject({ ok: false, waitMs: 30_000 })
    const restarted = new AppLock(db(), t.host.secrets, () => state.now, () => {})
    expect(restarted.locked).toBe(true)
    expect(restarted.state().waitMs).toBe(30_000)
    state.now += 30_000
    expect((await api().unlock({ password: 'nope' })).waitMs).toBe(60_000)
    state.now += 60_000
    expect(await api().unlock({ password: 'segredo1' })).toMatchObject({ ok: true })
    await api().lock()
    expect((await api().unlock({ password: 'nope' })).waitMs).toBe(0)
  })

  it('falls back to its own table without a key store, and stays locked when the stored password cannot be read', () => {
    const none = new Secrets(db(), { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' })
    const lock = new AppLock(db(), none, () => state.now, () => {})
    lock.setPassword('segredo1')
    expect(count('secrets')).toBe(0)
    expect(db().get<{ password: string }>('SELECT password FROM privacy_lock')!.password).not.toContain('segredo1')
    lock.lock()
    expect(lock.unlock('errada').ok).toBe(false)
    expect(lock.unlock('segredo1').ok).toBe(true)

    lock.removePassword('segredo1')
    const kept = new AppLock(db(), t.host.secrets, () => state.now, () => {})
    kept.setPassword('segredo1')
    const broken = new Secrets(db(), { available: () => true, encrypt: () => Buffer.alloc(0), decrypt: () => { throw new Error('no key') } })
    const unreadable = new AppLock(db(), broken, () => state.now, () => {})
    expect(unreadable.locked).toBe(true)
    expect(unreadable.unlock('segredo1').ok).toBe(false)
  })

  it('locks after the chosen idle time and when the computer locks', async () => {
    vi.useFakeTimers()
    await t.host.start()
    state.idle = 3600
    await vi.advanceTimersByTimeAsync(10_000)
    expect(locked()).toBe(false)
    await api().setPassword({ password: 'segredo1' })
    state.idle = 599
    await vi.advanceTimersByTimeAsync(10_000)
    expect(locked()).toBe(false)
    state.idle = 600
    await vi.advanceTimersByTimeAsync(5_000)
    expect(locked()).toBe(true)

    await api().unlock({ password: 'segredo1' })
    t.host.settings.set('privacy.lockIdleMinutes', 0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(locked()).toBe(false)
    state.screenLock()
    expect(locked()).toBe(true)
  })
})
