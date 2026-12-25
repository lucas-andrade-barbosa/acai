import { markdownToDoc } from '@shared/doc'
import { lineHref as sourceHref } from '@shared/sources'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BACKOFF, MIGRATIONS } from '@main/modules/connectors/service'
import { providers } from '@main/modules/connectors/registry'
import { SAMPLE } from '@main/modules/notes/sample'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())

const hook = () => w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM interno', secret: 'whsec_c2VncmVkbw==' } })
const slack = () => w.api.connect({ provider: 'slack', fields: { token: 'xoxb-teste' } })
const posts = () => w.server.seen.filter((r) => r.path === '/api/chat.postMessage')

/** A rule the person set up, as automations will register it. */
const allow = (connectionId: string, action = 'send') => w.service.allowRules((id) => (id === 'r1'
  ? { connectionId, action, options: {}, include: { summary: true, notes: true, transcript: false, people: true } }
  : null))
const auto = (extra: Record<string, unknown> = { rule: 'r1' }) => w.service.deliver({ provider: 'webhook', action: 'send', noteId: w.noteId, key: 'auto:1', options: extra })

describe('delivery queue', () => {
  it('keeps credentials encrypted and out of the catalogue', async () => {
    await hook()
    const catalog = await w.api.catalog()
    expect(JSON.stringify(catalog)).not.toContain('exemplo.com.br/hook')
    expect(JSON.stringify(w.t.host.db.all('SELECT * FROM connections'))).not.toContain('whsec')
    expect(catalog.find((p) => p.id === 'webhook')!.connections.map((c) => c.account)).toEqual(['CRM interno'])
  })

  it('sends nothing without a preview unless a rule the person set up says so', async () => {
    const { connectionId } = await hook()
    // what chat could ask for: a destination of its own, or a rule that does not exist
    for (const options of [{ connectionId }, {}, { rule: 'r2' }, { connectionId, previewHash: 'x' }]) await expect(auto(options)).rejects.toMatchObject({ code: 'approval_needed' })
    await expect(auto()).rejects.toMatchObject({ code: 'approval_needed' })
    allow(connectionId)
    await expect(auto({ rule: 'r2' })).rejects.toMatchObject({ code: 'approval_needed' })
    expect(await w.api.history({})).toEqual([])
    // the rule says where and what, whatever the caller adds
    const { deliveryId } = await auto({ rule: 'r1', connectionId: 'another', include: { transcript: true } })
    await w.service.idle()
    expect(await w.api.delivery({ id: deliveryId })).toMatchObject({ status: 'done', destination: { connectionId, include: { transcript: false } } })
    expect(await w.api.history({})).toHaveLength(1)
  })

  it('holds what a rule queued until the rules are known, and sends nothing of a rule that is gone', async () => {
    const { connectionId } = await hook()
    allow(connectionId)
    w.server.state.override = () => ({ status: 429 })
    const { deliveryId } = await auto()
    await w.service.idle()
    w.server.state.override = null
    w.server.seen.length = 0
    w.clock.at += BACKOFF[0]!
    // the app starts again: the queue comes before the automations
    Object.assign(w.service, { rules: null })
    w.service.start(); await w.service.idle()
    expect((await w.api.delivery({ id: deliveryId }))!.status).toBe('queued')
    w.service.allowRules(() => null)
    await w.service.idle()
    expect(await w.api.delivery({ id: deliveryId })).toMatchObject({ status: 'cancelled', errorCode: 'rule_changed' })
    expect(w.server.seen).toHaveLength(0)
  })

  it('delivers once per key, whoever asks again', async () => {
    const { connectionId } = await hook()
    allow(connectionId)
    const ask = () => auto()
    const [a, b] = [await ask(), await ask()]
    await w.service.idle()
    expect((await ask()).deliveryId).toBe(a.deliveryId)
    await w.service.idle()
    expect(b.deliveryId).toBe(a.deliveryId)
    expect(w.server.seen).toHaveLength(1)
  })

  it('waits and tries again when the service asks for it, then gives up', async () => {
    const { connectionId } = await slack()
    w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { status: 429, headers: { 'retry-after': '120' } } : null)
    let d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect([d.status, d.attempts, d.errorCode, d.nextAttemptAt! - w.clock.at]).toEqual(['queued', 1, 'rate_limited', 120_000])
    // nothing happens before the time comes
    w.service.pump(); await w.service.idle()
    expect(posts()).toHaveLength(1)
    for (let i = 0; i < BACKOFF.length; i++) { w.clock.at += BACKOFF.at(-1)!; w.service.pump(); await w.service.idle() }
    d = (await w.api.delivery({ id: d.id }))!
    expect([d.status, d.attempts, posts().length]).toEqual(['failed', BACKOFF.length + 1, BACKOFF.length + 1])
    w.server.state.override = null
    await w.api.retry({ id: d.id })
    await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
  })

  it('does not guess when it cannot tell whether a message arrived', async () => {
    const { connectionId } = await slack()
    w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? 'hang' : null)
    const d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect([d.status, d.errorCode, posts().length]).toEqual(['failed', 'uncertain', 1])
  })

  it('but retries the same message where the receiver can recognise it', async () => {
    const { connectionId } = await hook()
    w.server.state.override = () => 'hang'
    const d = await w.send(connectionId, 'send')
    expect(d.status).toBe('queued')
    w.server.state.override = null
    w.clock.at += BACKOFF[0]!
    w.service.pump(); await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    expect(new Set(w.server.seen.map((r) => r.headers['webhook-id']))).toEqual(new Set([d.id]))
  })

  it('does not retry what the service refuses, and marks expired access on the connection', async () => {
    const { connectionId } = await slack()
    w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { json: { ok: false, error: 'token_revoked' } } : null)
    const d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect([d.status, d.errorCode, d.attempts]).toEqual(['failed', 'auth_expired', 1])
    expect((await w.api.catalog()).find((p) => p.id === 'slack')!.connections[0]!.error).toBe('auth_expired')
  })

  it('does not repeat the parts that already went when a long message fails halfway', async () => {
    const { connectionId } = await slack()
    w.notes.update(w.noteId, { aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'palavra '.repeat(1200) }] }] } })
    let sent = 0
    w.server.state.override = (r) => (r.path === '/api/chat.postMessage' && ++sent === 2 ? { status: 503 } : null)
    const d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect(d.status).toBe('queued')
    w.clock.at += BACKOFF[0]!
    w.service.pump(); await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    const texts = posts().map((r) => r.json.text as string)
    expect(texts.filter((x) => x === texts[0])).toHaveLength(1)
    expect(posts().slice(1).every((r) => r.json.thread_ts)).toBe(true)
  })

  it('leaves a send cut short by the app closing for the person to decide', async () => {
    const { connectionId } = await hook()
    const d = await w.send(connectionId, 'send')
    w.t.host.db.run(`UPDATE deliveries SET status = 'sending' WHERE id = :id`, { id: d.id })
    w.service.start(); await w.service.idle()
    expect((await w.api.delivery({ id: d.id }))!).toMatchObject({ status: 'failed', errorCode: 'interrupted' })
    expect(w.server.seen).toHaveLength(1)
  })

  it('cancels what waits when the service is disconnected, and forgets a deleted note', async () => {
    const { connectionId } = await hook()
    w.server.state.override = () => ({ status: 429 })
    const d = await w.send(connectionId, 'send')
    await w.api.disconnect({ connectionId })
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('cancelled')
    await expect(w.api.retry({ id: d.id })).rejects.toMatchObject({ code: 'cannot_retry' })
    w.notes.trash([w.noteId]); w.notes.destroy([w.noteId])
    expect(await w.api.history({})).toEqual([])
  })

  it('sends only what was chosen and remembers the choice', async () => {
    const { connectionId } = await hook()
    await w.send(connectionId, 'send', {}, { summary: false, notes: true, transcript: true, people: false })
    const data = w.server.seen.at(-1)!.json.data
    expect([data.summary, data.people, data.notes]).toEqual(['', [], 'Cliente prefere quinta.'])
    expect(data.transcript).toBe('[01:05] Marina: Fechado para março.')
    expect((await w.api.lastDestination())!.include).toMatchObject({ summary: false, transcript: true })
    const preview = await w.api.preview({ noteId: w.noteId, connectionId, action: 'send', options: {}, include: { summary: true, notes: false, transcript: false, people: true } })
    expect(preview.text).toContain('Marina Alves')
    expect(preview.text).not.toContain('quinta')
    expect(JSON.parse(preview.text).data.actionItems).toMatchObject([{ title: 'Enviar proposta' }])
    w.t.host.db.run(`INSERT INTO people (id, name, email, created_at) VALUES ('p9', 'Rui Dono', 'rui@cliente.com.br', 1)`)
    w.t.host.db.run(`INSERT INTO tasks (id, note_id, title, owner_id, status, created_at, updated_at) VALUES ('t9', :id, 'Ligar', 'p9', 'open', 1, 1)`, { id: w.noteId })
    await w.send(connectionId, 'send', {}, { summary: false, notes: true, transcript: false, people: false })
    expect(w.server.seen.at(-1)!.json.data.actionItems).toEqual([{ title: 'Ligar', owner: null, ownerEmail: null, dueAt: null }])
    await w.send(connectionId, 'send', {}, { summary: false, notes: false, transcript: true, people: false })
    expect(w.server.seen.at(-1)!.body).not.toContain('Ligar')
    expect(w.server.seen.at(-1)!.body).not.toContain('rui@')
  })

  it('refuses an address that is not safe', async () => {
    const refused = ['http://exemplo.com.br/x', 'file:///c:/x', 'http://localhost.evil.example/x', 'http://10.evil.example/x', 'http://127.0.0.1.evil.example/x',
      'http://172.32.0.1/x', 'http://usuario:senha@localhost/x', 'https://usuario@exemplo.com.br/x']
    for (const url of refused) await expect(w.api.connect({ provider: 'webhook', fields: { url } }), url).rejects.toMatchObject({ code: 'bad_address' })
    for (const url of ['http://localhost:5678/x', 'http://127.0.0.1/y', 'http://[::1]:80/z', 'http://10.0.0.2/x', 'http://172.16.0.1/x', 'http://192.168.1.2/x']) {
      await expect(w.api.connect({ provider: 'webhook', fields: { url } }), url).resolves.toBeDefined()
    }
  })

  const parts = { summary: true, notes: true, transcript: false, people: true }
  const retype = (text: string) => w.notes.setUserDoc(w.noteId, markdownToDoc(text))
  /** A send that stays queued, waiting for another try. */
  const waiting = async () => {
    const { connectionId } = await hook()
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '60' } })
    const d = await w.send(connectionId, 'send')
    expect(d.status).toBe('queued')
    w.server.state.override = null
    w.server.seen.length = 0
    return d
  }
  const later = async () => { w.clock.at += 3_600_000; w.service.pump(); await w.service.idle() }

  it('waits while a backup is restored, and does not send what the backup had waiting', async () => {
    const { connectionId } = await slack()
    w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { status: 503 } : null)
    const d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect(d.status).toBe('queued')
    w.server.state.override = null
    const hold = w.t.host.db.hold(new Error('restoring'))
    w.clock.at += BACKOFF[0]!
    w.service.pump(); await w.service.idle()
    hold.release()
    expect(posts()).toHaveLength(1)
    w.t.host.bus.emit('library.restored', {})
    w.service.pump(); await w.service.idle()
    expect([(await w.api.delivery({ id: d.id }))!.status, posts().length]).toEqual(['cancelled', 1])
  })

  it('keeps nothing a service says beyond the name of its error', async () => {
    const { connectionId } = await hook()
    w.server.state.override = (r) => ({ status: 400, json: { message: `echo ${r.headers.authorization} ${r.body}`, error: { message: r.body }, code: 'validation_error' } })
    const d = await w.send(connectionId, 'send')
    expect([d.status, d.errorMessage]).toEqual(['failed', 'HTTP 400 validation_error'])
    w.server.state.override = (r) => ({ status: 403, json: { message: r.body } })
    expect((await w.send(connectionId, 'send')).errorMessage).toBe('The account is not allowed to do this.')
    w.server.state.override = null
    const { connectionId: other } = await slack()
    w.server.state.override = (r) => (r.path === '/api/chat.postMessage' ? { json: { ok: false, error: `bad: ${r.body}` } } : null)
    expect((await w.send(other, 'message', { channel: 'C001' })).errorMessage).toBe('unknown_error')
    expect(JSON.stringify(w.t.host.db.all('SELECT * FROM deliveries'))).not.toMatch(/março|Marina|xoxb/)
  })

  it('says something may be there when the note changed after a write nobody answered', async () => {
    const { connectionId } = await hook()
    const edit = (text: string) => w.notes.update(w.noteId, { aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } })
    const retryNow = async (id: string) => { w.clock.at += BACKOFF[0]!; w.service.pump(); await w.service.idle(); return (await w.api.delivery({ id }))! }
    w.server.state.override = () => 'hang'
    let d = await w.send(connectionId, 'send')
    expect(d.status).toBe('queued')
    edit('outra coisa')
    w.server.state.override = null
    d = await retryNow(d.id)
    expect([d.status, d.errorCode, d.cause?.code, w.server.seen.length]).toEqual(['failed', 'uncertain', 'note_changed', 1])
    // a refusal wrote nothing, so there is nothing to warn about
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '1' } })
    d = await w.send(connectionId, 'send')
    edit('mais uma')
    w.server.state.override = null
    expect((await retryNow(d.id)).errorCode).toBe('note_changed')
  })

  it('marks a send the app closed in the middle of as one that may have arrived', async () => {
    const { connectionId } = await hook()
    const d = await w.send(connectionId, 'send')
    w.t.host.db.run(`UPDATE deliveries SET status = 'sending' WHERE id = :id`, { id: d.id })
    w.service.start()
    expect(w.t.host.db.get('SELECT unsure FROM deliveries WHERE id = :id', { id: d.id })).toEqual({ unsure: 1 })
  })

  it('does not say something may be there when only what was read made no sense', async () => {
    const { connectionId } = await w.api.connect({ provider: 'pipedrive', fields: { token: 'pd-teste' } })
    w.server.state.override = (r) => (r.path.includes('persons') ? { text: '<html>' } : null)
    const d = await w.send(connectionId, 'note')
    expect([d.status, d.errorCode, d.cause]).toEqual(['failed', 'bad_answer', null])
  })

  it('knows the sends that were marked before the mark had a column of its own', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE notes (id TEXT PRIMARY KEY)')
    const [first, ...rest] = MIGRATIONS
    db.exec(first!.sql)
    const add = db.prepare("INSERT INTO deliveries (id, key, provider, connection_id, action, note_id, options, include, hash, previewed, progress, status, error_code, account, created_at, updated_at) VALUES (?, ?, 'p', 'c', 'a', 'n', '{}', '{}', '', 1, ?, 'failed', ?, '', 0, 0)")
    db.exec("INSERT INTO notes VALUES ('n')")
    add.run('marked', 'k1', '{"~maybe":true}', 'note_changed'); add.run('unsure', 'k2', '{}', 'uncertain'); add.run('refused', 'k3', '{}', 'rejected')
    for (const m of rest) db.exec(m.sql)
    expect(db.prepare('SELECT id, unsure, progress FROM deliveries').all().map((r) => Object.values(r))).toEqual([['marked', 1, '{}'], ['unsure', 1, '{}'], ['refused', 0, '{}']])
    db.close()
  })

  it('stops a long send when a line is redacted halfway', async () => {
    const { connectionId } = await slack()
    w.notes.update(w.noteId, { aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'palavra '.repeat(1200) }] }] } })
    w.server.state.override = (r) => {
      if (r.path === '/api/chat.postMessage') w.t.host.db.run(`UPDATE segments SET redacted = 1 WHERE id = 's1'`)
      return null
    }
    const d = await w.send(connectionId, 'message', { channel: 'C001' }, { summary: true, notes: true, transcript: true, people: true })
    expect([d.status, d.errorCode, d.cause?.code, posts().length]).toEqual(['failed', 'stopped_partway', 'note_changed', 1])
  })

  it('stops a long send when the note goes to the trash halfway', async () => {
    const { connectionId } = await slack()
    w.notes.update(w.noteId, { aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'palavra '.repeat(1200) }] }] } })
    w.server.state.override = (r) => { if (r.path === '/api/chat.postMessage') w.notes.trash([w.noteId]); return null }
    const d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect([d.errorCode, d.cause?.code, posts().length]).toEqual(['stopped_partway', 'note_trashed', 1])
    expect(d.status).not.toBe('done')
  })

  it('does not follow a redirect, which would carry the token elsewhere', async () => {
    const { connectionId } = await hook()
    w.server.state.override = (r) => (r.host === 'exemplo.com.br' ? { status: 307, headers: { location: 'https://outro.exemplo.com.br/x' } } : null)
    const d = await w.send(connectionId, 'send')
    expect([d.status, w.server.seen.map((r) => r.host)]).toEqual(['failed', ['exemplo.com.br']])
  })

  it('leaves out unfinished and hidden transcript lines and the links back into the app', async () => {
    w.t.host.db.run(`INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text, final) VALUES ('s2', :id, 'system', 'Marina', 70000, 71000, 'ainda falando', 0)`, { id: w.noteId })
    // the microphone heard the other side again
    w.t.host.db.run(`INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, hidden) VALUES ('s3', :id, 'mic', 72000, 73000, 'eco do frete', 1)`, { id: w.noteId })
    const href = sourceHref(w.noteId, 's1')
    w.notes.update(w.noteId, { aiDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fechado. ' }, { type: 'text', text: 'Ver a ata', marks: [{ type: 'link', attrs: { href: 'ACAI:/note/x' } }] }, { type: 'text', text: ' ' }, { type: 'text', text: '↗', marks: [{ type: 'link', attrs: { href } }] }] }] } })
    const { connectionId } = await hook()
    await w.send(connectionId, 'send', {}, { summary: true, notes: true, transcript: true, people: true })
    const body = w.server.seen.at(-1)!.body
    expect(body).toContain('Fechado.')
    expect(body).toContain('Fechado para março.')
    expect(body).not.toMatch(/ainda falando|eco do frete|acai:|↗/i)
    expect(body).toContain('Fechado. Ver a ata')
  })

  it('shows exactly what will be sent, without the meeting link', async () => {
    w.t.host.db.run(`INSERT INTO events (id, account_id, calendar_id, title, starts_at, ends_at, join_url) VALUES ('e1', 'a', 'c', 'Kickoff', 1000, 2000, 'https://zoom.example/j/1?pwd=segredo')`)
    w.notes.update(w.noteId, { eventId: 'e1' })
    const { connectionId } = await hook()
    const include = { ...parts, people: false }
    const preview = await w.api.preview({ noteId: w.noteId, connectionId, action: 'send', options: {}, include })
    await w.send(connectionId, 'send', {}, include)
    const sent = w.server.seen.at(-1)!
    expect(JSON.parse(preview.text)).toEqual({ type: 'note.shared', data: sent.json.data })
    expect([sent.json.data.people, sent.json.data.event.title]).toEqual([[], 'Kickoff'])
    expect(sent.body + preview.text).not.toContain('segredo')
  })

  it('does not send what changed after the preview', async () => {
    const { connectionId } = await hook()
    const preview = await w.api.preview({ noteId: w.noteId, connectionId, action: 'send', options: {}, include: parts })
    retype('Outra coisa.')
    const stale = { noteId: w.noteId, connectionId, action: 'send', options: {}, include: parts, previewHash: preview.hash }
    await expect(w.api.send(stale)).rejects.toMatchObject({ code: 'preview_changed' })
    const other = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/outro' } })
    const fresh = await w.api.preview({ noteId: w.noteId, connectionId, action: 'send', options: {}, include: parts })
    await expect(w.api.send({ ...stale, connectionId: other.connectionId, previewHash: fresh.hash })).rejects.toMatchObject({ code: 'preview_changed' })
    expect(w.server.seen).toHaveLength(0)
  })

  it('does not send an old text later: a changed note goes back to the person', async () => {
    const d = await waiting()
    w.t.host.db.run('UPDATE segments SET redacted = 1')
    retype('Frase apagada depois.')
    await later()
    expect((await w.api.delivery({ id: d.id }))!).toMatchObject({ status: 'failed', errorCode: 'note_changed', destination: { action: 'send' } })
    await expect(w.api.retry({ id: d.id })).rejects.toMatchObject({ code: 'preview_changed' })
    expect(w.server.seen).toHaveLength(0)
  })

  it('tries again when nothing changed, and keeps no note text', async () => {
    const d = await waiting()
    const stored = () => JSON.stringify(w.t.host.db.all('SELECT * FROM deliveries'))
    expect(stored()).not.toContain('quinta')
    await later()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('done')
    expect(stored()).not.toContain('quinta')
  })

  it('cancels what waits when the note goes to the trash', async () => {
    const d = await waiting()
    w.notes.trash([w.noteId])
    await later()
    expect((await w.api.delivery({ id: d.id }))!.status).toBe('cancelled')
    await expect(w.api.retry({ id: d.id })).rejects.toMatchObject({ code: 'note_trashed' })
    expect(w.server.seen).toHaveLength(0)
  })

  it('sends a delivery nobody previewed with the note as it is by then', async () => {
    const { connectionId } = await hook()
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '60' } })
    allow(connectionId)
    const { deliveryId } = await auto()
    await w.service.idle()
    w.server.state.override = null
    retype('Versão nova.')
    await later()
    expect((await w.api.delivery({ id: deliveryId }))!.status).toBe('done')
    expect(w.server.seen.at(-1)!.json.data.notes).toBe('Versão nova.')
  })

  it('keeps two destinations apart even with the same name, and never moves a queued send', async () => {
    const connect = (url: string) => w.api.connect({ provider: 'webhook', fields: { url, name: 'CRM' } })
    const a = await connect('https://a.exemplo.com.br/hook')
    w.server.state.override = () => ({ status: 429, headers: { 'retry-after': '60' } })
    await w.send(a.connectionId, 'send')
    const b = await connect('https://b.exemplo.com.br/hook')
    expect([b.connectionId === a.connectionId, a.account, b.account]).toEqual([false, 'CRM', 'CRM (2)'])
    expect((await connect('https://a.exemplo.com.br/hook')).connectionId).toBe(a.connectionId)
    w.server.state.override = null
    w.server.seen.length = 0
    await later()
    expect(w.server.seen.map((r) => r.host)).toEqual(['a.exemplo.com.br'])
  })

  it('has a contract test for every provider', () => {
    const tests = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.test.ts')).map((f) => readFileSync(join(import.meta.dirname, f), 'utf8')).join('\n')
    expect(providers.map((p) => p.id).filter((id) => !tests.includes(`contract: ${id}`))).toEqual([])
  })
})

describe('the sample note', () => {
  it('cannot be previewed, so it cannot be sent', async () => {
    const { id } = w.notes.create({ title: 'Exemplo', ...SAMPLE })
    const { connectionId } = await hook()
    await expect(w.api.preview({ noteId: id, connectionId, action: 'send', include: { summary: true, notes: true, transcript: true, people: true } })).rejects.toMatchObject({ code: 'note_sample' })
    expect(w.server.seen.filter((r) => r.body.includes('Exemplo'))).toEqual([])
  })
})
