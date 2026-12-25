/** What a restore does to things that were on their way when it began. */
import { getSchema, type Editor } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { calendarContract } from '@shared/contracts/calendar'
import { notesContract } from '@shared/contracts/notes'
import { transferContract } from '@shared/contracts/transfer'
import { markdownToDoc } from '@shared/doc'
import { calendarModule } from '@main/modules/calendar'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { TokenStore, type OAuthConfig } from '@main/lib/oauth'
import type { Secrets } from '@main/core/secrets'
import { transferModule } from '@main/modules/transfer'
import { testHost } from './helpers'

/** what the calendar service's server does while it is asked for a new token */
let renewing: () => void = () => {}
let refused = false
const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const http = async (url: string) => {
  if (!url.includes('/token')) return answer({ items: [] })
  renewing()
  return answer({ access_token: 'novo-acesso', refresh_token: 'novo-refresh', expires_in: 3600 })
}

let paths: string[] = []
/** runs before each call of the window */
let onCall: ((channel: string) => Promise<void> | void) | null = null
/** what the person was told: the note's name or the title, and what the button opens */
let told: [string, string | null][] = []
let t: ReturnType<typeof testHost>
let dir: string
vi.stubGlobal('window', { addEventListener: () => {}, acai: { on: () => () => {}, invoke: async (channel: string, input: unknown) => { await onCall?.(channel); return t.host.invoke(channel, input) } } })
const { Sync } = await import('../src/renderer/src/modules/notes/editor/sync')
const { knowTitle, recovery, saveTitle } = await import('../src/renderer/src/modules/notes/recovery')
const { autosaveFor } = await import('../src/renderer/src/modules/notes/autosave')
const { noteExtensions } = await import('../src/renderer/src/modules/notes/editor/extensions')
const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))

beforeEach(async () => {
  renewing = () => {}; refused = false; paths = []; onCall = null; told = []
  recovery.name = (title) => `${title || 'Sem título'} (texto recuperado)`
  recovery.told = (name, id) => { told.push([name, id]) }
  recovery.toldTitle = (title, id) => { told.push([title, id]) }
  dir = mkdtempSync(join(tmpdir(), 'acai-followup-'))
  t = testHost([notesModule, oauthModule, calendarModule({ http }), transferModule({ open: async () => paths, save: async () => paths[0]! })], { fake: false })
  await t.host.start()
})
afterEach(async () => { await t.dispose(); rmSync(dir, { recursive: true, force: true }) })

const notes = () => t.client(notesContract)
const transfer = () => t.client(transferContract)
const backup = async () => { paths = [join(dir, 'b.zip')]; await transfer().backup({ audio: false }) }
const restore = async () => transfer().restore({ token: (await transfer().pickBackup())!.token })

async function open(id: string) {
  const note = await notes().get({ id })
  const sync = Sync.open(schema, note, 'userDoc')
  const editor = { schema, isDestroyed: false, state: EditorState.create({ doc: schema.nodeFromJSON(note.userDoc!) }), view: { dispatch: (tr: EditorState['tr']) => { editor.state = editor.state.apply(tr) } } }
  sync.attach(editor as unknown as Editor)
  return { sync, type(text: string) { editor.state = editor.state.apply(editor.state.tr.insertText(text, editor.state.doc.content.size - 1)); sync.change(editor.state.doc) }, get shown() { return editor.state.doc.textContent } }
}
const written = async () => (await Promise.all((await notes().list({})).map(async (n) => (await notes().get({ id: n.id })).userText))).sort()
const note = async (text: string) => {
  const { id } = await notes().create({ title: 'Plano' })
  await notes().setUserDoc({ id, doc: markdownToDoc(text) })
  return id
}
/** The save that is waiting fails, as with a full disk. */
async function fails(save: { flush(): Promise<void> }) {
  const hold = t.host.db.hold(new Error('disk'))
  await save.flush()
  hold.release()
}

describe('text that could not be saved before a restore', () => {
  it.each([['open', false], ['left', true]])('is kept in a copy, and not written over the restored note (%s)', async (_name, left) => {
    const id = await note('como no backup')
    await backup()
    await notes().setUserDoc({ id, doc: markdownToDoc('mudado depois') })
    const n = await open(id)
    n.type(' e não salvo')
    await fails(n.sync.save)
    if (left) n.sync.attach(null)
    await restore()
    await n.sync.save.flush()
    expect(await written()).toEqual(['como no backup', 'mudado depois e não salvo'])
    expect(n.sync.save.dirty).toBe(false)
    if (!left) {
      expect(n.shown).toBe('como no backup')
      // what is typed from here on goes into the note
      n.type('!')
      await n.sync.save.flush()
      expect((await notes().get({ id })).userText).toBe('como no backup!')
    }
  })
  it('is kept when the backup does not have the note at all', async () => {
    await backup()
    const id = await note('nota nova')
    const n = await open(id)
    n.type(' e não salvo')
    await fails(n.sync.save)
    await restore()
    await n.sync.save.flush()
    expect(await written()).toEqual(['nota nova e não salvo'])
  })
  it('goes into the note as usual when the restore did not happen', async () => {
    const id = await note('um')
    const n = await open(id)
    n.type(' dois')
    await fails(n.sync.save)
    await n.sync.save.flush()
    expect(await written()).toEqual(['um dois'])
  })
  const named = async () => (await notes().list({})).map((n) => n.title).sort()
  /** what the title's box does with a title that could not be saved */
  const typeTitle = async (id: string, title: string) => {
    const seen = (await notes().get({ id })).revs!.userDoc
    const save = autosaveFor<{ title: string; seen: number }>(`${id}:title`, (typed) => saveTitle(id, typed))
    save.change({ title, seen })
    await fails(save)
    return save
  }

  it.each([['the text', true], ['the title', false]])('has one name for the copy and the notice, with the title typed last (%s first)', async (_name, textFirst) => {
    const id = await note('base')
    await backup()
    const n = await open(id)
    n.type(' e mais')
    await fails(n.sync.save)
    const title = await typeTitle(id, 'Plano novo')
    await restore()
    if (textFirst) { await n.sync.save.flush(); await title.flush() } else { await title.flush(); await n.sync.save.flush() }
    const copy = (await notes().list({})).find((x) => x.id !== id)!
    expect(copy.title).toBe('Plano novo (texto recuperado)')
    expect(told).toEqual([[copy.title, copy.id]])
    expect(await written()).toEqual(['base', 'base e mais'])
  })
  it('names the copy as the note is called now, not as when it was opened', async () => {
    await backup()
    const id = await note('nota nova')
    const n = await open(id)
    await notes().setTitle({ id, title: 'Reunião com a escola' })
    knowTitle(id, 'Reunião com a escola')
    n.type(' e mais')
    await fails(n.sync.save)
    await restore()
    await n.sync.save.flush()
    expect(await named()).toEqual(['Reunião com a escola (texto recuperado)'])
    expect(told.map(([name]) => name)).toEqual(['Reunião com a escola (texto recuperado)'])
  })
  it('only tells of a title that was not saved when the text was, without an empty note', async () => {
    const id = await note('base')
    await backup()
    const title = await typeTitle(id, 'Digitado antes')
    await restore()
    await title.flush()
    expect(await named()).toEqual(['Plano'])
    expect(told).toEqual([['Digitado antes', id]])
  })
  it('tells of it also when the backup does not have the note', async () => {
    await backup()
    const title = await typeTitle(await note('base'), 'Digitado antes')
    await restore()
    await title.flush()
    expect([await named(), told]).toEqual([[], [['Digitado antes', null]]])
  })
  it('tells only once the text is stored, and never leaves a copy without it', async () => {
    const id = await note('base')
    await backup()
    const n = await open(id)
    n.type(' e mais')
    await fails(n.sync.save)
    await restore()
    // the disk fills up when the text is about to be written
    const full = vi.spyOn(t.host.ctx('test').use('notes'), 'update').mockImplementation(() => { throw new Error('disk') })
    await n.sync.save.flush()
    expect([await written(), told]).toEqual([['base'], []])
    full.mockRestore()
    await n.sync.save.flush()
    expect(await written()).toEqual(['base', 'base e mais'])
    expect(told).toHaveLength(1)
  })
  it('goes into a new copy when another restore took the first one away while the person typed on', async () => {
    const id = await note('base')
    await backup()
    const n = await open(id)
    n.type(' e mais')
    await fails(n.sync.save)
    await restore()
    let made = false
    onCall = async (channel) => {
      if (channel === 'notes.recover') { made = true; return }
      if (!made) return
      onCall = null
      n.type(' ainda')
      await restore()
    }
    await n.sync.save.flush()
    await n.sync.save.flush()
    expect(await written()).toEqual(['base', 'base e mais ainda'])
    // the notice opens the note that is there
    expect(told.at(-1)![1]).toBe((await notes().list({})).find((x) => x.id !== id)!.id)
  })
  it.each([1, 2, 3, 4, 5])('is not lost when another restore comes in the middle (before call %i)', async (at) => {
    const id = await note('base')
    await backup()
    const n = await open(id)
    n.type(' e mais')
    await fails(n.sync.save)
    await restore()
    let calls = 0, kept: string[] = []
    onCall = async () => {
      if (++calls !== at) return
      kept = await written()
      onCall = null
      await restore()
    }
    await n.sync.save.flush()
    await n.sync.save.flush()
    // a copy that was whole when the second restore came is in the copy of the library kept before it
    if (!kept.includes('base e mais')) expect(await written()).toEqual(['base', 'base e mais'])
    expect(n.sync.save.dirty).toBe(false)
  })
})

describe('a token renewed while a restore has the database', () => {
  const account = () => {
    t.host.settings.set('oauth.google.clientId', 'client')
    t.host.db.run("INSERT INTO calendar_accounts (id, kind, name, created_at) VALUES ('c1', 'google', 'eu@exemplo.com.br', 1)")
    t.host.ctx('test').secrets.set('calendar.token.c1', JSON.stringify({ accessToken: 'velho', refreshToken: 'velho-refresh', expiresAt: 0 }))
  }
  const stored = () => (JSON.parse(t.host.ctx('test').secrets.get('calendar.token.c1')!) as { refreshToken: string }).refreshToken
  const sync = () => t.client(calendarContract).sync()

  it('is saved once the database takes changes again', async () => {
    account()
    let hold: { release(): void } | undefined
    renewing = () => { hold = t.host.db.hold(Object.assign(new Error('restoring'), { code: 'restoring' })) }
    await sync()
    expect(stored()).toBe('velho-refresh')
    hold!.release()
    await vi.waitFor(() => expect(stored()).toBe('novo-refresh'), { timeout: 8000, interval: 100 })
  })
  it('is not saved when the account is not there any more', async () => {
    account()
    let hold: { release(): void; write<T>(fn: () => T): T } | undefined
    renewing = () => { hold = t.host.db.hold(Object.assign(new Error('restoring'), { code: 'restoring' })) }
    await sync()
    // the backup does not have the account
    hold!.write(() => t.host.db.run("DELETE FROM calendar_accounts WHERE id = 'c1'"))
    hold!.release()
    await new Promise((r) => setTimeout(r, 3000))
    expect(stored()).toBe('velho-refresh')
  })
})

describe('a renewed token that cannot be saved', () => {
  it('is tried again without an error in the main process, and used meanwhile', async () => {
    vi.useFakeTimers()
    try {
      let why = 'restoring', stored = JSON.stringify({ accessToken: 'velho', refreshToken: 'velho-refresh', expiresAt: 0 })
      const secrets = { get: () => stored, set: (_key: string, value: string) => { if (why) throw Object.assign(new Error(why), { code: why }); stored = value } } as unknown as Secrets
      const store = new TokenStore(secrets, 'k', () => ({ tokenUrl: 'https://exemplo.com.br/token', clientId: 'c' }) as OAuthConfig, http)
      expect(await store.access()).toBe('novo-acesso')
      why = 'ENOSPC'
      // an error thrown from a timer would come out here
      await vi.advanceTimersByTimeAsync(40_000)
      expect(stored).toContain('velho-refresh')
      why = ''
      await vi.advanceTimersByTimeAsync(40_000)
      expect(stored).toContain('novo-refresh')
      expect(await store.access()).toBe('novo-acesso')
    } finally { vi.useRealTimers() }
  })
})

describe('a calendar brought back without its key', () => {
  it('says at once that it has to be connected again', async () => {
    const { id } = await t.client(calendarContract).addLink({ url: 'https://exemplo.com.br/agenda.ics' }).catch(() => ({ id: '' }))
    void id
    t.host.db.run("INSERT OR IGNORE INTO calendar_accounts (id, kind, name, created_at) VALUES ('i1', 'ics', 'Agenda', 1)")
    await backup()
    await restore()
    await vi.waitFor(async () => expect((await t.client(calendarContract).accounts()).find((a) => a.id === 'i1')?.error).toBe('auth_expired'), { timeout: 4000 })
  })
})
