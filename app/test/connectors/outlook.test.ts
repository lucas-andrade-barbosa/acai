import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectorsContract } from '@shared/contracts/connectors'
import { connectorsModule } from '@main/modules/connectors'
import { htmlText, markdownToHtml, markdownToText } from '@main/modules/connectors/format'
import { modules } from '@main/modules/connectors/registry'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { connectWithClient } from '../../src/renderer/src/modules/connectors/client'
import { testHost } from '../helpers'
import { fakeServer, setup, type Seen, type World } from './harness'

const include = { summary: true, notes: true, transcript: false, people: true }
const creations = (seen: Seen[]) => seen.filter((r) => r.method === 'POST' && r.path === '/v1.0/me/messages')

describe('contract: outlook', () => {
  let w: World
  beforeEach(async () => { w = await setup() })
  afterEach(() => w.dispose())
  const connect = async () => (await w.api.connect({ provider: 'outlook', fields: {} })).connectionId

  it('writes a draft with what the preview showed, and never sends', async () => {
    const connectionId = await connect()
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'draft', options: {}, include })
    expect(text).toMatch(/^Para: marina@cliente\.com\.br\n\nAssunto: Kickoff Aurora\n/)
    const d = await w.send(connectionId, 'draft')
    expect(d).toMatchObject({ status: 'done', url: expect.stringMatching(/^https:\/\/outlook\./) })
    const [made] = creations(w.server.seen)
    expect(made!.json.subject).toBe('Kickoff Aurora')
    expect(made!.json.toRecipients).toEqual([{ emailAddress: { address: 'marina@cliente.com.br' } }])
    for (const words of ['Começar em', 'Enviar proposta', 'Cliente prefere quinta.']) {
      expect(text).toContain(words)
      expect(made!.json.body.content).toContain(words)
    }
    expect(made!.json.body.content).not.toContain('Fechado para março')
    expect(w.server.seen.some((r) => /send/i.test(r.path))).toBe(false)
  })

  /** The draft is made at Microsoft, and the answer never gets back. */
  const loseAnswer = () => {
    const fake = modules.find((m) => m.provider.id === 'outlook')!.fake!
    w.server.state.override = (r) => {
      if (r.method !== 'POST') return null
      fake({ method: r.method, url: new URL(`https://${r.host}${r.path}`), headers: r.headers, body: r.body })
      w.server.state.override = null
      return 'hang'
    }
  }
  const retryNow = async () => { w.clock.at += 31_000; w.service.pump(); await w.service.idle() }
  const edit = () => w.t.host.ctx('test').use('notes').setUserDoc(w.noteId, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Outra coisa.' }] }] })

  it('finds the draft of a lost answer although the note changed since', async () => {
    const connectionId = await connect()
    loseAnswer()
    const d = await w.send(connectionId, 'draft')
    edit()
    await retryNow()
    expect(await w.api.delivery({ id: d.id })).toMatchObject({ status: 'done', url: expect.stringContaining('draft-') })
    expect(creations(w.server.seen)).toHaveLength(1)
  })

  it('says the draft is there, instead of making a second, when the note is sent again', async () => {
    const connectionId = await connect()
    loseAnswer()
    const first = await w.send(connectionId, 'draft')
    edit()
    const again = await w.send(connectionId, 'draft')
    expect(again).toMatchObject({ status: 'failed', errorCode: 'already_there', url: expect.stringContaining('draft-') })
    expect(await w.api.delivery({ id: first.id })).toMatchObject({ status: 'done', url: again.url })
    expect(creations(w.server.seen)).toHaveLength(1)
    // having been told, asking once more makes another
    expect(await w.send(connectionId, 'draft')).toMatchObject({ status: 'done' })
    expect(creations(w.server.seen)).toHaveLength(2)
  })

  it('is used by rules as addressing the people, and leaves no address of the app clickable', async () => {
    expect(modules.find((m) => m.provider.id === 'outlook')!.provider.actions[0]!.people).toBe('to')
    const markdown = '[aqui](acai:/cite/1) e [ali](https://exemplo.com)'
    expect(markdownToHtml(markdown)).toBe('<p>aqui e <a href="https://exemplo.com">ali</a></p>')
    expect(htmlText(markdown)).toBe('aqui e ali (https://exemplo.com)')
    expect(markdownToText(markdown)).toBe('aqui e ali (https://exemplo.com)')
  })

  it('shows the message as the draft reads, not as Markdown', () => {
    const markdown = '## Plano\n\n**Prazo:** [ata **final**](https://exemplo.com/ata) e <b>2*3*4</b>\n\n| Quem | O quê |\n| --- | --- |\n| Ana | proposta |\n\n3. três\n4. quatro\n\n![quadro](acai-file:abc)\n\n- [ ] ligar\n  - amanhã'
    const text = htmlText(markdown)
    const html = markdownToHtml(markdown)
    expect(text).toBe('Plano\n\nPrazo: ata final (https://exemplo.com/ata) e <b>234</b>\n\nQuem | O quê\nAna | proposta\n\n3. três\n4. quatro\n\n[🖼 quadro]\n\n• ☐ ligar\n  • amanhã')
    expect(html).toContain('&lt;b&gt;2<em>3</em>4&lt;/b&gt;')
    expect(html).toContain('<th>Quem</th><th>O quê</th></tr><tr><td>Ana</td><td>proposta</td>')
    expect(html).toContain('<ol start="3">')
    expect(html).toContain('[🖼 quadro]')
    // the words are the same on both sides
    const words = (s: string) => s.match(/\p{L}{3,}/gu)!.filter((w) => !['https', 'exemplo', 'com', 'ata'].includes(w))
    expect(words(html.replace(/<[^>]*>/g, ' '))).toEqual(words(text.replace(/<b>|<\/b>/g, ' ')))
  })

  it('leaves one draft when the answer is lost', async () => {
    const connectionId = await connect()
    const fake = modules.find((m) => m.provider.id === 'outlook')!.fake!
    w.server.state.override = (r) => {
      if (r.method !== 'POST') return null
      fake({ method: r.method, url: new URL(`https://${r.host}${r.path}`), headers: r.headers, body: r.body })
      w.server.state.override = null
      return 'hang'
    }
    const d = await w.send(connectionId, 'draft')
    expect(d.status).toBe('queued')
    w.clock.at += 31_000
    w.service.pump()
    await w.service.idle()
    expect(await w.api.delivery({ id: d.id })).toMatchObject({ status: 'done', url: expect.stringContaining('draft-') })
    expect(creations(w.server.seen)).toHaveLength(1)
  })
})

/** The real sign-in, with a browser that says yes and a token service that grants what the test says. */
describe('outlook sign-in', () => {
  async function signIn(scope: string | undefined, tenant?: string) {
    const server = await fakeServer()
    server.state.override = (r) => (r.host === 'login.microsoftonline.com'
      ? { json: { access_token: 'real', refresh_token: 'again', expires_in: 3600, token_type: 'Bearer', ...(scope === undefined ? {} : { scope }) } }
      : null)
    let asked = ''
    let authUrl = ''
    const open = async (address: string) => {
      const url = new URL(address)
      authUrl = address
      asked = url.searchParams.get('scope') ?? ''
      await fetch(`${url.searchParams.get('redirect_uri')}?code=ok&state=${url.searchParams.get('state')}`)
    }
    const t = testHost([notesModule, oauthModule, connectorsModule({ http: server.http, open })], { fake: false })
    t.host.ctx('test').settings.set('oauth.microsoft.clientId', 'app-1')
    if (tenant) t.host.ctx('test').settings.set('oauth.microsoft.tenant', tenant)
    await t.host.start()
    t.host.ctx('test').secrets.set('calendar.token.one', 'kept')
    return { server, t, api: t.client(connectorsContract), asked: () => asked, authUrl: () => authUrl }
  }
  const outlook = async (api: Awaited<ReturnType<typeof signIn>>['api']) => (await api.catalog()).find((p) => p.id === 'outlook')!

  it('asks for drafts only, and saves nothing when the mail permission is not granted', async () => {
    const w = await signIn('openid User.Read')
    await expect(w.api.connect({ provider: 'outlook', fields: {} })).rejects.toMatchObject({ code: 'mail_permission_missing' })
    expect(w.asked()).toBe('offline_access User.Read Mail.ReadWrite')
    expect((await outlook(w.api)).connections).toEqual([])
    // the calendar's own access is another one, and stays as it was
    expect(w.t.host.ctx('test').secrets.get('calendar.token.one')).toBe('kept')
    await w.t.dispose()
    await w.server.close()
  })

  it('asks at the organisation saved for the calendar', async () => {
    const w = await signIn(undefined, 'contoso.com')
    await w.api.connect({ provider: 'outlook', fields: {} })
    expect(w.authUrl()).toContain('https://login.microsoftonline.com/contoso.com/oauth2/v2.0/authorize')
    expect(w.server.seen.find((r) => r.host === 'login.microsoftonline.com')!.path).toBe('/contoso.com/oauth2/v2.0/token')
    await w.t.dispose()
    await w.server.close()
  })

  it('forgets the client id typed for a connection that was refused', async () => {
    const saved: string[] = []
    const typed = { save: async () => { saved.push('app-1') }, forget: async () => { saved.push('') } }
    await expect(connectWithClient(typed, async () => { throw new Error('refused') })).rejects.toThrow('refused')
    expect(saved).toEqual(['app-1', ''])
    await connectWithClient(typed, async () => 'ok')
    expect(saved).toEqual(['app-1', '', 'app-1'])
  })

  it.each([['https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/User.Read'], [undefined]])('connects when it is granted (%s)', async (scope) => {
    const w = await signIn(scope)
    await w.api.connect({ provider: 'outlook', fields: {} })
    expect((await outlook(w.api)).connections).toMatchObject([{ account: 'voce@empresa-demo.com.br' }])
    await w.t.dispose()
    await w.server.close()
  })
})
