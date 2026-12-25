import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mentioned } from '../src/comments.ts'
import type { SignedIn, TeamFolder } from '../src/protocol.ts'
import { removeMember } from '../src/workspaces.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
let ws: string
let ana: SignedIn, bia: SignedIn, caio: SignedIn
beforeEach(async () => {
  s = await testServer({ email: true })
  const made = await s.workspace('Acme', 'ana@example.com')
  ws = made.id
  ana = made.owner
  bia = await s.join(ws, 'bia@example.com', 'member')
  caio = await s.join(ws, 'caio@example.com', 'member')
  s.mails.length = 0
})
afterEach(() => s.close())

const NOTE = '11111111-2222-3333-4444-555555555555'
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const write = (who: SignedIn, folder: string, base: number, text: string, id = NOTE) =>
  s.api('PUT', `/api/v1/folders/${folder}/notes/${id}`, who.token, { base, title: text, userDoc: doc(text), aiDoc: null, meetingAt: null, timeZone: null })
/** Creates a folder, or changes one, the way the app does: the whole state under an id of its own. */
const put = (who: SignedIn, id: string, state: Partial<{ name: string; visibility: string; people: { email: string; role: string }[]; rev: number }> = {}, workspace = ws) =>
  s.api<TeamFolder>('PUT', `/api/v1/workspaces/${workspace}/folders/${id}`, who.token, { name: 'Produto', visibility: 'members', people: [], rev: 1, ...state })
async function folder(people: { email: string; role: string }[] = [{ email: 'bia@example.com', role: 'editor' }], visibility = 'members'): Promise<TeamFolder> {
  const r = await put(ana, randomUUID(), { visibility, people })
  expect(r.status).toBe(201)
  return r.body
}
const ids = async (who: SignedIn) => (await s.api<TeamFolder[]>('GET', '/api/v1/folders', who.token)).body.map((f) => f.id)

describe('a shared folder', () => {
  it('is only there for the people added, or for the whole workspace when it is a space', async () => {
    const f = await folder()
    expect(await ids(bia)).toEqual([f.id])
    expect(await ids(caio)).toEqual([])
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes`, caio.token)).status).toBe(404)
    expect((await write(caio, f.id, 0, 'x')).status).toBe(404)
    await put(ana, f.id, { visibility: 'workspace', people: [{ email: 'bia@example.com', role: 'editor' }], rev: 2 })
    expect(await ids(caio)).toEqual([f.id])
    expect((await write(caio, f.id, 0, 'do Caio')).status).toBe(200)
  })

  it('does not exist for another workspace, whatever is asked of it', async () => {
    const f = await folder()
    await write(ana, f.id, 0, 'plano secreto')
    const comment = (await s.api('POST', `/api/v1/folders/${f.id}/notes/${NOTE}/comments`, ana.token, { body: 'segredo' })).body
    const eve = (await s.workspace('Beta', 'eve@example.com')).owner
    const note = `/api/v1/folders/${f.id}/notes/${NOTE}`
    for (const [method, path, body] of [
      ['GET', `/api/v1/folders/${f.id}/notes`], ['GET', note], ['PUT', note, { base: 1, title: 'x', userDoc: null, aiDoc: null }], ['DELETE', `${note}?base=1`],
      ['PUT', `/api/v1/workspaces/${ws}/folders/${f.id}`, { name: 'x', visibility: 'workspace', rev: 9 }], ['DELETE', `/api/v1/folders/${f.id}`], ['DELETE', `/api/v1/folders/${f.id}/membership`],
      ['GET', `${note}/comments`], ['POST', `${note}/comments`, { body: 'x' }], ['PATCH', `/api/v1/comments/${comment.id}`, { resolved: true }], ['DELETE', `/api/v1/comments/${comment.id}`],
    ] as [string, string, unknown?][]) {
      const r = await s.api(method, path, eve.token, body)
      expect([method, path, r.status]).toEqual([method, path, 404])
    }
    expect((await s.api('GET', '/api/v1/folders', eve.token)).body).toEqual([])
    // nor can a folder be made for people who are not in the workspace
    const r = await put(ana, randomUUID(), { people: [{ email: 'eve@example.com', role: 'viewer' }] })
    expect((r.body as any).error.code).toBe('not_a_member')
    expect((await s.api('GET', note, ana.token)).body.title).toBe('plano secreto')
  })

  it('refuses an edit that started from an old version', async () => {
    const f = await folder()
    expect((await write(ana, f.id, 0, 'um')).body.version).toBe(1)
    expect((await write(bia, f.id, 1, 'dois')).body.version).toBe(2)
    expect((await write(ana, f.id, 1, 'três')).body.error.code).toBe('conflict')
    expect((await write(ana, f.id, 0, 'três')).status).toBe(409)
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes/${NOTE}`, ana.token)).body).toMatchObject({ title: 'dois', version: 2, updatedBy: 'bia', mine: true })
    expect((await s.api('DELETE', `/api/v1/folders/${f.id}/notes/${NOTE}?base=1`, ana.token)).status).toBe(409)
  })

  it('empties a removed note and lets nobody bring it back', async () => {
    const f = await folder([{ email: 'bia@example.com', role: 'editor' }, { email: 'caio@example.com', role: 'editor' }])
    await write(bia, f.id, 0, 'da Bia')
    expect((await s.api('DELETE', `/api/v1/folders/${f.id}/notes/${NOTE}?base=1`, caio.token)).status).toBe(403)
    expect((await s.api('DELETE', `/api/v1/folders/${f.id}/notes/${NOTE}?base=1`, bia.token)).status).toBe(204)
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes`, ana.token)).body).toMatchObject([{ id: NOTE, deleted: true, version: 2 }])
    expect(s.app.db.get('SELECT title, user_doc FROM folder_notes')).toEqual({ title: '', user_doc: null })
    expect((await write(bia, f.id, 2, 'de volta')).status).toBe(409)
  })

  it('lets a viewer read and comment, not change', async () => {
    const vera = await s.join(ws, 'vera@example.com', 'viewer')
    const f = await folder([{ email: 'bia@example.com', role: 'viewer' }, { email: 'vera@example.com', role: 'editor' }])
    await write(ana, f.id, 0, 'um')
    for (const who of [bia, vera]) {
      expect((await s.api('GET', `/api/v1/folders/${f.id}/notes/${NOTE}`, who.token)).status).toBe(200)
      expect((await write(who, f.id, 1, 'dois')).status).toBe(403)
      // someone else's folder id is not told apart from no folder (a viewer of the workspace may not create at all)
      expect((await put(who, f.id, { name: 'meu', rev: 9 })).status).toBe(who === vera ? 403 : 404)
      expect((await s.api('DELETE', `/api/v1/folders/${f.id}`, who.token)).status).toBe(403)
      expect((await s.api('POST', `/api/v1/folders/${f.id}/notes/${NOTE}/comments`, who.token, { body: 'vi' })).status).toBe(201)
    }
    expect((await put(vera, randomUUID(), { visibility: 'workspace' })).status).toBe(403)
  })

  it('ends access for someone taken out, and keeps the folder when its owner leaves the workspace', async () => {
    const f = (await put(bia, randomUUID(), { name: 'Da Bia', people: [{ email: 'caio@example.com', role: 'editor' }] })).body
    await write(bia, f.id, 0, 'um')
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes`, ana.token)).status).toBe(404)
    await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${bia.user.id}`, ana.token)
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes`, bia.token)).status).toBe(404)
    expect((await s.api<TeamFolder[]>('GET', '/api/v1/folders', ana.token)).body).toMatchObject([{ id: f.id, role: 'owner' }])
    expect((await write(caio, f.id, 1, 'dois')).status).toBe(200)
    expect((await s.api('DELETE', `/api/v1/folders/${f.id}/membership`, caio.token)).status).toBe(204)
    expect(await ids(caio)).toEqual([])
  })

  it('refuses content the editor could not have made', async () => {
    const f = await folder()
    const bad = await s.api('PUT', `/api/v1/folders/${f.id}/notes/${NOTE}`, ana.token, { base: 0, title: 't', userDoc: { type: 'script', content: [] }, aiDoc: null })
    expect(bad.status).toBe(400)
  })
})

describe('an answer that was lost or came late', () => {
  const bias = [{ email: 'bia@example.com', role: 'editor' }]

  it('makes one folder however often it is sent', async () => {
    const id = randomUUID()
    expect((await put(ana, id, { people: bias })).status).toBe(201)
    expect((await put(ana, id, { people: bias })).status).toBe(200)
    expect(await ids(ana)).toEqual([id])
    expect(s.app.db.all("SELECT 1 FROM audit WHERE action LIKE 'folder.%'")).toHaveLength(1)
    // nobody else can take the id, in this workspace or another
    const eve = await s.workspace('Beta', 'eve@example.com')
    expect((await put(eve.owner, id, { rev: 9 }, eve.id)).status).toBe(404)
    expect((await put(caio, id, { rev: 9 })).status).toBe(404)
    expect(await ids(ana)).toEqual([id])
  })

  it('does not let an older request undo a newer one', async () => {
    const id = randomUUID()
    await put(ana, id, { people: bias, rev: 1 })
    await put(ana, id, { people: [], rev: 3 })
    expect((await put(ana, id, { visibility: 'workspace', people: bias, rev: 2 })).body).toMatchObject({ visibility: 'members', people: [], rev: 3 })
    expect(await ids(bia)).toEqual([])
  })

  it('never brings back a folder that was stopped, even if the stop arrives first', async () => {
    const made = randomUUID(), unmade = randomUUID()
    await put(ana, made, { people: bias })
    expect((await s.api('DELETE', `/api/v1/folders/${made}`, ana.token)).status).toBe(204)
    expect((await s.api('DELETE', `/api/v1/folders/${unmade}`, ana.token)).status).toBe(204)
    // stopping again is as good as stopping once
    expect((await s.api('DELETE', `/api/v1/folders/${made}`, ana.token)).status).toBe(204)
    for (const id of [made, unmade]) expect(((await put(ana, id, { people: bias, rev: 9 })).body as any).error.code).toBe('folder_stopped')
    expect(await ids(bia)).toEqual([])
  })

  it('cannot be used to close an id to somebody else', async () => {
    const id = randomUUID()
    await s.api('DELETE', `/api/v1/folders/${id}`, caio.token)
    expect((await put(ana, id)).status).toBe(201)
  })

  it('keeps a note out that was taken out before it arrived', async () => {
    const f = await folder()
    expect((await s.api('DELETE', `/api/v1/folders/${f.id}/notes/${NOTE}?base=0`, ana.token)).status).toBe(204)
    expect((await write(ana, f.id, 0, 'chegou tarde')).status).toBe(409)
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes/${NOTE}`, bia.token)).status).toBe(404)
  })

  it('posts a comment once when it is sent twice', async () => {
    const f = await folder()
    await write(ana, f.id, 0, 'um')
    const at = `/api/v1/folders/${f.id}/notes/${NOTE}/comments`, id = randomUUID()
    const first = await s.api('POST', at, ana.token, { body: 'vi', id })
    expect((await s.api('POST', at, ana.token, { body: 'vi', id })).body).toEqual(first.body)
    expect((await s.api('GET', at, ana.token)).body).toHaveLength(1)
    expect((await s.api('POST', at, bia.token, { body: 'outro', id })).status).toBe(409)
  })
})

describe('comments', () => {
  const at = (f: TeamFolder) => `/api/v1/folders/${f.id}/notes/${NOTE}/comments`

  it('tell the people named, and only those who can read the note', async () => {
    const f = await folder()
    await write(ana, f.id, 0, 'Orçamento secreto')
    await s.api('POST', at(f), ana.token, { body: 'veja @bia@example.com e @caio@example.com, o valor mudou' })
    expect(s.mails.map((m) => m.to)).toEqual(['bia@example.com'])
    expect(s.mails[0]!.text).toContain(`/folders/${f.id}/${NOTE}`)
    expect(s.mails[0]!.text).not.toMatch(/Orçamento|o valor mudou/)
    expect((await s.api('GET', '/api/v1/mentions', bia.token)).body).toMatchObject([{ author: 'ana', title: 'Orçamento secreto', read: false }])
    expect((await s.api('GET', '/api/v1/mentions', caio.token)).body).toEqual([])
    await s.api('POST', '/api/v1/mentions/read', bia.token)
    expect((await s.api('GET', '/api/v1/mentions', bia.token)).body[0].read).toBe(true)
    // taken out of the folder, the mention goes with the access
    await put(ana, f.id, { rev: 2 })
    expect((await s.api('GET', '/api/v1/mentions', bia.token)).body).toEqual([])
  })

  it('are removed by their author or by whoever owns the note', async () => {
    const f = await folder([{ email: 'bia@example.com', role: 'editor' }, { email: 'caio@example.com', role: 'editor' }])
    await write(bia, f.id, 0, 'um')
    const c = (await s.api('POST', at(f), bia.token, { body: 'da Bia' })).body
    expect((await s.api('DELETE', `/api/v1/comments/${c.id}`, caio.token)).status).toBe(403)
    expect((await s.api('PATCH', `/api/v1/comments/${c.id}`, caio.token, { resolved: true })).status).toBe(204)
    expect((await s.api('GET', at(f), caio.token)).body).toMatchObject([{ resolved: true, canDelete: false, mine: false }])
    expect((await s.api('DELETE', `/api/v1/comments/${c.id}`, ana.token)).status).toBe(204)
    await s.api('POST', at(f), caio.token, { body: 'outro' })
    await s.api('DELETE', `/api/v1/folders/${f.id}`, ana.token)
    expect(s.app.db.all('SELECT id FROM comments')).toEqual([])
  })

  it('on a link are for the workspace, not for whoever holds it', async () => {
    const share = (await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { noteId: 'n1', title: 'Ata', doc: doc('oi'), visibility: 'public' })).body
    const byId = `/api/v1/shares/${share.id}/comments`, path = new URL(share.url).pathname
    const caios = s.browser()
    await caios.post('/login', { email: 'caio@example.com', password: PASSWORD })
    expect((await caios.post(`${path}/comments`, { csrf: await caios.csrf(), body: 'interno, @bia@example.com @ana@example.com' })).status).toBe(303)
    // the id alone opens nothing to a member who was not given the link; the owner needs no link
    expect([(await s.api('GET', byId, bia.token)).status, (await s.api('POST', byId, bia.token, { body: 'x' })).status]).toEqual([404, 404])
    const [comment] = (await s.api('GET', byId, ana.token)).body
    expect((await s.api('PATCH', `/api/v1/comments/${comment.id}`, bia.token, { resolved: true })).status).toBe(404)
    // nor does being named hand the link over: only who may read the note without it is told
    expect(s.mails.map((m) => m.to)).toEqual(['ana@example.com'])
    expect((await s.api('GET', '/api/v1/mentions', bia.token)).body).toEqual([])
    expect((await s.api('GET', '/api/v1/mentions', ana.token)).body).toMatchObject([{ title: 'Ata', url: share.url }])
    expect((await s.send(path)).text).not.toContain('interno')
    await s.workspace('Beta', 'eve@example.com')
    const eve = s.browser()
    await eve.post('/login', { email: 'eve@example.com', password: PASSWORD })
    expect((await eve.get(path)).text).not.toContain('interno')
    expect((await eve.post(`${path}/comments`, { csrf: await eve.csrf(), body: 'oi' })).status).toBe(404)
    const member = s.browser()
    await member.post('/login', { email: 'bia@example.com', password: PASSWORD })
    expect((await member.get(path)).text).toContain('interno')
    // the buttons under a comment carry the link along
    const press = async (extra: Record<string, string>) => (await member.post(`/comments/${comment.id}/resolve`, { csrf: await member.csrf(), back: path, resolved: '1', ...extra })).status
    expect([await press({}), await press({ link: path.slice('/s/'.length) })]).toEqual([404, 303])
    expect((await s.api('GET', byId, ana.token)).body).toMatchObject([{ resolved: true }])
  })
})

describe('the folder pages', () => {
  const signIn = async (email: string) => {
    const b = s.browser()
    await b.post('/login', { email, password: PASSWORD })
    return b
  }

  it('show the folder and take comments, with script shown as text', async () => {
    const f = await folder()
    await write(ana, f.id, 0, '<script>alert(1)</script>')
    const b = await signIn('bia@example.com')
    const csrf = await b.csrf()
    const page = `/folders/${f.id}/${NOTE}`
    expect((await b.get('/shared')).text).toContain('Produto')
    expect((await b.get(`/folders/${f.id}`)).text).toContain('&lt;script&gt;')
    expect((await b.post(`${page}/comments`, { csrf, body: '<img src=x onerror=alert(1)> @ana' })).status).toBe(303)
    const r = await b.get(page)
    expect(r.text).not.toMatch(/<script|<img/)
    expect(r.text).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect((await (await signIn('ana@example.com')).get('/shared')).text).toContain('class="chip"')

    expect((await b.post(`${page}/comments`, { body: 'sem token' })).status).toBe(403)
    expect((await b.post(`${page}/comments`, { csrf, body: 'x' }, 'https://evil.example')).status).toBe(403)
    const id = /\/comments\/([\w-]+)\/resolve/.exec(r.text)![1]!
    expect((await b.post(`/comments/${id}/resolve`, { csrf, resolved: '1', back: 'https://evil.example' })).headers.get('location')).toBe('/')
    expect((await b.post(`/comments/${id}/delete`, { csrf, back: page })).headers.get('location')).toBe(page)
  })

  it('are hidden from everyone else', async () => {
    const f = await folder()
    await write(ana, f.id, 0, 'interno')
    const b = await signIn('caio@example.com')
    for (const path of [`/folders/${f.id}`, `/folders/${f.id}/${NOTE}`]) expect((await b.get(path)).status).toBe(404)
    expect((await b.post(`/folders/${f.id}/${NOTE}/comments`, { csrf: await b.csrf(), body: 'x' })).status).toBe(404)
    expect((await s.send(`/folders/${f.id}`)).status).toBe(303)
  })
})

describe('mentions', () => {
  const people = [{ email: 'ana@x.com', name: 'Ana' }, { email: 'al@x.com', name: 'Ana Lima' }, { email: 'jo@x.com', name: 'João' }]
  const named = (body: string) => mentioned(body, people).map((p) => p.email)
  it('matches whole names and emails, the longer first', () => {
    expect(named('oi @Ana Lima, tudo bem?')).toEqual(['al@x.com'])
    expect(named('@ana e @JOÃO')).toEqual(['jo@x.com', 'ana@x.com'])
    expect(named('@anabela, ana@x.com')).toEqual([])
    expect(named('@jo@x.com')).toEqual(['jo@x.com'])
  })
})

describe('folder storage', () => {
  const MARK = 'marca-4b81de'
  const onDisk = () => ['', '-wal'].some((end) => existsSync(join(s.dir, `test.sqlite${end}`)) && readFileSync(join(s.dir, `test.sqlite${end}`)).includes(MARK))
  const note = (f: TeamFolder) => `/api/v1/folders/${f.id}/notes/${NOTE}`

  it('keeps nothing of text that was replaced, removed or taken back', async () => {
    const f = await folder()
    await write(ana, f.id, 0, MARK)
    expect(onDisk()).toBe(true)
    await write(ana, f.id, 1, 'limpo')
    expect(onDisk()).toBe(false)

    await write(ana, f.id, 2, MARK)
    await s.api('DELETE', `${note(f)}?base=3`, ana.token)
    expect(onDisk()).toBe(false)

    const other = '22222222-3333-4444-5555-666666666666'
    await write(ana, f.id, 0, 'limpo', other)
    const comment = (await s.api('POST', `/api/v1/folders/${f.id}/notes/${other}/comments`, ana.token, { body: MARK })).body
    expect(onDisk()).toBe(true)
    await s.api('DELETE', `/api/v1/comments/${comment.id}`, ana.token)
    expect(onDisk()).toBe(false)

    await write(ana, f.id, 1, MARK, other)
    await s.api('DELETE', `/api/v1/folders/${f.id}`, ana.token)
    expect(onDisk()).toBe(false)
  })

  it('counts against whoever wrote the text, together with their shares', async () => {
    const f = await folder()
    s.app.config.shareQuotaBytes = 3000
    const long = (who: SignedIn, folderId: string, base: number, text: string, id = NOTE) =>
      s.api('PUT', `/api/v1/folders/${folderId}/notes/${id}`, who.token, { base, title: 't', userDoc: doc(text), aiDoc: null, meetingAt: null, timeZone: null })
    expect((await long(ana, f.id, 0, 'a'.repeat(2000))).status).toBe(200)
    const share = { noteId: 'n', title: 't', doc: doc('b'.repeat(2000)), visibility: 'private' }
    expect((await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, share)).body.error.code).toBe('quota_full')
    expect((await long(ana, f.id, 0, 'c'.repeat(2000), '22222222-3333-4444-5555-666666666666')).status).toBe(413)
    // someone else's account is their own, and making a note smaller always works
    expect((await long(bia, f.id, 1, 'd'.repeat(2000))).status).toBe(200)
    expect((await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, share)).status).toBe(201)
    expect((await long(ana, f.id, 2, 'e')).status).toBe(200)
  })

  it('does not hold against someone what they wrote in a workspace they left', async () => {
    const f = await folder(), beta = await s.workspace('Beta', 'dora@example.com')
    const long = { title: 't', userDoc: doc('a'.repeat(2000)), aiDoc: null, meetingAt: null, timeZone: null }
    const share = () => s.api('POST', `/api/v1/workspaces/${beta.id}/shares`, bia.token, { noteId: 'n', title: 't', doc: doc('b'.repeat(2000)), visibility: 'private' })
    const id = s.app.db.get<{ id: string }>("SELECT id FROM users WHERE email = 'bia@example.com'")!.id
    s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:beta, :id, 'member', :now)", { beta: beta.id, id, now: Date.now() })
    s.app.config.shareQuotaBytes = 3000
    expect((await s.api('PUT', note(f), bia.token, { base: 0, ...long })).status).toBe(200)
    // while they are there it counts, in whichever workspace they share next
    expect((await share()).body.error.code).toBe('quota_full')
    removeMember(s.app, ws, id, { id, label: 'bia@example.com', ip: '' })
    expect((await share()).status).toBe(201)
    // the text itself stays with the team
    expect((await s.api('GET', note(f), ana.token)).body.userDoc).toEqual(long.userDoc)
  })

  it('never loads note text to list or to name it', async () => {
    const f = await folder()
    await write(ana, f.id, 0, 'longa')
    await s.api('POST', `${note(f)}/comments`, ana.token, { body: '@bia@example.com veja' })
    const sh = (await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { noteId: 'n', title: 't', doc: doc('x'), visibility: 'workspace' })).body
    await s.api('POST', `/api/v1/shares/${sh.id}/comments`, ana.token, { body: '@bia@example.com veja' })
    const rows: object[] = []
    const { all, get } = s.app.db
    s.app.db.all = ((sql: string, params?: any) => { const found = all.call(s.app.db, sql, params); rows.push(...found as object[]); return found }) as typeof all
    s.app.db.get = ((sql: string, params?: any) => { const found = get.call(s.app.db, sql, params); if (found) rows.push(found as object); return found }) as typeof get
    expect((await s.api('GET', `/api/v1/folders/${f.id}/notes`, ana.token)).body).toHaveLength(1)
    const browser = s.browser()
    await browser.post('/login', { email: 'bia@example.com', password: PASSWORD })
    expect((await browser.get(`/folders/${f.id}`)).text).toContain('longa')
    expect((await s.api('GET', '/api/v1/mentions', bia.token)).body).toHaveLength(2)
    Object.assign(s.app.db, { all, get })
    expect(rows.filter((r) => ['doc', 'transcript', 'user_doc', 'ai_doc'].some((column) => column in r))).toEqual([])
  })
})
