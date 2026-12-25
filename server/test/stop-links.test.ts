import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sweep } from '../src/policy.ts'
import { DEAF_MS } from '../src/stop-links.ts'
import { testServer, type TestServer } from './helpers.ts'

let s: TestServer
let token: string
beforeEach(async () => {
  s = await testServer()
  token = (await s.workspace('Equipe', 'ana@example.com')).owner.token
})
afterEach(() => s.close())

const make = async (as = token) => (await s.api<{ token: string; url: string }>('POST', '/api/v1/stop-links', as)).body
const hear = async (link: string) => (await s.api<{ askedAt: number | null }>('GET', `/api/v1/stop-links/${link}`, token)).body.askedAt
const confirm = (link: string) => s.api('POST', `/api/v1/stop-links/${link}/received`, token)
const row = () => s.app.db.get<Record<string, unknown>>('SELECT * FROM stop_links')!

describe('asking to stop transcribing', () => {
  it('says who records and what the button does, in both languages and without scripts or an account', async () => {
    const link = await make()
    expect(link.url).toBe(`${s.url}/r/${link.token}`)
    const pt = await s.browser().get(`/r/${link.token}`)
    expect(pt.text).toContain('ana</bdi> está transcrevendo')
    expect(pt.text).toContain('Enviar o pedido')
    expect(pt.text).not.toContain('<script')
    expect(pt.text).not.toContain('ana@example.com')
    expect((await s.browser().get(`/r/${link.token}?lang=en`)).text).toContain('is transcribing a conversation')
  })

  it('passes a request on once, and says it arrived only after the app confirms', async () => {
    const { token: link } = await make()
    const visitor = s.browser()
    expect(await hear(link)).toBeNull()
    expect((await visitor.post(`/r/${link}`, {})).status).toBe(303)
    let page = (await visitor.get(`/r/${link}`)).text
    expect(page).toContain('ainda não confirmou')
    expect(page).not.toContain('<form method="post" action="/r/')
    const asked = await hear(link)
    expect(asked).toBeTypeOf('number')
    await visitor.post(`/r/${link}`, {})
    expect(await hear(link)).toBe(asked)
    await confirm(link)
    page = (await visitor.get(`/r/${link}`)).text
    expect(page).toContain('recebeu o pedido')
    expect(page).toContain('não confirma que a transcrição parou')
    expect(await hear(link)).toBeNull()
    // just after, nothing is passed on again; a minute later it is
    await visitor.post(`/r/${link}`, {})
    expect(await hear(link)).toBeNull()
    s.app.db.run('UPDATE stop_links SET received_at = received_at - 61000, asked_at = asked_at - 61000')
    await visitor.post(`/r/${link}`, {})
    expect(await hear(link)).toBeTypeOf('number')
  })

  it('keeps nothing about who asked', async () => {
    const { token: link } = await make()
    await s.browser().post(`/r/${link}`, {})
    expect(Object.keys(row()).sort()).toEqual(['asked_at', 'created_at', 'expires_at', 'heard_at', 'received_at', 'requests', 'token_hash', 'user_id'])
    expect(JSON.stringify(row())).not.toContain('127.0.0.1')
    expect(s.logs.join()).not.toContain(link)
  })

  it('says when the app is not asking', async () => {
    const { token: link } = await make()
    s.app.db.run('UPDATE stop_links SET heard_at = heard_at - :ago', { ago: DEAF_MS + 1000 })
    expect((await s.browser().get(`/r/${link}`)).text).toContain('não está consultando o servidor')
    await hear(link)
    expect((await s.browser().get(`/r/${link}`)).text).not.toContain('não está consultando')
  })

  it('shows an ended link as one that never was, and limits guessing', async () => {
    const { token: link } = await make()
    await s.api('DELETE', `/api/v1/stop-links/${link}`, token)
    const visitor = s.browser()
    const ended = await visitor.get(`/r/${link}`), never = await visitor.get(`/r/${'x'.repeat(43)}`)
    expect([ended.status, never.status]).toEqual([404, 404])
    expect(ended.text.replaceAll(link, '')).toBe(never.text.replaceAll('x'.repeat(43), ''))
    expect((await visitor.post(`/r/${link}`, {})).status).toBe(404)
    for (let i = 0; i < 40; i++) await visitor.get(`/r/guess${i}`)
    expect((await visitor.get('/r/one-more')).status).toBe(429)
  })

  it('ends by itself, refuses a flood, another site and another account', async () => {
    const { token: link } = await make()
    const other = (await s.workspace('Outra', 'bia@example.com')).owner.token
    expect((await s.api('GET', `/api/v1/stop-links/${link}`, other)).status).toBe(404)
    await s.api('DELETE', `/api/v1/stop-links/${link}`, other)
    expect((await s.api('GET', `/api/v1/stop-links/${link}`)).status).toBe(401)
    expect((await s.browser().post(`/r/${link}`, {}, 'https://elsewhere.example')).status).toBe(403)
    expect(await hear(link)).toBeNull()
    const visitor = s.browser()
    const statuses = []
    for (let i = 0; i < 12; i++) statuses.push((await visitor.post(`/r/${link}`, {})).status)
    expect(statuses.at(-1)).toBe(429)
    s.app.db.run('UPDATE stop_links SET expires_at = 1')
    expect((await visitor.get(`/r/${link}`)).status).toBe(404)
  })

  it('says when a request was not passed on, and why', async () => {
    const { token: link } = await make()
    const visitor = s.browser()
    const send = async () => {
      const to = (await visitor.post(`/r/${link}`, {})).headers.get('location')!
      return (await visitor.get(to)).text
    }
    await send()
    await confirm(link)
    let page = await send()
    expect(page).toContain('não foi passado adiante: outro acabou de ser recebido')
    expect(page).not.toContain('recebeu o pedido')
    for (let i = 0; i < 2; i++) {
      s.app.db.run('UPDATE stop_links SET received_at = received_at - 61000, asked_at = asked_at - 61000')
      expect(await send()).toContain('Pedido enviado')
      await confirm(link)
    }
    s.app.db.run('UPDATE stop_links SET received_at = received_at - 61000, asked_at = asked_at - 61000')
    page = await send()
    expect(page).toContain('do seu endereço de rede')
    expect(page).not.toContain('este link chegou ao limite')
    // that limit is of who asked: the link still passes on what others ask
    expect(s.app.db.get<{ requests: number }>('SELECT requests FROM stop_links')!.requests).toBe(3)
  })

  it('says it is the link that reached its limit when it is, in the visitor\'s language', async () => {
    const { token: link } = await make()
    s.app.db.run('UPDATE stop_links SET requests = 30')
    const visitor = s.browser()
    const to = (await visitor.post(`/r/${link}?lang=en`, {})).headers.get('location')!
    expect((await visitor.get(to)).text).toContain('this link reached its limit')
    expect((await visitor.get(`/r/${link}?lang=en&not=yours`)).text).toContain('from your network address')
  })

  it('does not say someone is transcribing once the app stopped asking', async () => {
    const { token: link } = await make()
    s.app.db.run('UPDATE stop_links SET heard_at = heard_at - :ago', { ago: DEAF_MS + 1000 })
    const text = (await s.browser().get(`/r/${link}`)).text
    expect(text).toContain('estava transcrevendo')
    expect(text).not.toContain('está transcrevendo')
  })

  it('removes ended links with the rest of what is swept', async () => {
    await make()
    sweep(s.app, Date.now() + 13 * 3_600_000)
    expect(s.app.db.all('SELECT 1 FROM stop_links')).toHaveLength(0)
  })

  it('keeps only a few links for one person', async () => {
    for (let i = 0; i < 8; i++) await make()
    expect(s.app.db.all('SELECT 1 FROM stop_links')).toHaveLength(5)
  })
})
