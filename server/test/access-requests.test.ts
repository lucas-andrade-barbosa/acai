import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { auditLog } from '../src/audit.ts'
import type { Doc, Share, SignedIn } from '../src/protocol.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
let ws: string
let owner: SignedIn, ana: SignedIn, bia: SignedIn, vera: SignedIn, outsider: SignedIn

const boot = async (email = false) => {
  s = await testServer({ email })
  const made = await s.workspace('Acme', 'dono@example.com')
  ws = made.id
  owner = made.owner
  ana = await s.join(ws, 'ana@example.com', 'member')
  bia = await s.join(ws, 'bia@example.com', 'member')
  vera = await s.join(ws, 'vera@example.com', 'viewer')
  outsider = (await s.workspace('Beta', 'out@example.com')).owner
  s.mails.length = 0
}
beforeEach(() => boot())
afterEach(() => s.close())

const doc: Doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Orçamento aprovado' }] }] }
const share = async (who: SignedIn, extra: Record<string, unknown> = {}): Promise<Share> => {
  const r = await s.api<Share>('POST', `/api/v1/workspaces/${ws}/shares`, who.token, { noteId: randomUUID(), title: 'Planejamento', doc, visibility: 'private', ...extra })
  expect(r.status).toBe(201)
  return r.body
}
const path = (sh: Share) => new URL(sh.url).pathname

const signIn = async (who: SignedIn) => {
  const b = s.browser()
  expect((await b.post('/login', { email: who.user.email, password: PASSWORD })).status).toBe(303)
  const csrf = await b.csrf()
  return { ...b, submit: (to: string, fields: Record<string, string> = {}) => b.post(to, { csrf, ...fields }) }
}
const ask = async (who: SignedIn, at: string) => (await signIn(who)).submit(`${at}/request`)
const rows = () => s.app.db.all<{ user_id: string; declined: number }>('SELECT user_id, declined FROM access_requests')
const requestIds = async (who: SignedIn) => [...(await (await signIn(who)).get('/shared')).text.matchAll(/action="\/shared\/requests\/([\w-]+)/g)].map((m) => m[1]!)
const answer = async (who: SignedIn, id: string, decision: string) => (await signIn(who)).submit(`/shared/requests/${id}`, { decision })
const opens = async (who: SignedIn, sh: Share) => (await (await signIn(who)).get(path(sh))).status

describe('asking for access', () => {
  it('lets the owner allow someone of the workspace in', async () => {
    const sh = await share(ana)
    const b = await signIn(bia)
    const refused = await b.get(path(sh))
    expect(refused.status).toBe(404)
    expect(refused.text).toContain('Pedir acesso')
    expect(refused.text).not.toContain('Orçamento')

    const asked = await b.submit(`${path(sh)}/request`)
    expect([asked.status, asked.headers.get('location')]).toEqual([303, `${path(sh)}?asked=1`])
    const after = await b.get(`${path(sh)}?asked=1`)
    expect([after.status, after.text.includes('Pedido registrado'), after.text.includes('Pedir acesso')]).toEqual([404, true, false])

    const mine = (await (await signIn(ana)).get('/shared')).text
    expect(mine).toContain('<bdi>bia</bdi> (bia@example.com) quer ler “<bdi>Planejamento</bdi>”.')
    const [id] = await requestIds(ana)
    const done = await answer(ana, id!, 'allow')
    expect(done.headers.get('location')).toBe('/shared?answered=allow')
    expect(await opens(bia, sh)).toBe(200)
    expect((await s.api('GET', `/api/v1/shares/${sh.id}`, bia.token)).status).toBe(200)
    expect(rows()).toEqual([])
    expect(await requestIds(ana)).toEqual([])
    expect(auditLog(s.app.db, ws).map((e) => e.action)).toContain('share.access_granted')
  })

  it('reads in words in the administration log', async () => {
    const sh = await share(ana), other = await share(ana)
    await ask(bia, path(sh))
    await ask(bia, path(other))
    const [first, second] = await requestIds(ana)
    await answer(ana, first!, 'allow')
    await answer(ana, second!, 'decline')
    const log = (await (await signIn(owner)).get(`/admin/${ws}`)).text
    for (const words of ['Liberou o acesso pedido', 'Recusou o acesso pedido']) expect(log).toContain(words)
    expect(log).not.toContain('share.access_')
  })

  it('keeps the person in when the owner sends the note again', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    await answer(ana, (await requestIds(ana))[0]!, 'allow')
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { title: 'Planejamento 2' })).status).toBe(200)
    expect(await opens(bia, sh)).toBe(200)
  })

  it('keeps a refusal, so the same person cannot ask over and over', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    const [id] = await requestIds(ana)
    expect((await answer(ana, id!, 'decline')).headers.get('location')).toBe('/shared?answered=decline')
    expect((await ask(bia, path(sh))).status).toBe(303)
    expect(rows()).toEqual([{ user_id: bia.user.id, declined: 1 }])
    expect(await requestIds(ana)).toEqual([])
    expect((await answer(ana, id!, 'allow')).status).toBe(404)
    expect(await opens(bia, sh)).toBe(404)
  })

  it('records one request however often it is asked', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    await ask(bia, path(sh))
    expect(rows()).toHaveLength(1)
  })

  it('answers the same for a note, a missing address, an ended link and another workspace', async () => {
    const real = await share(ana), ended = await share(ana, { expiresAt: Date.now() + 60_000 })
    // a link is never made with a date that has passed
    s.app.db.run('UPDATE shares SET expires_at = :past WHERE id = :id', { past: Date.now() - 1000, id: ended.id })
    const pages: string[] = []
    for (const [who, at] of [[bia, path(real)], [bia, '/s/nothing-here'], [bia, path(ended)], [outsider, path(real)]] as const) {
      const b = await signIn(who)
      const before = await b.get(at)
      const sent = await b.submit(`${at}/request`)
      expect([before.status, sent.status, sent.headers.get('location')]).toEqual([404, 303, `${at}?asked=1`])
      const plain = (text: string) => text.split(at).join('X').replace(/value="[^"]+"/g, 'value="C"').replace(/>(bia|out)</g, '>N<')
      pages.push(plain(before.text) + plain((await b.get(`${at}?asked=1`)).text))
    }
    expect(new Set(pages).size).toBe(1)
    expect(rows()).toEqual([{ user_id: bia.user.id, declined: 0 }])
  })

  it('has nothing to ask for on a note one already reads', async () => {
    const mine = await share(bia), open = await share(ana, { visibility: 'workspace' }), anyone = await share(ana, { visibility: 'public' }),
      named = await share(ana, { people: ['bia@example.com'] })
    for (const sh of [mine, open, anyone, named]) expect((await ask(bia, path(sh))).status).toBe(303)
    expect(rows()).toEqual([])
  })

  it('leaves no trace in the log that would tell a real note from a dead address', async () => {
    const sh = await share(ana)
    const log = () => auditLog(s.app.db, ws).filter((e) => e.action.startsWith('share.access')).length
    await ask(bia, path(sh))
    await ask(bia, '/s/nothing-here')
    expect(rows()).toHaveLength(1)
    expect(log()).toBe(0)
  })

  it('drops a request the owner has met from the app, and a later removal leaves it gone', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    await ask(vera, path(sh))
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { people: ['bia@example.com'] })).status).toBe(200)
    expect(rows().map((r) => r.user_id)).toEqual([vera.user.id])
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { people: [] })
    expect(await requestIds(ana)).toHaveLength(1)
    // and by sharing the note again with that person named
    const again = await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { noteId: sh.noteId, title: 'Planejamento', doc, visibility: 'private', people: ['vera@example.com'] })
    expect(again.status).toBe(201)
    expect(rows()).toEqual([])
  })

  it('drops waiting requests once the note is open to the workspace, and keeps a refusal', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    await ask(vera, path(sh))
    const [refused] = await requestIds(ana)
    await answer(ana, refused!, 'decline')
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { visibility: 'workspace' })
    expect(rows()).toEqual([{ user_id: bia.user.id, declined: 1 }])
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { visibility: 'private' })
    expect(await requestIds(ana)).toEqual([])
    await ask(bia, path(sh))
    expect(await requestIds(ana)).toEqual([])
  })

  it('takes requests only from someone signed in, on this site', async () => {
    const sh = await share(ana)
    expect((await s.browser().post(`${path(sh)}/request`, {})).status).toBe(401)
    const b = await signIn(bia)
    expect((await b.post(`${path(sh)}/request`, {})).status).toBe(403)
    expect((await b.post(`${path(sh)}/request`, { csrf: await b.csrf() }, 'https://evil.example')).status).toBe(403)
    expect(rows()).toEqual([])
  })

  it('lets nobody but the owner of the note answer, not even an admin', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    const [id] = await requestIds(ana)
    for (const who of [owner, bia, vera, outsider]) {
      expect((await answer(who, id!, 'allow')).status).toBe(404)
      expect(await requestIds(who)).toEqual([])
    }
    expect((await s.browser().post(`/shared/requests/${id}`, { decision: 'allow' })).status).toBe(401)
    const b = await signIn(ana)
    expect((await b.post(`/shared/requests/${id}`, { decision: 'allow' })).status).toBe(403)
    expect((await b.submit(`/shared/requests/${id}`, { decision: 'yes' })).status).toBe(404)
    expect(rows()).toEqual([{ user_id: bia.user.id, declined: 0 }])
    expect(await opens(bia, sh)).toBe(404)
  })

  it('does not let an owner who became a viewer widen who reads', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    const [id] = await requestIds(ana)
    s.app.db.run("UPDATE members SET role = 'viewer' WHERE user_id = :id", { id: ana.user.id })
    expect((await answer(ana, id!, 'allow')).status).toBe(403)
    expect(await opens(bia, sh)).toBe(404)
    expect((await answer(ana, id!, 'decline')).status).toBe(303)
  })

  it('stops at as many people as the app can send back', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    for (let i = 0; i < 200; i++) {
      const id = `p${i}`
      s.app.db.run('INSERT INTO users (id, email, name, created_at) VALUES (:id, :email, :id, 1)', { id, email: `${id}@example.com` })
      s.app.db.run('INSERT INTO share_people (share_id, user_id) VALUES (:share, :id)', { share: sh.id, id })
    }
    expect((await answer(ana, (await requestIds(ana))[0]!, 'allow')).status).toBe(409)
    expect(await opens(bia, sh)).toBe(404)
  })

  it('forgets a request when the person leaves or the link goes', async () => {
    const sh = await share(ana), other = await share(ana)
    await ask(bia, path(sh))
    await ask(vera, path(other))
    expect((await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${bia.user.id}`, owner.token)).status).toBe(204)
    expect(rows().map((r) => r.user_id)).toEqual([vera.user.id])
    expect((await s.api('DELETE', `/api/v1/shares/${other.id}`, ana.token)).status).toBe(204)
    expect(rows()).toEqual([])
  })

  it('does not offer or grant a request on a link that has ended since', async () => {
    const sh = await share(ana)
    await ask(bia, path(sh))
    const [id] = await requestIds(ana)
    s.app.db.run('UPDATE shares SET expires_at = 1 WHERE id = :id', { id: sh.id })
    expect(await requestIds(ana)).toEqual([])
    expect((await answer(ana, id!, 'allow')).status).toBe(404)
    expect(rows()).toHaveLength(1)
  })

  it('shows names and titles as text on the owner page', async () => {
    const sh = await share(ana, { title: '<img src=x onerror=alert(1)>' })
    s.app.db.run("UPDATE users SET name = '<script>alert(1)</script>' WHERE id = :id", { id: bia.user.id })
    await ask(bia, path(sh))
    const page = (await (await signIn(ana)).get('/shared')).text
    expect(page).toContain('&lt;script&gt;')
    expect(page).not.toContain('<script>')
    expect(page).not.toContain('<img')
  })

  it('isolates every name a person chose, on every page that shows one', async () => {
    const sh = await share(ana), named = await share(ana, { people: ['bia@example.com'] })
    await ask(vera, path(sh))
    // a right-to-left override, and an end of isolate that would let it out
    s.app.db.run("UPDATE users SET name = 'Zed\u2069\u202e' || email")
    const [me, admin, reader] = [await signIn(ana), await signIn(owner), await signIn(bia)]
    const members = await admin.get(`/admin/${ws}`)
    const revoke = /href="(\/admin\/[\w-]+\/links\/[\w-]+\/revoke)"/.exec(members.text)![1]!
    const group = randomUUID()
    expect((await s.api('PUT', `/api/v1/workspaces/${ws}/groups/${group}`, owner.token, { name: 'Zed\u202e antigo', people: [bia.user.id, vera.user.id] })).status).toBe(201)
    expect((await s.api('PUT', `/api/v1/workspaces/${ws}/groups/${group}`, owner.token, { name: 'Vendas', people: [bia.user.id, vera.user.id, ana.user.id] })).status).toBe(200)
    const groupPage = await admin.get(`/admin/${ws}/groups/${group}`)
    const listed = await admin.get(`/admin/${ws}`)
    expect(listed.text).toContain('(antes <bdi>Zed antigo</bdi>)')
    const pages = [listed, groupPage, members, await admin.get(revoke), await admin.get(`/admin/${ws}/members/${ana.user.id}/remove`),
      await admin.get('/'), await me.get('/shared'), await reader.get('/shared'), await reader.get(path(named))]
    for (const page of pages) {
      expect(page.status).toBe(200)
      // the tab's title and attributes cannot hold markup; what is left is what is read
      const text = page.text.replace(/<title>[^<]*<\/title>/, '').replace(/="[^"]*"/g, '')
      expect(text).toContain('<bdi>Zed')
      expect(text.replace(/<bdi>[^<]*<\/bdi>/g, '')).not.toContain('Zed')
      expect(page.text).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/)
    }
  })

  it('keeps the chosen language', async () => {
    const sh = await share(ana)
    const b = await signIn(bia)
    expect((await b.get(`${path(sh)}?lang=en`)).text).toContain(`action="${path(sh)}/request?lang=en"`)
    expect((await b.submit(`${path(sh)}/request?lang=en`)).headers.get('location')).toBe(`${path(sh)}?asked=1&lang=en`)
    const a = await signIn(ana)
    const list = (await a.get('/shared?lang=en')).text
    expect(list).toContain('wants to read')
    const action = /action="(\/shared\/requests\/[\w-]+\?lang=en)"/.exec(list)![1]!
    expect((await a.submit(action, { decision: 'allow' })).headers.get('location')).toBe('/shared?answered=allow&lang=en')
  })

  it('limits how much one person can ask, whatever the address', async () => {
    const sh = await share(ana)
    const b = await signIn(bia)
    for (let i = 0; i < 20; i++) expect((await b.submit(`/s/guess-${i}/request`)).status).toBe(303)
    expect((await b.submit(`${path(sh)}/request`)).status).toBe(429)
    expect((await b.submit('/s/guess-again/request')).status).toBe(429)
    expect(rows()).toEqual([])
  })
})

describe('asking for access with email set up', () => {
  beforeEach(async () => { await s.close(); await boot(true) })

  it('tells the owner who asked, without the title, and only when something was recorded', async () => {
    const sh = await share(ana, { title: 'Demissões de março' })
    s.app.db.run("UPDATE users SET name = 'clique em http://evil.example' WHERE id = :id", { id: bia.user.id })
    await ask(bia, path(sh))
    await ask(bia, path(sh))
    await ask(bia, '/s/nothing-here')
    expect(s.mails).toHaveLength(1)
    expect(s.mails[0]!.to).toBe('ana@example.com')
    expect(s.mails[0]!.text).toContain('bia@example.com')
    expect(s.mails[0]!.text).toContain(`${s.url}/shared`)
    expect(s.mails[0]!.text).not.toMatch(/Demissões|evil/)
  })

  it('does not flood one owner', async () => {
    for (let i = 0; i < 12; i++) await ask(bia, path(await share(ana)))
    expect(rows()).toHaveLength(12)
    expect(s.mails).toHaveLength(10)
  })

  it('records the request when the mail cannot go', async () => {
    const sh = await share(ana)
    s.app.mail.send = async () => { throw new Error('refused ana@example.com') }
    expect((await ask(bia, path(sh))).status).toBe(303)
    expect(rows()).toHaveLength(1)
    expect(s.logs.join('\n')).toContain('mail failed')
    expect(s.logs.join('\n')).not.toContain('ana@example.com')
  })
})
