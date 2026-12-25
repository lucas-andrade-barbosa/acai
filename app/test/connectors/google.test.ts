import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { draft } from '@main/modules/connectors/providers/google'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const include = { summary: true, notes: true, transcript: false, people: true }
const sent = (path: string) => w.server.seen.filter((r) => r.path === path)

describe('contract: google-docs', () => {
  it('uploads the note as a document, in a folder it made', async () => {
    const { connectionId, account } = await w.api.connect({ provider: 'google-docs', fields: {} })
    expect(account).toBe('voce@empresa-demo.com.br')
    const d = await w.send(connectionId, 'document', { folder: 'Reuniões' })
    expect([d.status, d.url]).toEqual(['done', 'https://docs.google.com/document/d/doc-1/edit'])
    const [upload] = sent('/upload/drive/v3/files')
    expect(upload!.body).toContain('"parents":["folder-1"]')
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'document', options: {}, include })
    expect(upload!.body).toContain(text)
  })
})

describe('contract: gmail', () => {
  const raw = () => Buffer.from(sent('/gmail/v1/users/me/drafts').at(-1)!.json.message.raw, 'base64url').toString('utf8')
  it('leaves a draft to the people shown in the preview, and never sends', async () => {
    const { connectionId } = await w.api.connect({ provider: 'gmail', fields: {} })
    const show = async (options: Record<string, string>) => (await w.api.preview({ noteId: w.noteId, connectionId, action: 'draft', options, include })).text
    expect(await show({})).toMatch(/^Para: marina@cliente\.com\.br\n\n# Kickoff Aurora/)
    expect((await w.send(connectionId, 'draft')).status).toBe('done')
    expect(raw()).toContain('To: marina@cliente.com.br\r\nSubject: Kickoff Aurora')
    expect(await show({ to: 'rui@cliente.com.br' })).toMatch(/^Para: rui@cliente\.com\.br\n/)
    await w.send(connectionId, 'draft', { to: 'rui@cliente.com.br' })
    expect(raw()).toContain('To: rui@cliente.com.br')
    expect(w.server.seen.some((r) => r.path.endsWith('/send'))).toBe(false)
    expect(await w.send(connectionId, 'draft', { to: 'nao-e-email' })).toMatchObject({ status: 'failed', errorCode: 'bad_address' })
  })
  it('does not carry a typed recipient to the next note, nor count an unconfirmed draft as made', async () => {
    const { connectionId } = await w.api.connect({ provider: 'gmail', fields: {} })
    await w.send(connectionId, 'draft', { to: 'rui@cliente.com.br' })
    expect((await w.api.lastDestination())!.options).toEqual({})
    w.server.state.override = (r) => (r.path === '/gmail/v1/users/me/drafts' ? { json: {} } : null)
    expect(await w.send(connectionId, 'draft')).toMatchObject({ status: 'failed', errorCode: 'uncertain' })
  })
  it('cannot be made to add headers through the title', () => {
    const message = draft({ title: 'Olá\r\nBcc: outro@exemplo.com', date: 'hoje', body: 'x' }, ['a@b.com'])
    expect(message.split('\r\n').some((line) => line.startsWith('Bcc:'))).toBe(false)
  })
})
