import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { defineModule } from '@main/core/module'
import { providers } from '@main/modules/connectors/registry'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const parts = { summary: true, notes: true, transcript: false, people: true }
const connect = async (provider: string, fields: Record<string, string>) => (await w.api.connect({ provider, fields })).connectionId
const preview = async (connectionId: string, options: Record<string, string> = {}) => (await w.api.preview({ noteId: w.noteId, connectionId, action: 'note', options, include: parts })).text
const people = (...emails: string[]) => w.notes.setPeople(w.noteId, [{ name: 'Eu Mesmo', email: 'eu@exemplo.com.br', isMe: true }, ...emails.map((email, i) => ({ name: `Pessoa ${i}`, email }))])
const notes = () => w.server.seen.filter((r) => r.method === 'POST' && r.path.endsWith('/notes'))
const retry = async (id: string) => { await w.api.retry({ id }); await w.service.idle(); return (await w.api.delivery({ id }))! }
const later = async () => { w.clock.at += 7 * 3_600_000; w.service.pump(); await w.service.idle() }

const AFFINITY = { key: 'af-teste' }
const GREENHOUSE = { clientId: 'cliente-teste', clientSecret: 'gh-segredo' }
const places = (connectionId: string, noteId = w.noteId) => w.api.choices({ connectionId, action: 'note', option: 'on', noteId })
const candidates = (connectionId: string, query: string) => w.api.choices({ connectionId, action: 'note', option: 'candidate', query })
const readers = (connectionId: string) => w.api.choices({ connectionId, action: 'note', option: 'visibility' })

interface Service { id: string; fields: Record<string, string>; wrong: Record<string, string>; secrets: string[]; hosts: string[]; choose(connectionId: string): Promise<Record<string, string>> }
/** How to connect each service, and to choose a place the way the person does. */
const SERVICES: Service[] = [
  { id: 'affinity', fields: AFFINITY, wrong: { key: 'errado' }, secrets: ['af-teste'], hosts: ['api.affinity.co'],
    choose: async (c: string) => ({ on: (await places(c)).find((x) => x.label.startsWith('Pessoa: '))!.value }) },
  { id: 'greenhouse', fields: GREENHOUSE, wrong: { clientId: 'x', clientSecret: 'errado' }, secrets: ['gh-segredo', 'gh-acesso', Buffer.from('cliente-teste:gh-segredo').toString('base64')], hosts: ['auth.greenhouse.io', 'harvest.greenhouse.io'],
    choose: async (c: string) => ({ candidate: (await candidates(c, 'Ana'))[0]!.value, visibility: 'private' }) },
]

describe.each(SERVICES)('$id', ({ id, fields, wrong, secrets, hosts, choose }) => {
  it('asks nothing of the service for a preview, and writes one note', async () => {
    const c = await connect(id, fields)
    const before = w.server.seen.length
    await preview(c)
    expect(w.server.seen).toHaveLength(before)
    const options = await choose(c)
    expect(notes()).toHaveLength(0)
    expect((await w.send(c, 'note', options)).status).toBe('done')
    expect(notes()).toHaveLength(1)
  })

  it('sends the key only to its own hosts, and keeps it out of addresses, bodies, logs and what is stored', async () => {
    const said: unknown[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a) => { said.push(a) }))
    try {
      const c = await connect(id, fields)
      const options = await choose(c)
      w.server.state.override = (r) => (r.path.endsWith('/notes') ? { status: 400, text: `bad ${r.body} ${r.headers.authorization}` } : null)
      expect((await w.send(c, 'note', options)).errorMessage).toBe('HTTP 400')
      w.server.state.override = null
      await w.send(c, 'note', options)
    } finally { spies.forEach((s) => s.mockRestore()) }
    expect([...new Set(w.server.seen.map((r) => r.host))].sort()).toEqual(hosts)
    const open = [JSON.stringify(said), ...w.server.seen.map((r) => `${r.path}?${r.query}\n${r.body}`),
      JSON.stringify([w.t.host.db.all('SELECT * FROM deliveries'), w.t.host.db.all('SELECT * FROM connections'), await w.api.catalog(), await w.api.history({})])]
    for (const secret of secrets) for (const text of open) expect(text).not.toContain(secret)
  })

  it('refuses a wrong key', async () => {
    await expect(connect(id, wrong)).rejects.toMatchObject({ code: 'auth_expired' })
    expect(w.service.connected()).toEqual([])
  })

  it('does not send again by itself after a lost answer', async () => {
    const c = await connect(id, fields)
    const options = await choose(c)
    for (const answer of ['hang', 'cut', { status: 502 }, { status: 201, json: {} }] as const) {
      const before = notes().length
      w.server.state.override = (r) => (r.path.endsWith('/notes') ? answer : null)
      const lost = await w.send(c, 'note', options)
      expect([lost.status, lost.errorCode]).toEqual(['failed', 'uncertain'])
      expect(lost.cause?.code).not.toBe('internal')
      w.server.state.override = null
      await later()
      expect(notes()).toHaveLength(before + 1)
    }
    const [last] = await w.api.history({ limit: 1 })
    const count = notes().length
    expect((await retry(last!.id)).status).toBe('done')
    expect(notes()).toHaveLength(count + 1)
  })

  it('names where it writes before it writes', async () => {
    const c = await connect(id, fields)
    let written: string | undefined
    w.server.state.override = (r) => {
      if (r.path.endsWith('/notes')) written = w.t.host.db.get<{ progress: string }>('SELECT progress FROM deliveries')!.progress
      return null
    }
    await w.send(c, 'note', await choose(c))
    expect(JSON.parse(written!)).toEqual({ _pending: [id === 'affinity' ? 'marina@cliente.com.br' : 'candidate 501'] })
  })

  it('waits when asked to slow down, and then writes once', async () => {
    const c = await connect(id, fields)
    const options = await choose(c)
    w.server.state.override = (r) => (r.path.endsWith('/notes') ? { status: 429, headers: { 'retry-after': '20' } } : null)
    const d = await w.send(c, 'note', options)
    expect([d.status, d.errorCode]).toEqual(['queued', 'rate_limited'])
    w.server.state.override = null
    await later()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
  })

  it('sends only to what a search showed', async () => {
    const c = await connect(id, fields)
    const made: Record<string, string> = id === 'affinity' ? { on: JSON.stringify({ persons: [12], to: 'x@y.com' }) } : { candidate: '12', visibility: 'public' }
    await expect(preview(c, made)).rejects.toMatchObject({ code: 'choose_again' })
    await expect(w.api.send({ noteId: w.noteId, connectionId: c, action: 'note', options: made, include: parts, previewHash: 'x' })).rejects.toMatchObject({ code: 'choose_again' })
  })

  it('is not for automations, and the next note starts without a place', async () => {
    const c = await connect(id, fields)
    const options = await choose(c)
    expect(() => w.service.checkDestination({ connectionId: c, action: 'note', options: {}, include: parts })).toThrow(expect.objectContaining({ code: 'per_note' }))
    expect(() => w.service.checkDestination({ connectionId: c, action: 'note', options, include: parts })).toThrow(expect.objectContaining({ code: 'per_note' }))
    await w.send(c, 'note', options)
    expect((await w.api.lastDestination())!.options).toEqual(id === 'affinity' ? {} : { visibility: 'private' })
  })
})

describe('contract: affinity', () => {
  it('lists the people, the company and the opportunity its addresses found', async () => {
    const c = await connect('affinity', AFFINITY)
    people('marina@cliente.com.br', 'Rafael@cliente.com.br', 'ze@desconhecido.com.br')
    expect((await places(c)).map((p) => p.label)).toEqual([
      'Todas as pessoas: marina Demo (marina@cliente.com.br), rafael Demo (rafael@cliente.com.br)',
      'Pessoa: marina Demo (marina@cliente.com.br)', 'Pessoa: rafael Demo (rafael@cliente.com.br)',
      'Empresa: Cliente Demo (cliente.com.br)', 'Oportunidade: Projeto Aurora',
    ])
    expect(w.server.seen.filter((r) => r.path === '/persons').map((r) => Object.fromEntries(r.query))[0]).toEqual({ term: 'marina@cliente.com.br', with_opportunities: 'true' })
    // the search looks nobody up who is the person sending
    expect(w.server.seen.some((r) => r.query.get('term')?.includes('eu@exemplo'))).toBe(false)
  })

  it.each([
    ['Todas as pessoas', { persons: [{ id: 7 }, { id: 8 }] }], ['Empresa', { companies: [{ id: 70 }] }], ['Oportunidade', { opportunities: [{ id: 117 }] }],
  ])('writes one note on the choice shown: %s', async (kind, where) => {
    const c = await connect('affinity', AFFINITY)
    people('marina@cliente.com.br', 'rafael@cliente.com.br')
    const place = (await places(c)).find((p) => p.label.startsWith(kind))!
    const shown = await preview(c, { on: place.value })
    expect(shown.startsWith(`Onde anotar: ${place.label}\n\nEndereços procurados: marina@cliente.com.br, rafael@cliente.com.br\n\nKickoff Aurora\n`)).toBe(true)
    expect((await w.send(c, 'note', { on: place.value })).status).toBe('done')
    expect(notes()).toHaveLength(1)
    const { content, ...rest } = notes()[0]!.json
    expect(rest).toEqual({ type: 'entities', ...where })
    expect(content.html).toContain('<strong>março</strong>')
    expect(notes()[0]!.headers['x-affinity-api-version']).toBe('2026-09-17')
  })

  it('leaves colleagues out, and says when nobody is found', async () => {
    const c = await connect('affinity', AFFINITY)
    people('colega@empresa-demo.com.br', 'ze@desconhecido.com.br')
    expect(await places(c)).toEqual([])
    expect(w.server.seen.some((r) => r.path === '/organizations' && r.query.get('term') === 'empresa-demo.com.br')).toBe(false)
    people()
    await expect(places(c)).rejects.toMatchObject({ code: 'no_people' })
  })

  it('leaves out an opportunity the user may not see, and not the rest', async () => {
    const c = await connect('affinity', AFFINITY)
    w.server.state.override = (r) => (r.path.startsWith('/opportunities/') ? { status: 403 } : null)
    expect((await places(c)).map((p) => p.label.split(':')[0])).toEqual(['Pessoa', 'Empresa'])
    w.server.state.override = (r) => (r.path.startsWith('/opportunities/') ? { status: 500 } : null)
    await expect(places(c)).rejects.toMatchObject({ code: 'service_down' })
  })

  it('takes the directory everybody has only when the team has no entry of its own', async () => {
    const c = await connect('affinity', AFFINITY)
    const entry = (id: number, global: boolean) => ({ id, name: `N${id}`, domain: 'cliente.com.br', domains: [], global })
    const answer = (...organizations: object[]) => { w.server.state.override = (r) => (r.path === '/organizations' ? { json: { organizations } } : null) }
    const companies = async () => (await places(c)).flatMap((p) => (p.label.startsWith('Empresa') ? [p.label] : []))
    answer(entry(1, true), entry(2, false))
    expect(await companies()).toEqual(['Empresa: N2 (cliente.com.br)'])
    answer(entry(1, true))
    expect(await companies()).toEqual(['Empresa: N1 (cliente.com.br)'])
  })

  it('writes only the tags a note takes there, with everything still said', async () => {
    const c = await connect('affinity', AFFINITY)
    const md = ['# Título & cia', '> citado', '3. três', '4. quatro', '', '~~velho~~ `código` [site](https://exemplo.com.br/?a=1&b=2) [mal](javascript:alert)', '', '| A | B |', '| --- | --- |', '| um | <img src=x> |', '', '---', '', '```', 'linha 1', 'linha 2', '```', '', '- a', '  - b'].join('\n')
    const { markdownToDoc } = await import('@shared/doc')
    w.notes.update(w.noteId, { aiDoc: markdownToDoc(md), userDoc: null })
    const [place] = await places(c)
    // the stand-in refuses any other tag, as the service does
    expect((await w.send(c, 'note', { on: place!.value })).status).toBe('done')
    const { html } = notes()[0]!.json.content
    for (const said of ['Título &amp; cia', 'citado', '3. três', '4. quatro', 'velho', 'código', 'href="https://exemplo.com.br/?a=1&amp;b=2"', 'um | ', '---', 'linha 1<br>linha 2', '<ul><li>a<ul><li>b</li></ul></li></ul>']) expect(html).toContain(said)
    expect(html).not.toMatch(/javascript|<img/)
    // the tags https://developer.affinity.co/api-reference/2026-09-17/notes/create-a-note lists; no style, class or other attribute
    for (const [, tag, rest] of (html as string).matchAll(/<([a-z0-9]+)([^>]*)>/g)) {
      expect(['p', 'br', 'strong', 'em', 'u', 'ol', 'ul', 'li', 'span', 'a']).toContain(tag)
      expect(rest).toMatch(tag === 'a' ? /^ href="(https?:|mailto:)[^"]*"$/ : /^$/)
    }
  })

  it('keeps two users of one account apart', async () => {
    const first = await connect('affinity', AFFINITY)
    expect(await connect('affinity', AFFINITY)).toBe(first)
    w.server.state.override = (r) => (r.path === '/v2/auth/whoami' ? { json: { tenant: { id: 5, name: 'Empresa Demo' }, user: { id: 2 } } } : null)
    expect(await connect('affinity', { key: 'af-outra' })).not.toBe(first)
  })

  it('looks nobody up for a note in the trash or the sample one', async () => {
    const c = await connect('affinity', AFFINITY)
    const before = w.server.seen.length
    w.notes.trash([w.noteId])
    await expect(places(c)).rejects.toMatchObject({ code: 'note_trashed' })
    expect(w.server.seen).toHaveLength(before)
  })
})

describe('contract: greenhouse', () => {
  it('finds a candidate only by what the person typed', async () => {
    const c = await connect('greenhouse', GREENHOUSE)
    const before = w.server.seen.length
    // neither an empty search nor the note's people ever reach it
    expect(await candidates(c, '  ')).toEqual([])
    expect(await w.api.choices({ connectionId: c, action: 'note', option: 'candidate', noteId: w.noteId })).toEqual([])
    expect(w.server.seen).toHaveLength(before)
    expect(await candidates(c, ' Ana ')).toEqual([
      { value: '501', label: 'Ana Souza · Produtora, Estúdio Demo · ana@exemplo.com.br · #501' }, { value: '502', label: 'Ana Souza · #502' },
    ])
    const [search] = w.server.seen.filter((r) => r.path === '/v3/candidates/search' && r.query.has('search'))
    expect(Object.fromEntries(search!.query)).toMatchObject({ search: 'Ana', job_status: 'all' })
    expect(w.server.seen.some((r) => /marina/i.test(`${r.query}${r.body}`))).toBe(false)
    expect(await candidates(c, 'ninguém')).toEqual([])
  })

  it('writes a note on the candidate shown, for the readers shown', async () => {
    const c = await connect('greenhouse', { ...GREENHOUSE, userId: '4000123' })
    const { value } = (await candidates(c, 'Ana'))[1]!
    expect(await readers(c)).toEqual([
      { value: 'admin_only', label: 'Só administradores da vaga e do site' }, { value: 'private', label: 'Quem tem permissão de ver notas privadas' }, { value: 'public', label: 'Todos com acesso ao candidato' },
    ])
    const shown = await preview(c, { candidate: value, visibility: 'admin_only' })
    const head = 'Candidato: Ana Souza · #502\n\nQuem pode ler lá: Só administradores da vaga e do site\n\n'
    expect(shown.startsWith(`${head}Kickoff Aurora\n`)).toBe(true)
    expect((await w.send(c, 'note', { candidate: value, visibility: 'admin_only' })).status).toBe('done')
    expect(notes()[0]!.json).toEqual({ candidate_id: 502, note_type: 'NOTE', visibility: 'admin_only', body: shown.slice(head.length) })
    const tokens = w.server.seen.filter((r) => r.host === 'auth.greenhouse.io')
    expect(new Set(tokens.map((r) => r.body))).toEqual(new Set(['grant_type=client_credentials&sub=4000123']))
  })

  it('asks who can read it and for whom, with nothing filled in', async () => {
    const c = await connect('greenhouse', GREENHOUSE)
    await candidates(c, 'Ana')
    await expect(w.send(c, 'note', { candidate: '501' })).rejects.toMatchObject({ code: 'field_missing' })
    await expect(w.send(c, 'note', { visibility: 'private' })).rejects.toMatchObject({ code: 'field_missing' })
    await expect(w.send(c, 'note', { candidate: '501', visibility: 'todos' })).rejects.toMatchObject({ code: 'field_missing' })
    expect(notes()).toHaveLength(0)
  })

  it('does not take a lost token answer for a note that may have arrived', async () => {
    const c = await connect('greenhouse', GREENHOUSE)
    await candidates(c, 'Ana')
    w.server.state.override = (r) => (r.host === 'auth.greenhouse.io' ? 'hang' : null)
    const d = await w.send(c, 'note', { candidate: '501', visibility: 'private' })
    expect([d.status, d.errorCode]).toEqual(['queued', 'unreachable'])
    w.server.state.override = null
    await later()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    expect(notes()).toHaveLength(1)
  })

  it('takes a token answer that was cut short for one to ask again', async () => {
    const c = await connect('greenhouse', GREENHOUSE)
    await candidates(c, 'Ana')
    w.server.state.override = (r) => (r.host === 'auth.greenhouse.io' ? 'cut' : null)
    const d = await w.send(c, 'note', { candidate: '501', visibility: 'private' })
    expect([d.status, d.errorCode]).toEqual(['queued', 'unreachable'])
    w.server.state.override = null
    await later()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    expect(notes()).toHaveLength(1)
  })

  it('says when the user may not search, and refuses a user number that is not one', async () => {
    await expect(connect('greenhouse', { ...GREENHOUSE, userId: 'ana' })).rejects.toMatchObject({ code: 'field_missing' })
    w.server.state.override = (r) => (r.path === '/v3/candidates/search' ? { status: 403 } : null)
    await expect(connect('greenhouse', GREENHOUSE)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('gives the chat no search of the candidates, and keeps no name of one', async () => {
    const c = await connect('greenhouse', GREENHOUSE)
    expect(w.service.tools()).toEqual([])
    await candidates(c, 'Ana')
    await w.send(c, 'note', { candidate: '501', visibility: 'private' })
    expect(JSON.stringify([w.t.host.db.all('SELECT * FROM deliveries'), w.t.host.db.all('SELECT * FROM connections')])).not.toMatch(/Souza|ana@/)
  })
})

/**
 * The words and numbers below are copied from the services' documentation, not from the stand-ins, which could repeat a
 * mistake of the providers.
 */
describe('as documented: affinity', () => {
  // https://api-docs.affinity.co/, Person Resource: "external | 0", "internal | 1" (users of your team in Affinity)
  const EXTERNAL = 0, INTERNAL = 1
  const person = (id: number, type: number, email: string, opportunity_ids: number[] = []) => ({ id, type, first_name: `P${id}`, last_name: null, primary_email: email, emails: [email], opportunity_ids })
  const company = (id: number, domain: string) => ({ id, name: `N${id}`, domain, domains: [domain], global: false, opportunity_ids: [] })
  /** every address is a person there, and every domain a company */
  const answer = (types: Record<string, number>, opportunities: Record<number, string> = {}) => {
    w.server.state.override = (r) => {
      const term = r.query.get('term') ?? ''
      // https://developer.affinity.co/api-reference/2026-09-17/auth/get-current-user
      if (r.path === '/v2/auth/whoami') return { json: { tenant: { id: 5, name: 'Nossa', subdomain: 'nossa' }, user: { id: 1, firstName: 'Eu', lastName: null, emailAddress: 'eu@nossa.com.br' }, grant: { type: 'api-key', scopes: ['api'], createdAt: '2026-01-01T00:00:00Z' } } }
      if (r.path === '/persons') return { json: { persons: term in types ? [person(Object.keys(types).indexOf(term) + 1, types[term]!, term, Object.keys(opportunities).map(Number))] : [], next_page_token: null } }
      if (r.path === '/organizations') return { json: { organizations: [company(70 + term.length, term)], next_page_token: null } }
      const id = Number(/^\/opportunities\/(\d+)$/.exec(r.path)?.[1])
      return id ? { json: { id, name: opportunities[id], person_ids: [], organization_ids: [], list_entries: [] } } : null
    }
  }
  const labels = async (c: string) => (await places(c)).map((p) => p.label)

  it('offers the external person and not the internal one', async () => {
    answer({ 'cliente@cliente.com.br': EXTERNAL, 'colega@parceira.com.br': INTERNAL })
    const c = await connect('affinity', AFFINITY)
    people('cliente@cliente.com.br', 'colega@parceira.com.br')
    expect(await labels(c)).toEqual(['Pessoa: P1 (cliente@cliente.com.br)', 'Empresa: N84 (cliente.com.br)'])
  })

  it('offers neither the own company nor a mail provider as a company', async () => {
    answer({ 'alguem@gmail.com': EXTERNAL })
    const c = await connect('affinity', AFFINITY)
    // a colleague Affinity has no person for, a customer's personal address and one more of a provider
    people('novo@nossa.com.br', 'alguem@gmail.com', 'outra@uol.com.br')
    expect(await labels(c)).toEqual(['Pessoa: P1 (alguem@gmail.com)'])
    expect(w.server.seen.filter((r) => r.path === '/organizations')).toEqual([])
  })

  it('tells two opportunities of one name apart by their numbers', async () => {
    answer({ 'cliente@cliente.com.br': EXTERNAL }, { 11: 'Renovação', 12: 'Renovação', 13: 'Outra' })
    const c = await connect('affinity', AFFINITY)
    people('cliente@cliente.com.br')
    expect((await labels(c)).filter((l) => l.startsWith('Oportunidade'))).toEqual(['Oportunidade: Renovação (#11)', 'Oportunidade: Renovação (#12)', 'Oportunidade: Outra'])
  })
})

describe('as documented: greenhouse', () => {
  // https://harvestdocs.greenhouse.io/reference/get_v3-candidates-search
  const FIELDS = ['addresses', 'can_email', 'company', 'created_at', 'custom_fields', 'email_addresses', 'first_name', 'id', 'last_activity_at', 'last_name', 'linked_user_ids', 'phone_numbers', 'preferred_name', 'private', 'social_media_addresses', 'tags', 'time_zone', 'title', 'updated_at', 'website_addresses']

  it('asks for a token, searches and writes with the documented words', async () => {
    w.server.state.override = (r) => {
      // https://harvestdocs.greenhouse.io/docs/authentication
      if (r.host === 'auth.greenhouse.io') return { json: { token_type: 'Bearer', access_token: 'gh-acesso', expires_in: 3600 } }
      if (r.path === '/v3/candidates/search') return { json: [{ id: 9, first_name: 'Bia', last_name: 'Reis', preferred_name: null, title: null, company: null, email_addresses: [{ value: 'bia@exemplo.com', type: 'personal' }] }] }
      // https://harvestdocs.greenhouse.io/reference/post_v3-notes: 201, and the visibility is worded differently in the answer
      return r.path === '/v3/notes' ? { status: 201, json: { id: 1, candidate_id: 9, type: 'NOTE', visibility: 'privately_visible' } } : null
    }
    const c = await connect('greenhouse', GREENHOUSE)
    const [found] = await candidates(c, 'Bia')
    expect((await w.send(c, 'note', { candidate: found!.value, visibility: 'private' })).status).toBe('done')
    const token = w.server.seen.find((r) => r.host === 'auth.greenhouse.io')!
    expect([token.method, token.path, token.headers['content-type'], token.body]).toEqual(['POST', '/token', 'application/x-www-form-urlencoded', 'grant_type=client_credentials'])
    for (const { query } of w.server.seen.filter((r) => r.path === '/v3/candidates/search')) {
      expect([...query.keys()].filter((k) => !['search', 'job_status', 'per_page', 'fields'].includes(k))).toEqual([])
      expect(Number(query.get('per_page'))).toBeGreaterThanOrEqual(1)
      expect(Number(query.get('per_page'))).toBeLessThanOrEqual(100)
      expect(query.get('fields')!.split(',').filter((f) => !FIELDS.includes(f))).toEqual([])
    }
    expect((await readers(c)).map((o) => o.value)).toEqual(['admin_only', 'private', 'public'])
    expect(notes()[0]!.json).toMatchObject({ candidate_id: 9, note_type: 'NOTE', visibility: 'private' })
  })
})

it('both speak English when the app does', async () => {
  await w.dispose()
  w = await setup([defineModule({ id: 'language', settings: { 'app.language': z.string().default('en') }, setup() {} })])
  const affinity = await connect('affinity', AFFINITY), greenhouse = await connect('greenhouse', GREENHOUSE)
  expect((await places(affinity)).map((p) => p.label.split(':')[0])).toEqual(['Person', 'Company', 'Opportunity'])
  expect(await preview(affinity)).toMatch(/^Addresses looked up: marina@cliente\.com\.br\n\n/)
  await candidates(greenhouse, 'Ana')
  expect((await readers(greenhouse))[1]!.label).toBe('Users allowed to see private notes')
  expect(await preview(greenhouse, { candidate: '502', visibility: 'private' })).toMatch(/^Candidate: Ana Souza · #502\n\nWho can read it there: Users allowed to see private notes\n\n/)
})

it('an option that is searched belongs to one note and has to be chosen', () => {
  const searched = providers.flatMap((p) => p.actions.flatMap((a) => (a.options ?? []).filter((o) => o.search)))
  expect(searched.length).toBeGreaterThan(1)
  for (const o of searched) expect([o.type, o.perNote, !!o.optional, !!o.choices]).toEqual(['choice', true, false, true])
})
