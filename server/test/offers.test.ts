import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_OFFERS } from '../src/offers.ts'
import type { Offer, OfferedText, SignedIn } from '../src/protocol.ts'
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
  people.bia = await s.join(acme, 'bia@example.com', 'member')
  people.vic = await s.join(acme, 'vic@example.com', 'viewer')
  const b = await s.workspace('Beta', 'eve@example.com')
  other = b.id
  people.eve = b.owner
})
afterEach(() => s.close())

const template = { kind: 'template', itemId: 't1', name: 'Visita técnica', text: { context: 'Visita a um cliente', sections: [{ title: 'Defeitos', instructions: 'um por linha' }], style: { length: 'short' } } }
const recipe = { kind: 'recipe', itemId: 'r1', name: 'Riscos', text: { description: '', prompt: 'Liste os riscos', scope: 'note' } }
const put = (who: string, id: string, more: object = {}, workspace = acme) =>
  s.api<Offer & { error?: { code: string } }>('PUT', `/api/v1/workspaces/${workspace}/offers/${id}`, people[who]!.token, { ...template, audience: 'workspace', base: 0, ...more })
const list = async (who: string) => (await s.api<Offer[]>('GET', '/api/v1/offers', people[who]!.token)).body
const read = (who: string, id: string) => s.api<OfferedText>('GET', `/api/v1/offers/${id}`, people[who]!.token)
const remove = async (who: string, id: string) => (await s.api('DELETE', `/api/v1/offers/${id}`, people[who]!.token)).status
const logged = () => s.app.db.all<{ action: string }>("SELECT action FROM audit WHERE action LIKE 'offer.%' ORDER BY id").map((r) => r.action)
async function group(...who: string[]): Promise<string> {
  const id = randomUUID()
  expect((await s.api('PUT', `/api/v1/workspaces/${acme}/groups/${id}`, people.ana!.token, { name: `Grupo ${id.slice(0, 8)}`, people: who.map((w) => people[w]!.user.id) })).status).toBe(201)
  return id
}

describe('offers', () => {
  it('are seen by the whole workspace and by nobody else', async () => {
    const id = randomUUID()
    expect((await put('mem', id, { mark: 'abc' })).status).toBe(200)
    for (const who of ['ana', 'adm', 'bia', 'vic']) {
      const [seen, ...rest] = await list(who)
      expect(rest).toEqual([])
      expect(seen).toMatchObject({ id, workspaceId: acme, kind: 'template', name: 'Visita técnica', owner: 'mem', version: 1, mine: false, removable: who === 'ana' || who === 'adm' })
      // what only its owner needs
      expect(seen).not.toHaveProperty('itemId')
      expect(seen).not.toHaveProperty('groups')
      expect(seen).not.toHaveProperty('mark')
      expect(seen).not.toHaveProperty('text')
      expect(seen).not.toHaveProperty('ownerEmail')
      expect((await read(who, id)).body).toMatchObject({ owner: 'mem', ownerEmail: 'mem@example.com', text: template.text })
    }
    expect(await list('mem')).toMatchObject([{ mine: true, removable: true, itemId: 't1', groups: [], mark: 'abc' }])
    expect(await list('eve')).toEqual([])
    expect((await read('eve', id)).status).toBe(404)
    expect((await s.api('GET', '/api/v1/offers')).status).toBe(401)
    expect((await s.api('GET', `/api/v1/offers/${id}`)).status).toBe(401)
  })

  it('to groups are seen by their people only, as those come and go', async () => {
    const id = randomUUID(), sales = await group('bia')
    expect((await put('mem', id, { ...recipe, audience: 'groups', groups: [sales, sales] })).status).toBe(200)
    expect(await list('bia')).toMatchObject([{ id, audience: 'groups' }])
    // an administrator who is not in the group does not read it either
    for (const who of ['ana', 'adm', 'vic']) { expect(await list(who)).toEqual([]); expect((await read(who, id)).status).toBe(404) }
    await s.api('PUT', `/api/v1/workspaces/${acme}/groups/${sales}`, people.ana!.token, { name: 'Vendas', people: [people.vic!.user.id] })
    expect(await list('bia')).toEqual([])
    expect((await read('bia', id)).status).toBe(404)
    expect((await read('vic', id)).body.text).toEqual(recipe.text)
    // without its group it is not opened to everyone
    expect((await s.api('DELETE', `/api/v1/workspaces/${acme}/groups/${sales}`, people.ana!.token)).status).toBe(204)
    for (const who of ['ana', 'bia', 'vic']) expect(await list(who)).toEqual([])
    expect(await list('mem')).toMatchObject([{ id, audience: 'groups', groups: [] }])
  })

  it('cannot name a group of another workspace, or none', async () => {
    const id = randomUUID()
    expect((await put('mem', id, { audience: 'groups', groups: [] })).status).toBe(400)
    expect((await put('mem', id, { audience: 'groups', groups: [randomUUID()] })).body.error!.code).toBe('offer_group_gone')
    const theirs = randomUUID()
    await s.api('PUT', `/api/v1/workspaces/${other}/groups/${theirs}`, people.eve!.token, { name: 'Beta', people: [] })
    expect((await put('mem', id, { audience: 'groups', groups: [theirs] })).body.error!.code).toBe('offer_group_gone')
    expect(await list('mem')).toEqual([])
  })

  it('are made by members, not by viewers or outsiders', async () => {
    expect((await put('vic', randomUUID())).status).toBe(403)
    expect((await put('eve', randomUUID())).status).toBe(404)
    // an outsider learns nothing from how the body is judged
    expect((await put('eve', randomUUID(), { name: '' })).status).toBe(404)
    expect(logged()).toEqual([])
  })

  it('get a new version when the words change, and only then', async () => {
    const id = randomUUID(), sales = await group('bia')
    await put('mem', id)
    // sent again, whatever it was based on
    expect((await put('mem', id)).body).toMatchObject({ version: 1, revision: 1 })
    expect((await put('mem', id, { base: 1, name: 'Visita' })).body).toMatchObject({ version: 2, revision: 2 })
    expect((await put('mem', id, { base: 2, name: 'Visita', audience: 'groups', groups: [sales] })).body).toMatchObject({ version: 2, revision: 3, audience: 'groups' })
    // from a computer that did not see that: it would open it to all again
    expect((await put('mem', id, { base: 2, name: 'Outra' })).body.error!.code).toBe('offer_changed')
    expect(await list('ana')).toEqual([])
    expect(logged()).toEqual(['offer.created.workspace', 'offer.updated.workspace', 'offer.updated.groups'])
  })

  it('are one for each text in a workspace', async () => {
    await put('mem', randomUUID())
    expect((await put('mem', randomUUID())).body.error!.code).toBe('offer_changed')
    expect((await put('mem', randomUUID(), { ...recipe, itemId: 't1' })).status).toBe(200)
    expect((await put('bia', randomUUID())).status).toBe(200)
  })

  it('keep their id: someone else cannot take it, nor can it move', async () => {
    const id = randomUUID()
    await put('mem', id)
    expect((await put('bia', id, { base: 1, name: 'Trocado' })).status).toBe(404)
    expect((await put('eve', id, { base: 1, name: 'Trocado' }, other)).status).toBe(404)
    expect((await put('mem', id, { base: 1, itemId: 't2' })).status).toBe(404)
    expect((await read('bia', id)).body.name).toBe('Visita técnica')
  })

  it('are taken back by whoever made them, also as a viewer, or by an administrator', async () => {
    const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()]
    await put('mem', one); await put('mem', two, { itemId: 't2' }); await put('mem', three, { itemId: 't3', audience: 'groups', groups: [await group('bia')] })
    expect(await remove('bia', one)).toBe(403)
    expect(await remove('vic', one)).toBe(403)
    expect(await remove('eve', one)).toBe(404)
    // one they cannot see does not exist
    expect(await remove('vic', three)).toBe(404)
    expect(await list('mem')).toHaveLength(3)
    expect(await remove('adm', two)).toBe(204)
    expect(await remove('ana', three)).toBe(204)
    s.app.db.run("UPDATE members SET role = 'viewer' WHERE user_id = :id", { id: people.mem!.user.id })
    expect((await put('mem', one, { base: 1, name: 'Outro' })).status).toBe(403)
    expect(await remove('mem', one)).toBe(204)
    expect(await list('bia')).toEqual([])
    expect(logged().slice(-3)).toEqual(['offer.deleted', 'offer.deleted', 'offer.deleted'])
  })

  it('do not come back from a request that arrives late', async () => {
    const id = randomUUID(), never = randomUUID()
    await put('mem', id)
    await remove('mem', id)
    expect((await put('mem', id)).status).toBe(410)
    expect(await remove('mem', never)).toBe(404)
    expect((await put('mem', never)).status).toBe(410)
    // removed by an administrator, too
    const gone = randomUUID()
    await put('mem', gone)
    await remove('adm', gone)
    expect((await put('mem', gone)).status).toBe(410)
    expect(await list('mem')).toEqual([])
  })

  it('leave with the person', async () => {
    const id = randomUUID()
    await put('mem', id, { text: { ...template.text, context: 'segredo-que-sai' } })
    expect((await s.api('DELETE', `/api/v1/workspaces/${acme}/members/${people.mem!.user.id}`, people.ana!.token)).status).toBe(204)
    expect(await list('bia')).toEqual([])
    expect(s.app.db.all('SELECT * FROM offers')).toEqual([])
    expect((await read('mem', id)).status).toBe(404)
    for (const file of ['test.sqlite', 'test.sqlite-wal']) expect(readFileSync(join(s.dir, file)).includes('segredo-que-sai')).toBe(false)
  })

  it('are erased from the disk when taken back', async () => {
    const id = randomUUID()
    await put('mem', id, { text: { ...template.text, context: 'segredo-antigo' } })
    await put('mem', id, { base: 1, text: { ...template.text, context: 'segredo-novo' } })
    expect(readFileSync(join(s.dir, 'test.sqlite')).includes('segredo-antigo')).toBe(false)
    await remove('mem', id)
    for (const file of ['test.sqlite', 'test.sqlite-wal']) expect(readFileSync(join(s.dir, file)).includes('segredo')).toBe(false)
  })

  it('have the limits of the app, a number and a size', async () => {
    const bad = [{ name: '   ' }, { name: 'x'.repeat(81) }, { text: { ...template.text, context: 'x'.repeat(4001) } }, { text: { ...template.text, extra: 1 } }, { text: { ...template.text, sections: Array(21).fill({ title: 'a', instructions: '' }) } },
      { ...recipe, name: 'x'.repeat(61) }, { ...recipe, text: { ...recipe.text, prompt: '' } }, { ...recipe, text: { ...recipe.text, scope: 'tudo' } }, { ...recipe, text: template.text }, { kind: 'nota' }]
    for (const b of bad) expect((await put('mem', randomUUID(), b)).status, JSON.stringify(b).slice(0, 80)).toBe(400)
    expect((await put('mem', 'nao-e-um-id')).status).toBe(400)
    // a name has something to see, and a recipe's something to call it by
    for (const name of ['\u200B', '\u3164\u2060', '\u2800 \u00AD', '\u{E0041}\uFE0F']) for (const what of [template, recipe]) expect((await put('mem', randomUUID(), { ...what, name })).status, escape(name)).toBe(400)
    expect((await put('mem', randomUUID(), { ...recipe, name: '🎉' })).status).toBe(400)
    expect((await put('ana', randomUUID(), { ...template, name: '🎉' })).status).toBe(200)
    expect((await put('ana', randomUUID(), { ...recipe, name: '🎉 1' })).status).toBe(200)
    expect((await put('ana', randomUUID(), { ...recipe, itemId: 'r2', name: 'リスク' })).status).toBe(200)

    const now = Date.now()
    for (let i = 0; i < MAX_OFFERS; i++) s.app.db.run(`INSERT INTO offers (id, workspace_id, owner_id, kind, item_id, name, audience, mark, version, revision, created_at, updated_at, body)
      VALUES (:id, :acme, :owner, 'recipe', :id, 'x', 'workspace', '', 1, 1, :now, :now, '{}')`, { id: randomUUID(), acme, owner: people.mem!.user.id, now })
    expect((await put('mem', randomUUID())).body.error!.code).toBe('too_many_offers')
    expect((await put('bia', randomUUID())).status).toBe(200)
  })

  it('count toward the same storage as shared notes', async () => {
    s.app.config.shareQuotaBytes = 3000
    const long = { ...template.text, context: 'x'.repeat(2000) }, id = randomUUID()
    expect((await put('mem', id, { text: long })).status).toBe(200)
    expect((await put('mem', randomUUID(), { itemId: 't2', text: long })).body.error!.code).toBe('quota_full')
    const share = (size: number) => s.api('POST', `/api/v1/workspaces/${acme}/shares`, people.mem!.token, { noteId: 'n1', title: 'T', doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(size) }] }] }, visibility: 'workspace' })
    expect((await share(1500)).body.error?.code).toBe('quota_full')
    await remove('mem', id)
    expect((await share(1500)).status).toBe(201)
  })

  it('stay apart from links: a rule that ends links leaves them', async () => {
    await put('mem', randomUUID())
    s.app.db.run('UPDATE offers SET updated_at = 1')
    expect((await s.api('PUT', `/api/v1/workspaces/${acme}/policy`, people.ana!.token, { publicLinks: false, transcripts: false, maxExpiryDays: 1, retentionDays: 1 })).status).toBeLessThan(300)
    expect(await list('bia')).toHaveLength(1)
  })
})

describe('the administration page', () => {
  async function as(email: string) {
    const b = s.browser()
    await b.post('/login', { email, password: PASSWORD })
    const csrf = await b.csrf()
    return { ...b, do: (path: string, fields: Record<string, string> = {}) => b.post(path, { csrf, ...fields }) }
  }
  it('says who offers what kind of text and to whom, not its name, and removes it', async () => {
    const id = randomUUID(), path = `/admin/${acme}/offers/${id}/remove`
    await put('mem', id, { name: 'Demissões', audience: 'groups', groups: [await group('bia')], text: { ...template.text, context: 'assunto reservado' } })
    const adm = await as('adm@example.com')
    for (const page of [(await adm.get(`/admin/${acme}?lang=pt-BR`)).text, (await adm.get(`${path}?lang=pt-BR`)).text]) {
      expect(page).toContain('Modelo de nota')
      expect(page).toContain('Grupos escolhidos')
      expect(page).not.toContain('Demissões')
      expect(page).not.toContain('reservado')
    }
    expect((await adm.get(`/admin/${acme}?lang=en`)).text).toContain('Offered a text to groups')
    // not from another workspace's page, by someone without the role, or without the form's token
    const eve = await as('eve@example.com'), mem = await as('mem@example.com')
    expect((await eve.get(`/admin/${other}/offers/${id}/remove`)).status).toBe(404)
    expect((await eve.do(`/admin/${other}/offers/${id}/remove`)).status).toBe(404)
    expect([403, 404]).toContain((await mem.do(path)).status)
    expect((await adm.post(path, {})).status).toBe(403)
    expect(await list('mem')).toHaveLength(1)
    expect((await adm.do(path)).status).toBe(303)
    expect(await list('mem')).toEqual([])
    expect((await adm.get(`/admin/${acme}?lang=pt-BR`)).text).toContain('Tirou um texto oferecido')
  })
})
