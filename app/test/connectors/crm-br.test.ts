import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { automationsContract } from '@shared/contracts/automations'
import { lineHref } from '@shared/sources'
import { automationsModule } from '@main/modules/automations'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup([automationsModule()]) })
afterEach(() => w.dispose())
const all = { summary: true, notes: true, transcript: true, people: true }
const connect = async (provider: string, fields: Record<string, string>) => (await w.api.connect({ provider, fields })).connectionId
const preview = async (connectionId: string, include = { ...all, transcript: false }) => (await w.api.preview({ noteId: w.noteId, connectionId, action: 'note', options: {}, include })).text
const written = () => w.server.seen.filter((r) => r.method === 'POST')
const people = (...emails: string[]) => w.notes.setPeople(w.noteId, [{ name: 'Eu Mesmo', email: 'eu@exemplo.com.br', isMe: true }, ...emails.map((email, i) => ({ name: `Pessoa ${i}`, email }))])
const retry = async (id: string) => { await w.api.retry({ id }); await w.service.idle(); return (await w.api.delivery({ id }))! }

const SERVICES = [
  { id: 'ploomes', fields: { key: 'pl-teste' }, wrong: { key: 'errado' }, header: ['user-key', 'pl-teste'], text: 'Content', target: (r: { path: string; json: any }) => String(r.json.ContactId) },
  { id: 'agendor', fields: { token: 'ag-teste' }, wrong: { token: 'errado' }, header: ['authorization', 'Token ag-teste'], text: 'text', target: (r: { path: string; json: any }) => r.path.split('/')[3]! },
] as const

describe.each(SERVICES)('$id', ({ id, fields, wrong, header, text, target }) => {
  it('sends exactly the text shown, with the key only in its header', async () => {
    const connection = await connect(id, fields)
    const before = w.server.seen.length
    const shown = await preview(connection)
    expect(shown).toContain('marina@cliente.com.br\n\nKickoff Aurora\n')
    expect(shown).not.toContain('eu@exemplo')
    // nothing goes out for a preview
    expect(w.server.seen).toHaveLength(before)
    expect((await w.send(connection, 'note')).status).toBe('done')
    expect(written()).toHaveLength(1)
    expect(written()[0]!.json[text]).toBe(shown.slice(shown.indexOf('\n\n') + 2))
    expect(w.server.seen.every((r) => r.headers[header[0]] === header[1])).toBe(true)
    const key = Object.values(fields)[0]!
    expect(w.server.seen.some((r) => `${r.path}?${r.query}${r.body}`.includes(key))).toBe(false)
    expect(JSON.stringify([w.t.host.db.all('SELECT * FROM deliveries'), w.t.host.db.all('SELECT * FROM connections')])).not.toContain(key)
  })

  it('leaves out deleted and hidden lines and links into the app', async () => {
    const link = { type: 'text', text: '1:05', marks: [{ type: 'link', attrs: { href: lineHref(w.noteId, 's1') } }] }
    w.notes.update(w.noteId, { aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fechado. ' }, link] }] } })
    const line = `INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, redacted, hidden) VALUES (:id, :note, 'mic', 70000, 71000, :text, :redacted, :hidden)`
    w.t.host.db.run(line, { id: 's2', note: w.noteId, text: 'apagada', redacted: 1, hidden: 0 })
    w.t.host.db.run(line, { id: 's3', note: w.noteId, text: 'escondida', redacted: 0, hidden: 1 })
    expect((await w.send(await connect(id, fields), 'note', {}, all)).status).toBe('done')
    const sent = written()[0]!.body
    expect(sent).toContain('Fechado para março.')
    expect(sent).not.toMatch(/apagada|escondida|acai:/)
  })

  it('writes one record for each one found, and creates nobody', async () => {
    people('marina@cliente.com.br', 'ze@desconhecido.com.br', 'rafael@cliente.com.br', 'marina@outra.com.br')
    expect((await w.send(await connect(id, fields), 'note')).status).toBe('done')
    // the first and the last address are the same person there
    expect(written().map(target)).toEqual(['7', '8'])
  })

  it('says when nobody is known, writes nothing, and looks again on the next try', async () => {
    people('ze@desconhecido.com.br')
    const connection = await connect(id, fields)
    const failed = await w.send(connection, 'note')
    expect([failed.status, failed.errorCode, written().length]).toEqual(['failed', 'no_match', 0])
    w.server.state.override = (r) => (r.path === '/Contacts' ? { json: { value: [{ Id: 9, Email: 'ze@desconhecido.com.br' }] } }
      : r.path === '/v3/people' ? { json: { data: [{ id: 9, contact: { email: 'ze@desconhecido.com.br' } }] } } : null)
    expect((await retry(failed.id)).status).toBe('done')
    expect(written().map(target)).toEqual(['9'])
  })

  it('takes only the exact address, in any case, whatever the service answers', async () => {
    const connection = await connect(id, fields)
    const answer = (emails: string[]) => {
      w.server.state.override = (r) => (r.method !== 'GET' ? null : r.path === '/Contacts' ? { json: { value: emails.map((Email, i) => ({ Id: 20 + i, Email })) } }
        : { json: { data: r.path === '/v3/people' ? emails.map((email, i) => ({ id: 20 + i, contact: { email } })) : [] } })
    }
    answer(['marina@cliente.com.br.outra.com', 'outra@cliente.com.br'])
    expect((await w.send(connection, 'note')).errorCode).toBe('no_match')
    answer(['marina@cliente.com.br.outra.com', 'Marina@Cliente.com.br'])
    expect((await w.send(connection, 'note')).status).toBe('done')
    expect(written().map(target)).toEqual(['21'])
  })

  it('does not repeat what arrived, and does not guess after a lost answer', async () => {
    people('marina@cliente.com.br', 'rafael@cliente.com.br')
    const connection = await connect(id, fields)
    w.server.state.override = (r) => (r.method === 'POST' && target(r) === '8' ? 'hang' : null)
    const lost = await w.send(connection, 'note')
    expect([lost.status, lost.errorCode, lost.errorMessage]).toEqual(['failed', 'stopped_partway_unsure', 'marina@cliente.com.br, rafael@cliente.com.br (?)'])
    expect(written().map(target)).toEqual(['7', '8'])
    // nothing more goes by itself
    w.clock.at += 7 * 3_600_000
    w.service.pump(); await w.service.idle()
    expect(written()).toHaveLength(2)
    w.server.state.override = null
    expect((await retry(lost.id)).status).toBe('done')
    expect(written().map(target)).toEqual(['7', '8', '8'])
  })

  it('names who was written to when it stops partway, by the address in the meeting', async () => {
    // the second address is the same one there: the first stays its name
    people('marina@cliente.com.br', 'marina@outra.com.br', 'rafael@cliente.com.br')
    const connection = await connect(id, fields)
    w.server.state.override = (r) => (r.method === 'POST' && target(r) === '8' ? { status: 400 } : null)
    expect(await w.send(connection, 'note')).toMatchObject({ status: 'failed', errorCode: 'stopped_partway', errorMessage: 'marina@cliente.com.br' })
  })

  it('cannot be used by an automation that leaves people out, since it finds them by address', async () => {
    const connectionId = await connect(id, fields)
    const save = (include: typeof all) => w.t.client(automationsContract).save({ name: 'CRM', trigger: { kind: 'ready' }, destination: { connectionId, action: 'note', options: {}, include } })
    await expect(save({ ...all, people: false })).rejects.toMatchObject({ code: 'people_needed' })
    await save(all)
  })

  it('waits when asked to slow down, without writing twice', async () => {
    people('marina@cliente.com.br', 'rafael@cliente.com.br')
    const connection = await connect(id, fields)
    w.server.state.override = (r) => (r.method === 'POST' && target(r) === '8' ? { status: 429, json: {} } : null)
    const d = await w.send(connection, 'note')
    expect([d.status, d.errorCode]).toEqual(['queued', 'rate_limited'])
    w.server.state.override = null
    w.clock.at += 60_000
    w.service.pump(); await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    expect(written().map(target)).toEqual(['7', '8', '8'])
  })

  it('refuses a wrong key, and never keeps what an error repeats', async () => {
    await expect(connect(id, wrong)).rejects.toMatchObject({ code: 'auth_expired' })
    const connection = await connect(id, fields)
    w.server.state.override = (r) => (r.method === 'POST' ? { status: 400, text: `bad ${r.body} ${r.headers[header[0]]}` } : null)
    expect((await w.send(connection, 'note')).errorMessage).toBe('HTTP 400')
  })
})

describe('contract: ploomes', () => {
  it('writes an interaction record as documented', async () => {
    w.notes.update(w.noteId, { title: 'Reunião '.repeat(20).trim() })
    expect(await w.send(await connect('ploomes', { key: 'pl-teste' }), 'note')).toMatchObject({ status: 'done', account: 'Empresa Demo', url: null })
    const search = w.server.seen.find((r) => r.path === '/Contacts')!
    expect(Object.fromEntries(search.query)).toEqual({ $top: '10', $select: 'Id,Email', $orderby: 'Id asc', $filter: "Email eq 'marina@cliente.com.br'" })
    const [record] = written()
    expect([record!.host, record!.path, Object.keys(record!.json)]).toEqual(['public-api2.ploomes.com', '/InteractionRecords', ['ContactId', 'Date', 'Title', 'Content']])
    expect(record!.json.Title.length).toBeLessThanOrEqual(100)
    expect(record!.json.Content.startsWith(`${'Reunião '.repeat(20).trim()}\n`)).toBe(true)
    expect(record!.json.Date).toBe(new Date(w.notes.get(w.noteId).createdAt).toISOString())
  })
  it('keeps a quote in an address inside the search', async () => {
    people("d'avila@cliente.com.br")
    expect((await w.send(await connect('ploomes', { key: 'pl-teste' }), 'note')).status).toBe('done')
    expect(w.server.seen.find((r) => r.path === '/Contacts')!.query.get('$filter')).toBe("Email eq 'd''avila@cliente.com.br'")
  })
  it('takes 403 and 404 to a question as a key that is no longer known', async () => {
    const connection = await connect('ploomes', { key: 'pl-teste' })
    for (const status of [403, 404]) {
      w.server.state.override = (r) => (r.path === '/Contacts' ? { status } : null)
      expect((await w.send(connection, 'note')).errorCode).toBe('auth_expired')
    }
    expect(written()).toHaveLength(0)
  })
})

describe('contract: agendor', () => {
  it('records a finished meeting as documented', async () => {
    w.t.host.db.run('UPDATE notes SET started_at = 1700000000000, ended_at = 1700003600000 WHERE id = :id', { id: w.noteId })
    expect(await w.send(await connect('agendor', { token: 'ag-teste' }), 'note')).toMatchObject({ status: 'done', account: 'Você', url: 'https://web.agendor.com.br/demo/people/7' })
    const [task] = written()
    expect([task!.host, task!.path]).toEqual(['api.agendor.com.br', '/v3/people/7/tasks'])
    expect(task!.json).toEqual({ text: expect.any(String), type: 'REUNIAO', finished_date: new Date(1700003600000).toISOString(), finished_by: 31 })
  })
  it('records on the company when only it has the address', async () => {
    people('contato@cliente.com.br')
    expect((await w.send(await connect('agendor', { token: 'ag-teste' }), 'note')).status).toBe('done')
    expect(written().map((r) => r.path)).toEqual(['/v3/organizations/70/tasks'])
  })
  it('takes the oldest of several, whatever their order, so a second try finds the same one', async () => {
    const connection = await connect('agendor', { token: 'ag-teste' })
    w.server.state.override = (r) => (r.path === '/v3/people' ? { json: { data: [40, 12, 33].map((id) => ({ id, contact: { email: 'marina@cliente.com.br' } })) } } : null)
    expect((await w.send(connection, 'note')).status).toBe('done')
    expect(written().map((r) => r.path)).toEqual(['/v3/people/12/tasks'])
  })
  it('keeps two users of one account apart', async () => {
    const first = await connect('agendor', { token: 'ag-um' })
    w.server.state.override = (r) => (r.path === '/v3/users/me' ? { json: { data: { id: 32, accountId: 900, name: 'Colega' } } } : null)
    expect(await connect('agendor', { token: 'ag-dois' })).not.toBe(first)
  })
  it('opens only a page of its own, and does not take an empty answer for a record', async () => {
    const connection = await connect('agendor', { token: 'ag-teste' })
    w.server.state.override = (r) => (r.path === '/v3/people' ? { json: { data: [{ id: 7, email: 'marina@cliente.com.br', _webUrl: 'https://agendor.com.br.exemplo.com/7' }] } } : null)
    expect(await w.send(connection, 'note')).toMatchObject({ status: 'done', url: null })
    w.server.state.override = (r) => (r.method === 'POST' ? { status: 201, json: {} } : null)
    expect((await w.send(connection, 'note')).errorCode).toBe('uncertain')
  })
  it('lets the chat look people up by name', async () => {
    await connect('agendor', { token: 'ag-teste' })
    const tool = w.service.tools().find((t) => t.name === 'search_agendor')!
    expect(JSON.parse(await tool.run({ query: 'Marina' }, {} as never) as string)).toEqual([{ title: 'Marina Demo', url: 'https://web.agendor.com.br/sistema/pessoas/7', text: 'demo@cliente.com.br' }])
  })
})
