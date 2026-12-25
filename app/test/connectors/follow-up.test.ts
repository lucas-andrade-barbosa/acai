import { afterEach, beforeEach, expect, it } from 'vitest'
import { aroundContract } from '@shared/contracts/around'
import aiModule from '@main/modules/ai'
import aroundModule from '@main/modules/around'
import { modules } from '@main/modules/connectors/registry'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup([aiModule, aroundModule]) })
afterEach(() => w.dispose())
const include = { summary: true, notes: true, transcript: true, people: true }
const written = { followUp: true as const }
async function draft(connectionId: string) {
  const where = { noteId: w.noteId, connectionId, action: 'draft', options: {}, include, written }
  const { deliveryId } = await w.api.send({ ...where, previewHash: (await w.api.preview(where)).hash })
  await w.service.idle()
  return (await w.api.delivery({ id: deliveryId }))!
}

it('drafts the follow-up message as the person left it, and nothing of the note', async () => {
  const around = w.t.client(aroundContract)
  await around.writeFollowUp({ noteId: w.noteId })
  await around.saveFollowUp({ noteId: w.noteId, subject: 'Próximos passos', body: 'Oi, segue o combinado.' })
  const { connectionId } = await w.api.connect({ provider: 'gmail', fields: {} })
  const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'draft', options: {}, include, written })
  expect(text).toBe('Para: marina@cliente.com.br\n\n# Próximos passos\n\nOi, segue o combinado.')
  expect((await draft(connectionId)).status).toBe('done')
  const raw = Buffer.from(w.server.seen.filter((r) => r.path === '/gmail/v1/users/me/drafts').at(-1)!.json.message.raw, 'base64url').toString('utf8')
  expect(Buffer.from(raw.split('\r\n\r\n')[1]!, 'base64').toString('utf8')).toContain('segue o combinado')
  expect(Buffer.from(raw.split('\r\n\r\n')[1]!, 'base64').toString('utf8')).not.toContain('Cliente prefere quinta')
  expect((await w.api.lastDestination())!.options).toEqual({})
  // only a draft may carry it
  const docs = await w.api.connect({ provider: 'google-docs', fields: {} })
  await expect(w.api.preview({ noteId: w.noteId, connectionId: docs.connectionId, action: 'document', options: {}, include, written })).rejects.toMatchObject({ code: 'unknown_action' })
  // a channel takes a message of its own, but this one is for the people of the meeting, and is only drafted
  const slack = await w.api.connect({ provider: 'slack', fields: { webhookUrl: 'https://hooks.slack.com/services/T/B/x' } })
  await expect(w.api.preview({ noteId: w.noteId, connectionId: slack.connectionId, action: 'message', options: {}, include, written })).rejects.toMatchObject({ code: 'unknown_action' })
})

it('can be an Outlook draft too', async () => {
  const around = w.t.client(aroundContract)
  await around.writeFollowUp({ noteId: w.noteId })
  await around.saveFollowUp({ noteId: w.noteId, subject: 'Próximos passos', body: 'Oi, segue o combinado.' })
  const { connectionId } = await w.api.connect({ provider: 'outlook', fields: {} })
  const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'draft', options: {}, include, written })
  expect(text).toBe('Para: marina@cliente.com.br\n\nAssunto: Próximos passos\n\nOi, segue o combinado.')
  expect((await draft(connectionId)).status).toBe('done')
  const made = w.server.seen.filter((r) => r.method === 'POST' && r.path === '/v1.0/me/messages').at(-1)!.json
  expect(made.body.content).toBe('<p>Oi, segue o combinado.</p>')
})

it('is read again before it goes: what changed or is gone is not drafted, and no copy of it is kept', async () => {
  const around = w.t.client(aroundContract), text = (body: string) => around.saveFollowUp({ noteId: w.noteId, subject: 'Próximos passos', body })
  await around.writeFollowUp({ noteId: w.noteId })
  await text('Oi, segue o combinado.')
  const { connectionId } = await w.api.connect({ provider: 'gmail', fields: {} })
  w.server.state.override = (r) => (r.path.endsWith('/drafts') ? { status: 403, text: 'no' } : null)
  const { id, status } = await draft(connectionId)
  expect(status).toBe('failed')
  w.server.state.override = null
  expect(JSON.stringify(w.t.host.db.all('SELECT * FROM deliveries'))).not.toContain('combinado')
  const before = w.server.seen.length
  await text('Oi, mudou tudo.')
  await expect(w.api.retry({ id })).rejects.toMatchObject({ code: 'preview_changed' })
  w.t.host.db.run('DELETE FROM around_followups')
  await expect(w.api.retry({ id })).rejects.toMatchObject({ code: 'no_follow_up' })
  expect(w.server.seen).toHaveLength(before)
})

it('is not drafted a second time when the answer to the first was lost, although it was changed since', async () => {
  const around = w.t.client(aroundContract), text = (body: string) => around.saveFollowUp({ noteId: w.noteId, subject: 'Próximos passos', body })
  await around.writeFollowUp({ noteId: w.noteId })
  await text('Oi, segue o combinado.')
  const { connectionId } = await w.api.connect({ provider: 'outlook', fields: {} })
  const fake = modules.find((m) => m.provider.id === 'outlook')!.fake!
  w.server.state.override = (r) => {
    if (r.method !== 'POST') return null
    fake({ method: r.method, url: new URL(`https://${r.host}${r.path}`), headers: r.headers, body: r.body })
    w.server.state.override = null
    return 'hang'
  }
  await draft(connectionId)
  // the note itself is another thing
  expect((await w.send(connectionId, 'draft')).status).toBe('done')
  await text('Oi, mudou tudo.')
  expect(await draft(connectionId)).toMatchObject({ status: 'failed', errorCode: 'already_there' })
})
