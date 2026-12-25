import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { aiContract, PROVIDER_IDS } from '@shared/contracts/ai'
import { aiModule } from '@main/modules/ai'
import { logTo } from '@main/core/log'
import { realHttp } from '@main/lib/http'
import { testHost } from './helpers'

interface Seen { method: string; path: string; auth: string; body: Record<string, unknown> }
/** how the stand-in behaves; a test changes what it needs */
let service: { scope: string | undefined; nonce: string; expiresIn: number; refresh: string | null; wrongNonce: boolean; issuer: string; audience: string; revoke: number; gemini: string; chat: string[]; mistral: string[]; refuse: (Refusal | null)[]; claims: Record<string, unknown> }
interface Refusal { status: number; body: unknown }
let server: Server, base: string, seen: Seen[], opened: URL[]
let t: ReturnType<typeof testHost>
/** what the person does on the sign-in page */
let person: (page: URL) => void
/** what the browser showed after each answer, and the changes to what the page sends back */
let shown: string[], back: Record<string, string | null>

const sse = (events: unknown[]): string => `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`
const part = (value: unknown): string => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
const ours = generateKeyPairSync('rsa', { modulusLength: 2048 }), theirs = generateKeyPairSync('rsa', { modulusLength: 2048 })
/** the key that signs, what the token says of it, and what is published; a test changes what it needs */
let signing: { with: KeyObject | null; head: Record<string, unknown>; keys: unknown; status: number }
const identity = (clientId: string): string => {
  const said = `${part(signing.head)}.${part({ iss: service.issuer || base, aud: [service.audience || clientId], sub: 'user-1', iat: Date.now() / 1000, exp: Date.now() / 1000 + 600, nonce: service.wrongNonce ? 'other' : service.nonce, ...service.claims })}`
  return `${said}.${signing.with ? sign('RSA-SHA256', Buffer.from(said), signing.with).toString('base64url') : ''}`
}

beforeEach(async () => {
  seen = []; opened = []; shown = []; back = {}
  signing = { with: ours.privateKey, head: { alg: 'RS256', kid: 'k1' }, keys: { keys: [{ ...theirs.publicKey.export({ format: 'jwk' }), kid: 'k0' }, { ...ours.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] }, status: 200 }
  service = { scope: 'openid offline_access resource.invoke chatgpt.tokens.use.direct', nonce: '', expiresIn: 3600, refresh: null, wrongNonce: false, issuer: '', audience: '', revoke: 200, gemini: '', chat: [], mistral: [], refuse: [], claims: {} }
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d: Buffer) => { raw += d.toString() })
    req.on('end', () => {
      const path = req.url ?? '/'
      const body = (req.headers['content-type']?.includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw))) as Record<string, unknown>
      seen.push({ method: req.method ?? '', path, auth: req.headers.authorization ?? '', body })
      const json = (value: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      const stream = (events: unknown[]) => res.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse(events))
      if (path === '/api/accounts/oauth/token') {
        if (body.grant_type === 'refresh_token' && service.refresh) return json({ error: { code: service.refresh } }, 400)
        const no = body.grant_type === 'authorization_code' ? service.refuse.shift() : null
        if (no) return res.writeHead(no.status, { 'content-type': 'application/json', 'x-request-id': 'req-42' }).end(JSON.stringify(no.body))
        const n = seen.filter((s) => s.path === path).length
        return json({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: service.expiresIn, scope: service.scope, id_token: identity(String(body.client_id)) })
      }
      // the tab that was waiting was sent on to the page
      if (path.startsWith('/api/accounts/authorize?')) { opened.push(new URL(path, base)); person(new URL(path, base)); return res.writeHead(200).end('the page again') }
      if (path === '/.well-known/openid-configuration') return json({ revocation_endpoint: `${base}/revoke`, jwks_uri: `${base}/jwks` })
      if (path === '/jwks') return json(signing.keys, signing.status)
      if (path === '/revoke') return json({}, service.revoke)
      // a wrong key as Gemini and Grok answer it: 400, the first inside a list
      if (path.startsWith('/gemini/')) return json([{ error: { code: 400, message: service.gemini, status: 'INVALID_ARGUMENT' } }], 400)
      if (path.startsWith('/xai/')) return json({ code: 'Client specified an invalid argument', error: 'Incorrect API key provided: sk***. You can obtain an API key from https://console.x.ai.' }, 400)
      if (path === '/mistral/chat/completions') {
        const first = !service.mistral.length
        service.mistral.push(raw)
        const thinking = (text: string) => ({ choices: [{ delta: { content: [{ type: 'thinking', thinking: [{ type: 'text', text }] }] } }] })
        return stream(first
          ? [thinking('vou '), thinking('ver'), { choices: [{ delta: { content: [{ type: 'text', text: 'Um momento.' }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'm1', function: { name: 'now', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }]
          : [{ choices: [{ delta: { content: 'pronto' }, finish_reason: 'stop' }] }])
      }
      if (path === '/v1/models' && req.headers.authorization?.startsWith('Bearer access-')) {
        return json({ models: [{ slug: 'plan-big', display_name: 'Big', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'max' }, { effort: 'ultra' }] }, { slug: 'plan-mini', display_name: 'Mini', visibility: 'list' }, { slug: 'hidden', visibility: 'hide' }] })
      }
      if (path === '/v1/responses') return stream([{ type: 'response.output_text.delta', delta: 'OK' }, { type: 'response.completed', response: { status: 'completed', output: [] } }])
      if (path === '/api/v1/auth/keys') return json({ key: 'sk-or-from-sign-in' })
      if (path === '/api/v1/models') return json({ data: [{ id: 'models/gemini-x' }] })
      if (path === '/api/v1/chat/completions') {
        const first = !service.chat.length
        service.chat.push(raw)
        return stream(first
          ? [{ choices: [{ delta: { reasoning_content: 'pensando' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'now', arguments: '{}' }, extra_content: { google: { thought_signature: 'signed' } } }] }, finish_reason: 'tool_calls' }] }]
          : [{ choices: [{ delta: { content: 'pronto' }, finish_reason: 'stop' }] }])
      }
      return json({ error: { message: 'no' } }, 404)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  let registered = 0
  person = (page) => {
    const chatgpt = page.pathname === '/api/accounts/authorize'
    service.nonce = page.searchParams.get('nonce') ?? ''
    const to = new URL(page.searchParams.get(chatgpt ? 'redirect_uri' : 'callback_url')!)
    to.searchParams.set('code', 'the-code')
    to.searchParams.set('state', page.searchParams.get('state')!)
    if (page.searchParams.get('client_id') === 'dynamic_agent_client') to.searchParams.set('client_id', `oaiapp_${++registered}`)
    for (const [k, v] of Object.entries(back)) { if (v === null) to.searchParams.delete(k); else to.searchParams.set(k, v) }
    // a page that arrives after its test has ended stays with that test
    const mine = shown, at = mine.push('') - 1
    void fetch(to).then(async (r) => { mine[at] = await r.text() }, () => { mine[at] = 'cut off' })
  }
  t = testHost([aiModule({ http: realHttp, open: (url) => { opened.push(new URL(url)); person(new URL(url)) } })])
  t.host.settings.set('ai.urls', { chatgpt: `${base}/v1`, 'chatgpt.auth': base, openrouter: `${base}/api/v1`, 'openrouter.auth': base, gemini: `${base}/gemini`, xai: `${base}/xai`, mistral: `${base}/mistral` })
})
afterEach(async () => {
  await t.dispose()
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const api = () => t.client(aiContract)
const ai = () => t.host.ctx('test').use('ai')
const ask = [{ role: 'user' as const, content: 'oi' }]
const of = async (id: string) => (await api().status()).providers.find((p) => p.id === id)!

describe('the list of services', () => {
  it('shows the best known first and says which can be signed in to', async () => {
    const { providers } = await api().status()
    expect(providers.map((p) => p.id)).toEqual([...PROVIDER_IDS])
    expect(providers.filter((p) => p.featured).map((p) => p.name)).toEqual(['Claude', 'ChatGPT', 'DeepSeek', 'Grok', 'Gemini', 'Muse (Meta AI)'])
    expect(providers.filter((p) => p.signIn).map((p) => p.id)).toEqual(['chatgpt', 'openrouter'])
  })
})

describe('signing in with ChatGPT', () => {
  it('registers this installation, takes models of the plan and asks with its token', async () => {
    const status = await api().signIn({ provider: 'chatgpt' })
    const page = opened[0]!.searchParams
    expect(page.get('client_id')).toBe('dynamic_agent_client')
    expect(page.get('agent_name_hint')).toBe('Açaí')
    expect(page.get('ext_agent_host_id')).toMatch(/^urn:uuid:[0-9a-f-]{36}$/)
    expect(page.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
    expect(page.get('scope')).toContain('chatgpt.tokens.use.direct')
    expect(page.get('code_challenge_method')).toBe('S256')
    expect(seen[0]!.body).toMatchObject({ grant_type: 'authorization_code', client_id: 'oaiapp_1', code: 'the-code', resource: `${base}/v1` })
    expect(status).toMatchObject({ smart: 'chatgpt/plan-big', fast: 'chatgpt/plan-mini' })
    expect(await of('chatgpt')).toMatchObject({ configured: true, hasKey: true, key: 'account' })
    expect(await api().models({ provider: 'chatgpt' })).toEqual([{ id: 'plan-big', name: 'Big', efforts: ['low', 'max'] }, { id: 'plan-mini', name: 'Mini', efforts: null }])

    expect((await ai().complete({ messages: ask, maxTokens: 50 })).text).toBe('OK')
    const asked = seen.findLast((s) => s.path === '/v1/responses')!
    expect(asked.auth).toBe('Bearer access-1')
    expect(asked.body).toMatchObject({ model: 'plan-big', store: false, stream: true })
    expect(asked.body).not.toHaveProperty('max_output_tokens')
    // nothing the window reads carries a token
    expect(JSON.stringify([status, t.sent])).not.toMatch(/access-|refresh-/)
  })

  it('signing in again keeps the id it was given; after signing out another account may come', async () => {
    await api().signIn({ provider: 'chatgpt' })
    await api().signIn({ provider: 'chatgpt' })
    expect(opened[1]!.searchParams.get('client_id')).toBe('oaiapp_1')
    expect(opened[1]!.searchParams.has('agent_name_hint')).toBe(false)
    await api().removeKey({ provider: 'chatgpt' })
    await api().signIn({ provider: 'chatgpt' })
    expect(opened[2]!.searchParams.get('client_id')).toBe('dynamic_agent_client')
    expect(opened[2]!.searchParams.get('ext_agent_host_id')).toBe(opened[0]!.searchParams.get('ext_agent_host_id'))
  })

  it('gives its tools inside a namespace, with the reasoning asked for in full', async () => {
    await api().signIn({ provider: 'chatgpt' })
    await ai().complete({ model: 'chatgpt/gpt-6-luna', messages: ask, tools: [{ name: 'now', description: 'The time', input: { type: 'object' }, run: async () => 'noon' }] })
    expect(seen.findLast((s) => s.path === '/v1/responses')!.body).toMatchObject({ include: ['reasoning.encrypted_content'], tools: [{ type: 'namespace', name: 'acai', tools: [{ type: 'function', name: 'now' }] }] })
  })

  it('renews a token that is ending, and asks to sign in again when that is refused', async () => {
    service.expiresIn = 30
    await api().signIn({ provider: 'chatgpt' })
    await ai().complete({ messages: ask })
    const renewals = seen.filter((s) => s.body.grant_type === 'refresh_token')
    expect(renewals.at(-1)!.body).toMatchObject({ client_id: 'oaiapp_1', resource: `${base}/v1` })
    expect(renewals.at(-1)!.body).not.toHaveProperty('scope')
    service.refresh = 'refresh_token_reused'
    t.host.settings.declare({ 'chat.model': z.string().default('') })
    t.host.settings.set('chat.model', 'chatgpt/plan-small')
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_signin' })
    // no longer shown as connected, and the model chosen waits for the next sign-in
    expect(await of('chatgpt')).toMatchObject({ configured: false, hasKey: false })
    expect((await api().status()).smart).toBe('chatgpt/plan-big')
    // so does the one chosen in a conversation, until another service takes over
    expect(t.host.settings.get('chat.model')).toBe('chatgpt/plan-small')
    await api().setKey({ provider: 'gemini', key: 'g-1' })
    expect(t.host.settings.get('chat.model')).toBe('')
  })

  it('renews once for questions asked together', async () => {
    service.expiresIn = 30
    await api().signIn({ provider: 'chatgpt' })
    service.expiresIn = 3600
    const before = seen.filter((s) => s.body.grant_type === 'refresh_token').length
    await Promise.all([ai().complete({ messages: ask }), ai().complete({ messages: ask }), ai().complete({ messages: ask })])
    expect(seen.filter((s) => s.body.grant_type === 'refresh_token')).toHaveLength(before + 1)
  })

  it('says when the account could not be told of the sign-out', async () => {
    await api().signIn({ provider: 'chatgpt' })
    service.revoke = 500
    expect(await api().removeKey({ provider: 'chatgpt' })).toMatchObject({ stillAllowed: true, smart: '' })
  })

  it.each([
    ['the plan was not allowed', () => { service.scope = 'openid offline_access' }, 'ai_plan'],
    ['the answer is not the one that was asked for', () => { service.wrongNonce = true }, 'oauth_failed'],
    ['the identity comes from someone else', () => { service.issuer = 'https://elsewhere.example' }, 'oauth_failed'],
    ['the identity is meant for another app', () => { service.audience = 'oaiapp_other' }, 'oauth_failed'],
    ['the answer does not say what was allowed', () => { service.scope = undefined }, 'oauth_failed'],
    ['the identity names no account', () => { service.claims = { sub: '' } }, 'oauth_failed'],
    ['the identity does not say when it was issued', () => { service.claims = { iat: undefined } }, 'oauth_failed'],
    ['the identity is for several apps and does not say which asked', () => { service.claims = { aud: ['oaiapp_1', 'oaiapp_other'] } }, 'oauth_failed'],
    ['the person says no', () => { person = (page) => { void fetch(`${page.searchParams.get('redirect_uri')!}?error=access_denied&state=${page.searchParams.get('state')!}`) } }, 'oauth_denied'],
  ])('stays signed out when %s', async (_, arrange, code) => {
    arrange()
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code })
    expect(await of('chatgpt')).toMatchObject({ configured: false, hasKey: false })
    expect((await api().status()).smart).toBe('')
    // what was issued and not kept is ended at the service; a person who said no was issued nothing
    if (code !== 'oauth_denied') await vi.waitFor(() => expect(seen.filter((s) => s.path === '/revoke')).toMatchObject([{ body: { token: 'refresh-1', client_id: 'oaiapp_1' } }]))
    else expect(seen.some((s) => s.path === '/revoke')).toBe(false)
  })

  it.each([
    ['another key signed it', () => { signing.with = theirs.privateKey }],
    ['its key is not published', () => { signing.head.kid = 'k9' }],
    ['it names no key', () => { delete signing.head.kid }],
    ['it says it needs no signature', () => { signing.head.alg = 'none'; signing.with = null }],
    ['it names another algorithm', () => { signing.head.alg = 'HS256' }],
    ['the keys cannot be fetched', () => { signing.status = 503 }],
    ['the keys are not a set', () => { signing.keys = {} }],
  ])('connects nothing when the identity is not vouched for: %s', async (_, arrange) => {
    arrange()
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'oauth_failed' })
    expect(await of('chatgpt')).toMatchObject({ configured: false, hasKey: false })
    await vi.waitFor(() => expect(shown[0]).toContain(FAILED))
    await vi.waitFor(() => expect(seen.some((s) => s.path === '/revoke' && s.body.token === 'refresh-1')).toBe(true))
  })

  it('takes the keys at the sign-in and not for what comes after', async () => {
    service.expiresIn = 30
    await api().signIn({ provider: 'chatgpt' })
    await ai().complete({ messages: ask })
    expect(seen.filter((s) => s.path === '/jwks')).toHaveLength(1)
  })

  it('can be given up on while the browser is open', async () => {
    person = () => undefined
    const waiting = api().signIn({ provider: 'chatgpt' })
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    await api().cancelSignIn()
    await expect(waiting).rejects.toMatchObject({ code: 'oauth_cancelled' })
  })

  it('signing out erases the tokens, tells the service and leaves no model chosen', async () => {
    await api().signIn({ provider: 'chatgpt' })
    const status = await api().removeKey({ provider: 'chatgpt' })
    expect(status).toMatchObject({ smart: '', fast: '' })
    expect(await of('chatgpt')).toMatchObject({ configured: false, hasKey: false })
    await vi.waitFor(() => expect(seen.find((s) => s.path === '/revoke')?.body).toMatchObject({ token: 'refresh-1', client_id: 'oaiapp_1' }))
  })

  it('takes no typed key, and a demo never opens the real page', async () => {
    await expect(api().setKey({ provider: 'chatgpt', key: 'sk-1' })).rejects.toMatchObject({ code: 'ai_not_set' })
    t.host.settings.set('ai.urls', {})
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'ai_offline' })
    expect(opened).toHaveLength(0)
  })
})

const GRANT: Refusal = { status: 400, body: { error: 'invalid_grant', error_description: 'code the-code of ana@example.com' } }
const WORKED = 'You can close this window and go back to Açaí.', FAILED = 'That did not work'

describe('when ChatGPT refuses the first exchange', () => {
  const exchanges = () => seen.filter((s) => s.body.grant_type === 'authorization_code')
  const client = () => t.host.settings.get<string>('ai.chatgpt.client')

  it('goes on once by itself, in the same tab, with the id it was given', async () => {
    service.refuse = [GRANT]
    await api().signIn({ provider: 'chatgpt' })
    expect(opened).toHaveLength(2)
    const [first, second] = opened.map((p) => p.searchParams)
    expect(second!.get('client_id')).toBe('oaiapp_1')
    for (const fresh of ['state', 'nonce', 'code_challenge']) expect(second!.get(fresh)).not.toBe(first!.get(fresh))
    expect(new URL(second!.get('redirect_uri')!).pathname).toBe('/auth/callback')
    expect(exchanges().map((s) => s.body.client_id)).toEqual(['oaiapp_1', 'oaiapp_1'])
    expect(await of('chatgpt')).toMatchObject({ configured: true })
    expect(client()).toBe('oaiapp_1')
    await vi.waitFor(() => expect(shown[1]).toContain(WORKED))
    expect(shown[0]).toBe('the page again')
    expect(t.sent.filter((s) => s.channel === 'ai:refusedOnce')).toHaveLength(1)
  })

  it('stops at the second refusal, forgets the id and registers anew the next time', async () => {
    service.refuse = [GRANT, GRANT]
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'ai_not_released' })
    expect(exchanges()).toHaveLength(2)
    await vi.waitFor(() => expect(shown[1]).toContain(FAILED))
    expect(shown.join()).not.toContain(WORKED)
    expect(client()).toBe('')
    expect(await of('chatgpt')).toMatchObject({ configured: false })
    await api().signIn({ provider: 'chatgpt' })
    expect(opened[2]!.searchParams.get('client_id')).toBe('dynamic_agent_client')
  })

  describe('and the page that opened again', () => {
    /** refused once, and the page is open again: `then` is what the person does there */
    const again = async (code: string, then: (page: URL) => void) => {
      service.refuse = [GRANT]
      const usual = person
      person = (page) => { if (opened.length === 1) usual(page) }
      const ended = expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code })
      await vi.waitFor(() => expect(opened).toHaveLength(2))
      then(opened[1]!)
      await ended
      expect(exchanges()).toHaveLength(1)
      expect(client()).toBe('')
    }
    it('is given up on: that is what is told, not that the account was refused', () => again('oauth_cancelled', () => { void api().cancelSignIn() }))
    it('is turned down: that is what is told', () => again('oauth_denied', (page) => { void fetch(`${page.searchParams.get('redirect_uri')!}?error=access_denied&state=${page.searchParams.get('state')!}`) }))
    it('is left until time is up: that is what is told', async () => {
      const waits: (() => void)[] = [], real = setTimeout
      // only the five minutes of a sign-in are passed over
      const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => { if (ms === 300_000) waits.push(fn); return real(fn, ms, ...rest) }) as typeof setTimeout)
      onTestFinished(() => timers.mockRestore())
      await again('oauth_timeout', () => waits.at(-1)!())
    })
  })

  it.each([
    ['names the plan', { status: 403, body: { error: 'plan_not_eligible' } }, 'ai_plan'],
    ['is down', { status: 503, body: {} }, 'ai_down'],
    ['has too many requests', { status: 429, body: {} }, 'ai_busy'],
    ['says something else', { status: 400, body: { error: { code: 'invalid_request' } } }, 'oauth_failed'],
  ] as const)('asks only once when the answer %s', async (_, answer, code) => {
    service.refuse = [answer]
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code })
    expect(opened).toHaveLength(1)
    await vi.waitFor(() => expect(shown[0]).toContain(FAILED))
  })

  it('logs the number, the word and the request, and nothing that was sent or received', async () => {
    const file = join(t.dir, 'sign-in.log')
    logTo(file)
    service.refuse = [GRANT, { status: 400, body: { error: 'ana@example.com', error_description: 'the-code' } }]
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toBeDefined()
    const logged = readFileSync(file, 'utf8').split('\n').filter((line) => line.includes('ChatGPT sign-in failed'))
    expect(logged).toHaveLength(2)
    expect(logged[0]).toContain('"again":true,"status":400,"reason":"invalid_grant","requestId":"req-42"')
    expect(logged[1]).toContain('"status":400,"reason":null,"requestId":"req-42"')
    const secret = exchanges().flatMap((s) => [String(s.body.code), String(s.body.code_verifier)])
    for (const said of ['ana@', 'oaiapp_', ...secret]) expect(logged.join()).not.toContain(said)
  })
})

describe('what comes back from the page of ChatGPT', () => {
  it.each([
    ['names no id', { client_id: null }, 'oauth_failed'],
    ['gives back the placeholder', { client_id: 'dynamic_agent_client' }, 'oauth_failed'],
    ['comes from another service', { iss: 'https://elsewhere.example' }, 'oauth_failed'],
  ])('is not exchanged when it %s', async (_, change, code) => {
    back = change
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code })
    expect(seen.some((s) => s.body.grant_type)).toBe(false)
    await vi.waitFor(() => expect(shown[0]).toContain(FAILED))
  })

  it('is taken when it names the service itself, and the page says so only after the exchange', async () => {
    back = { iss: base }
    await api().signIn({ provider: 'chatgpt' })
    await vi.waitFor(() => expect(shown[0]).toContain(WORKED))
    service.wrongNonce = true
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'oauth_failed' })
    await vi.waitFor(() => expect(shown[1]).toContain(FAILED))
  })

  it('may not name another id than the one that was sent', async () => {
    await api().signIn({ provider: 'chatgpt' })
    back = { client_id: 'oaiapp_other' }
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'oauth_failed' })
  })

  it('tokens of another account are revoked, and the connected one is left alone', async () => {
    await api().signIn({ provider: 'chatgpt' })
    service.claims = { sub: 'user-2' }
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'oauth_failed' })
    await vi.waitFor(() => expect(seen.filter((s) => s.path === '/revoke').map((s) => s.body)).toMatchObject([{ token: 'refresh-2', client_id: 'oaiapp_1' }]))
  })

  it('what the connected id is given again is not revoked when it fails the check: that would end the access in use', async () => {
    await api().signIn({ provider: 'chatgpt' })
    service.wrongNonce = true
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'oauth_failed' })
    expect(seen.some((s) => s.path === '/revoke')).toBe(false)
  })

  it('may not bring another account in the place of the one connected', async () => {
    service.expiresIn = 30
    await api().signIn({ provider: 'chatgpt' })
    // which account it is outlives a renewal
    await ai().complete({ messages: ask })
    service.claims = { sub: 'user-2' }
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'oauth_failed' })
    expect(await of('chatgpt')).toMatchObject({ configured: true })
    await api().signIn({ provider: 'chatgpt', another: true })
  })

  it('goes to the path an earlier id was registered with', async () => {
    t.host.settings.set('ai.chatgpt.client', 'oaiapp_old')
    await api().signIn({ provider: 'chatgpt' })
    expect(opened[0]!.searchParams.get('client_id')).toBe('oaiapp_old')
    expect(new URL(opened[0]!.searchParams.get('redirect_uri')!).pathname).toBe('/callback')
  })

  it('a refusal there that names the plan is told as that', async () => {
    person = (page) => { void fetch(`${page.searchParams.get('redirect_uri')!}?error=plan_not_eligible&state=${page.searchParams.get('state')!}`) }
    await expect(api().signIn({ provider: 'chatgpt' })).rejects.toMatchObject({ code: 'ai_plan' })
  })
})

describe('changing the ChatGPT account', () => {
  const other = () => api().signIn({ provider: 'chatgpt', another: true })
  const revoked = () => seen.filter((s) => s.path === '/revoke').map((s) => s.body)
  beforeEach(async () => {
    service.claims = { email: 'ana@example.com' }
    await api().signIn({ provider: 'chatgpt' })
    service.claims = { name: 'Bia' }
  })
  /** the first account still answers, with its own id */
  const kept = async () => {
    expect(await of('chatgpt')).toMatchObject({ configured: true, account: 'ana@example.com' })
    expect(t.host.settings.get('ai.chatgpt.client')).toBe('oaiapp_1')
    expect(revoked()).toEqual([])
    expect((await ai().complete({ messages: ask })).text).toBe('OK')
    expect(seen.findLast((s) => s.path === '/v1/responses')!.auth).toBe('Bearer access-1')
  }

  it('registers anew, and only then ends the access of the one left', async () => {
    const status = await other()
    expect(opened[1]!.searchParams.get('client_id')).toBe('dynamic_agent_client')
    expect(opened[1]!.searchParams.has('id_token_hint')).toBe(false)
    expect(await of('chatgpt')).toMatchObject({ configured: true, account: 'Bia' })
    expect(t.host.settings.get('ai.chatgpt.client')).toBe('oaiapp_2')
    expect(revoked()).toMatchObject([{ token: 'refresh-1', client_id: 'oaiapp_1' }])
    expect(status.stillAllowed).toBeUndefined()
  })

  it('says when the service could not be told of the one left', async () => {
    service.revoke = 500
    expect(await other()).toMatchObject({ stillAllowed: true })
    expect(await of('chatgpt')).toMatchObject({ account: 'Bia' })
  })

  it('given up halfway, the first one goes on working', async () => {
    person = () => undefined
    const waiting = other()
    const ended = expect(waiting).rejects.toMatchObject({ code: 'oauth_cancelled' })
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    await api().cancelSignIn()
    await ended
    await kept()
  })

  it('refused, the first one goes on working', async () => {
    service.refuse = [GRANT, GRANT]
    await expect(other()).rejects.toMatchObject({ code: 'ai_not_released' })
    await kept()
  })
})

describe('signing in with OpenRouter', () => {
  it('says that it worked as soon as the page answers, and a new sign-in replaces the key', async () => {
    await api().signIn({ provider: 'openrouter' })
    await api().signIn({ provider: 'openrouter', another: true })
    expect(seen.filter((s) => s.path === '/api/v1/auth/keys')).toHaveLength(2)
    await vi.waitFor(() => expect(shown).toEqual([expect.stringContaining(WORKED), expect.stringContaining(WORKED)]))
  })

  it('keeps the key the account hands over, encrypted', async () => {
    await api().signIn({ provider: 'openrouter' })
    const page = opened[0]!.searchParams
    expect(page.get('callback_url')).toMatch(/^http:\/\/localhost:\d+\/callback$/)
    expect(page.get('code_challenge_method')).toBe('S256')
    expect(seen[0]).toMatchObject({ path: '/api/v1/auth/keys', body: { code: 'the-code', code_challenge_method: 'S256' } })
    // what was sent to get the key is what the challenge was made of
    expect(createHash('sha256').update(String(seen[0]!.body.code_verifier)).digest('base64url')).toBe(page.get('code_challenge'))
    expect(await of('openrouter')).toMatchObject({ configured: true, hasKey: true })
  })
})

describe('models that reason, and Google’s names', () => {
  it('a refusal on OpenRouter ends the wait, though it carries no state', async () => {
    person = (page) => { void fetch(`${page.searchParams.get('callback_url')!}?error=access_denied`) }
    await expect(api().signIn({ provider: 'openrouter' })).rejects.toMatchObject({ code: 'oauth_denied' })
  })

  it('sends the reasoning back with the tool call, and drops the prefix of a model name', async () => {
    await api().signIn({ provider: 'openrouter' })
    expect(await api().models({ provider: 'openrouter' })).toEqual([{ id: 'gemini-x', name: 'Gemini X', efforts: null }])
    const r = await ai().complete({ model: 'openrouter/gemini-x', messages: ask, tools: [{ name: 'now', description: 'The time', input: { type: 'object' }, run: async () => 'noon' }] })
    expect(r.text).toBe('pronto')
    expect(JSON.parse(service.chat[1]!).messages.at(-2)).toMatchObject({ role: 'assistant', reasoning_content: 'pensando', tool_calls: [{ extra_content: { google: { thought_signature: 'signed' } } }] })
  })
})

describe('how other services answer', () => {
  it.each([['gemini', 'Please pass a valid API key'], ['gemini', 'Invalid Auth key.'], ['xai', '']] as const)('a wrong key on %s is told apart from a bad model: %s', async (provider, words) => {
    service.gemini = words
    await api().setKey({ provider, key: 'sk-wrong' })
    expect(await api().test({ provider })).toMatchObject({ ok: false, code: 'ai_key' })
  })

  it('reads Mistral’s thinking as thinking, and sends it back with the tool call', async () => {
    await api().setKey({ provider: 'mistral', key: 'sk-1' })
    const got: string[] = []
    const r = await ai().complete({ model: 'mistral/mistral-large-latest', messages: ask, onText: (d) => got.push(d), tools: [{ name: 'now', description: 'The time', input: { type: 'object' }, run: async () => 'noon' }] })
    expect(r.text).toBe('Um momento.\n\npronto')
    expect(got.join('')).toBe(r.text)
    expect(JSON.parse(service.mistral[1]!).messages.at(-2).content).toEqual([
      { type: 'thinking', thinking: [{ type: 'text', text: 'vou ' }, { type: 'text', text: 'ver' }] }, { type: 'text', text: 'Um momento.' },
    ])
  })
})
