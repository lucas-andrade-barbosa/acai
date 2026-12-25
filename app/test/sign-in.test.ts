/** Signing in to a calendar from the button to the next meeting, against a local server that stands for Google. */
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { calendarContract } from '@shared/contracts/calendar'
import { authorize } from '@main/lib/oauth'
import { calendarModule } from '@main/modules/calendar'
import notesModule from '@main/modules/notes'
import { oauthModule } from '@main/modules/oauth'
import { oauthContract } from '@shared/contracts/oauth'
import { testHost } from './helpers'

const CLIENT = '123-abc.apps.googleusercontent.com'
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

/** Google's sign-in page, its tokens and its calendar, each at the path of its real host. */
function google() {
  const state = {
    /** what the person does on the page */
    person: 'agrees' as 'agrees' | 'refuses' | 'leaves',
    /** the reason it gives for renewing no access, though those it gave still work */
    refusal: null as string | null,
    account: 'ana@exemplo.com.br', allow: (_scope: string) => true, tokens: true, down: false,
    /** held back until the test lets it go */
    hold: null as Promise<void> | null,
  }
  const pages: URL[] = [], grants: string[] = [], codes = new Map<string, { client: string; challenge: string; scope: string; redirect: string; account: string }>()
  const server = createServer((req, res) => void (async () => {
    const url = new URL(req.url!, 'http://local'), path = url.pathname
    let text = ''
    for await (const chunk of req) text += chunk
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (path === '/accounts.google.com/o/oauth2/v2/auth') {
      pages.push(url)
      const p = url.searchParams, back = new URL(p.get('redirect_uri')!)
      if (state.person === 'leaves') return res.end('<h1>Entrar</h1>')
      back.searchParams.set('state', p.get('state')!)
      if (state.person === 'refuses') back.searchParams.set('error', 'access_denied')
      else {
        const code = `code-${codes.size}`
        codes.set(code, { client: p.get('client_id')!, challenge: p.get('code_challenge')!, scope: p.get('scope')!.split(' ').filter(state.allow).join(' '), redirect: p.get('redirect_uri')!, account: state.account })
        back.searchParams.set('code', code)
      }
      return res.writeHead(302, { location: back.href }).end()
    }
    if (path === '/oauth2.googleapis.com/token') {
      if (state.down) return req.socket.destroy()
      const body = new URLSearchParams(text)
      grants.push(body.get('grant_type')!)
      await state.hold
      if (body.get('grant_type') === 'refresh_token') return state.tokens && !state.refusal ? json({ access_token: `renewed ${body.get('refresh_token')}`, expires_in: 3600 }) : json({ error: state.refusal ?? 'invalid_grant' }, 400)
      const given = codes.get(body.get('code')!)
      const proof = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url')
      if (!given || proof !== given.challenge || body.get('redirect_uri') !== given.redirect || body.get('client_id') !== given.client) return json({ error: 'invalid_grant' }, 400)
      codes.delete(body.get('code')!)
      return json({ access_token: `access ${given.account}`, refresh_token: given.account, expires_in: 3600, scope: given.scope })
    }
    const token = req.headers.authorization ?? ''
    if (!state.tokens && !token.includes('novo')) return json({}, 401)
    const id = token.split(' ').at(-1)!
    if (path.endsWith('/calendarList/primary')) return json({ id })
    if (path.endsWith('/calendarList')) return json({ items: [{ id, summary: 'Pessoal', primary: true, accessRole: 'owner' }] })
    const at = (minutes: number) => ({ dateTime: new Date(Date.now() + minutes * 60_000).toISOString() })
    return json({ items: [{ id: 'kickoff', summary: 'Kickoff', start: at(20), end: at(50), attendees: [{ email: 'caio@cliente.com.br' }] }] })
  })())
  return { server, state, pages, grants }
}

describe('signing in to a calendar', () => {
  let g: ReturnType<typeof google>
  let t: ReturnType<typeof testHost>
  /** what the computer does when asked to open a page */
  let browser: (url: string) => Promise<unknown>
  let origin: string
  const start = (signInMs?: number) => {
    const local = (url: string) => url.replace(/^https:\/\//, `${origin}/`)
    browser = (url) => fetch(local(url))
    t = testHost([notesModule, oauthModule({ google: { clientId: CLIENT, clientSecret: 's', verified: false }, microsoft: null }), calendarModule({
      http: (url, init) => fetch(local(url), init), ...(signInMs ? { signInMs } : {}), open: async (url) => { await browser(url) },
    })], { fake: false })
  }
  beforeEach(async () => { g = google(); origin = `http://127.0.0.1:${await listen(g.server)}`; start() })
  afterEach(async () => { await t.dispose(); g.server.closeAllConnections(); g.server.close() })
  const api = () => t.client(calendarContract)
  const back = () => g.pages.at(-1)!.searchParams.get('redirect_uri')!
  const scopes = () => g.pages.at(-1)!.searchParams.get('scope')!

  it('ends with the account’s address and the next meeting, having asked only to read', async () => {
    expect(await api().connect({ kind: 'google' })).toMatchObject({ name: 'ana@exemplo.com.br', error: null, canWrite: false })
    expect(scopes()).toBe('https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly')
    expect((await api().upcoming({ limit: 1 })).map((e) => e.title)).toEqual(['Kickoff'])
    // the reminders before meetings read the same list, and are on unless the person turned them off
    expect(new URL(back()).hostname).toBe('127.0.0.1')
    await expect(fetch(back())).rejects.toThrow()
  })

  it('takes no answer that does not carry its own state, and goes on waiting for the real one', async () => {
    g.state.person = 'leaves'
    const connecting = api().connect({ kind: 'google' })
    await expect.poll(() => g.pages.length).toBe(1)
    for (const forged of ['code=stolen&state=wrong', 'code=stolen', 'error=access_denied&state=wrong']) expect((await fetch(`${back()}?${forged}`)).status).toBe(400)
    expect(g.grants).toEqual([])
    g.state.person = 'agrees'
    await api().reopenSignIn()
    expect(await connecting).toMatchObject({ name: 'ana@exemplo.com.br' })
    // it was the same page, so whichever of the two is used works
    expect(g.pages[1]!.href).toBe(g.pages[0]!.href)
    await api().reopenSignIn()
    expect(g.pages).toHaveLength(2)
  })

  it('says why nothing was connected: refused, closed, cancelled, no browser, no internet, boxes left empty', async () => {
    const code = () => api().connect({ kind: 'google' }).then(() => 'connected', (e: { code: string }) => e.code)
    g.state.person = 'refuses'
    expect(await code()).toBe('oauth_denied')
    g.state.person = 'leaves'
    const waiting = code()
    await expect.poll(() => g.pages.length).toBe(2)
    await api().cancelConnect()
    expect(await waiting).toBe('oauth_cancelled')
    g.state.person = 'agrees'
    g.state.allow = (s) => !s.includes('events')
    expect(await code()).toBe('calendar_read_denied')
    g.state.allow = () => true
    g.state.down = true
    expect(await code()).toBe('oauth_unreachable')
    const real = browser
    browser = async () => { throw new Error('no program for https') }
    expect(await code()).toBe('oauth_no_browser')
    browser = real
    g.state.down = false
    await t.dispose()
    start(80)
    g.state.person = 'leaves'
    expect(await code()).toBe('oauth_timeout')
    await expect(fetch(back())).rejects.toThrow()
    expect(await api().accounts()).toEqual([])
    // and the next try works
    g.state.person = 'agrees'
    await t.dispose()
    start()
    expect(await code()).toBe('connected')
  })

  it('connects nothing when the person gives up while the service is still answering', async () => {
    let release!: () => void
    g.state.hold = new Promise((resolve) => { release = resolve })
    const connecting = api().connect({ kind: 'google' }).catch((e: { code: string }) => e.code)
    await expect.poll(() => g.grants.length).toBe(1)
    await api().cancelConnect()
    release()
    expect(await connecting).toBe('oauth_cancelled')
    expect(await api().accounts()).toEqual([])
  })

  it('lets go of the first when a second one begins', async () => {
    g.state.person = 'leaves'
    const first = api().connect({ kind: 'google' }).catch((e: { code: string }) => e.code)
    await expect.poll(() => g.pages.length).toBe(1)
    g.state.person = 'agrees'
    expect(await api().connect({ kind: 'google' })).toMatchObject({ name: 'ana@exemplo.com.br' })
    expect(await first).toBe('oauth_cancelled')
  })

  it('knows that an access ended, and one sign-in brings the same account back with what it could do', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    g.state.tokens = false
    await api().sync()
    expect(await api().accounts()).toMatchObject([{ id, error: 'auth_expired' }])
    // what was read stays on the screen
    expect(await api().upcoming({})).toHaveLength(1)
    g.state.tokens = true
    expect(await api().connect({ kind: 'google', accountId: id })).toMatchObject({ id, error: null, canWrite: true })
    expect(g.pages.at(-1)!.searchParams.get('login_hint')).toBe('ana@exemplo.com.br')
    expect(scopes().split(' ')).toContain('https://www.googleapis.com/auth/calendar.events')
    expect(await api().accounts()).toHaveLength(1)
  })

  it('leaves the account that waited as it is when another one signs in instead', async () => {
    const { id } = await api().connect({ kind: 'google' })
    g.state.account = 'novo@exemplo.com.br'
    const other = await api().connect({ kind: 'google', accountId: id })
    expect(other.id).not.toBe(id)
    expect((await api().accounts()).map((a) => a.name)).toEqual(['ana@exemplo.com.br', 'novo@exemplo.com.br'])
  })

  it('asks for creating events only when that is wanted, and does not lose it to a later sign-in that only reads', async () => {
    const { id } = await api().connect({ kind: 'google' })
    expect(await api().connect({ kind: 'google', accountId: id, write: true })).toMatchObject({ id, canWrite: true })
    expect(await api().connect({ kind: 'google' })).toMatchObject({ id, canWrite: true, error: null })
    // unless that access had ended, and nobody had noticed yet: then the new one is what works
    const { secrets } = t.host
    secrets.set(`calendar.token.${id}`, JSON.stringify({ ...JSON.parse(secrets.get(`calendar.token.${id}`)!), expiresAt: 0, refreshToken: null }))
    expect(await api().connect({ kind: 'google' })).toMatchObject({ id, canWrite: false, error: null })
  })

  /** makes the app renew the access before it uses it again */
  const age = (id: string) => {
    const { secrets } = t.host, key = `calendar.token.${id}`
    secrets.set(key, JSON.stringify({ ...JSON.parse(secrets.get(key)!), expiresAt: 0 }))
  }

  it('takes the new access when the old one’s client is gone, though the old one still works for a while', async () => {
    const own = { provider: 'google' as const, clientId: 'own.apps.googleusercontent.com', clientSecret: 'own-secret' }
    await t.client(oauthContract).save(own)
    const { id } = await api().connect({ kind: 'google', write: true })
    await t.client(oauthContract).save({ ...own, clientId: '' })
    expect(await api().connect({ kind: 'google' })).toMatchObject({ id, error: null, canWrite: false })
    age(id)
    await api().sync()
    expect(await api().accounts()).toMatchObject([{ id, error: null }])
  })

  it.each(['known', 'not noticed yet'])('takes the new access when the old one is refused for another reason than its age (%s)', async (when) => {
    const { id } = await api().connect({ kind: 'google', write: true })
    age(id)
    g.state.refusal = 'unauthorized_client'
    if (when === 'known') {
      await api().sync()
      expect(await api().accounts()).toMatchObject([{ id, error: 'oauth_failed' }])
    }
    expect(await api().connect({ kind: 'google' })).toMatchObject({ id, error: null, canWrite: false })
    expect(await api().accounts()).toMatchObject([{ id, error: null }])
  })

  it('says that a fixed port is taken, before opening any page', async () => {
    const taken = createServer()
    const port = await listen(taken)
    let opened = false
    await expect(authorize({ authUrl: 'https://a.exemplo.com.br', tokenUrl: 'https://a.exemplo.com.br', clientId: 'c', scopes: [], port }, { http: fetch as never, open: () => { opened = true } }))
      .rejects.toMatchObject({ code: 'oauth_port' })
    expect(opened).toBe(false)
    taken.close()
  })
})
