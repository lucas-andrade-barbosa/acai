/** A rule that brings what it created up to date when the note changes: off unless asked, after a quiet while, and never over someone else's work. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { automationsContract } from '@shared/contracts/automations'
import { includeSchema, type Include } from '@shared/contracts/connectors'
import { notesContract } from '@shared/contracts/notes'
import { markdownToDoc } from '@shared/doc'
import { automationsModule } from '@main/modules/automations'
import { UPDATE_QUIET } from '@main/modules/connectors/service'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup([automationsModule({ gatherMs: 0 })]) })
afterEach(() => w.dispose())

const api = () => w.t.client(automationsContract)
const notes = () => w.t.client(notesContract)
const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 4)); await w.service.idle() } }
const later = async (ms = UPDATE_QUIET) => { w.clock.at += ms; w.service.pump(); await settle() }
const write = async (text: string, field: 'userDoc' | 'aiDoc' = 'userDoc') => { await notes()[field === 'userDoc' ? 'setUserDoc' : 'setAiDoc']({ id: w.noteId, doc: markdownToDoc(text) }); await settle() }
const writes = () => w.server.seen.filter((r) => r.method === 'PATCH')
const creations = () => w.server.seen.filter((r) => r.method === 'POST' && /\/notes$/.test(r.path))
const body = () => writes().at(-1)!.json.properties.hs_note_body as string
const history = () => w.api.history({})

/** A rule on a folder that sends to HubSpot, and the meeting filed there. */
async function filed({ followEdits, include = {} }: { followEdits?: boolean; include?: Partial<Include> } = {}) {
  const { connectionId } = await w.api.connect({ provider: 'hubspot', fields: { token: 'pat-teste' } })
  const folder = await notes().saveFolder({ name: 'Vendas' })
  const rule = { name: 'Para o CRM', trigger: { kind: 'folder' as const, targetId: folder.id }, destination: { connectionId, action: 'note', options: {}, include: includeSchema.parse(include) }, ...(followEdits === undefined ? {} : { followEdits }) }
  const { id } = await api().save(rule)
  await api().setEnabled({ id, enabled: true })
  await notes().addToFolder({ ids: [w.noteId], folderId: folder.id })
  await settle()
  expect(creations()).toHaveLength(1)
  return { id, rule, folderId: folder.id }
}

describe('a rule that follows the note', () => {
  it('is off unless asked for', async () => {
    await filed()
    expect(await api().list()).toMatchObject([{ followEdits: false }])
    await write('Cliente prefere sexta.')
    await later()
    expect([writes().length, (await history()).length]).toEqual([0, 1])
  })

  it('waits until editing stops, then rewrites the same record once', async () => {
    await filed({ followEdits: true })
    await write('Cliente prefere sexta.')
    await later(UPDATE_QUIET - 1000)
    await write('Cliente prefere segunda.')
    await later(UPDATE_QUIET - 1000)
    expect(writes()).toHaveLength(0)
    await later(1000)
    expect([writes().length, creations().length]).toEqual([1, 1])
    expect(body()).toContain('segunda')
    expect((await history())[0]).toMatchObject({ status: 'done', isUpdate: true })
    // and again, over the update
    await write('## Decisões\n\n- Começar em abril', 'aiDoc')
    await later()
    expect([writes().length, creations().length]).toEqual([2, 1])
    expect(body()).toContain('abril')
  })

  it('sends nothing when what would be sent is what is there', async () => {
    await filed({ followEdits: true })
    await write('Cliente prefere sexta.')
    await write('Cliente prefere quinta.')
    await later()
    expect([writes().length, (await history()).length]).toEqual([0, 1])
  })

  it('never sends the person’s own notes when the rule does not include them', async () => {
    await filed({ followEdits: true, include: { notes: false } })
    await write('Segredo meu.')
    await later()
    expect([writes().length, (await history()).length]).toEqual([0, 1])
    await write('## Decisões\n\n- Começar em abril', 'aiDoc')
    await later()
    expect(body()).toContain('abril')
    expect(w.server.seen.every((r) => !r.body.includes('Segredo'))).toBe(true)
  })

  it('leaves what someone else changed there, and shows the failure in the queue', async () => {
    await filed({ followEdits: true })
    w.server.state.override = (r) => (r.method === 'GET' && /\/notes\//.test(r.path) ? { json: { id: 'n', properties: { hs_note_body: '<p>Liguei para a Marina.</p>' } } } : null)
    await write('Cliente prefere sexta.')
    await later()
    expect(writes()).toHaveLength(0)
    expect((await history())[0]).toMatchObject({ status: 'failed', errorCode: 'changed_there', isUpdate: true })
  })

  it('drops what was waiting when the rule is switched off, or the note leaves the folder', async () => {
    const { id, folderId } = await filed({ followEdits: true })
    await write('Cliente prefere sexta.')
    await api().setEnabled({ id, enabled: false })
    await later()
    expect([writes().length, (await history())[0]!.status]).toEqual([0, 'cancelled'])
    await api().setEnabled({ id, enabled: true })
    await write('Cliente prefere segunda.')
    await notes().removeFromFolder({ ids: [w.noteId], folderId })
    await later()
    expect(writes()).toHaveLength(0)
  })

  it('rewrites nothing that would take something added there, and says why', async () => {
    const { connectionId } = await w.api.connect({ provider: 'ploomes', fields: { key: 'pl-teste' } })
    const folder = await notes().saveFolder({ name: 'Vendas' })
    const { id } = await api().save({ name: 'Para o CRM', trigger: { kind: 'folder', targetId: folder.id }, destination: { connectionId, action: 'note', options: {}, include: includeSchema.parse({}) }, followEdits: true })
    await api().setEnabled({ id, enabled: true })
    await notes().addToFolder({ ids: [w.noteId], folderId: folder.id })
    await settle()
    w.server.state.override = (r) => {
      if (r.method !== 'GET' || r.path !== '/InteractionRecords' || r.query.get('$expand') !== 'OtherProperties') return null
      return { json: { value: [{ Id: Number(/\d+/.exec(r.query.get('$filter')!)![0]), OtherProperties: [{ FieldKey: 'interaction_record_1', StringValue: 'x' }] }] } }
    }
    await write('Cliente prefere sexta.')
    await later()
    expect(writes()).toHaveLength(0)
    expect((await history())[0]).toMatchObject({ status: 'failed', errorCode: 'would_lose', isUpdate: true })
  })

  it('is not offered where a rewrite could always take something away', async () => {
    const { connectionId } = await w.api.connect({ provider: 'attio', fields: { token: 'attio_teste' } })
    expect((await w.api.catalog()).find((p) => p.id === 'attio')!.actions.map((a) => a.updates)).toEqual([false])
    const folder = await notes().saveFolder({ name: 'Vendas' })
    const rule = { name: 'Para o CRM', trigger: { kind: 'folder' as const, targetId: folder.id }, destination: { connectionId, action: 'note', options: {}, include: includeSchema.parse({}) } }
    await expect(api().save({ ...rule, followEdits: true })).rejects.toMatchObject({ code: 'cannot_update' })
    await expect(api().save(rule)).resolves.toMatchObject({ id: expect.any(String) })
  })

  it('goes once the summary it waited for is there', async () => {
    await write('## Decisões\n\n- Começar em março', 'aiDoc')
    await filed({ followEdits: true })
    await write('Cliente prefere sexta.')
    await write('', 'aiDoc')
    await later()
    expect([writes().length, (await history())[0]!.waiting]).toEqual([0, 'summary'])
    await write('## Decisões\n\n- Começar em abril', 'aiDoc')
    await later()
    expect([writes().length, (await history())[0]!.status]).toEqual([1, 'done'])
    expect(body()).toContain('abril')
  })

  it('does not send an unfinished edit when a try has failed', async () => {
    await filed({ followEdits: true })
    let down = true
    w.server.state.override = (r) => (down && r.method === 'PATCH' ? { status: 503, json: {} } : null)
    await write('Cliente prefere sexta.')
    await later()
    expect(writes()).toHaveLength(1)
    down = false
    await write('Cliente pref')
    await later(5000)
    await later(60_000)
    expect(writes()).toHaveLength(1)
    await write('Cliente prefere segunda.')
    await later()
    expect(writes()).toHaveLength(2)
    expect(body()).toContain('segunda')
    expect((await history()).map((d) => d.status)).toEqual(['done', 'done'])
  })

  it('lets a change made while a try was failing take its place', async () => {
    await filed({ followEdits: true })
    let fail = true
    w.server.state.override = (r) => {
      if (r.method !== 'PATCH' || !fail) return null
      fail = false
      w.notes.update(w.noteId, { userDoc: markdownToDoc('Cliente prefere segunda.') })
      w.t.host.bus.emit('note.edited', { id: w.noteId, fields: ['userDoc'] })
      return { status: 503, json: {} }
    }
    await write('Cliente prefere sexta.')
    await later()
    await later()
    await later()
    expect(body()).toContain('segunda')
    expect((await history()).map((d) => d.status)).toEqual(['done', 'done'])
  })

  for (const [then, expected] of [['Cliente prefere segunda.', 'segunda'], ['', 'quinta']] as const) {
    it(`brings the new text after a lost answer (${then ? 'changed again' : 'changed back'})`, async () => {
      await write('Cliente prefere quinta.')
      await filed({ followEdits: true })
      let there: string | undefined, lose = true
      w.server.state.override = (r) => {
        if (r.method === 'PATCH') { there = r.json.properties.hs_note_body as string; if (lose) { lose = false; return 'hang' } }
        return r.method === 'GET' && /\/notes\//.test(r.path) && there ? { json: { id: 'n', properties: { hs_note_body: there } } } : null
      }
      await write('Cliente prefere sexta.')
      await later()
      expect(there).toContain('sexta')
      await write(then || 'Cliente prefere quinta.')
      await later()
      await later()
      expect(there).toContain(expected)
      expect((await history())[0]).toMatchObject({ status: 'done', isUpdate: true })
      expect(creations()).toHaveLength(1)
    })
  }
})

/** The record ends up with what the note says, however the sends went. */
describe('a send that did not go cleanly', () => {
  /** HubSpot, holding what was last written on its note. `trouble` says how each write goes. */
  function hubspotThere(trouble: (n: number) => 'lost' | 'down' | 'fine', during: (at: 'read' | 'write', n: number) => void | 'down' = () => undefined) {
    const there = { body: undefined as string | undefined }
    let n = 0
    w.server.state.override = (r) => {
      if (r.method === 'PATCH') {
        const how = trouble(++n)
        during('write', n)
        if (how === 'down') return { status: 503, json: {} }
        there.body = r.json.properties.hs_note_body as string
        return how === 'lost' ? 'hang' : null
      }
      if (r.method !== 'GET' || !/\/notes\//.test(r.path)) return null
      if (during('read', n) === 'down') return { status: 503, json: {} }
      return there.body === undefined ? null : { json: { id: 'n', properties: { hs_note_body: there.body } } }
    }
    return there
  }
  const say = (text: string) => { w.notes.update(w.noteId, { userDoc: markdownToDoc(text) }); w.t.host.bus.emit('note.edited', { id: w.noteId, fields: ['userDoc'] }) }
  const wait = async (times: number) => { for (let i = 0; i < times; i++) await later(7 * 3_600_000) }
  const start = async () => { await write('Cliente prefere quinta.'); await filed({ followEdits: true }) }

  it('takes an edit made while the record was being read, though the answer of the write is lost', async () => {
    await start()
    let edited = false
    const there = hubspotThere((n) => (n === 1 ? 'lost' : 'fine'), (at) => { if (at === 'read' && !edited) { edited = true; say('Cliente prefere segunda.') } })
    await write('Cliente prefere sexta.')
    await later()
    await wait(3)
    expect(there.body).toContain('segunda')
    expect((await history())[0]).toMatchObject({ status: 'done' })
  })

  it('brings every record up to date when the note changed between one and the next', async () => {
    w.notes.setPeople(w.noteId, ['marina', 'rafael'].map((n) => ({ name: n, email: `${n}@cliente.com.br` })))
    const { connectionId } = await w.api.connect({ provider: 'pipedrive', fields: { token: 'pd-teste' } })
    const folder = await notes().saveFolder({ name: 'Vendas' })
    await write('Cliente prefere quinta.')
    const { id } = await api().save({ name: 'Para o CRM', trigger: { kind: 'folder', targetId: folder.id }, destination: { connectionId, action: 'note', options: {}, include: includeSchema.parse({}) }, followEdits: true })
    await api().setEnabled({ id, enabled: true })
    await notes().addToFolder({ ids: [w.noteId], folderId: folder.id })
    await settle()
    const there = new Map<string, string>()
    let n = 0
    w.server.state.override = (r) => {
      // the note changes while the first record is being read, so the send stops before the second
      if (r.method === 'GET' && /\/notes\//.test(r.path) && ++n === 1) say('Cliente prefere segunda.')
      if (r.method === 'PUT') there.set(r.path, r.json.content as string)
      return null
    }
    await write('Cliente prefere sexta.')
    await later()
    await wait(3)
    expect([...there.values()].map((v) => /quinta|sexta|segunda/.exec(v)![0])).toEqual(['segunda', 'segunda'])
    expect((await history())[0]).toMatchObject({ status: 'done' })
  })

  it('puts the old text back when the tries ran out and the note was changed back', async () => {
    await start()
    let gone = true
    // it arrived, the answer was lost, and no later try gets to see that
    const there = hubspotThere((n) => (n === 1 ? 'lost' : 'fine'), (at, n) => (gone && at === 'read' && n === 1 ? 'down' : undefined))
    await write('Cliente prefere sexta.')
    await later()
    await wait(6)
    expect((await history())[0]).toMatchObject({ status: 'failed' })
    gone = false
    await write('Cliente prefere quinta.')
    await wait(2)
    expect(there.body).toContain('quinta')
  })

  it('puts the old text back when the app closed mid-send with the change back waiting', async () => {
    await start()
    const db = w.t.host.ctx('test').db
    let left: Record<string, unknown>[] = []
    // the app closes while the write is on its way: what is written down then is what it finds when it opens again
    const there = hubspotThere((n) => (n === 1 ? 'lost' : 'fine'), (at, n) => {
      if (at !== 'write' || n !== 1) return
      say('Cliente prefere quinta.')
      w.service.stop()
      left = db.all('SELECT * FROM deliveries ORDER BY rowid')
    })
    await write('Cliente prefere sexta.')
    await later()
    db.run('DELETE FROM deliveries')
    for (const row of left) db.run(`INSERT INTO deliveries (${Object.keys(row).join()}) VALUES (${Object.keys(row).map((k) => `:${k}`).join()})`, row as Record<string, string>)
    w.service.start()
    await wait(3)
    expect(there.body).toContain('quinta')
  })

  it('puts the old text back after a lost answer and then a refusal, changed back in between', async () => {
    await start()
    let refused = false
    // the try after the lost answer only gets as far as looking, and is turned down
    const there = hubspotThere((n) => (n === 1 ? 'lost' : 'fine'), (at, n) => {
      if (at !== 'read' || n !== 1 || refused) return
      refused = true
      say('Cliente prefere quinta.')
      return 'down'
    })
    await write('Cliente prefere sexta.')
    await later()
    await wait(4)
    expect(there.body).toContain('quinta')
  })
})
