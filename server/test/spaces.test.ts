import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { auditLog } from '../src/audit.ts'
import type { Doc, Share, SignedIn } from '../src/protocol.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
let ws: string, other: string
let owner: SignedIn, ana: SignedIn, bia: SignedIn, caio: SignedIn, vera: SignedIn, outsider: SignedIn
let sales: string, space: string

const group = async (workspace: string, who: SignedIn, name: string, people: SignedIn[]) => {
  const id = randomUUID()
  expect((await s.api('PUT', `/api/v1/workspaces/${workspace}/groups/${id}`, who.token, { name, people: people.map((p) => p.user.id) })).status).toBe(201)
  return id
}
const make = (who: SignedIn, groupId: string, name = 'Vendas', workspace = ws) => s.api<{ id: string }>('POST', `/api/v1/workspaces/${workspace}/spaces`, who.token, { name, groupId })

beforeEach(async () => {
  s = await testServer()
  const made = await s.workspace('Acme', 'dono@example.com')
  ws = made.id
  owner = made.owner
  ana = await s.join(ws, 'ana@example.com', 'member')
  bia = await s.join(ws, 'bia@example.com', 'member')
  caio = await s.join(ws, 'caio@example.com', 'member')
  vera = await s.join(ws, 'vera@example.com', 'viewer')
  const beta = await s.workspace('Beta', 'out@example.com')
  other = beta.id
  outsider = beta.owner
  sales = await group(ws, owner, 'Comercial', [ana, bia, vera])
  space = (await make(owner, sales)).body.id
})
afterEach(() => s.close())

const doc: Doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Orçamento aprovado' }] }] }
const share = async (who: SignedIn, extra: Record<string, unknown> = {}): Promise<Share> => {
  const r = await s.api<Share>('POST', `/api/v1/workspaces/${ws}/shares`, who.token, { noteId: randomUUID(), title: 'Planejamento', doc, visibility: 'private', ...extra })
  expect(r.status).toBe(201)
  return r.body
}
const put = (who: SignedIn, sh: Share, at = space) => s.api('PUT', `/api/v1/spaces/${at}/shares/${sh.id}`, who.token)
const take = (who: SignedIn, sh: Share, at = space) => s.api('DELETE', `/api/v1/spaces/${at}/shares/${sh.id}`, who.token)
const reads = async (who: SignedIn, sh: Share) => (await s.api('GET', `/api/v1/shares/${sh.id}`, who.token)).status
const listed = async (who: SignedIn, at = space) => (await s.api<{ items: { id: string }[] }>('GET', `/api/v1/spaces/${at}`, who.token)).body.items?.map((i) => i.id)
const signIn = async (who: SignedIn) => {
  const b = s.browser()
  expect((await b.post('/login', { email: who.user.email, password: PASSWORD })).status).toBe(303)
  const csrf = await b.csrf()
  return { ...b, submit: (to: string, fields: Record<string, string> = {}) => b.post(to, { csrf, ...fields }) }
}

describe('a group space', () => {
  it('lets its group read a private note its owner puts there, and nobody else', async () => {
    const sh = await share(ana)
    expect([await reads(bia, sh), await reads(vera, sh), await reads(caio, sh)]).toEqual([404, 404, 404])
    expect((await put(ana, sh)).status).toBe(204)
    expect([await reads(bia, sh), await reads(vera, sh)]).toEqual([200, 200])
    // not the rest of the workspace, its owner included, and not another workspace
    expect([await reads(caio, sh), await reads(owner, sh), await reads(outsider, sh)]).toEqual([404, 404, 404])
    expect(await listed(bia)).toEqual([sh.id])
    expect((await s.api<{ id: string }[]>('GET', '/api/v1/shared-with-me', bia.token)).body.map((i) => i.id)).toEqual([sh.id])
    const page = await (await signIn(bia)).get(new URL(sh.url).pathname)
    expect([page.status, page.text.includes('Orçamento aprovado')]).toEqual([200, true])
    for (const who of [caio, owner, outsider]) expect((await s.api('GET', `/api/v1/spaces/${space}`, who.token)).status).toBe(404)
    expect((await s.api('GET', `/api/v1/spaces/${space}`, null)).status).toBe(401)
  })

  it('lets the people of its group comment and be mentioned, for as long as they read the note', async () => {
    const sh = await share(ana), at = `/api/v1/shares/${sh.id}/comments`
    const named = async (who: SignedIn) => (await s.api<{ body: string }[]>('GET', '/api/v1/mentions', who.token)).body.map((m) => m.body)
    await put(ana, sh)
    // whoever cannot read it is not told
    expect((await s.api('POST', at, ana.token, { body: '@bia@example.com e @caio@example.com, vejam' })).status).toBe(201)
    expect([await named(bia), await named(caio)]).toEqual([['@bia@example.com e @caio@example.com, vejam'], []])
    expect((await s.api('POST', at, bia.token, { body: 'visto' })).status).toBe(201)
    await take(ana, sh)
    expect([await named(bia), (await s.api('GET', at, bia.token)).status]).toEqual([[], 404])
  })

  it('shows the owner who else reads the note, then the comments; the others only these', async () => {
    const sh = await share(ana), path = new URL(sh.url).pathname
    await put(ana, sh)
    const order = (text: string) => ['Orçamento aprovado', 'id="guests"', 'id="spaces"', 'id="comments"'].map((part) => text.indexOf(part))
    const own = order((await (await signIn(ana)).get(path)).text)
    expect(own).toEqual([...own].sort((a, b) => a - b))
    expect(own[0]).toBeGreaterThan(0)
    expect(order((await (await signIn(bia)).get(path)).text).map((at) => at > 0)).toEqual([true, false, false, true])
  })

  it('takes a note only from its owner, in their own group and workspace', async () => {
    const theirs = await share(ana)
    // not someone else's note, even for the administrator
    expect([(await put(bia, theirs)).status, (await put(owner, theirs)).status]).toEqual([404, 404])
    // not a space of a group one is not in
    expect((await put(caio, await share(caio))).status).toBe(404)
    // a viewer cannot share
    const mine = await share(bia)
    expect((await s.api('PATCH', `/api/v1/workspaces/${ws}/members/${bia.user.id}`, owner.token, { role: 'viewer' })).status).toBe(204)
    expect((await put(bia, mine)).status).toBe(403)
    // nor across workspaces
    // even a space the owner reads, being in that workspace and its group too
    const anaThere = await s.join(other, 'ana@example.com', 'member')
    const theirGroup = await group(other, outsider, 'Fora', [outsider, anaThere])
    const theirSpace = (await make(outsider, theirGroup, 'Fora', other)).body.id
    expect((await put(ana, theirs, theirSpace)).status).toBe(404)
    expect(await listed(ana)).toEqual([])
  })

  it('stops with leaving the group, taking the note out, the share ending and leaving the workspace', async () => {
    const sh = await share(ana)
    await put(ana, sh)
    const without = { name: 'Comercial', people: [ana.user.id, vera.user.id] }
    expect((await s.api('PUT', `/api/v1/workspaces/${ws}/groups/${sales}`, owner.token, without)).status).toBe(200)
    expect([await reads(bia, sh), (await s.api('GET', `/api/v1/spaces/${space}`, bia.token)).status]).toEqual([404, 404])

    expect([await reads(vera, sh), (await take(vera, sh)).status]).toEqual([200, 404])
    expect((await take(ana, sh)).status).toBe(204)
    expect(await reads(vera, sh)).toBe(404)
    await put(ana, sh)
    // the administrator may take it out without reading it
    expect([await reads(owner, sh), (await take(owner, sh)).status, await reads(vera, sh)]).toEqual([404, 204, 404])

    await put(ana, sh)
    s.app.db.run('UPDATE shares SET expires_at = :then WHERE id = :id', { then: Date.now() - 1, id: sh.id })
    expect([await reads(vera, sh), await listed(vera)]).toEqual([404, []])
    s.app.db.run('UPDATE shares SET expires_at = NULL WHERE id = :id', { id: sh.id })
    expect((await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${ana.user.id}`, owner.token)).status).toBe(204)
    expect(await listed(vera)).toEqual([])
  })

  it('is made and deleted by administrators only, for a group of the same workspace', async () => {
    expect((await make(ana, sales, 'Outro')).status).toBe(403)
    expect((await make(outsider, sales, 'Outro')).status).toBe(404)
    expect((await make(outsider, sales, 'Outro', other)).status).toBe(404)
    expect((await make(owner, sales, ' vendas ')).status).toBe(409)
    expect((await make(owner, randomUUID(), 'Outro')).status).toBe(404)
    expect((await s.api('DELETE', `/api/v1/spaces/${space}`, ana.token)).status).toBe(403)
    expect((await s.api('DELETE', `/api/v1/spaces/${space}`, outsider.token)).status).toBe(404)
    const all = await s.api<{ name: string }[]>('GET', `/api/v1/workspaces/${ws}/spaces`, owner.token)
    expect(all.body.map((x) => x.name)).toEqual(['Vendas'])
    expect((await s.api('GET', `/api/v1/workspaces/${ws}/spaces`, caio.token)).body).toEqual([])
    expect((await s.api('GET', `/api/v1/workspaces/${ws}/spaces`, outsider.token)).status).toBe(404)
  })

  it('goes with its group, the notes staying with their owner, and the log says so', async () => {
    const sh = await share(ana)
    await put(ana, sh)
    expect((await s.api('DELETE', `/api/v1/workspaces/${ws}/groups/${sales}`, owner.token)).status).toBe(204)
    expect([await reads(bia, sh), await reads(ana, sh)]).toEqual([404, 200])
    expect(s.app.db.all('SELECT 1 FROM spaces')).toEqual([])
    expect(auditLog(s.app.db, ws).filter((e) => e.action.startsWith('space.')).map((e) => e.action))
      .toEqual(['space.deleted', 'space.note_added', 'space.created'])
  })

  it('ends the question of someone who can now read', async () => {
    const sh = await share(ana)
    await (await signIn(bia)).submit(`${new URL(sh.url).pathname}/request`)
    expect(s.app.db.all('SELECT 1 FROM access_requests')).toHaveLength(1)
    await put(ana, sh)
    expect(s.app.db.all('SELECT 1 FROM access_requests')).toEqual([])
    await (await signIn(bia)).submit(`${new URL(sh.url).pathname}/request`)
    expect(s.app.db.all('SELECT 1 FROM access_requests')).toEqual([])
  })
})

describe('the pages', () => {
  it('put a note in a space and take it out from the owner’s page', async () => {
    const sh = await share(ana)
    const at = new URL(sh.url).pathname, mine = await signIn(ana)
    expect((await mine.get(at)).text).toContain(`action="/spaces/${space}/shares/${sh.id}"`)
    // a form from another site, or without the page's token, does nothing
    expect((await mine.post(`/spaces/${space}/shares/${sh.id}`, { do: 'add' })).status).toBe(403)
    const added = await mine.submit(`/spaces/${space}/shares/${sh.id}`, { do: 'add' })
    expect([added.status, added.headers.get('location')]).toEqual([303, at])
    const theirs = await signIn(bia)
    expect((await theirs.get(at)).text).not.toContain('/shares/')
    expect((await theirs.submit(`/spaces/${space}/shares/${sh.id}`, { do: 'remove' })).status).toBe(404)
    expect((await theirs.get('/spaces')).text).toContain(`href="/spaces/${space}"`)
    expect((await theirs.get(`/spaces/${space}`)).text).toContain('Planejamento')
    expect((await mine.submit(`/spaces/${space}/shares/${sh.id}`, { do: 'remove' })).status).toBe(303)
    expect((await theirs.get(`/spaces/${space}`)).text).not.toContain('Planejamento')
    expect((await (await signIn(caio)).get('/spaces')).text).not.toContain(`href="/spaces/${space}"`)
    expect((await (await signIn(caio)).get(`/spaces/${space}`)).status).toBe(404)
  })

  it('show the team space to the workspace and to nobody outside it', async () => {
    await share(ana, { visibility: 'workspace', title: 'Para todos' })
    await share(ana, { title: 'Só minha' })
    for (const who of [caio, vera]) {
      const page = await (await signIn(who)).get(`/spaces/everyone/${ws}`)
      expect([page.status, page.text.includes('Para todos'), page.text.includes('Só minha')]).toEqual([200, true, false])
    }
    expect((await (await signIn(outsider)).get(`/spaces/everyone/${ws}`)).status).toBe(404)
    expect((await s.browser().get(`/spaces/everyone/${ws}`)).status).toBe(303)
  })

  it('let an administrator create and delete spaces, showing no note', async () => {
    const sh = await share(ana, { title: 'Segredo do time' })
    await put(ana, sh)
    const admin = await signIn(owner)
    expect((await admin.get(`/admin/${ws}`)).text).toContain(`href="/admin/${ws}/spaces"`)
    const taken = await admin.submit(`/admin/${ws}/spaces`, { name: 'Vendas', groupId: sales })
    expect([taken.status, taken.text.includes('value="Vendas"')]).toEqual([409, true])
    expect((await admin.submit(`/admin/${ws}/spaces`, { name: 'Pós <venda>', groupId: sales })).status).toBe(303)
    const page = (await admin.get(`/admin/${ws}/spaces`)).text
    expect(page).toContain('Pós &lt;venda&gt;')
    expect(page).not.toContain('Segredo')
    expect((await (await signIn(ana)).get(`/admin/${ws}/spaces`)).status).toBe(403)
    expect((await (await signIn(outsider)).get(`/admin/${ws}/spaces`)).status).toBe(404)
    // a space of another workspace is not reached through one's own
    const theirAdmin = await signIn(outsider)
    expect((await theirAdmin.submit(`/admin/${other}/spaces/${space}/delete`)).status).toBe(404)
    expect((await admin.submit(`/admin/${ws}/spaces/${space}/delete`)).status).toBe(303)
    expect(await reads(bia, sh)).toBe(404)
  })
})

describe('after review', () => {
  const ids = () => s.app.db.all<{ share_id: string }>('SELECT share_id FROM space_notes').map((r) => r.share_id)

  it('sends only the owner back to the note: an id from the log gives an administrator no link', async () => {
    const sh = await share(ana, { visibility: 'public' }), elsewhere = await share(ana, { visibility: 'public' })
    await put(ana, sh)
    const at = new URL(sh.url).pathname, admin = await signIn(owner)
    for (const [id, note] of [[sh.id, sh], [elsewhere.id, elsewhere], [sh.id, sh], ['nothing-by-this-id', sh]] as const) {
      const r = await admin.submit(`/spaces/${space}/shares/${id}`, { do: 'remove' })
      expect([r.status, r.headers.get('location')]).toEqual([303, '/spaces'])
      expect(JSON.stringify([...r.headers]) + r.text).not.toContain(new URL(note.url).pathname)
    }
    expect(ids()).toEqual([])
    // the same for the API
    expect([(await take(owner, elsewhere)).status, (await take(caio, elsewhere)).status]).toEqual([204, 404])
    await put(ana, sh)
    const back = await (await signIn(ana)).submit(`/spaces/${space}/shares/${sh.id}`, { do: 'remove' })
    expect(back.headers.get('location')).toBe(at)
  })

  it('keeps the group chosen when the name is taken', async () => {
    const support = await group(ws, owner, 'Zeladoria', [caio])
    const r = await (await signIn(owner)).submit(`/admin/${ws}/spaces`, { name: 'Vendas', groupId: support })
    expect(r.status).toBe(409)
    expect(r.text).toContain(`<option value="${support}" selected>`)
    expect(r.text).not.toContain(`<option value="${sales}" selected>`)
  })

  it('logs which space and which group was let in', async () => {
    const sh = await share(ana)
    await put(ana, sh)
    await take(ana, sh)
    // taking out what is not there is not an event
    await take(ana, sh)
    await s.api('DELETE', `/api/v1/spaces/${space}`, owner.token)
    const log = auditLog(s.app.db, ws).filter((e) => e.action.startsWith('space.'))
    const named = { space: 'Vendas', group: 'Comercial' }
    expect(log.map((e) => [e.action, JSON.parse(e.target)])).toEqual([
      ['space.deleted', named], ['space.note_removed', { ...named, share: sh.id }], ['space.note_added', { ...named, share: sh.id }], ['space.created', named]])
    const page = (await (await signIn(owner)).get(`/admin/${ws}`)).text
    expect(page.split('<bdi>Vendas</bdi> · Grupo: <bdi>Comercial</bdi>')).toHaveLength(5)
    expect(page).not.toContain(sh.id)
  })

  const fill = (sh: Share, count: number, expires: number | null) => {
    for (let i = 0; i < count; i++) {
      const id = randomUUID()
      s.app.db.run(`INSERT INTO shares (id, token, workspace_id, owner_id, note_id, title, doc, visibility, expires_at, created_at, updated_at, revision, hash)
        SELECT :id, :id, workspace_id, owner_id, :id, title, doc, visibility, :expires, created_at, updated_at, revision, hash FROM shares WHERE id = :from`, { id, expires, from: sh.id })
      s.app.db.run('INSERT INTO space_notes (space_id, share_id, added_at) VALUES (:space, :id, 0)', { space, id })
    }
  }

  it('counts only notes that can be opened', async () => {
    const sh = await share(ana)
    fill(sh, 500, Date.now() - 1)
    const all = async () => (await s.api<{ notes: number }[]>('GET', `/api/v1/workspaces/${ws}/spaces`, owner.token)).body[0]!.notes
    expect(await all()).toBe(0)
    expect((await put(ana, sh)).status).toBe(204)
    expect(await all()).toBe(1)
    fill(sh, 499, null)
    expect([await all(), (await put(ana, await share(ana))).status]).toEqual([500, 409])
  })

  it('says when a list leaves older notes out', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    await put(ana, sh)
    fill(sh, 499, null)
    const theirs = await signIn(bia)
    const both = async () => [(await theirs.get(`/spaces/${space}`)).text, (await theirs.get(`/spaces/everyone/${ws}`)).text]
    for (const page of await both()) expect(page).not.toContain('mais recentes')
    fill(sh, 1, null)
    for (const page of await both()) expect(page).toContain('Mostrando as 500 mais recentes')
    expect((await s.api<{ more: boolean; items: unknown[] }>('GET', `/api/v1/spaces/${space}`, bia.token)).body).toMatchObject({ more: true })
  })

  it('offers a viewer only what they can take back', async () => {
    const sh = await share(bia), at = new URL(sh.url).pathname
    expect((await s.api('PATCH', `/api/v1/workspaces/${ws}/members/${bia.user.id}`, owner.token, { role: 'viewer' })).status).toBe(204)
    expect((await (await signIn(bia)).get(at)).text).not.toContain(`/spaces/${space}/shares/`)
    s.app.db.run('INSERT INTO space_notes (space_id, share_id, added_at) VALUES (:space, :id, 0)', { space, id: sh.id })
    const page = (await (await signIn(bia)).get(at)).text
    expect(page).toContain('value="remove"')
    expect(page).not.toContain('value="add"')
  })

  it('stops listing the question of someone who later joins the group', async () => {
    const sh = await share(ana), at = new URL(sh.url).pathname
    await put(ana, sh)
    await (await signIn(caio)).submit(`${at}/request`)
    const asking = async () => (await (await signIn(ana)).get('/shared')).text.includes('caio@example.com')
    expect(await asking()).toBe(true)
    await s.api('PUT', `/api/v1/workspaces/${ws}/groups/${sales}`, owner.token, { name: 'Comercial', people: [ana.user.id, caio.user.id] })
    expect(await asking()).toBe(false)
  })

  it('says on its pages that it is not a shared folder', async () => {
    const theirs = await signIn(bia), admin = await signIn(owner)
    for (const page of [(await theirs.get('/spaces')).text, (await theirs.get(`/spaces/${space}`)).text, (await admin.get(`/admin/${ws}/spaces`)).text])
      expect(page).toContain('Não é uma pasta compartilhada')
  })
})
