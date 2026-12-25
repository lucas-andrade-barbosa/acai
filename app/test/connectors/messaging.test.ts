import { createHmac } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mrkdwn } from '@main/modules/connectors/providers/slack'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const connect = (provider: string, fields: Record<string, string>) => w.api.connect({ provider, fields })
const last = () => w.server.seen.at(-1)!

describe.each([['zapier', 'https://hooks.zapier.com/hooks/catch/1/abc/'], ['make', 'https://hook.eu2.make.com/abcdef'], ['n8n', 'https://n8n.exemplo.com.br/webhook/abc'], ['webhook', 'https://exemplo.com.br/hook']])('contract: %s', (provider, url) => {
  it('posts a signed JSON body and can be tested', async () => {
    const secret = `whsec_${Buffer.from('segredo de teste').toString('base64')}`
    const { connectionId } = await connect(provider, { url, secret })
    expect(w.server.seen).toHaveLength(0)
    await w.api.test({ connectionId })
    expect(last().json.type).toBe('ping')
    const d = await w.send(connectionId, 'send')
    expect(d.status).toBe('done')
    const request = last()
    expect([request.method, `https://${request.host}${request.path}`, request.headers['webhook-id']]).toEqual(['POST', url, d.id])
    const signed = `${request.headers['webhook-id']}.${request.headers['webhook-timestamp']}.${request.body}`
    expect(request.headers['webhook-signature']).toBe(`v1,${createHmac('sha256', Buffer.from('segredo de teste')).update(signed).digest('base64')}`)
    expect(request.json).toMatchObject({ type: 'note.shared', id: d.id, data: { note: { title: 'Kickoff Aurora' }, actionItems: [{ title: 'Enviar proposta' }] } })
  })
})
// contract: zapier, contract: make, contract: n8n, contract: webhook

describe('contract: slack', () => {
  it('posts to a channel webhook', async () => {
    const { connectionId } = await connect('slack', { webhookUrl: 'https://hooks.slack.com/services/T0/B0/abcdef' })
    const d = await w.send(connectionId, 'message')
    expect([d.status, last().host, last().path]).toEqual(['done', 'hooks.slack.com', '/services/T0/B0/abcdef'])
    expect(last().json.text).toContain('*Kickoff Aurora*')
    expect(last().json.text).toContain('• Começar em *março*')
  })
  it('lists channels and posts with a token', async () => {
    const { connectionId, account } = await connect('slack', { token: 'xoxb-teste' })
    expect(account).toBe('Empresa Demo')
    const choices = await w.api.choices({ connectionId, action: 'message', option: 'channel' })
    expect(choices.map((c) => c.label)).toContain('#reunioes')
    const d = await w.send(connectionId, 'message', { channel: 'C001' })
    expect([d.status, d.url]).toEqual(['done', 'https://empresa-demo.slack.com/archives/C001/p1700000000000100'])
    const post = w.server.seen.find((r) => r.path === '/api/chat.postMessage')!
    expect(post.headers.authorization).toBe('Bearer xoxb-teste')
    expect(post.json).toMatchObject({ channel: 'C001', unfurl_links: false })
  })
  it('writes its own flavour of Markdown', () => {
    expect(mrkdwn('## Plano\n- **um** *dois* [ver](https://x.com) <a>')).toBe('*Plano*\n• *um* _dois_ <https://x.com|ver> &lt;a&gt;')
  })
  it('does not claim a webhook works without posting to it', async () => {
    const { connectionId } = await connect('slack', { webhookUrl: 'https://hooks.slack.com/services/T0/B0/abcdef' })
    await expect(w.api.test({ connectionId })).rejects.toMatchObject({ code: 'cannot_test' })
    expect(w.server.seen).toHaveLength(0)
    expect((await w.api.catalog()).find((p) => p.id === 'slack')!.connections[0]!.error).toBeNull()
  })
  it('turns only web and mail addresses into links, so a note cannot notify a channel', () => {
    for (const text of ['[x](!channel)', '[x](!here)', '[x](@U123)', '<!channel>', '[x](javascript:void)']) expect(mrkdwn(text)).not.toContain('<')
    expect(mrkdwn('[a](mailto:a@b.com) [b](https://x.com/|c)')).toBe('<mailto:a@b.com|a> <https://x.com/%7Cc|b>')
  })
  it('shows each message as it will be posted', async () => {
    const { connectionId } = await connect('slack', { token: 'xoxb-teste' })
    w.notes.update(w.noteId, { userDoc: { type: 'doc', content: Array.from({ length: 60 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: 'ação '.repeat(20) }] })) } })
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'message', options: {}, include: { summary: true, notes: true, transcript: false, people: true } })
    await w.send(connectionId, 'message', { channel: 'C001' })
    const posted = w.server.seen.filter((r) => r.path === '/api/chat.postMessage').map((r) => r.json.text)
    expect(posted.length).toBeGreaterThan(1)
    expect(posted.join('\n\n* * *\n\n')).toBe(text)
  })
  it('needs a webhook or a token, from Slack', async () => {
    await expect(connect('slack', {})).rejects.toMatchObject({ code: 'field_missing' })
    await expect(connect('slack', { webhookUrl: 'https://exemplo.com.br/x' })).rejects.toMatchObject({ code: 'bad_address' })
  })
})

describe('contract: teams', () => {
  it('posts an adaptive card within the size limit', async () => {
    const { connectionId } = await connect('teams', { url: 'https://prod-1.westus.logic.azure.com/workflows/abc/triggers/manual', name: 'Vendas' })
    w.notes.update(w.noteId, { userDoc: { type: 'doc', content: Array.from({ length: 400 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: 'ação '.repeat(30) }] })) } })
    const d = await w.send(connectionId, 'message')
    expect(d.status).toBe('done')
    expect(Buffer.byteLength(last().body)).toBeLessThanOrEqual(28_000)
    expect(last().json.attachments[0].content.body[0].text).toBe('Kickoff Aurora')
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'message', options: {}, include: { summary: true, notes: true, transcript: false, people: true } })
    expect(last().json.attachments[0].content.body.map((b: { text: string }) => b.text).join('\n\n')).toBe(text)
  })
})

describe('contract: notion', () => {
  it('creates a page from Markdown under the chosen page', async () => {
    const { connectionId, account } = await connect('notion', { token: 'ntn_teste' })
    expect(account).toBe('Espaço Demo')
    expect(await w.api.choices({ connectionId, action: 'page', option: 'parent' })).toEqual([{ value: 'page-1', label: 'Reuniões' }])
    const d = await w.send(connectionId, 'page', { parent: 'page-1' })
    expect([d.status, d.url]).toEqual(['done', 'https://www.notion.so/new-page'])
    expect(last().headers['notion-version']).toBe('2026-03-11')
    expect(last().json).toMatchObject({ parent: { page_id: 'page-1' }, properties: { title: { title: [{ text: { content: 'Kickoff Aurora' } }] } } })
    expect(last().json.markdown).toContain('- Começar em **março**')
    const [search] = w.service.tools()
    expect(JSON.parse(await search!.run({ query: 'reu' }, new AbortController().signal))).toEqual([{ title: 'Reuniões', url: 'https://www.notion.so/page1' }])
  })
  it('keeps the same user in two workspaces apart', async () => {
    const [a, b] = [await connect('notion', { token: 'ntn_teste' }), await connect('notion', { token: 'ntn_outro' })]
    expect(b.connectionId).not.toBe(a.connectionId)
    expect((await connect('notion', { token: 'ntn_teste' })).connectionId).toBe(a.connectionId)
  })
  it('reports a refused token when connecting', async () => {
    await expect(connect('notion', { token: 'errado' })).rejects.toMatchObject({ code: 'auth_expired' })
    expect(w.service.connected()).toEqual([])
  })
})

describe.each([['obsidian', '[[Marina Alves]]'], ['markdown', '"Marina Alves"']])('contract: %s', (provider, person) => {
  it('writes one file per note and rewrites its own', async () => {
    const { connectionId } = await connect(provider, { folder: w.folder })
    const files = () => readdirSync(join(w.folder, 'Reuniões'))
    expect((await w.send(connectionId, 'file', { subfolder: 'Reuniões' })).status).toBe('done')
    const [first] = files()
    const text = readFileSync(join(w.folder, 'Reuniões', first!), 'utf8')
    expect(text).toContain(`acai_id: ${w.noteId}`)
    expect(text).toContain(provider === 'obsidian' ? 'Marina Alves]]' : person)
    w.notes.update(w.noteId, { title: 'Outro título' })
    await w.send(connectionId, 'file', { subfolder: 'Reuniões' })
    expect(files()).toEqual([first])
    // someone else's file with the same name is left alone
    writeFileSync(join(w.folder, 'Reuniões', first!), 'minhas coisas')
    await w.send(connectionId, 'file', { subfolder: 'Reuniões' })
    expect(files()).toHaveLength(2)
    expect((await w.send(connectionId, 'file', { subfolder: '../fora' })).errorCode).toBe('bad_folder')
  })
  it('leaves nothing aside when the file cannot take its place', async () => {
    const { connectionId } = await connect(provider, { folder: w.folder })
    await w.send(connectionId, 'file')
    const [name] = readdirSync(w.folder)
    rmSync(join(w.folder, name!))
    mkdirSync(join(w.folder, name!))
    expect((await w.send(connectionId, 'file')).errorCode).toBe('bad_folder')
    expect(readdirSync(w.folder)).toEqual([name])
  })
  it('removes what a sudden close left aside, and nothing else', async () => {
    const { connectionId } = await connect(provider, { folder: w.folder })
    await w.send(connectionId, 'file')
    const [name] = readdirSync(w.folder), text = readFileSync(join(w.folder, name!), 'utf8')
    const id = (n: number) => `0f8fad5b-d9cb-469f-a165-70867728950${n}`
    const put = (f: string, content = text, minutes = 5) => {
      writeFileSync(join(w.folder, f), content)
      const at = Date.now() / 1000 - minutes * 60
      utimesSync(join(w.folder, f), at, at)
    }
    put(`.acai-${id(1)}.part`, text.slice(0, 40))
    // as earlier versions named it, also of another note
    put(`${name}.tmp`)
    put('2026-01-02 Outra reunião (2).md.tmp', text.replace(w.noteId, 'outra'))
    const others = ['.acai-notas.part', `acai-${id(2)}.part`, `.acai-${id(3)}.part.txt`, 'Rascunho.md.tmp', '2026-01-02 De outro programa.md.tmp']
    for (const f of others.slice(0, 4)) put(f)
    put(others[4]!, '---\ntitle: minha\n---\nacai_id: citado no texto\n')
    // this one may be being written now, by another computer
    const fresh = `.acai-${id(4)}.part`
    put(fresh, text, 0)
    expect((await w.send(connectionId, 'file')).status).toBe('done')
    expect(readdirSync(w.folder).sort()).toEqual([name, fresh, ...others].sort())
  })
})
// contract: obsidian, contract: markdown
