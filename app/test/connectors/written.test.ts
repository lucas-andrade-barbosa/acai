import { afterEach, beforeEach, expect, it } from 'vitest'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())

const written = { title: 'Próximos passos', text: 'Oi, Marina.\n\n- Mando a **proposta** na sexta', lines: ['s1'] }
const include = { summary: true, notes: true, transcript: true, people: true }
const slack = async () => (await w.api.connect({ provider: 'slack', fields: { webhookUrl: 'https://hooks.slack.com/services/T/B/x' } })).connectionId
const gmail = async () => (await w.api.connect({ provider: 'gmail', fields: {} })).connectionId
const posts = (path: string) => w.server.seen.filter((r) => r.method === 'POST' && r.path.startsWith(path))
const stored = () => w.t.host.db.all<{ status: string; written: string | null }>('SELECT status, written FROM deliveries')
async function go(connectionId: string, action: string, options: Record<string, string> = {}, what = written) {
  const where = { noteId: w.noteId, connectionId, action, options, include, written: what }
  const { text, hash } = await w.api.preview(where)
  const { deliveryId } = await w.api.send({ ...where, previewHash: hash })
  await w.service.idle()
  return { text, delivery: (await w.api.delivery({ id: deliveryId }))! }
}

it('a message of its own goes in place of the note, exactly as previewed, and is not kept once sent', async () => {
  const { text, delivery } = await go(await slack(), 'message')
  expect(text).toBe('*Próximos passos*\n\nOi, Marina.\n\n• Mando a *proposta* na sexta')
  expect(delivery.status).toBe('done')
  expect(posts('/services/').map((r) => r.json.text)).toEqual([text])
  expect(stored()).toEqual([{ status: 'done', written: null }])
})
it('has no title when it was given none', async () => {
  expect((await go(await slack(), 'message', {}, { ...written, title: '' })).text).toBe('Oi, Marina.\n\n• Mando a *proposta* na sexta')
})
it('as an e-mail goes to those it names, and to nobody when it names none', async () => {
  const id = await gmail()
  const { text } = await go(id, 'draft', { to: 'marina@cliente.com.br' })
  expect(text).toBe('Para: marina@cliente.com.br\n\n# Próximos passos\n\nOi, Marina.\n\n- Mando a **proposta** na sexta')
  const raw = () => Buffer.from(posts('/gmail/v1/users/me/drafts').at(-1)!.json.message.raw, 'base64url').toString('utf8')
  expect(raw()).toMatch(/^To: marina@cliente\.com\.br\r\n/)
  const body = Buffer.from(raw().split('\r\n\r\n')[1]!, 'base64').toString('utf8')
  expect(body).toBe('<p>Oi, Marina.</p><ul><li>Mando a <strong>proposta</strong> na sexta</li></ul>')
  expect((await go(id, 'draft')).text).toMatch(/^Para: ninguém\n/)
  expect(raw()).not.toMatch(/^To:/m)
})
it('goes only to services that take one', async () => {
  const { connectionId } = await w.api.connect({ provider: 'google-docs', fields: {} })
  await expect(go(connectionId, 'document')).rejects.toMatchObject({ code: 'unknown_action' })
  expect((await w.api.catalog()).flatMap((p) => p.actions.filter((a) => a.takesText).map(() => p.id)).sort()).toEqual(['gmail', 'outlook', 'slack', 'teams'])
})
it('is not sent when it is no longer the one previewed', async () => {
  const id = await slack(), where = { noteId: w.noteId, connectionId: id, action: 'message', options: {}, include, written }
  const { hash } = await w.api.preview(where)
  await expect(w.api.send({ ...where, written: { ...written, text: 'Outro texto' }, previewHash: hash })).rejects.toMatchObject({ code: 'preview_changed' })
  await expect(w.api.send({ noteId: w.noteId, connectionId: id, action: 'message', options: {}, include, previewHash: hash })).rejects.toMatchObject({ code: 'preview_changed' })
  expect(posts('/services/')).toEqual([])
})
it('is sent again as it was after a failure', async () => {
  const id = await slack()
  w.server.state.override = (r) => (r.path.startsWith('/services/') ? { status: 403, text: 'no' } : null)
  const { delivery, text } = await go(id, 'message')
  expect(delivery.status).toBe('failed')
  w.server.state.override = null
  await w.api.retry({ id: delivery.id })
  await w.service.idle()
  expect(posts('/services/').at(-1)!.json.text).toBe(text)
})
it('is neither sent nor kept once a line it was written from is redacted, and the note does not go in its place', async () => {
  const id = await slack()
  w.server.state.override = (r) => (r.path.startsWith('/services/') ? { status: 403, text: 'no' } : null)
  const { delivery } = await go(id, 'message')
  w.server.state.override = null
  const before = posts('/services/').length
  w.t.host.db.run("UPDATE segments SET redacted = 1, text = '' WHERE id = 's1'")
  w.t.host.db.run('DELETE FROM privacy_scrub')
  await expect(w.api.retry({ id: delivery.id })).rejects.toMatchObject({ code: 'preview_changed' })
  expect(stored()).toEqual([{ status: 'failed', written: null }])
  expect(w.t.host.db.get('SELECT 1 FROM privacy_scrub')).toBeTruthy()
  await expect(w.api.preview({ noteId: w.noteId, connectionId: id, action: 'message', options: {}, include, written })).rejects.toMatchObject({ code: 'written_redacted' })
  await w.service.idle()
  expect(posts('/services/')).toHaveLength(before)
})
it('goes the same way once a line it was written from is deleted, or the note that line was in', async () => {
  const id = await slack(), other = w.notes.create({ title: 'Outra' })
  const line = (key: string, noteId: string) => w.t.host.db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES (:key, :noteId, 'system', 'Rui', 1000, 2000, 'Noventa mil.')", { key, noteId })
  line('x1', other.id); line('x2', w.noteId)
  w.server.state.override = (r) => (r.path.startsWith('/services/') ? { status: 403, text: 'no' } : null)
  await go(id, 'message', {}, { ...written, lines: ['s1', 'x1'] })
  const { delivery } = await go(id, 'message', {}, { ...written, lines: ['x2'] })
  await go(id, 'message')
  w.server.state.override = null
  const before = posts('/services/').length
  w.notes.trash([other.id]); w.notes.destroy([other.id])
  expect(stored().map((r) => !!r.written)).toEqual([false, true, true])
  w.t.host.db.run("DELETE FROM segments WHERE id = 'x2'")
  w.t.host.bus.emit('note.updated', { id: w.noteId, fields: ['transcript'] })
  expect(stored().map((r) => !!r.written)).toEqual([false, false, true])
  await expect(w.api.retry({ id: delivery.id })).rejects.toMatchObject({ code: 'preview_changed' })
  await expect(w.api.preview({ noteId: w.noteId, connectionId: id, action: 'message', options: {}, include, written: { ...written, lines: ['x2'] } })).rejects.toMatchObject({ code: 'written_redacted' })
  await w.service.idle()
  expect(posts('/services/')).toHaveLength(before)
})
it('waiting to be sent, stops when a line it was written from is redacted', async () => {
  const id = await slack()
  w.server.state.override = (r) => (r.path.startsWith('/services/') ? { status: 429, text: 'slow' } : null)
  await go(id, 'message')
  expect(stored()[0]!.status).toBe('queued')
  w.server.state.override = null
  const before = posts('/services/').length
  w.t.host.db.run("UPDATE segments SET redacted = 1, text = '' WHERE id = 's1'")
  w.clock.at += 3_600_000
  w.service.pump()
  await w.service.idle()
  expect(stored()).toEqual([{ status: 'cancelled', written: null }])
  expect(posts('/services/')).toHaveLength(before)
})
