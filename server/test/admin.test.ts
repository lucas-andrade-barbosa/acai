import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Role, SignedIn } from '../src/protocol.ts'
import { linkHandle } from '../src/routes/admin.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
let acme: string
let other: string
const people: Record<string, SignedIn> = {}

beforeEach(async () => {
  s = await testServer()
  const a = await s.workspace('Acme', 'ana@example.com')
  acme = a.id
  people.ana = a.owner
  people.adm = await s.join(acme, 'adm@example.com', 'admin')
  people.mem = await s.join(acme, 'mem@example.com', 'member')
  people.vic = await s.join(acme, 'vic@example.com', 'viewer')
  const b = await s.workspace('Beta', 'eve@example.com')
  other = b.id
  people.eve = b.owner
  link = await shared('mem', 'public', 'open')
})
afterEach(() => s.close())

/** A browser signed in as this person, with its form token. */
async function as(email: string) {
  const b = s.browser()
  await b.post('/login', { email, password: PASSWORD })
  const csrf = await b.csrf()
  return { ...b, do: (path: string, fields: Record<string, string> = {}) => b.post(path, { csrf, ...fields }) }
}
const roleOf = (who: string): Role | undefined => s.app.db.get<{ role: Role }>('SELECT role FROM members WHERE workspace_id = :acme AND user_id = :id', { acme, id: people[who]!.user.id })?.role
const rules = () => JSON.parse(s.app.db.get<{ policy: string }>('SELECT policy FROM workspaces WHERE id = :acme', { acme })!.policy) as Record<string, unknown>
/** Something a person shared in Acme. */
async function shared(by: string, visibility: 'private' | 'workspace' | 'public', title = 't', more: Record<string, unknown> = {}) {
  const r = await s.api('POST', `/api/v1/workspaces/${acme}/shares`, people[by]!.token, { noteId: `${by}-${title}`, title, doc: { type: 'doc' }, visibility, ...more })
  expect(r.status).toBe(201)
  return r.body as { id: string; url: string }
}
let link: { id: string; url: string }
/** The address that stops a link, as the page writes it. */
const stop = (shareId: string, workspace = acme) => `/admin/${workspace}/links/${linkHandle(workspace, shareId)}/revoke`
/** What the policy form carries along: the rules as the page showed them. */
const was = () => JSON.stringify({ publicLinks: true, transcripts: true, maxExpiryDays: null, retentionDays: null, ...rules() })
const changes = () => [
  [`/admin/${acme}/members/${people.mem!.user.id}/role`, { role: 'viewer' }],
  [`/admin/${acme}/members/${people.mem!.user.id}/remove`, {}],
  [`/admin/${acme}/invites`, { email: 'new@example.com', role: 'member' }],
  [`/admin/${acme}/policy`, { transcripts: 'on', confirm: 'on', was: was() }],
  [`/admin/${acme}/members/${people.mem!.user.id}/sessions`, {}],
  [stop(link.id), {}],
] as [string, Record<string, string>][]
const snapshot = () => JSON.stringify([s.app.db.all('SELECT * FROM members ORDER BY workspace_id, user_id'), s.app.db.all('SELECT email, role FROM invites'), s.app.db.all('SELECT id, policy FROM workspaces'),
  s.app.db.all("SELECT user_id, COUNT(*) AS n FROM sessions WHERE user_id = :id", { id: people.mem!.user.id }), s.app.db.all('SELECT id FROM shares')])

describe('who may administer', () => {
  it('is only the owners and administrators of that workspace', async () => {
    for (const [email, status] of [['eve@example.com', 404], ['mem@example.com', 403], ['vic@example.com', 403]] as const) {
      const b = await as(email)
      const before = snapshot()
      expect((await b.get(stop(link.id))).status, email).toBe(status)
      expect((await b.get(`/admin/${acme}`)).status, email).toBe(status)
      expect((await b.get(`/admin/${acme}/members/${people.mem!.user.id}/remove`)).status, email).toBe(status)
      for (const [path, fields] of changes()) expect((await b.do(path, fields)).status, `${email} ${path}`).toBe(status)
      expect(snapshot()).toBe(before)
    }
  })

  it('shows nothing of another workspace', async () => {
    const eve = await as('eve@example.com')
    expect((await eve.get('/admin')).text).not.toContain(acme)
    expect((await eve.get(`/admin/${other}`)).text).not.toContain('mem@example.com')
    // ids from elsewhere do nothing inside one's own workspace
    expect((await eve.do(`/admin/${other}/members/${people.mem!.user.id}/remove`)).status).toBe(404)
    const invited = await s.api('POST', `/api/v1/workspaces/${acme}/invites`, people.ana!.token, { email: 'new@example.com', role: 'member' })
    expect((await eve.do(`/admin/${other}/invites/${invited.body.id}/cancel`)).status).toBe(404)
    expect(s.app.db.all('SELECT 1 FROM invites')).toHaveLength(1)
  })

  it('takes changes only from this site', async () => {
    const ana = await as('ana@example.com')
    const before = snapshot()
    for (const [path, fields] of changes()) {
      expect((await ana.post(path, fields)).status, path).toBe(403)
      expect((await ana.post(path, { ...fields, csrf: await ana.csrf() }, 'https://evil.example')).status, path).toBe(403)
    }
    expect(snapshot()).toBe(before)
  })

  it('keeps owners out of an administrator\'s reach', async () => {
    const adm = await as('adm@example.com')
    expect((await adm.do(`/admin/${acme}/members/${people.ana!.user.id}/role`, { role: 'member' })).status).toBe(403)
    expect((await adm.do(`/admin/${acme}/members/${people.ana!.user.id}/remove`)).status).toBe(403)
    expect((await adm.do(`/admin/${acme}/members/${people.mem!.user.id}/role`, { role: 'owner' })).status).toBe(403)
    expect((await adm.do(`/admin/${acme}/invites`, { email: 'new@example.com', role: 'owner' })).status).toBe(403)
    expect([roleOf('ana'), roleOf('mem'), s.app.db.all('SELECT 1 FROM invites').length]).toEqual(['owner', 'member', 0])
    expect((await adm.get(`/admin/${acme}`)).text).not.toContain('<option value="owner"')
  })
})

describe('the administration page', () => {
  it('changes roles and removes people after asking', async () => {
    const ana = await as('ana@example.com')
    expect((await ana.get('/')).text).toContain(`href="/admin/${acme}"`)
    expect((await ana.do(`/admin/${acme}/members/${people.mem!.user.id}/role`, { role: 'viewer' })).headers.get('location')).toBe(`/admin/${acme}?saved=1`)
    expect(roleOf('mem')).toBe('viewer')
    expect((await ana.get(`/admin/${acme}/members/${people.mem!.user.id}/remove`)).text).toContain('mem@example.com')
    expect(roleOf('mem')).toBe('viewer')
    await ana.do(`/admin/${acme}/members/${people.mem!.user.id}/remove`)
    expect(roleOf('mem')).toBeUndefined()
  })

  it('keeps the last owner', async () => {
    const ana = await as('ana@example.com')
    const r = await ana.do(`/admin/${acme}/members/${people.ana!.user.id}/role`, { role: 'member' })
    expect([r.status, roleOf('ana')]).toEqual([409, 'owner'])
    expect(r.text).toContain('pelo menos um proprietário')
  })

  it('shows the invitation link when there is no email, once, and cancels invitations', async () => {
    const ana = await as('ana@example.com')
    const made = await ana.do(`/admin/${acme}/invites`, { email: 'New@Example.com', role: 'member' })
    expect(made.status).toBe(303)
    const shown = made.headers.get('location')!
    const token = /\/invite\?token=([\w-]+)/.exec((await ana.get(shown)).text)![1]!
    expect((await ana.get(`/admin/${acme}`)).text).not.toContain(token)
    const id = s.app.db.get<{ id: string }>("SELECT id FROM invites WHERE email = 'new@example.com'")!.id
    await ana.do(`/admin/${acme}/invites/${id}/cancel`)
    expect((await s.api('POST', '/api/v1/auth/accept-invite', null, { token, name: 'New', password: PASSWORD })).body.error.code).toBe('link_expired')
  })

  it('asks for confirmation before a stricter rule, and applies it to what is shared', async () => {
    const shared = await s.api('POST', `/api/v1/workspaces/${acme}/shares`, people.mem!.token, { noteId: 'n', title: 't', doc: { type: 'doc' }, visibility: 'public' })
    const ana = await as('ana@example.com')
    const refused = await ana.do(`/admin/${acme}/policy`, { transcripts: 'on', was: was() })
    expect(refused.status).toBe(400)
    expect(rules()).toEqual({})
    expect((await s.send(new URL(shared.body.url).pathname)).status).toBe(200)
    expect((await ana.do(`/admin/${acme}/policy`, { transcripts: 'on', retentionDays: '90', confirm: 'on', was: was() })).status).toBe(303)
    expect(rules()).toEqual({ publicLinks: false, transcripts: true, maxExpiryDays: null, retentionDays: 90 })
    expect((await s.send(new URL(shared.body.url).pathname)).status).not.toBe(200)
    // loosening needs no confirmation
    expect((await ana.do(`/admin/${acme}/policy`, { publicLinks: 'on', transcripts: 'on', was: was() })).status).toBe(303)
    expect((await ana.do(`/admin/${acme}/policy`, { publicLinks: 'on', transcripts: 'on', retentionDays: '0', confirm: 'on', was: was() })).status).toBe(400)
  })

  it('counts use and shows the activity log in pages, with names escaped', async () => {
    s.app.db.run('DELETE FROM shares')
    s.app.db.run("UPDATE users SET name = '<script>x</script>' WHERE id = :id", { id: people.mem!.user.id })
    await s.api('POST', `/api/v1/workspaces/${acme}/shares`, people.mem!.token, { noteId: 'n', title: 'secret title', doc: { type: 'doc' }, visibility: 'private' })
    const ana = await as('ana@example.com')
    const page = (await ana.get(`/admin/${acme}?lang=en`)).text
    expect(page).not.toContain('<script')
    expect(page).toContain('&lt;script&gt;')
    expect(page).not.toContain('secret title')
    expect(page).toContain('<th scope="row">Notes shared with chosen people</th><td>1</td>')
    expect(page).toContain('Shared (chosen people)')
    expect(page).not.toContain('before=')
    for (let i = 0; i < 100; i++) s.app.db.run("INSERT INTO audit (workspace_id, actor_id, actor, action, target, ip, at) VALUES (:acme, NULL, 'operator', 'x.created', :i, '', 1)", { acme, i: `old-${i}` })
    const first = (await ana.get(`/admin/${acme}`)).text
    const older = /before=(\d+)/.exec(first)![1]!
    expect((await ana.get(`/admin/${acme}?before=${older}`)).text).toContain('ana@example.com')
    expect((await ana.get(`/admin/${acme}?before=abc`)).status).toBe(200)
  })
})

describe('open links', () => {
  it('are listed with whose they are and until when, and nothing of the note', async () => {
    await shared('mem', 'workspace', 'para todos')
    await shared('mem', 'private', 'só para alguns')
    await shared('ana', 'private', 'da Ana', { people: ['adm@example.com'] })
    const gone = await shared('mem', 'public', 'vencido', { expiresAt: Date.now() + 60_000 })
    s.app.db.run('UPDATE shares SET expires_at = 1 WHERE id = :id', { id: gone.id })
    s.app.db.run('UPDATE shares SET expires_at = :at WHERE id = :id', { at: Date.UTC(2999, 0, 31, 12), id: link.id })
    const adm = await as('adm@example.com')
    const page = (await adm.get(`/admin/${acme}?lang=en`)).text
    const revocable = [...page.matchAll(/\/links\/([\w-]+)\/revoke/g)].map((m) => m[1])
    expect(revocable).toHaveLength(4)
    expect(revocable).not.toContain(linkHandle(acme, gone.id))
    for (const word of ['Anyone with the link', 'The workspace', 'Chosen people', '2999-01-31', 'mem']) expect(page).toContain(word)
    const asking = (await adm.get(`${stop(link.id)}?lang=en`)).text
    expect(asking).toContain('2999-01-31')
    // no title and no address, not even of a link the administrator could open as a member
    for (const text of [page, asking]) {
      for (const title of ['>open<', 'para todos', 'só para alguns', 'da Ana', 'vencido']) expect(text).not.toContain(title)
      expect(text).not.toMatch(/\/s\/[\w-]{20,}/)
    }
    expect((await (await as('eve@example.com')).get(`/admin/${other}`)).text).not.toContain(linkHandle(acme, link.id))
  })

  it('are revoked after asking, and only inside their own workspace', async () => {
    const ana = await as('ana@example.com'), eve = await as('eve@example.com')
    const path = new URL(link.url).pathname
    for (const reply of [await eve.get(`/admin/${other}/links/${linkHandle(acme, link.id)}/revoke`), await eve.do(stop(link.id, other))]) expect(reply.status).toBe(404)
    expect((await ana.get(stop(link.id))).text).toContain('mem')
    expect((await s.send(path)).status).toBe(200)
    expect((await ana.do(stop(link.id))).status).toBe(303)
    expect((await s.send(path)).status).not.toBe(200)
    expect((await ana.do(stop(link.id))).status).toBe(404)
  })
})

describe('sessions', () => {
  const me = async (token: string) => (await s.api('GET', '/api/v1/me', token)).status
  const end = (who: string, workspace = acme) => `/admin/${workspace}/members/${people[who]!.user.id}/sessions`

  it('are counted, and ending them signs the person out of the app and the browser', async () => {
    const browser = await as('mem@example.com')
    const ana = await as('ana@example.com')
    expect((await ana.get(`/admin/${acme}?lang=en`)).text).toContain('1 in the app, 1 in the browser')
    expect((await ana.do(end('mem'))).status).toBe(303)
    expect(await me(people.mem!.token)).toBe(401)
    expect((await browser.get('/shared')).status).toBe(303)
    expect(await me(people.vic!.token)).toBe(200)
    expect((await ana.get(`/admin/${acme}?lang=en`)).text).toContain('Ended sessions')
  })

  it('keeps the page one is on when ending one\'s own', async () => {
    const ana = await as('ana@example.com')
    expect((await ana.do(end('ana'))).status).toBe(303)
    expect(await me(people.ana!.token)).toBe(401)
    expect((await ana.get(`/admin/${acme}`)).status).toBe(200)
  })

  it('keeps owners\' out of an administrator\'s reach', async () => {
    const adm = await as('adm@example.com')
    expect((await adm.do(end('ana'))).status).toBe(404)
    expect(await me(people.ana!.token)).toBe(200)
  })

  it('does not show or end those of someone who is also somewhere the administrator is not', async () => {
    // eve's workspace invites a member of Acme, and Acme's member accepts
    s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:other, :id, 'member', 1)", { other, id: people.mem!.user.id })
    for (const [email, workspace] of [['ana@example.com', acme], ['eve@example.com', other]] as const) {
      const admin = await as(email)
      expect((await admin.get(`/admin/${workspace}?lang=en`)).text).toContain('their sessions are not shown here')
      expect((await admin.do(end('mem', workspace))).status).toBe(404)
    }
    expect(await me(people.mem!.token)).toBe(200)
    // someone who is not in the workspace at all
    expect((await (await as('eve@example.com')).do(end('vic', other))).status).toBe(404)
    // an administrator of both sees and ends them
    s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:other, :id, 'admin', 1)", { other, id: people.ana!.user.id })
    expect((await (await as('ana@example.com')).do(end('mem'))).status).toBe(303)
    expect(await me(people.mem!.token)).toBe(401)
  })
})

describe('storage', () => {
  it('is shown per person, for this workspace only', async () => {
    await shared('mem', 'private', 'grande', { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(50_000) }] }] } })
    const ana = await as('ana@example.com')
    const page = (await ana.get(`/admin/${acme}?lang=en`)).text
    expect(page).toMatch(/mem@example\.com<\/span><\/th><td>2<\/td><td class="nowrap">4\d(\.\d)? KB<\/td>/)
    expect(page).toContain('may store up to')
    expect((await (await as('eve@example.com')).get(`/admin/${other}?lang=en`)).text).not.toContain('mem@example.com')
  })
  it('counts what is in shared folders, as the limit does', async () => {
    const folder = '11111111-1111-4111-8111-111111111111', note = '22222222-2222-4222-8222-222222222222'
    expect((await s.api('PUT', `/api/v1/workspaces/${acme}/folders/${folder}`, people.adm!.token, { name: 'Produto', visibility: 'workspace', people: [], rev: 1 })).status).toBeLessThan(300)
    const userDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b'.repeat(70_000) }] }] }
    expect((await s.api('PUT', `/api/v1/folders/${folder}/notes/${note}`, people.adm!.token, { base: 0, title: 't', userDoc, aiDoc: null, meetingAt: null, timeZone: null })).status).toBeLessThan(300)
    const page = (await (await as('ana@example.com')).get(`/admin/${acme}?lang=en`)).text
    expect(page).toMatch(/adm@example\.com<\/span><\/th><td>1<\/td><td class="nowrap">6\d(\.\d)? KB<\/td>/)
    expect(page).toMatch(/Text stored<\/th><td>6\d(\.\d)? KB<\/td>/)
  })
  it('says in words what was done to a shared folder, without its id', async () => {
    const folder = '33333333-3333-4333-8333-333333333333', path = `/api/v1/workspaces/${acme}/folders/${folder}`
    const state = { name: 'Produto', visibility: 'members', people: [{ email: 'mem@example.com', role: 'viewer' }] }
    expect((await s.api('PUT', path, people.adm!.token, { ...state, rev: 1 })).status).toBeLessThan(300)
    expect((await s.api('PUT', path, people.adm!.token, { ...state, name: 'Vendas', rev: 2 })).status).toBeLessThan(300)
    expect((await s.api('DELETE', `/api/v1/folders/${folder}/membership`, people.mem!.token)).status).toBeLessThan(300)
    expect((await s.api('DELETE', `/api/v1/folders/${folder}`, people.adm!.token)).status).toBeLessThan(300)
    const page = (await (await as('ana@example.com')).get(`/admin/${acme}?lang=en`)).text
    for (const words of ['Shared a folder', 'Changed a shared folder', 'Left a shared folder', 'Stopped sharing a folder']) expect(page).toContain(words)
    expect(page).not.toMatch(/folder\.(created|changed|left|deleted)/)
    expect(page).not.toContain(folder)
  })
})

describe('knowing the id of a share', () => {
  it('opens nothing: not from the page, the log or anywhere else', async () => {
    const mine = await shared('mem', 'private', 'só meu')
    const open_ = await shared('mem', 'public', 'para fora')
    const named = await shared('mem', 'private', 'para o admin', { people: ['adm@example.com'] })
    const team = await shared('mem', 'workspace', 'da equipe')
    const read = async (who: string, id: string) => (await s.api('GET', `/api/v1/shares/${id}`, people[who]!.token)).status
    for (const who of ['adm', 'ana', 'vic']) {
      expect(await read(who, mine.id), who).toBe(404)
      expect(await read(who, open_.id), who).toBe(404)
      expect(await read(who, team.id), who).toBe(200)
    }
    expect([await read('adm', named.id), await read('mem', mine.id), await read('mem', open_.id)]).toEqual([200, 200, 200])
    // the link itself still opens what is public, for anyone holding it
    expect((await s.send(new URL(open_.url).pathname)).status).toBe(200)
    // and the page gives an administrator no ids to try
    const adm = await as('adm@example.com')
    const page = (await adm.get(`/admin/${acme}`)).text
    for (const sh of [mine, open_, named, team]) {
      expect(page).not.toContain(sh.id)
      expect(await read('adm', linkHandle(acme, sh.id))).toBe(404)
    }
  })
})

describe('the sharing rules form', () => {
  const at = () => `/admin/${acme}/policy`
  const box = (page: string, name: string) => new RegExp(`name="${name}" checked`).test(page)
  const carried = (page: string) => /name="was" value="([^"]*)"/.exec(page)![1]!.replaceAll('&quot;', '"')

  it('keeps what was chosen until it is confirmed, and says saved only then', async () => {
    const ana = await as('ana@example.com')
    const refused = await ana.do(at(), { transcripts: 'on', was: was() })
    expect(refused.status).toBe(400)
    expect([box(refused.text, 'publicLinks'), box(refused.text, 'transcripts')]).toEqual([false, true])
    expect(refused.text).not.toContain('Alterações salvas')
    expect(rules()).toEqual({})
    // ticking only the confirmation on that page applies what it shows
    const done = await ana.do(at(), { transcripts: 'on', confirm: 'on', was: carried(refused.text) })
    expect(done.headers.get('location')).toBe(`/admin/${acme}?saved=1`)
    expect(rules()).toMatchObject({ publicLinks: false, transcripts: true })
    // nothing to change is not reported as saved
    const same = await ana.do(at(), { transcripts: 'on', was: was() })
    expect(same.headers.get('location')).toBe(`/admin/${acme}?unchanged=1`)
    expect((await ana.get(`/admin/${acme}?unchanged=1`)).text).toContain('Nada mudou.')
  })

  it('saves only what was changed on the page that was seen', async () => {
    const ana = await as('ana@example.com'), adm = await as('adm@example.com')
    const old = carried((await adm.get(`/admin/${acme}`)).text)
    await ana.do(at(), { transcripts: 'on', confirm: 'on', was: was() })
    // the older page still shows public links allowed; its owner only sets retention
    expect((await adm.do(at(), { publicLinks: 'on', transcripts: 'on', retentionDays: '30', confirm: 'on', was: old })).status).toBe(303)
    expect(rules()).toMatchObject({ publicLinks: false, transcripts: true, retentionDays: 30 })
    const log = (await ana.get(`/admin/${acme}?lang=en`)).text
    expect(log).toContain('Links for anyone: Yes → No')
    expect(log).toContain('Retention (days): no limit → 30')
  })

  it('refuses a form without the rules it was made with', async () => {
    const ana = await as('ana@example.com')
    const bad: Record<string, string>[] = [{ transcripts: 'on', confirm: 'on' }, { transcripts: 'on', confirm: 'on', was: '{}' }, { confirm: 'on', was: 'x' }]
    for (const fields of bad)
      expect((await ana.do(at(), fields)).status).toBe(400)
    expect(rules()).toEqual({})
  })
})

describe('invitations from the page', () => {
  it('are not made again by reloading, and the link is shown only to whoever made it', async () => {
    const ana = await as('ana@example.com'), adm = await as('adm@example.com')
    const made = await ana.do(`/admin/${acme}/invites`, { email: 'new@example.com', role: 'member' })
    const shown = made.headers.get('location')!
    const first = /\/invite\?token=([\w-]+)/.exec((await ana.get(shown)).text)![1]!
    expect((await ana.get(shown)).text).toContain(first)
    expect((await adm.get(shown)).text).not.toContain(first)
    expect(s.app.db.all('SELECT 1 FROM invites')).toHaveLength(1)
    expect((await s.api('POST', '/api/v1/auth/accept-invite', null, { token: first, name: 'New', password: PASSWORD })).status).toBeLessThan(300)
  })

  it('of an owner are not replaced by an administrator', async () => {
    const theirs = await s.api('POST', `/api/v1/workspaces/${acme}/invites`, people.ana!.token, { email: 'new@example.com', role: 'member' })
    const again = await s.api('POST', `/api/v1/workspaces/${acme}/invites`, people.adm!.token, { email: 'NEW@example.com', role: 'viewer' })
    expect([again.status, again.body.error.code]).toEqual([409, 'invited_by_owner'])
    expect((await (await as('adm@example.com')).do(`/admin/${acme}/invites`, { email: 'new@example.com', role: 'viewer' })).text).toContain('convite de um proprietário')
    expect(s.app.db.all('SELECT id, role FROM invites')).toEqual([{ id: theirs.body.id, role: 'member' }])
    // the owner may, and an administrator may replace another administrator's
    expect((await s.api('POST', `/api/v1/workspaces/${acme}/invites`, people.ana!.token, { email: 'new@example.com', role: 'viewer' })).status).toBe(201)
    await s.api('POST', `/api/v1/workspaces/${acme}/invites`, people.adm!.token, { email: 'two@example.com', role: 'member' })
    expect((await s.api('POST', `/api/v1/workspaces/${acme}/invites`, people.adm!.token, { email: 'two@example.com', role: 'viewer' })).status).toBe(201)
  })
})

describe('a large or odd page', () => {
  const crowd = (n: number) => {
    for (let i = 0; i < n; i++) {
      const id = `u${String(i).padStart(4, '0')}`
      s.app.db.run('INSERT INTO users (id, email, name, created_at) VALUES (:id, :email, :id, 1)', { id, email: `${id}@example.com` })
      s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:acme, :id, 'member', 1)", { acme, id })
    }
  }

  it('shows people a page at a time', async () => {
    crowd(120)
    const ana = await as('ana@example.com')
    const first = (await ana.get(`/admin/${acme}`)).text
    expect(first.match(/\/role"/g)).toHaveLength(50)
    expect(first).toContain('1 a 50 de 124 pessoas.')
    expect(first).toContain('?people=50&amp;lang=pt-BR')
    const last = (await ana.get(`/admin/${acme}?people=100`)).text
    expect(last).toContain('101 a 124 de 124 pessoas.')
    expect(last).toContain('u0119@example.com')
    // a position past the end, or no number at all, still shows people
    for (const at of ['5000', '-1', '1e30', 'x']) expect((await ana.get(`/admin/${acme}?people=${at}`)).status, at).toBe(200)
    // a change made on a later page comes back to it
    expect((await ana.do(`/admin/${acme}/members/u0119/role?people=100`, { role: 'viewer' })).headers.get('location')).toBe(`/admin/${acme}?people=100&saved=1`)
  })

  it('takes any position in the list of links', async () => {
    const ana = await as('ana@example.com')
    for (const at of ['1e30', '9'.repeat(400), '1.5', '-5']) expect((await ana.get(`/admin/${acme}?links=${at}&before=${at}`)).status, at).toBe(200)
  })

  it('keeps the chosen language through a change', async () => {
    const ana = await as('ana@example.com')
    const page = (await ana.get(`/admin/${acme}?lang=en`)).text
    for (const action of [...page.matchAll(/action="(\/admin\/[^"]+)"/g)].map((m) => m[1]!)) expect(action).toMatch(/\?lang=en$/)
    expect((await ana.do(`/admin/${acme}/members/${people.mem!.user.id}/role?lang=en`, { role: 'viewer' })).headers.get('location')).toBe(`/admin/${acme}?lang=en&saved=1`)
    expect((await ana.get(`${stop(link.id)}?lang=en`)).text).toContain(`${stop(link.id)}?lang=en`)
  })

  it('does not count sessions that no longer sign in, and names the person in the log', async () => {
    s.app.db.run('UPDATE sessions SET created_at = :old WHERE user_id = :id', { old: Date.now() - 181 * 86_400_000, id: people.vic!.user.id })
    const ana = await as('ana@example.com')
    const page = (await ana.get(`/admin/${acme}?lang=en`)).text
    expect(page).toContain('0 in the app, 0 in the browser')
    await ana.do(`/admin/${acme}/members/${people.mem!.user.id}/sessions`)
    const log = (await ana.get(`/admin/${acme}`)).text
    expect(log).toContain('<td>Encerrou sessões</td><td>mem@example.com</td>')
    expect(log).not.toContain(`<td>${people.mem!.user.id}</td>`)
  })

  it('lets a wide table scroll inside itself', async () => {
    // the hidden words in the cells are positioned: without this they widen the whole page on a phone
    expect((await s.send('/style.css')).text).toContain('.table { overflow-x: auto; position: relative; }')
  })
})
