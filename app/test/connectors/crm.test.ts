import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const connect = (provider: string, fields: Record<string, string>) => w.api.connect({ provider, fields })
const include = { summary: true, notes: true, transcript: false, people: true }
const preview = async (connectionId: string, action: string, options: Record<string, string> = {}) =>
  (await w.api.preview({ noteId: w.noteId, connectionId, action, options, include })).text
const sent = (path: string) => w.server.seen.filter((r) => r.path === path)
/** Nobody in the meeting is a contact there. */
const strangers = () => w.notes.setPeople(w.noteId, [{ name: 'Zé', email: 'ze@desconhecido.com.br' }])

describe('contract: hubspot', () => {
  it('notes the meeting on the contacts it finds by address', async () => {
    const { connectionId, account } = await connect('hubspot', { token: 'pat-teste' })
    expect(account).toBe('HubSpot 123456')
    const shown = await preview(connectionId, 'note')
    expect(shown).toMatch(/^Contatos procurados: marina@cliente\.com\.br\n\n# Kickoff Aurora/)
    expect(shown).not.toContain('eu@exemplo')
    const d = await w.send(connectionId, 'note')
    expect([d.status, d.url]).toEqual(['done', 'https://app.hubspot.com/contacts/123456/record/0-1/c-marina'])
    const [note] = sent('/crm/v3/objects/notes')
    expect(note!.json.properties.hs_note_body).toContain('<strong>março</strong>')
    expect(note!.json.associations).toEqual([{ to: { id: 'c-marina' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }] }])
  })
  it('says when nobody is a contact, and writes nothing', async () => {
    const { connectionId } = await connect('hubspot', { token: 'pat-teste' })
    strangers()
    expect(await w.send(connectionId, 'note')).toMatchObject({ status: 'failed', errorCode: 'no_match' })
    expect(sent('/crm/v3/objects/notes')).toHaveLength(0)
    await expect(connect('hubspot', { token: 'errado' })).rejects.toMatchObject({ code: 'auth_expired' })
  })
})

describe('people a CRM does not know yet', () => {
  it.each([['hubspot', 'pat-teste'], ['attio', 'attio_teste'], ['pipedrive', 'pd-teste']])('are looked up again when %s is tried again', async (provider, token) => {
    const { connectionId } = await connect(provider, { token })
    w.server.state.override = (r) => (/search/.test(r.path) || /query/.test(r.path) ? { json: { results: [], data: [], items: [], success: true } } : null)
    if (provider === 'pipedrive') w.server.state.override = (r) => (/persons\/search/.test(r.path) ? { json: { success: true, data: { items: [] } } } : null)
    const failed = await w.send(connectionId, 'note')
    expect(failed.errorCode).toBe('no_match')
    w.server.state.override = null
    await w.api.retry({ id: failed.id })
    await w.service.idle()
    expect((await w.api.delivery({ id: failed.id }))!.status).toBe('done')
  })
  it('says in the preview how many are not looked up', async () => {
    const { connectionId } = await connect('hubspot', { token: 'pat-teste' })
    w.notes.setPeople(w.noteId, Array.from({ length: 33 }, (_, i) => ({ name: `Pessoa ${i}`, email: `p${i}@cliente.com.br` })))
    expect(await preview(connectionId, 'note')).toContain('(+3 não procurados)')
  })
})

describe('contract: attio', () => {
  it('notes the meeting on each person', async () => {
    const { connectionId, account } = await connect('attio', { token: 'attio_teste' })
    expect(account).toBe('Empresa Demo')
    expect(await preview(connectionId, 'note')).toContain('Contatos procurados: marina@cliente.com.br')
    expect((await w.send(connectionId, 'note')).status).toBe('done')
    expect(sent('/v2/notes')[0]!.json.data).toMatchObject({ parent_object: 'people', parent_record_id: 'r-marina', title: 'Kickoff Aurora', format: 'markdown' })
    await expect(connect('attio', { token: 'errado' })).rejects.toMatchObject({ code: 'auth_expired' })
  })
})

describe('contract: pipedrive', () => {
  it('keeps the token in a header and notes the meeting on the person', async () => {
    const { connectionId } = await connect('pipedrive', { token: 'pd-teste' })
    expect((await w.send(connectionId, 'note')).url).toBe('https://empresa-demo.pipedrive.com/person/7')
    const [note] = sent('/api/v1/notes')
    expect([note!.host, note!.json.person_id, note!.headers['x-api-token']]).toEqual(['empresa-demo.pipedrive.com', 7, 'pd-teste'])
    expect(w.server.seen.every((r) => !r.query.has('api_token'))).toBe(true)
  })
})

describe('contract: salesforce', () => {
  it('creates one note and links it to the contacts', async () => {
    const { connectionId } = await connect('salesforce', { clientId: 'cliente' })
    expect((await w.send(connectionId, 'note')).status).toBe('done')
    const query = w.server.seen.find((r) => r.path.endsWith('/query'))!
    expect(query.query.get('q')).toBe("SELECT Id, Email FROM Contact WHERE Email IN ('marina@cliente.com.br') LIMIT 50")
    const [note] = sent('/services/data/v62.0/sobjects/ContentNote')
    expect(Buffer.from(note!.json.Content, 'base64').toString('utf8')).toContain('<strong>março</strong>')
    expect(sent('/services/data/v62.0/sobjects/ContentDocumentLink')[0]!.json).toMatchObject({ ContentDocumentId: '069DEMO', LinkedEntityId: '003DEMO' })
  })
})

describe('contract: rdstation', () => {
  it('notes the meeting on the chosen deal', async () => {
    const { connectionId } = await connect('rdstation', { token: 'rd-teste' })
    expect(await w.api.choices({ connectionId, action: 'note', option: 'deal' })).toEqual([{ value: 'd-1', label: 'Projeto Aurora' }])
    const shown = await preview(connectionId, 'note', { deal: 'd-1' })
    expect((await w.send(connectionId, 'note', { deal: 'd-1' })).status).toBe('done')
    expect(shown.startsWith('Negociação: Projeto Aurora\n\n')).toBe(true)
    expect(sent('/api/v1/activities')[0]!.json.activity).toEqual({ deal_id: 'd-1', user_id: 'u-1', text: shown.replace('Negociação: Projeto Aurora\n\n', '') })
    // the next note must not start on this one's deal
    expect((await w.api.lastDestination())!.options).toEqual({})
    // the token travels in the address: it must not be kept with the delivery
    expect(JSON.stringify(w.t.host.db.all('SELECT * FROM deliveries'))).not.toContain('rd-teste')
  })
  it('never keeps the address an error page repeats', async () => {
    const { connectionId } = await connect('rdstation', { token: 'rd-teste' })
    await w.api.choices({ connectionId, action: 'note', option: 'deal' })
    w.server.state.override = (r) => (r.path === '/api/v1/activities' ? { status: 400, text: `bad request ${r.path}?${r.query}` } : null)
    expect((await w.send(connectionId, 'note', { deal: 'd-1' })).errorMessage).toBe('HTTP 400')
    w.server.state.override = (r) => ({ status: 422, json: { error: `${r.query}`, code: `${r.query}` } })
    await expect(connect('rdstation', { token: 'rd-outro' })).rejects.not.toThrow(/rd-outro/)
    expect(JSON.stringify(w.t.host.db.all('SELECT * FROM deliveries'))).not.toContain('rd-teste')
  })
  it('lists deals past the first page', async () => {
    const { connectionId } = await connect('rdstation', { token: 'rd-teste' })
    w.server.state.override = (r) => (r.path === '/api/v1/deals' ? { json: { has_more: r.query.get('page') === '1', deals: [{ _id: `d-${r.query.get('page')}`, name: `Negócio ${r.query.get('page')}` }] } } : null)
    expect((await w.api.choices({ connectionId, action: 'note', option: 'deal' })).map((c) => c.value)).toEqual(['d-1', 'd-2'])
  })
})
