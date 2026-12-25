/** Bringing a CRM record up to date: asked, shown first, and never over what someone else wrote there. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markdownToDoc } from '@shared/doc'
import { htmlWords, markdownWords } from '@main/modules/connectors/format'
import hubspot from '@main/modules/connectors/providers/hubspot'
import pipedrive from '@main/modules/connectors/providers/pipedrive'
import agendor from '@main/modules/connectors/providers/agendor'
import ploomes from '@main/modules/connectors/providers/ploomes'
import { say } from '../../src/renderer/src/modules/connectors/reason'
import { setup, type Seen, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const connect = (provider: string, token: string) => w.api.connect({ provider, fields: provider === 'ploomes' ? { key: token } : { token } })
const edit = (text: string) => w.notes.update(w.noteId, { userDoc: markdownToDoc(text) })
const delivery = async (id: string) => (await w.api.delivery({ id }))!
const update = async (id: string) => {
  const shown = await w.api.updatePreview({ id })
  const { deliveryId } = await w.api.update({ id, previewHash: shown.hash, records: shown.records.filter((r) => r.state === 'will').map((r) => r.id) })
  await w.service.idle()
  return delivery(deliveryId)
}
const writes = () => w.server.seen.filter((r) => r.method === 'PATCH' || r.method === 'PUT')

const CRMS = [
  { id: 'hubspot', token: 'pat-teste', method: 'PATCH', words: (r: Seen) => r.json.properties.hs_note_body as string },
  { id: 'pipedrive', token: 'pd-teste', method: 'PUT', words: (r: Seen) => r.json.content as string },
  { id: 'attio', token: 'attio_teste', method: 'PATCH', words: (r: Seen) => r.json.data.content as string },
  { id: 'ploomes', token: 'pl-teste', method: 'PATCH', words: (r: Seen) => r.json.Content as string },
  { id: 'agendor', token: 'ag-teste', method: 'PUT', words: (r: Seen) => r.json.text as string },
]

describe.each(CRMS)('updating what was sent to $id', ({ id, token, method, words }) => {
  it('is offered once the note changed, shows both and rewrites the same record', async () => {
    const { connectionId } = await connect(id, token)
    const sent = await w.send(connectionId, 'note')
    expect(sent).toMatchObject({ status: 'done', updatable: false, isUpdate: false })
    edit('Cliente prefere sexta.')
    expect((await delivery(sent.id)).updatable).toBe(true)
    const shown = await w.api.updatePreview({ id: sent.id })
    expect(shown.records).toMatchObject([{ label: 'marina@cliente.com.br', state: 'will' }])
    expect(shown.records[0]!.current).toContain('Cliente prefere quinta.')
    expect(shown.next).toContain('Cliente prefere sexta.')
    expect(writes()).toEqual([])
    const done = await update(sent.id)
    expect(done).toMatchObject({ status: 'done', isUpdate: true, updatable: false })
    expect(writes()).toHaveLength(1)
    expect([writes()[0]!.method, words(writes()[0]!).includes('sexta')]).toEqual([method, true])
    // the newest send carries the record from here on
    expect((await delivery(sent.id)).updatable).toBe(false)
    edit('Cliente prefere segunda.')
    expect((await delivery(done.id)).updatable).toBe(true)
    expect((await update(done.id)).status).toBe('done')
  })
})

describe('never over someone else’s work', () => {
  /** The record as a colleague left it. */
  const colleague = () => { w.server.state.override = (r) => (r.method === 'GET' && /\/notes\//.test(r.path) ? { json: { id: 'n', properties: { hs_note_body: '<p>Liguei para a Marina.</p>' } } } : null) }

  it('leaves a changed record alone, and says so before and after', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    const before = await w.api.updatePreview({ id: sent.id })
    colleague()
    const shown = await w.api.updatePreview({ id: sent.id })
    expect(shown.records).toMatchObject([{ state: 'changed', current: 'Liguei para a Marina.' }])
    await expect(w.api.update({ id: sent.id, previewHash: shown.hash, records: [] })).rejects.toBeTruthy()
    // changed between the preview and the click: read again at the moment of writing
    const { deliveryId } = await w.api.update({ id: sent.id, previewHash: before.hash, records: before.records.map((r) => r.id) })
    await w.service.idle()
    expect(await delivery(deliveryId)).toMatchObject({ status: 'failed', errorCode: 'changed_there' })
    expect(writes()).toEqual([])
  })

  it('leaves a removed record removed', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    w.server.state.override = (r) => (/\/notes\//.test(r.path) ? { status: 404, json: {} } : null)
    expect((await w.api.updatePreview({ id: sent.id })).records).toMatchObject([{ state: 'gone', current: null }])
    expect(writes()).toEqual([])
  })
})

describe('a record in the Brazilian CRMs', () => {
  const sent = async (provider: string, token: string) => {
    const { connectionId } = await connect(provider, token)
    const done = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    return done
  }
  /** What the service now answers for the record, changed by `change`. */
  const changed = (change: (answer: any) => void, path: RegExp) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    w.server.state.override = (r) => {
      if (r.method !== 'GET' || !path.test(r.path)) return null
      const answer = apply(path.source.includes('tasks') ? agendor.fake : ploomes.fake, r) as { json: unknown }
      const copy = structuredClone(answer.json)
      change(copy)
      return { json: copy }
    }
  }

  it('is left alone in Ploomes when a colleague renamed it, and said to be gone when deleted', async () => {
    const done = await sent('ploomes', 'pl-teste')
    changed((a) => { a.value[0].Title = 'Ligar de novo' }, /InteractionRecords$/)
    expect(await states(done.id)).toEqual(['changed'])
    w.server.state.override = (r) => (r.path === '/InteractionRecords' ? { json: { value: [] } } : null)
    expect(await states(done.id)).toEqual(['gone'])
    expect(writes()).toEqual([])
  })

  it('keeps in Ploomes the date and type the record has there', async () => {
    const done = await sent('ploomes', 'pl-teste')
    const there = { Date: '2026-01-02T03:04:05Z', TypeId: 9, DealId: 77, Latitude: 0, Longitude: -46.6, EmailRecipients: 'ana@cliente.com.br', EmailSubject: 'Ata' }
    changed((a) => { Object.assign(a.value[0], there) }, /InteractionRecords$/)
    expect((await update(done.id)).status).toBe('done')
    expect(writes()[0]!.json).toMatchObject(there)
    const asked = w.server.seen.filter((r) => r.method === 'GET' && r.path === '/InteractionRecords').at(-1)!
    expect(asked.query.get('$select')).toBe('Id,ContactId,DealId,Date,TypeId,Title,Content,Latitude,Longitude,EmailRecipients,EmailSubject')
  })

  it('never writes on a record Ploomes hands over instead of the one asked for', async () => {
    const done = await sent('ploomes', 'pl-teste')
    changed((a) => { a.value[0].Id = 999 }, /InteractionRecords$/)
    expect(await states(done.id)).toEqual(['gone'])
    expect(writes()).toEqual([])
  })

  it('waits when Ploomes asks to, and goes on without writing a record twice', async () => {
    w.notes.setPeople(w.noteId, ['marina', 'rafael'].map((n) => ({ name: n, email: `${n}@cliente.com.br` })))
    const done = await sent('ploomes', 'pl-teste')
    let patches = 0
    w.server.state.override = (r) => (r.method === 'PATCH' && ++patches === 2 ? { status: 429, headers: { 'retry-after': '60' } } : null)
    const shown = await w.api.updatePreview({ id: done.id })
    const { deliveryId } = await w.api.update({ id: done.id, previewHash: shown.hash, records: shown.records.map((r) => r.id) })
    await w.service.idle()
    const waiting = await delivery(deliveryId)
    expect([waiting.status, waiting.errorCode]).toEqual(['queued', 'rate_limited'])
    w.clock.at = waiting.nextAttemptAt!
    w.service.pump(); await w.service.idle()
    expect((await delivery(deliveryId)).status).toBe('done')
    // the first record once, the second once refused and once written
    const [first, second] = shown.records.map((r) => `/InteractionRecords(${r.id})`)
    expect(writes().map((r) => r.path)).toEqual([first, second, second])
  })

  it('keeps in Agendor what the task has besides its text', async () => {
    const done = await sent('agendor', 'ag-teste')
    changed((a) => { Object.assign(a.data, { type: { name: 'Reunião' }, dueDate: '2026-02-01T10:00:00Z', assignedUsers: [{ id: 5 }], metrics: [{ id: 3 }, 4] }) }, /tasks\/\d+$/)
    expect((await update(done.id)).status).toBe('done')
    expect(writes()[0]!.json).toEqual({ text: expect.stringContaining('sexta'), type: 'REUNIAO', finished_date: expect.any(String), finished_by: 31, due_date: '2026-02-01T10:00:00Z', assigned_users: [5], metrics: [3, 4] })
  })

  it('is updated without a warning when nothing there would be lost', async () => {
    const task = await sent('agendor', 'ag-teste')
    changed((a) => { Object.assign(a.data, { type: 'E-mail', metrics: [{ id: 3, name: 'Visitas', value: null }, 4] }) }, /tasks\/\d+$/)
    expect(await loses(task.id)).toEqual([])
    const record = await sent('ploomes', 'pl-teste')
    expect(await loses(record.id)).toEqual([])
    changed((a) => { a.value[0].OtherProperties = [{ FieldKey: 'interaction_record_1', StringValue: null, IntegerValue: null }] }, /InteractionRecords$/)
    expect(await loses(record.id)).toEqual([])
  })

  it('warns that an Agendor task’s metrics may lose their values, by name, and is still updated', async () => {
    const done = await sent('agendor', 'ag-teste')
    changed((a) => { a.data.metrics = [{ id: 3, name: 'Visitas', value: 2 }, { id: 4, name: 'Propostas' }, { id: 5, value: 0 }, { id: 6, name: 'Ligações', value: '2' }, { id: 7, value: '' }] }, /tasks\/\d+$/)
    expect(await loses(done.id)).toEqual([{ what: 'metrics', names: ['Visitas', '#5', 'Ligações'] }])
    expect((await update(done.id)).status).toBe('done')
  })

  it('warns that an Agendor task may lose a type that an update does not take', async () => {
    const done = await sent('agendor', 'ag-teste')
    changed((a) => { a.data.type = { name: 'Almoço' } }, /tasks\/\d+$/)
    expect(await loses(done.id)).toEqual([{ what: 'type', names: ['Almoço'] }])
    expect((await update(done.id)).status).toBe('done')
    expect(writes()[0]!.json).not.toHaveProperty('type')
  })

  it('warns that a Ploomes record may lose its custom fields, asked for apart', async () => {
    const done = await sent('ploomes', 'pl-teste')
    const filled = (a: { value: object[] }) => { Object.assign(a.value[0]!, { OtherProperties: [{ FieldKey: 'interaction_record_1', StringValue: null, BoolValue: false }] }) }
    changed(filled, /InteractionRecords$/)
    expect(await loses(done.id)).toEqual([{ what: 'fields', names: [] }])
    expect(w.server.seen.at(-1)!.query.get('$expand')).toBe('OtherProperties')
    // a record that is left alone loses nothing
    changed((a) => { filled(a); a.value[0].Title = 'Ligar de novo' }, /InteractionRecords$/)
    expect(await loses(done.id)).toEqual([])
  })

  it('is updated all the same when Ploomes refuses to show the custom fields', async () => {
    const done = await sent('ploomes', 'pl-teste')
    w.server.state.override = (r) => (r.query?.get('$expand') ? { status: 400, json: {} } : null)
    expect(await loses(done.id)).toEqual([])
    expect((await update(done.id)).status).toBe('done')
  })

  it('does not take a passing failure for nothing to lose: the preview says so and can be read again', async () => {
    const done = await sent('ploomes', 'pl-teste')
    w.server.state.override = (r) => (r.query?.get('$expand') ? { status: 429, json: {} } : null)
    await expect(w.api.updatePreview({ id: done.id })).rejects.toMatchObject({ code: 'rate_limited' })
    w.server.state.override = null
    expect(await states(done.id)).toEqual(['will'])
  })

  it.each([[{}], [{ StringValue: 'x' }], ['x'], [[null, 'x', 3]]])('is still offered when Ploomes gives custom fields as %j', async (given) => {
    const done = await sent('ploomes', 'pl-teste')
    changed((a) => { a.value[0].OtherProperties = given }, /InteractionRecords$/)
    expect((await w.api.updatePreview({ id: done.id })).records).toMatchObject([{ state: 'will', loses: [] }])
  })

  it('is not offered when Ploomes does not say which record it made', async () => {
    const { connectionId } = await connect('ploomes', 'pl-teste')
    w.server.state.override = (r) => (r.method === 'POST' && r.path === '/InteractionRecords' ? { json: {} } : null)
    const done = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    expect([done.status, (await delivery(done.id)).updatable]).toEqual(['done', false])
  })
})

describe('when the answer is lost', () => {
  it('tries again without writing twice', async () => {
    const { connectionId } = await connect('pipedrive', 'pd-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    const shown = await w.api.updatePreview({ id: sent.id })
    // the write arrives and only its answer is lost
    let lose = true
    w.server.state.override = (r) => {
      if (r.method !== 'PUT' || !lose) return null
      lose = false
      return { status: 502, json: {} }
    }
    const { deliveryId } = await w.api.update({ id: sent.id, previewHash: shown.hash, records: shown.records.map((r) => r.id) })
    await w.service.idle()
    expect(await delivery(deliveryId)).toMatchObject({ status: 'queued' })
    w.clock.at += 60_000
    w.service.pump()
    await w.service.idle()
    expect(await delivery(deliveryId)).toMatchObject({ status: 'done' })
    expect(writes()).toHaveLength(2)
  })

  it('refuses a preview that the note no longer gives, and a second update of the same send', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    const shown = await w.api.updatePreview({ id: sent.id })
    const records = shown.records.map((r) => r.id)
    edit('Cliente prefere sábado.')
    await expect(w.api.update({ id: sent.id, previewHash: shown.hash, records })).rejects.toMatchObject({ code: 'preview_changed' })
    const again = await w.api.updatePreview({ id: sent.id })
    w.server.state.override = (r) => (r.method === 'PATCH' ? { status: 503, json: {} } : null)
    await w.api.update({ id: sent.id, previewHash: again.hash, records })
    await w.service.idle()
    await expect(w.api.update({ id: sent.id, previewHash: again.hash, records })).rejects.toMatchObject({ code: 'already_sending' })
  })
})

describe('when one record of several is refused', () => {
  it('still knows the one it did write as its own', async () => {
    w.notes.setPeople(w.noteId, [{ name: 'Marina Alves', email: 'marina@cliente.com.br' }, { name: 'Rafael Lima', email: 'rafael@cliente.com.br' }])
    const { connectionId } = await connect('pipedrive', 'pd-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    let puts = 0
    w.server.state.override = (r) => (r.method === 'PUT' && ++puts === 2 ? { status: 400, json: {} } : null)
    // one was written before the refusal, and that is said first
    expect(await update(sent.id)).toMatchObject({ status: 'failed', errorCode: 'stopped_partway', cause: { code: 'rejected' } })
    w.server.state.override = null
    edit('Cliente prefere segunda.')
    expect((await w.api.updatePreview({ id: sent.id })).records.map((r) => r.state)).toEqual(['will', 'will'])
  })
})

const two = () => w.notes.setPeople(w.noteId, [{ name: 'Marina Alves', email: 'marina@cliente.com.br' }, { name: 'Rafael Lima', email: 'rafael@cliente.com.br' }])
const loses = async (id: string) => (await w.api.updatePreview({ id })).records.flatMap((r) => r.loses)
const states = async (id: string) => (await w.api.updatePreview({ id })).records.map((r) => r.state)
/** The stand-in takes the request, whatever answer the test then gives. */
const apply = (fake: typeof hubspot.fake, r: Seen) => fake({ method: r.method, url: new URL(`https://${r.host}${r.path}?${r.query ?? ''}`), headers: r.headers, body: r.body })

describe('what counts as this app’s own', () => {
  it('is read as each record is created, not when a later try ends the send', async () => {
    two()
    const { connectionId } = await connect('pipedrive', 'pd-teste')
    let posts = 0
    w.server.state.override = (r) => (r.method === 'POST' && r.path === '/api/v1/notes' && ++posts === 2 ? { status: 400, json: {} } : null)
    const failed = await w.send(connectionId, 'note')
    expect(failed.status).toBe('failed')
    // a colleague edits the first note before the person tries again
    const first = w.server.seen.find((r) => r.method === 'GET' && /\/api\/v1\/notes\//.test(r.path))!.path
    w.server.state.override = (r) => (r.method === 'GET' && r.path === first ? { json: { data: { content: '<p>Liguei.</p>' } } } : null)
    w.clock.at += 3_600_000
    await w.api.retry({ id: failed.id })
    await w.service.idle()
    expect((await delivery(failed.id)).status).toBe('done')
    edit('Cliente prefere sexta.')
    expect(await states(failed.id)).toEqual(['changed', 'will'])
  })

  it('includes what was written when only the reading back failed', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    w.server.state.override = (r) => (r.method === 'GET' && /\/notes\//.test(r.path) ? { status: 500, json: {} } : null)
    const sent = await w.send(connectionId, 'note')
    expect(sent.status).toBe('done')
    w.server.state.override = null
    edit('Cliente prefere sexta.')
    expect(await states(sent.id)).toEqual(['will'])
  })

  it('includes a write whose answer was lost, after the note changed again', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    w.server.state.override = (r) => {
      if (r.method !== 'PATCH') return null
      apply(hubspot.fake, r)
      return { status: 502, json: {} }
    }
    const lost = await update(sent.id)
    expect(lost.status).toBe('queued')
    w.server.state.override = null
    edit('Cliente prefere segunda.')
    w.clock.at += 60_000
    w.service.pump()
    await w.service.idle()
    expect((await delivery(lost.id)).status).toBe('failed')
    expect(await states(sent.id)).toEqual(['will'])
    expect((await update(sent.id)).status).toBe('done')
  })

  it('is not assumed when the answer carries no text', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    w.server.state.override = (r) => (r.method === 'GET' && /\/notes\//.test(r.path) ? { json: { id: 'n', properties: {} } } : null)
    expect((await w.api.updatePreview({ id: sent.id })).records).toMatchObject([{ state: 'unknown', current: null }])
  })
})

/** Someone made a word bold there: the same words, not the same record. */
const bolded = (provider: string, html: string) => {
  const body = html.replace('Cliente', '<strong>Cliente</strong>')
  return { json: provider === 'hubspot' ? { id: 'n', properties: { hs_note_body: body } } : { data: { content: body } } }
}
const sentBody = (provider: string, r: Seen): string => (provider === 'hubspot' ? r.json.properties.hs_note_body : r.json.content)
const reads = (r: Seen) => r.method === 'GET' && /\/notes\//.test(r.path)

describe.each([['hubspot', 'pat-teste', hubspot.fake], ['pipedrive', 'pd-teste', pipedrive.fake]] as const)('a write to %s whose result is not known', (provider, token, fake) => {
  it('is not taken for our own when the words match and the record does not', async () => {
    const { connectionId } = await connect(provider, token)
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    // the update arrives and only its answer is lost
    w.server.state.override = (r) => {
      if (r.method !== 'PATCH' && r.method !== 'PUT') return null
      apply(fake, r)
      return { status: 502, json: {} }
    }
    const lost = await update(sent.id)
    expect(lost.status).toBe('queued')
    const written = sentBody(provider, writes()[0]!)
    w.server.state.override = (r) => (reads(r) ? bolded(provider, written) : null)
    w.clock.at += 60_000
    w.service.pump()
    await w.service.idle()
    expect(await delivery(lost.id)).toMatchObject({ status: 'done', unclear: ['marina@cliente.com.br'], left: [], updatable: false })
    expect(writes()).toHaveLength(1)
    edit('Cliente prefere segunda.')
    expect((await delivery(lost.id)).updatable).toBe(false)
  })

  it('is taken for our own when exactly what was written is there', async () => {
    const { connectionId } = await connect(provider, token)
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    w.server.state.override = (r) => {
      if (r.method !== 'PATCH' && r.method !== 'PUT') return null
      apply(fake, r)
      return { status: 502, json: {} }
    }
    const lost = await update(sent.id)
    w.server.state.override = null
    w.clock.at += 60_000
    w.service.pump()
    await w.service.idle()
    expect(await delivery(lost.id)).toMatchObject({ status: 'done', unclear: [] })
    expect(writes()).toHaveLength(1)
    edit('Cliente prefere segunda.')
    expect(await states(lost.id)).toEqual(['will'])
  })

  it('leaves alone a new record it could not read back, once it differs', async () => {
    const { connectionId } = await connect(provider, token)
    w.server.state.override = (r) => (reads(r) ? { status: 500, json: {} } : null)
    const sent = await w.send(connectionId, 'note')
    expect(sent.status).toBe('done')
    const written = sentBody(provider, w.server.seen.find((r) => r.method === 'POST' && /\/notes$/.test(r.path))!)
    w.server.state.override = (r) => (reads(r) ? bolded(provider, written) : null)
    edit('Cliente prefere sexta.')
    const shown = await w.api.updatePreview({ id: sent.id })
    expect(shown.records.map((r) => r.state)).toEqual(['unknown'])
    await expect(w.api.update({ id: sent.id, previewHash: shown.hash, records: shown.records.map((r) => r.id) })).resolves.toBeTruthy()
    await w.service.idle()
    expect(writes()).toEqual([])
  })
})

describe('when the app closed while a contact was being written to', () => {
  it('names them', async () => {
    const { connectionId } = await connect('hubspot', 'pat-teste')
    w.server.state.override = (r) => (r.method === 'POST' && /\/notes$/.test(r.path) ? 'hang' : null)
    const sent = await w.send(connectionId, 'note')
    // as the row is left when the app closes before any answer: still marked as going
    w.t.host.db.run(`UPDATE deliveries SET status = 'sending' WHERE id = :id`, { id: sent.id })
    w.service.start()
    expect(await delivery(sent.id)).toMatchObject({ status: 'failed', errorCode: 'interrupted', errorMessage: 'marina@cliente.com.br' })
  })
})

describe('a record left with older text', () => {
  it('is named in the history, and the update stays offered', async () => {
    two()
    const { connectionId } = await connect('pipedrive', 'pd-teste')
    const sent = await w.send(connectionId, 'note')
    edit('Cliente prefere sexta.')
    const shown = await w.api.updatePreview({ id: sent.id })
    let other = ''
    // one of the two is changed there between the preview and the write
    w.server.state.override = (r) => {
      if (r.method !== 'GET' || !/\/api\/v1\/notes\//.test(r.path)) return null
      other ||= r.path
      return r.path === other ? { json: { data: { content: '<p>Liguei.</p>' } } } : null
    }
    const { deliveryId } = await w.api.update({ id: sent.id, previewHash: shown.hash, records: shown.records.map((r) => r.id) })
    await w.service.idle()
    expect(await delivery(deliveryId)).toMatchObject({ status: 'done', left: ['marina@cliente.com.br'], updatable: true })
  })
})

describe('what the preview shows', () => {
  it.each([['hubspot', 'pat-teste'], ['pipedrive', 'pd-teste']])('tells a corrected link in %s from the same text', async (provider, token) => {
    edit('[proposta](https://exemplo.com.br/v1)')
    const { connectionId } = await connect(provider, token)
    const sent = await w.send(connectionId, 'note')
    edit('[proposta](https://exemplo.com.br/v2)')
    const shown = await w.api.updatePreview({ id: sent.id })
    expect(shown.records[0]).toMatchObject({ state: 'will' })
    expect(shown.records[0]!.current).toContain('proposta (https://exemplo.com.br/v1)')
    expect(shown.next).toContain('proposta (https://exemplo.com.br/v2)')
  })

  it('warns where rewriting loses pictures', async () => {
    const attio = await connect('attio', 'attio_teste')
    const sent = await w.send(attio.connectionId, 'note')
    edit('Outra coisa.')
    expect(await loses(sent.id)).toEqual([{ what: 'pictures', names: [] }])
  })
})

describe('when the first contact’s answer is lost', () => {
  it.each([['hubspot', 'pat-teste'], ['pipedrive', 'pd-teste']])('names them for %s', async (provider, token) => {
    const { connectionId } = await connect(provider, token)
    w.server.state.override = (r) => (r.method === 'POST' && /\/notes$/.test(r.path) ? 'hang' : null)
    const failed = await w.send(connectionId, 'note')
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'uncertain', errorMessage: 'marina@cliente.com.br' })
    // and the screen says it
    expect(say((key) => (key === 'error.uncertain' ? 'Não dá para saber.' : key), failed.errorCode, failed.errorMessage)).toBe('Não dá para saber. marina@cliente.com.br')
  })
})

describe('what is not offered', () => {
  it('offers nothing where a record cannot be rewritten, or after the connection is gone', async () => {
    const { connectionId } = await w.api.connect({ provider: 'salesforce', fields: { clientId: 'cliente' } })
    const other = await w.send(connectionId, 'note')
    const crm = await connect('hubspot', 'pat-teste')
    const sent = await w.send(crm.connectionId, 'note')
    edit('Outra coisa.')
    expect((await delivery(other.id)).updatable).toBe(false)
    await expect(w.api.updatePreview({ id: other.id })).rejects.toMatchObject({ code: 'cannot_update' })
    await w.api.disconnect({ connectionId: crm.connectionId })
    expect((await delivery(sent.id)).updatable).toBe(false)
  })
})

describe('comparing by the words', () => {
  it('reads the same from HTML and from Markdown however a service writes them back', () => {
    expect(htmlWords('<p><strong>A &amp; B</strong><br>hoje</p><ul>\n<li>um</li><li>dois</li></ul>')).toBe('A & B\nhoje\num\ndois')
    expect(markdownWords('*hoje*\n\n## Fim\n\n* **um**\n* dois\\.')).toBe(markdownWords('_hoje_\n## Fim\n- um\n- dois.'))
  })
})
