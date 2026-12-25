import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markdownToDoc } from '@shared/doc'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const include = { summary: true, notes: true, transcript: false, people: true }
const connect = async (provider: string, fields: Record<string, string>) => (await w.api.connect({ provider, fields })).connectionId
const preview = async (connectionId: string, action: string, options: Record<string, string> = {}, parts = include) => (await w.api.preview({ noteId: w.noteId, connectionId, action, options, include: parts })).text
const written = () => w.server.seen.filter((r) => r.method === 'POST')
const retry = async (id: string) => { await w.api.retry({ id }); await w.service.idle(); return (await w.api.delivery({ id }))! }
const later = async (ms: number) => { w.clock.at += ms; w.service.pump(); await w.service.idle() }
const START = Date.UTC(2026, 2, 10, 13, 0), END = START + 45 * 60_000
const took = (start: number | null, end: number | null) => w.t.host.db.run('UPDATE notes SET started_at = :start, ended_at = :end WHERE id = :id', { id: w.noteId, start, end })
/** The service makes it with this answer, which never gets back. */
const loseAnswer = () => { w.server.state.override = (r) => (r.method === 'POST' ? 'hang' : null) }

/** What each documentation page gives as its example, word for word where it matters. */
const GRAFANA = {
  org: { id: 1, name: 'Main Org.' },
  search: [{ id: 1, uid: 'cIBgcSjkk', orgId: 1, title: 'Production Overview', url: '/d/cIBgcSjkk/production-overview', type: 'dash-db', tags: ['prod'], isStarred: true, folderId: 2, folderUid: '000000163', folderTitle: 'Folder', folderUrl: '/dashboards/f/000000163/folder' }],
  created: { message: 'Annotation added', id: 1 },
  found: [{ id: 1124, dashboardUID: 'uGlb_lG7z', panelId: 2, userId: 1, userName: '', time: 1507266395000, timeEnd: 1507266395000, text: 'test', tags: ['tag1', 'tag2'], data: {} }],
}
const FEATUREBASE = {
  brands: { object: 'list', data: [{ object: 'brand', id: '607f1f77bcf86cd799439011', name: 'Other', isDefault: false }, { object: 'brand', id: '507f1f77bcf86cd799439011', name: 'Default Brand', isDefault: true, helpCenterId: '11' }], nextCursor: null },
  boards: [{ object: 'board', id: '507f1f77bcf86cd799439011', name: 'Feature Requests', access: { adminOnly: false, segments: [], allowedRoles: [], deniedRoles: [] }, postDefaults: { visibility: 'public' } }],
  gone: { error: { type: 'invalid_request_error', code: 'business_validation_error', message: 'An error occurred', status: 409 } },
}

describe('contract: grafana', () => {
  const fields = { url: 'https://empresa.grafana.net/?orgId=1', token: 'glsa_teste' }
  const documented = () => {
    w.server.state.override = (r) => (r.path === '/api/org/' ? { json: GRAFANA.org } : r.path === '/api/search' ? { json: GRAFANA.search }
      : r.method === 'POST' && r.path === '/api/annotations' ? { json: GRAFANA.created } : { status: 500, json: {} })
  }

  it('makes an organization annotation over the time of the meeting, as documented', async () => {
    documented()
    took(START, END)
    const id = await connect('grafana', fields)
    const d = await w.send(id, 'annotation')
    expect(d).toMatchObject({ status: 'done', account: 'Main Org. (empresa.grafana.net)', url: null })
    const [sent] = written()
    expect([sent!.host, sent!.path, sent!.headers.authorization]).toEqual(['empresa.grafana.net', '/api/annotations', 'Bearer glsa_teste'])
    expect(Object.keys(sent!.json)).toEqual(['time', 'timeEnd', 'tags', 'text'])
    expect(sent!.json).toMatchObject({ time: START, timeEnd: END, tags: ['acai', `acai-${d.id}`] })
    expect(w.server.seen.some((r) => `${r.path}?${r.query}${r.body}`.includes('glsa_'))).toBe(false)
    expect(JSON.stringify([w.t.host.db.all('SELECT * FROM deliveries'), w.t.host.db.all('SELECT * FROM connections')])).not.toContain('glsa_')
  })

  it('puts it on the dashboard chosen, and says who will see it', async () => {
    documented()
    const id = await connect('grafana', fields)
    const list = await w.api.choices({ connectionId: id, action: 'annotation', option: 'dashboard' })
    expect(list).toEqual([{ value: 'cIBgcSjkk', label: 'Folder / Production Overview' }])
    expect(Object.fromEntries(w.server.seen.find((r) => r.path === '/api/search')!.query)).toEqual({ type: 'dash-db', limit: '5000' })
    expect(await preview(id, 'annotation')).toContain('Visível na organização toda')
    expect(await preview(id, 'annotation', { dashboard: 'cIBgcSjkk' })).toContain('Visível para quem abre o dashboard escolhido.')
    expect(await w.send(id, 'annotation', { dashboard: 'cIBgcSjkk' })).toMatchObject({ status: 'done', url: 'https://empresa.grafana.net/d/cIBgcSjkk' })
    expect(written()[0]!.json.dashboardUID).toBe('cIBgcSjkk')
  })

  it('sends nothing when the dashboard is gone, since Grafana would show it to everyone', async () => {
    const id = await connect('grafana', fields)
    const gone = await w.send(id, 'annotation', { dashboard: 'apagado' })
    expect(gone).toMatchObject({ status: 'failed', errorCode: 'not_found' })
    expect(Object.fromEntries(w.server.seen.at(-1)!.query)).toEqual({ type: 'dash-db', dashboardUIDs: 'apagado' })
    // whatever the search answers, only the one chosen counts
    w.server.state.override = (r) => (r.path === '/api/search' ? { json: GRAFANA.search } : null)
    expect((await retry(gone.id)).status).toBe('failed')
    // not knowing is not a yes: it waits
    w.server.state.override = (r) => (r.path === '/api/search' ? { status: 503, json: {} } : null)
    expect((await retry(gone.id)).status).toBe('queued')
    expect(written()).toHaveLength(0)
  })

  it('shows all of what it writes, with nothing lost to HTML', async () => {
    took(START, null)
    w.notes.update(w.noteId, { title: 'Meta <b>5</b> & Cia', aiDoc: markdownToDoc('Latência a < b\n\n- Um\n- Dois') })
    const id = await connect('grafana', fields)
    const shown = await preview(id, 'annotation')
    expect(shown).toContain('Etiquetas: acai e uma referência deste envio\n\nMeta <b>5</b> & Cia\n10 de março de 2026')
    expect(shown).toContain('Latência a < b\n\n• Um\n• Dois')
    await w.send(id, 'annotation')
    const { text, ...rest } = written()[0]!.json
    expect(text).toContain('<strong>Meta &lt;b&gt;5&lt;/b&gt; &amp; Cia</strong><br>10 de março de 2026')
    expect(text).toContain('<p>Latência a &lt; b</p><ul><li>Um</li><li>Dois</li></ul>')
    // still without an end: a point and not a stretch of time
    expect(Object.keys(rest)).toEqual(['time', 'tags'])
  })

  it('uses the times of the event when nothing was recorded', async () => {
    w.t.host.db.run(`INSERT INTO events (id, account_id, calendar_id, title, starts_at, ends_at) VALUES ('e', 'a', 'c', 'Kickoff', :start, :end)`, { start: START, end: END })
    w.t.host.db.run(`UPDATE notes SET event_id = 'e', started_at = NULL, ended_at = NULL WHERE id = :id`, { id: w.noteId })
    await w.send(await connect('grafana', fields), 'annotation')
    expect(written()[0]!.json).toMatchObject({ time: START, timeEnd: END })
  })

  it.each([['the organization', {}], ['a dashboard', { dashboard: 'cIBgcSjkk' }]])('looks for a lost one by its tag in %s before making another', async (_, options: Record<string, string>) => {
    const id = await connect('grafana', fields)
    loseAnswer()
    const lost = await w.send(id, 'annotation', options)
    expect([lost.status, lost.errorCode]).toEqual(['failed', 'uncertain'])
    await later(7 * 3_600_000)
    expect(written()).toHaveLength(1)
    w.server.state.override = (r) => (r.method === 'GET' ? { json: GRAFANA.found } : null)
    // the same note again, and the lost send itself
    expect(await w.send(id, 'annotation', options)).toMatchObject({ status: 'failed', errorCode: 'already_there' })
    expect(await w.api.delivery({ id: lost.id })).toMatchObject({ status: 'done' })
    expect(written()).toHaveLength(1)
    const { query } = w.server.seen.filter((r) => r.path === '/api/annotations' && r.method === 'GET').at(-1)!
    expect(Object.fromEntries(query)).toEqual({ tags: `acai-${lost.id}`, limit: '1', ...(options.dashboard ? { dashboardUID: options.dashboard } : {}) })
  })

  it('makes it when the lost one is not there, and not when it cannot look', async () => {
    const id = await connect('grafana', fields)
    loseAnswer()
    const lost = await w.send(id, 'annotation')
    w.server.state.override = (r) => (r.method === 'GET' ? { status: 403, json: {} } : null)
    expect((await retry(lost.id)).status).toBe('failed')
    expect(written()).toHaveLength(1)
    w.server.state.override = (r) => (r.method === 'GET' ? { json: [] } : null)
    expect((await retry(lost.id)).status).toBe('done')
    expect(written()).toHaveLength(2)
  })

  it.each([['https://empresa.grafana.net/d/cIBgcSjkk/production-overview?orgId=1', '/api/org/'], ['https://empresa.grafana.net/dashboards', '/api/org/'],
    ['http://192.168.0.10/grafana/dashboards/f/000000163/folder', '/grafana/api/org/'], ['http://192.168.0.10/dashboards-antigos/', '/dashboards-antigos/api/org/']])('takes %s as copied from the browser', async (url, path) => {
    await connect('grafana', { ...fields, url })
    expect(w.server.seen.at(-1)!.path).toBe(path)
  })

  it('takes a server under a path, and keeps two servers apart', async () => {
    const own = await connect('grafana', { url: 'http://192.168.0.10/grafana/', token: 'glsa_a' })
    expect(w.server.seen.at(-1)).toMatchObject({ host: '192.168.0.10', path: '/grafana/api/org/' })
    expect(await connect('grafana', fields)).not.toBe(own)
    expect(await connect('grafana', { url: 'http://192.168.0.10/grafana', token: 'glsa_b' })).toBe(own)
    await expect(connect('grafana', { url: 'http://grafana.exemplo.com', token: 'glsa_a' })).rejects.toMatchObject({ code: 'bad_address' })
    await expect(connect('grafana', { ...fields, token: 'errado' })).rejects.toMatchObject({ code: 'auth_expired' })
  })

  it('cuts a very long note, and the preview shows where', async () => {
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('palavra '.repeat(3000)) })
    const id = await connect('grafana', fields)
    expect((await preview(id, 'annotation')).endsWith('…')).toBe(true)
    await w.send(id, 'annotation')
    expect(written()[0]!.json.text.length).toBeLessThan(11_000)
  })
})

describe('contract: featurebase', () => {
  const board = '507f1f77bcf86cd799439011'
  const link = async () => connect('featurebase', { key: 'sk_teste' })

  it('sends it as a call, hidden and waiting for approval, as documented', async () => {
    w.server.state.override = (r) => (r.path === '/v2/brands' ? { json: FEATUREBASE.brands } : r.path === '/v2/boards' ? { json: FEATUREBASE.boards } : null)
    const id = await link()
    expect(await w.api.choices({ connectionId: id, action: 'feedback', option: 'board' })).toEqual([{ value: board, label: 'Feature Requests' }])
    const shown = await preview(id, 'feedback', { board })
    expect(shown).toMatch(/^Autor: Açaí\. Chega oculto no portal e aguardando aprovação no Featurebase\.\n\nKickoff Aurora\n\n/)
    expect(shown).toContain('• Começar em março')
    const d = await w.send(id, 'feedback', { board })
    expect(d).toMatchObject({ status: 'done', account: 'Default Brand', url: expect.stringMatching(/^https:\/\//) })
    const [sent] = written()
    expect([sent!.host, sent!.path, sent!.headers.authorization, sent!.headers['featurebase-version']]).toEqual(['do.featurebase.app', '/v2/posts', 'Bearer sk_teste', '2026-09-03.pulsar'])
    const { content, ...rest } = sent!.json
    expect(rest).toEqual({ boardId: board, intakeMode: 'feedback', title: 'Kickoff Aurora', source: { channel: 'call', externalId: d.id, label: 'Açaí' }, portalHidden: true, inReview: true })
    expect(content).toContain('<li>Começar em <strong>março</strong></li>')
    expect(w.server.seen.some((r) => `${r.path}?${r.query}${r.body}`.includes('sk_teste'))).toBe(false)
    expect(JSON.stringify([w.t.host.db.all('SELECT * FROM deliveries'), w.t.host.db.all('SELECT * FROM connections')])).not.toContain('sk_teste')
  })

  it('asks for the board', async () => {
    await expect(w.send(await link(), 'feedback')).rejects.toMatchObject({ code: 'field_missing' })
    expect(written()).toHaveLength(0)
  })

  it('tries a lost one again with the same id, which gives back the first', async () => {
    const id = await link()
    loseAnswer()
    const lost = await w.send(id, 'feedback', { board })
    expect(lost.status).toBe('queued')
    // the documented answer to a repeat
    w.server.state.override = (r) => (r.method === 'POST' ? { status: 200, json: { object: 'post', id: '507f1f77bcf86cd799439011', postUrl: 'https://demo.featurebase.app/p/dark-mode', deduped: true } } : null)
    await later(60_000)
    expect(await w.api.delivery({ id: lost.id })).toMatchObject({ status: 'done', url: 'https://demo.featurebase.app/p/dark-mode' })
    expect(written().map((r) => r.json.source.externalId)).toEqual([lost.id, lost.id])
  })

  it('takes one that arrived and was filed there since as sent', async () => {
    const id = await link()
    loseAnswer()
    const lost = await w.send(id, 'feedback', { board })
    w.server.state.override = (r) => (r.method === 'POST' ? { status: 409, json: FEATUREBASE.gone } : null)
    await later(60_000)
    expect(await w.api.delivery({ id: lost.id })).toMatchObject({ status: 'done', url: null })
  })

  it('keeps within the documented limits', async () => {
    const id = await link()
    w.notes.update(w.noteId, { title: 'X' })
    await w.send(id, 'feedback', { board })
    w.notes.update(w.noteId, { title: 'Reunião '.repeat(100), aiDoc: markdownToDoc('palavra '.repeat(20_000)) })
    await w.send(id, 'feedback', { board })
    const [short, long] = written().map((r) => r.json)
    expect(short.title).toMatch(/^X \(.+\)$/)
    expect(long.title.length).toBeLessThanOrEqual(512)
    expect(long.title.length + long.content.replace(/<[^>]+>/g, '').length).toBeLessThanOrEqual(120_000)
  })

  it('refuses a wrong key and a board that is gone, and never keeps what an error repeats', async () => {
    await expect(connect('featurebase', { key: 'errado' })).rejects.toMatchObject({ code: 'auth_expired' })
    const id = await link()
    w.server.state.override = (r) => (r.method === 'POST' ? { status: 404, json: { error: { type: 'invalid_request_error', code: 'board_not_found', status: 404 } } } : null)
    expect(await w.send(id, 'feedback', { board })).toMatchObject({ status: 'failed', errorCode: 'not_found' })
    w.server.state.override = (r) => (r.method === 'POST' ? { status: 400, text: `bad ${r.body} ${r.headers.authorization}` } : null)
    expect((await w.send(id, 'feedback', { board })).errorMessage).toBe('HTTP 400')
  })
})
