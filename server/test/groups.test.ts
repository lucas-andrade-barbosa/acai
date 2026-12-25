import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_GROUPS } from '../src/groups.ts'
import type { Group, SignedIn } from '../src/protocol.ts'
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
})
afterEach(() => s.close())

const id = (who: string) => people[who]!.user.id
const put = (who: string, group: string, name: string, who_: string[] = [], workspace = acme) =>
  s.api('PUT', `/api/v1/workspaces/${workspace}/groups/${group}`, people[who]!.token, { name, people: who_.map((p) => people[p]?.user.id ?? p) })
const list = async (who = 'ana', workspace = acme) => (await s.api<Group[]>('GET', `/api/v1/workspaces/${workspace}/groups`, people[who]!.token)).body
const logged = () => s.app.db.all<{ action: string }>("SELECT action FROM audit WHERE action LIKE 'group.%' ORDER BY id").map((r) => r.action)
async function as(email: string) {
  const b = s.browser()
  await b.post('/login', { email, password: PASSWORD })
  const csrf = await b.csrf()
  return { ...b, do: (path: string, fields: Record<string, string> = {}) => b.post(path, { csrf, ...fields }), csrfToken: csrf }
}
type Browser = Awaited<ReturnType<typeof as>>
/** What the group's page was made with, as a browser holds it until the form is sent. */
const open = async (b: Browser, path: string) => {
  const text = (await b.get(path)).text
  return { name: /name="was-name" value="([^"]*)"/.exec(text)?.[1] ?? '', had: [...text.matchAll(/name="had" value="([^"]*)"/g)].map((m) => m[1]!) }
}
/** Sends the form of a page opened earlier, with this name and these boxes ticked. */
const send = (b: Browser, path: string, page: Awaited<ReturnType<typeof open>>, name: string, ticked: string[]) => {
  const body = new URLSearchParams([['csrf', b.csrfToken], ['was-name', page.name], ...page.had.map((p) => ['had', p] as [string, string]),
    ['name', name], ...ticked.map((t) => ['person', t] as [string, string])])
  return s.send(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: s.url, cookie: b.cookie() }, body: body.toString() })
}
/** A page opened and sent right away. */
const submit = async (b: Browser, path: string, name: string, ticked: string[]) => send(b, path, await open(b, path), name, ticked)
const ticked = (text: string) => [...text.matchAll(/name="person" value="([^"]+)" checked>/g)].map((m) => m[1]!)
const targets = () => s.app.db.all<{ target: string }>("SELECT target FROM audit WHERE action LIKE 'group.%' ORDER BY id").map((r) => JSON.parse(r.target) as Record<string, unknown>)

describe('groups', () => {
  it('are made and changed by administrators, and a person can be in several', async () => {
    const sales = randomUUID(), product = randomUUID()
    expect((await put('ana', sales, '  Vendas  ', ['mem', 'vic'])).status).toBe(201)
    expect((await put('adm', product, 'Produto', ['mem'])).status).toBe(201)
    expect(await list('vic')).toEqual([{ id: product, name: 'Produto', people: [id('mem')] }, { id: sales, name: 'Vendas', people: [id('mem'), id('vic')] }])
    // sent again, nothing happens
    expect((await put('ana', sales, 'Vendas', ['vic', 'mem', 'mem'])).status).toBe(200)
    expect(logged()).toEqual(['group.created', 'group.created'])
    expect((await put('ana', sales, 'Vendas', ['vic'])).body).toEqual({ id: sales, name: 'Vendas', people: [id('vic')] })
    expect((await s.api('DELETE', `/api/v1/workspaces/${acme}/groups/${sales}`, people.adm!.token)).status).toBe(204)
    expect((await list()).map((g) => g.name)).toEqual(['Produto'])
    expect(logged()).toEqual(['group.created', 'group.created', 'group.changed', 'group.deleted'])
  })

  it('refuse members, viewers and anyone outside', async () => {
    const g = randomUUID()
    await put('ana', g, 'Vendas', ['mem'])
    for (const [who, status] of [['mem', 403], ['vic', 403], ['eve', 404]] as const) {
      expect((await put(who, g, 'Outra')).status, who).toBe(status)
      expect((await put(who, randomUUID(), 'Nova')).status, who).toBe(status)
      expect((await s.api('DELETE', `/api/v1/workspaces/${acme}/groups/${g}`, people[who]!.token)).status, who).toBe(status)
    }
    expect((await s.api('GET', `/api/v1/workspaces/${acme}/groups`, people.eve!.token)).status).toBe(404)
    expect((await s.api('GET', `/api/v1/workspaces/${acme}/groups`)).status).toBe(401)
    expect(await list()).toEqual([{ id: g, name: 'Vendas', people: [id('mem')] }])
  })

  it('never cross workspaces', async () => {
    const g = randomUUID()
    await put('ana', g, 'Vendas', ['mem'])
    // another workspace cannot take, change or delete the group under its own address
    expect((await put('eve', g, 'Minha', [], other)).status).toBe(404)
    expect((await s.api('DELETE', `/api/v1/workspaces/${other}/groups/${g}`, people.eve!.token)).status).toBe(404)
    expect(await list('eve', other)).toEqual([])
    // nor can someone from elsewhere be put in a group, or the same name clash between them
    expect((await put('ana', g, 'Vendas', ['mem', 'eve'])).body.error.code).toBe('not_member')
    expect((await put('ana', g, 'Vendas', [randomUUID()])).status).toBe(409)
    expect((await put('eve', randomUUID(), 'Vendas', [], other)).status).toBe(201)
    expect((await list())[0]!.people).toEqual([id('mem')])
  })

  it('lose whoever leaves the workspace, and coming back does not bring them back', async () => {
    const g = randomUUID(), h = randomUUID()
    await put('ana', g, 'Vendas', ['mem', 'vic'])
    await put('ana', h, 'Produto', ['mem'])
    await s.api('DELETE', `/api/v1/workspaces/${acme}/members/${id('mem')}`, people.adm!.token)
    await s.api('DELETE', `/api/v1/workspaces/${acme}/members/${id('vic')}`, people.vic!.token)
    expect((await list()).map((x) => x.people)).toEqual([[], []])
    expect(s.app.db.all('SELECT 1 FROM group_members')).toHaveLength(0)
    s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:acme, :id, 'member', 1)", { acme, id: id('mem') })
    expect((await list()).map((x) => x.people)).toEqual([[], []])
  })

  it('take one name each, within limits', async () => {
    const g = randomUUID()
    await put('ana', g, 'Ação')
    expect((await put('ana', randomUUID(), 'AÇÃO')).body.error.code).toBe('group_name_taken')
    for (const name of ['', '   ', 'x'.repeat(61), 'a\u0000b']) expect((await put('ana', randomUUID(), name)).status, JSON.stringify(name)).toBe(400)
    expect((await put('ana', 'not-a-uuid', 'x')).status).toBe(400)
    for (let i = 1; i < MAX_GROUPS; i++) s.app.db.run("INSERT INTO user_groups (id, workspace_id, name, name_key, created_at) VALUES (:i, :acme, :i, :i, 1)", { acme, i: `n${i}` })
    expect((await put('ana', randomUUID(), 'mais um')).body.error.code).toBe('too_many_groups')
    expect((await put('ana', g, 'Ação', ['mem'])).status).toBe(200)
  })
})

describe('groups on the administration page', () => {
  it('are created, filled and deleted after asking', async () => {
    const ana = await as('ana@example.com')
    const made = await ana.do(`/admin/${acme}/groups`, { name: 'Vendas' })
    const path = made.headers.get('location')!
    expect(path).toMatch(new RegExp(`^/admin/${acme}/groups/[0-9a-f-]{36}$`))
    expect((await ana.get(path)).text).toContain('mem@example.com')
    expect((await submit(ana, path, 'Vendas Sul', [id('mem'), id('vic')])).status).toBe(303)
    expect((await list())[0]).toMatchObject({ name: 'Vendas Sul', people: [id('mem'), id('vic')] })
    expect((await ana.get(path)).text.match(/ checked>/g)).toHaveLength(2)
    expect((await ana.get(`/admin/${acme}`)).text).toContain('<bdi>mem</bdi>, <bdi>vic</bdi>')
    // unticking everyone empties it
    await submit(ana, path, 'Vendas Sul', [])
    expect((await list())[0]!.people).toEqual([])
    expect((await ana.get(`${path}/delete`)).text).toContain('Vendas Sul')
    expect(await list()).toHaveLength(1)
    expect((await ana.do(`${path}/delete`)).status).toBe(303)
    expect(await list()).toEqual([])
  })

  it('say what is wrong and change nothing', async () => {
    const ana = await as('ana@example.com')
    await ana.do(`/admin/${acme}/groups`, { name: 'Vendas' })
    const twice = await ana.do(`/admin/${acme}/groups`, { name: 'vendas' })
    expect(twice.status).toBe(409)
    expect(twice.text).toContain('Já existe um grupo com esse nome.')
    const path = `/admin/${acme}/groups/${(await list())[0]!.id}`
    const gone = await submit(ana, path, 'Vendas', [id('eve')])
    expect([gone.status, gone.text.includes('não faz mais parte')]).toEqual([409, true])
    expect((await submit(ana, path, ' ', [])).status).toBe(400)
    // saving a group that is not there does not make one
    expect((await submit(ana, `/admin/${acme}/groups/${randomUUID()}`, 'Fantasma', [])).status).toBe(404)
    expect(await list()).toEqual([expect.objectContaining({ name: 'Vendas', people: [] })])
  })

  it('are only for that workspace\'s administrators, from this site', async () => {
    const g = randomUUID()
    await put('ana', g, 'Vendas', ['mem'])
    const base = `/admin/${acme}/groups`
    const forms: [string, Record<string, string>][] = [[base, { name: 'Nova' }], [`${base}/${g}`, { name: 'Outra' }], [`${base}/${g}/delete`, {}]]
    for (const [email, status] of [['mem@example.com', 403], ['vic@example.com', 403], ['eve@example.com', 404]] as const) {
      const b = await as(email)
      for (const path of [`${base}/${g}`, `${base}/${g}/delete`]) expect((await b.get(path)).status, `${email} ${path}`).toBe(status)
      for (const [path, fields] of forms) expect((await b.do(path, fields)).status, `${email} ${path}`).toBe(status)
    }
    const eve = await as('eve@example.com')
    for (const path of [`/admin/${other}/groups/${g}`, `/admin/${other}/groups/${g}/delete`]) expect((await eve.get(path)).status).toBe(404)
    expect((await eve.do(`/admin/${other}/groups/${g}/delete`)).status).toBe(404)
    const ana = await as('ana@example.com')
    for (const [path, fields] of forms) {
      expect((await ana.post(path, fields)).status, path).toBe(403)
      expect((await ana.post(path, { ...fields, csrf: ana.csrfToken }, 'https://evil.example')).status, path).toBe(403)
    }
    expect(await list()).toEqual([{ id: g, name: 'Vendas', people: [id('mem')] }])
  })

  it('shows names as text', async () => {
    const g = randomUUID()
    await put('ana', g, '<script>x</script>', ['mem'])
    s.app.db.run("UPDATE users SET name = '\"><img src=x>' WHERE id = :id", { id: id('mem') })
    const ana = await as('ana@example.com')
    for (const path of [`/admin/${acme}`, `/admin/${acme}/groups/${g}`, `/admin/${acme}/groups/${g}/delete`]) {
      const text = (await ana.get(path)).text
      expect(text, path).not.toContain('<script')
      expect(text, path).not.toContain('<img')
      expect(text, path).toContain('&lt;script&gt;')
    }
  })
})

describe('groups on a long or translated page', () => {
  it('names people who are not on the page of people being shown', async () => {
    for (let i = 0; i < 60; i++) {
      const who = `z${String(i).padStart(2, '0')}`
      s.app.db.run('INSERT INTO users (id, email, name, created_at) VALUES (:who, :email, :who, 1)', { who, email: `${who}@example.com` })
      s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:acme, :who, 'member', 1)", { acme, who })
    }
    await put('ana', randomUUID(), 'Fim da lista', ['z59'])
    const ana = await as('ana@example.com')
    const page = (await ana.get(`/admin/${acme}`)).text
    expect(page).toContain('<td><bdi>z59</bdi></td>')
    expect(page).not.toContain('undefined')
    // the pager stays under the people it pages, before the groups
    expect(page.indexOf('1 a 50 de 64 pessoas.')).toBeLessThan(page.indexOf('<h2 id="groups">'))
  })

  it('keeps the chosen language through every step', async () => {
    const ana = await as('ana@example.com')
    const made = await ana.do(`/admin/${acme}/groups?lang=en`, { name: 'Sales' })
    const path = made.headers.get('location')!.replace('?lang=en', '')
    expect(made.headers.get('location')).toBe(`${path}?lang=en`)
    const edit = (await ana.get(`${path}?lang=en`)).text
    for (const address of [`action="${path}?lang=en"`, `href="${path}/delete?lang=en"`, `href="/admin/${acme}?lang=en#groups"`]) expect(edit).toContain(address)
    expect((await submit(ana, `${path}?lang=en`, 'Sales', [id('mem')])).headers.get('location')).toBe(`${path}?lang=en&saved=1`)
    expect((await ana.get(`${path}/delete?lang=en`)).text).toContain(`action="${path}/delete?lang=en"`)
    expect((await ana.do(`${path}/delete?lang=en`)).headers.get('location')).toBe(`/admin/${acme}?lang=en&saved=1`)
  })
})

describe('a group page that is older than the group', () => {
  const start = async () => {
    const g = randomUUID()
    await put('ana', g, 'Vendas', ['mem', 'vic'])
    return { g, path: `/admin/${acme}/groups/${g}`, ana: await as('ana@example.com') }
  }
  const now = async () => (await list())[0]!

  it('does not put back someone another administrator removed', async () => {
    const { g, path, ana } = await start()
    const old = await open(ana, path)
    await put('adm', g, 'Comercial', ['mem', 'ana'])
    // on the old page: tick the second administrator, and nothing else
    expect((await send(ana, path, old, 'Vendas', [id('mem'), id('vic'), id('adm')])).status).toBe(303)
    expect(await now()).toEqual({ id: g, name: 'Comercial', people: [id('adm'), id('ana'), id('mem')] })
  })

  it('removes who was unticked and keeps who was added in the meantime', async () => {
    const { g, path, ana } = await start()
    const old = await open(ana, path)
    await put('adm', g, 'Vendas', ['mem', 'vic', 'adm'])
    await send(ana, path, old, 'Vendas Sul', [id('vic')])
    expect(await now()).toMatchObject({ name: 'Vendas Sul', people: [id('adm'), id('vic')] })
  })

  it('says nothing changed, and changes nothing, when nothing was changed on it', async () => {
    const { g, path, ana } = await start()
    const old = await open(ana, path)
    await put('adm', g, 'Comercial', ['adm'])
    const sent = await send(ana, path, old, 'Vendas', [id('vic'), id('mem')])
    expect(sent.headers.get('location')).toBe(`${path}?unchanged=1`)
    expect((await ana.get(`${path}?unchanged=1`)).text).toContain('Nada mudou.')
    expect(await now()).toMatchObject({ name: 'Comercial', people: [id('adm')] })
  })

  it('keeps what was ticked and typed when the save is refused', async () => {
    const { g, path, ana } = await start()
    await put('ana', randomUUID(), 'Produto')
    const old = await open(ana, path)
    await put('adm', g, 'Vendas', ['mem'])
    const taken = await send(ana, path, old, 'Produto', [id('mem'), id('vic'), id('adm')])
    expect(taken.status).toBe(409)
    expect(taken.text).toContain('value="Produto" required')
    // what it shows is what saving it would store: the new tick, and not the person removed meanwhile
    expect(ticked(taken.text).sort()).toEqual([id('adm'), id('mem')].sort())
    const again = { name: /name="was-name" value="([^"]*)"/.exec(taken.text)![1]!, had: [...taken.text.matchAll(/name="had" value="([^"]*)"/g)].map((m) => m[1]!) }
    expect(again).toEqual({ name: 'Vendas', had: [id('mem')] })
    await send(ana, path, again, 'Vendas Norte', ticked(taken.text))
    expect((await list()).find((x) => x.id === g)).toMatchObject({ name: 'Vendas Norte', people: [id('adm'), id('mem')] })
  })

  it('keeps the other ticks when someone ticked has left the workspace', async () => {
    const { path, ana } = await start()
    const old = await open(ana, path)
    expect((await s.api('DELETE', `/api/v1/workspaces/${acme}/members/${id('adm')}`, people.ana!.token)).status).toBe(204)
    const refused = await send(ana, path, old, 'Vendas Sul', [id('mem'), id('adm'), id('ana')])
    expect(refused.status).toBe(409)
    expect(refused.text).toContain('value="Vendas Sul" required')
    expect(ticked(refused.text).sort()).toEqual([id('ana'), id('mem')].sort())
  })

  it('refuses a form that does not say what it was made with', async () => {
    const { path, ana } = await start()
    expect((await ana.do(path, { name: 'Outro' })).status).toBe(400)
    expect(await now()).toMatchObject({ name: 'Vendas', people: [id('mem'), id('vic')] })
  })

  it('takes the form of a group of thousands', async () => {
    const { g, path, ana } = await start()
    const ids = Array.from({ length: 4000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    s.app.db.tx(() => {
      for (const [i, user] of ids.entries()) {
        s.app.db.run('INSERT INTO users (id, email, name, created_at) VALUES (:user, :email, :user, 1)', { user, email: `p${i}@example.com` })
        s.app.db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:acme, :user, 'member', 1)", { acme, user })
        s.app.db.run('INSERT INTO group_members (group_id, workspace_id, user_id) VALUES (:g, :acme, :user)', { g, acme, user })
      }
    })
    const old = await open(ana, path)
    expect((await send(ana, path, old, 'Todos', old.had)).status).toBe(303)
    expect((await now()).people).toHaveLength(4002)
  })
})

describe('the log of a group', () => {
  it('says who came in, who went out and what it was called', async () => {
    const g = randomUUID()
    await put('ana', g, 'Vendas', ['mem', 'vic'])
    await put('ana', g, 'Comercial', ['vic', 'adm'])
    await put('ana', g, 'Comercial', ['adm'])
    await s.api('DELETE', `/api/v1/workspaces/${acme}/groups/${g}`, people.ana!.token)
    expect(targets()).toEqual([
      { name: 'Vendas', added: [id('mem'), id('vic')] },
      { name: 'Comercial', was: 'Vendas', added: [id('adm')], removed: [id('mem')] },
      { name: 'Comercial', removed: [id('vic')] },
      { name: 'Comercial', removed: [id('adm')] },
    ])
    const shown = (await (await as('ana@example.com')).get(`/admin/${acme}`)).text
    expect(shown).toContain('<bdi>Comercial</bdi> (antes <bdi>Vendas</bdi>); entraram adm@example.com; saíram mem@example.com')
    expect(shown).not.toContain(id('mem') + '&quot;')
  })
})

