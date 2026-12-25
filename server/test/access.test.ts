import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { routes } from '../src/routes/index.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
beforeEach(async () => { s = await testServer() })
afterEach(() => s.close())

/** Fills a route's parameters with real ids where the test has them. */
const fill = (path: string, ids: Record<string, string>): string => path.replace(/:(\w+)/g, (_m, name: string) => ids[name] ?? '00000000-0000-0000-0000-000000000000')

describe('every route', () => {
  it('refuses anonymous callers unless it is meant to be open', async () => {
    const { id } = await s.workspace('Acme', 'ana@example.com')
    for (const route of routes.filter((r) => !r.open)) {
      const path = fill(route.path, { ws: id })
      const r = await s.send(path, { method: route.method, headers: { origin: s.url } })
      // web pages send a visitor to sign in; everything else says no
      expect([path, route.method, r.status]).toEqual([path, route.method, route.method === 'GET' && !path.startsWith('/api/') ? 303 : 401])
    }
  })

  it('hides a workspace from someone who is not in it', async () => {
    const a = await s.workspace('Acme', 'ana@example.com')
    const b = await s.workspace('Beta', 'bia@example.com')
    const invite = await s.api('POST', `/api/v1/workspaces/${a.id}/invites`, a.owner.token, { email: 'carla@example.com', role: 'member' })
    const scoped = routes.filter((r) => r.path.startsWith('/api/') && r.path.includes(':ws'))
    expect(scoped.length).toBeGreaterThanOrEqual(7)
    for (const route of scoped) {
      // once with the other workspace's id, once with their own id and the first one's records
      for (const ws of [a.id, b.id]) {
        const path = fill(route.path, { ws, user: a.owner.user.id, invite: invite.body.id })
        const body = route.method === 'GET' || route.method === 'DELETE' ? undefined : { email: 'eve@example.com', role: 'owner' }
        const r = await s.api(route.method, path, b.owner.token, body)
        if (ws === a.id) expect([path, route.method, r.status]).toEqual([path, route.method, 404])
        else if (/:(user|invite)/.test(route.path)) expect([path, route.method, r.status]).toEqual([path, route.method, 404])
      }
    }
    expect((await s.api('GET', `/api/v1/workspaces/${a.id}/members`, a.owner.token)).body).toHaveLength(1)
    expect((await s.api('GET', `/api/v1/workspaces/${a.id}/invites`, a.owner.token)).body).toHaveLength(1)
  })
})

describe('roles', () => {
  it('lets each role do only its part', async () => {
    const { id, owner } = await s.workspace('Acme', 'ana@example.com')
    const admin = await s.join(id, 'adm@example.com', 'admin')
    const member = await s.join(id, 'mem@example.com', 'member')
    const viewer = await s.join(id, 'vis@example.com', 'viewer')
    const base = `/api/v1/workspaces/${id}`
    const invite = (token: string, role: string) => s.api('POST', `${base}/invites`, token, { email: `${role}-new@example.com`, role })

    for (const who of [member, viewer]) {
      expect((await invite(who.token, 'member')).status).toBe(403)
      expect((await s.api('GET', `${base}/audit`, who.token)).status).toBe(403)
      expect((await s.api('GET', `${base}/invites`, who.token)).status).toBe(403)
      expect((await s.api('PATCH', `${base}/members/${admin.user.id}`, who.token, { role: 'viewer' })).status).toBe(403)
      expect((await s.api('DELETE', `${base}/members/${admin.user.id}`, who.token)).status).toBe(403)
      expect((await s.api('GET', `${base}/members`, who.token)).status).toBe(200)
    }
    expect((await invite(admin.token, 'member')).status).toBe(201)
    expect((await invite(admin.token, 'owner')).status).toBe(403)
    expect((await s.api('PATCH', `${base}/members/${member.user.id}`, admin.token, { role: 'owner' })).status).toBe(403)
    expect((await s.api('PATCH', `${base}/members/${owner.user.id}`, admin.token, { role: 'member' })).status).toBe(403)
    expect((await s.api('DELETE', `${base}/members/${owner.user.id}`, admin.token)).status).toBe(403)
  })

  it('always keeps an owner', async () => {
    const { id, owner } = await s.workspace('Acme', 'ana@example.com')
    const base = `/api/v1/workspaces/${id}/members/${owner.user.id}`
    expect((await s.api('DELETE', base, owner.token)).body.error.code).toBe('last_owner')
    expect((await s.api('PATCH', base, owner.token, { role: 'admin' })).body.error.code).toBe('last_owner')
    await s.join(id, 'bia@example.com', 'owner')
    expect((await s.api('DELETE', base, owner.token)).status).toBe(204)
  })

  it('ends access as soon as someone is removed, and records it', async () => {
    const { id, owner } = await s.workspace('Acme', 'ana@example.com')
    const member = await s.join(id, 'mem@example.com', 'member')
    await s.api('DELETE', `/api/v1/workspaces/${id}/members/${member.user.id}`, owner.token)
    expect((await s.api('GET', `/api/v1/workspaces/${id}/members`, member.token)).status).toBe(404)
    const log = (await s.api('GET', `/api/v1/workspaces/${id}/audit`, owner.token)).body
    expect(log[0]).toMatchObject({ actor: 'ana@example.com', action: 'member.removed', target: 'mem@example.com' })
    expect(log.map((e: { action: string }) => e.action)).toContain('member.joined')
  })
})

describe('the web pages', () => {
  const signedIn = async () => {
    await s.workspace('Acme', 'ana@example.com')
    const b = s.browser()
    const r = await b.post('/login', { email: 'ana@example.com', password: PASSWORD, next: '//evil.example' })
    expect([r.status, r.headers.get('location')]).toEqual([303, '/'])
    expect(r.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/)
    return b
  }

  it('accept forms only from this site, with the session\'s own token', async () => {
    const b = await signedIn()
    const csrf = await b.csrf()
    expect((await b.post('/logout', { csrf }, 'https://evil.example')).status).toBe(403)
    expect((await b.post('/logout', { csrf }, null)).status).toBe(403)
    expect((await b.post('/logout', { csrf }, 'null')).status).toBe(403)
    expect((await b.post('/logout', {})).status).toBe(403)
    expect((await b.post('/logout', { csrf: 'guessed' })).status).toBe(403)
    expect((await b.get('/')).status).toBe(200)
    expect((await b.post('/login', { email: 'ana@example.com', password: PASSWORD }, 'https://evil.example')).status).toBe(403)
    expect((await b.post('/logout', { csrf })).status).toBe(303)
    expect((await b.get('/')).status).toBe(303)
  })

  it('keep cookie and app sign-ins apart', async () => {
    const b = await signedIn()
    expect((await s.send('/api/v1/me', { headers: { cookie: b.cookie() } })).status).toBe(401)
    const app = (await s.api('POST', '/api/v1/auth/login', null, { email: 'ana@example.com', password: PASSWORD })).body.token
    expect((await s.send('/', { headers: { cookie: `acai_session=${app}` } })).status).toBe(303)
  })

  it('forbid scripts, framing and indexing', async () => {
    const r = await s.send('/login')
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(r.headers.get('x-robots-tag')).toContain('noindex')
    expect(r.headers.get('referrer-policy')).toBe('same-origin')
    expect((await s.send('/robots.txt')).text).toContain('Disallow: /')
  })

  it('answer in the reader\'s language', async () => {
    expect((await s.send('/login', { headers: { 'accept-language': 'en-US' } })).text).toContain('<html lang="en">')
    expect((await s.send('/login?lang=pt-BR', { headers: { 'accept-language': 'en-US' } })).text).toContain('Entrar')
  })
})

describe('hostile requests', () => {
  it('serve no files, whatever the path says', async () => {
    for (const path of ['/../../etc/passwd', '/style.css/../../package.json', '/%2e%2e/%2e%2e/etc/passwd', '/api/v1/workspaces/..%2F..%2F..%2Fetc/members', '//etc/passwd', '/test.sqlite', '/api/v1/workspaces/%00/members'])
      expect([path, await s.raw(path)]).toEqual([path, 404])
  })
  it('cap the size and demand JSON', async () => {
    const huge = await s.api('POST', '/api/v1/auth/login', null, { email: 'a@example.com', password: 'x'.repeat(100_000) })
    expect(huge.status).toBe(413)
    const form = await s.send('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"email":"a@example.com","password":"x"}' })
    expect(form.status).toBe(415)
    expect((await s.send('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })).status).toBe(400)
    expect((await s.send('/api/v1/nothing')).status).toBe(404)
    expect((await s.send('/api/v1/me', { method: 'DELETE' })).status).toBe(405)
  })
})
