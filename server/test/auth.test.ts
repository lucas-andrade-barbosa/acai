import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
beforeEach(async () => { s = await testServer({ email: true }) })
afterEach(() => s.close())

const login = (email: string, password = PASSWORD) => s.api('POST', '/api/v1/auth/login', null, { email, password })

describe('signing in', () => {
  it('signs in with a password and out again', async () => {
    const { id } = await s.workspace('Acme', 'ana@example.com')
    const r = await login('ANA@example.com')
    expect(r.status).toBe(200)
    expect(r.body.workspaces).toEqual([{ id, name: 'Acme', role: 'owner' }])
    expect((await s.api('GET', '/api/v1/me', r.body.token)).body.user.email).toBe('ana@example.com')
    expect((await s.api('POST', '/api/v1/auth/logout', r.body.token)).status).toBe(204)
    expect((await s.api('GET', '/api/v1/me', r.body.token)).status).toBe(401)
  })

  it('answers the same for a wrong password and an unknown address', async () => {
    await s.workspace('Acme', 'ana@example.com')
    const wrong = await login('ana@example.com', 'not the password'), unknown = await login('nobody@example.com', 'not the password')
    expect([wrong.status, wrong.body]).toEqual([401, { error: { code: 'wrong_credentials' } }])
    expect([unknown.status, unknown.body]).toEqual([wrong.status, wrong.body])
  })

  it('stops password guessing', async () => {
    await s.workspace('Acme', 'ana@example.com')
    for (let i = 0; i < 10; i++) expect((await login('ana@example.com', `guess number ${i}`)).status).toBe(401)
    const blocked = await login('ana@example.com')
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('stores neither passwords nor tokens as they are', async () => {
    const { owner } = await s.workspace('Acme', 'ana@example.com')
    const stored = JSON.stringify([s.app.db.all('SELECT * FROM users'), s.app.db.all('SELECT * FROM sessions'), s.app.db.all('SELECT * FROM audit')])
    expect(stored).not.toContain(PASSWORD)
    expect(stored).not.toContain(owner.token)
    expect(s.logs.join('\n')).not.toMatch(/ana@example\.com|correct horse/)
  })

  it('ends an expired session', async () => {
    const { owner } = await s.workspace('Acme', 'ana@example.com')
    s.app.db.run('UPDATE sessions SET expires_at = :past', { past: Date.now() - 1 })
    expect((await s.api('GET', '/api/v1/me', owner.token)).status).toBe(401)
  })

  it('sends a magic link that works once', async () => {
    await s.workspace('Acme', 'ana@example.com')
    s.mails.length = 0
    expect((await s.api('POST', '/api/v1/auth/magic', null, { email: 'nobody@example.com' })).status).toBe(202)
    expect((await s.api('POST', '/api/v1/auth/magic', null, { email: 'ana@example.com' })).status).toBe(202)
    await expect.poll(() => s.mails.length).toBe(1)
    const token = s.mailedToken()
    // opening the link, as a mail scanner would, spends nothing
    expect((await s.send(`/magic?token=${token}`)).status).toBe(200)
    expect((await s.api('POST', '/api/v1/auth/magic/verify', null, { token })).status).toBe(200)
    expect((await s.api('POST', '/api/v1/auth/magic/verify', null, { token })).body).toEqual({ error: { code: 'link_expired' } })
  })

  it('signs out other devices when the password changes', async () => {
    const { owner } = await s.workspace('Acme', 'ana@example.com')
    const other = (await login('ana@example.com')).body.token
    const next = 'another good passphrase'
    expect((await s.api('POST', '/api/v1/me/password', owner.token, { current: 'wrong one!', password: next })).status).toBe(401)
    expect((await s.api('POST', '/api/v1/me/password', owner.token, { current: PASSWORD, password: 'short' })).body.error.code).toBe('weak_password')
    expect((await s.api('POST', '/api/v1/me/password', owner.token, { current: PASSWORD, password: next })).status).toBe(204)
    expect((await s.api('GET', '/api/v1/me', other)).status).toBe(401)
    expect((await s.api('GET', '/api/v1/me', owner.token)).status).toBe(200)
    expect((await login('ana@example.com', next)).status).toBe(200)
  })
})

describe('invitations', () => {
  it('cannot take over an account that already exists', async () => {
    const a = await s.workspace('Acme', 'ana@example.com')
    await s.workspace('Beta', 'bia@example.com')
    await s.api('POST', `/api/v1/workspaces/${a.id}/invites`, a.owner.token, { email: 'bia@example.com', role: 'member' })
    const token = s.mailedToken()
    const hijack = await s.api('POST', '/api/v1/auth/accept-invite', null, { token, name: 'x', password: 'my own password 123' })
    expect([hijack.status, hijack.body.error.code]).toEqual([401, 'wrong_credentials'])
    expect((await login('bia@example.com')).status).toBe(200)
    const accepted = await s.api('POST', '/api/v1/auth/accept-invite', null, { token, password: PASSWORD })
    expect(accepted.body.workspaces.map((w: { name: string }) => w.name)).toEqual(['Acme', 'Beta'])
  })

  it('works once, for seven days, and never shows the link when it goes by email', async () => {
    const a = await s.workspace('Acme', 'ana@example.com')
    const made = await s.api('POST', `/api/v1/workspaces/${a.id}/invites`, a.owner.token, { email: 'bia@example.com', role: 'viewer' })
    expect(made.body).toEqual({ id: expect.any(String), link: null })
    const token = s.mailedToken()
    const accept = () => s.api('POST', '/api/v1/auth/accept-invite', null, { token, name: 'Bia', password: PASSWORD })
    s.app.db.run('UPDATE invites SET expires_at = :past', { past: Date.now() - 1 })
    expect((await accept()).body.error.code).toBe('link_expired')
    s.app.db.run('UPDATE invites SET expires_at = :later', { later: Date.now() + 1000 })
    expect((await accept()).status).toBe(200)
    expect((await accept()).body.error.code).toBe('link_expired')
  })

  it('is returned to whoever invites only when there is no email', async () => {
    const quiet = await testServer()
    try {
      const a = await quiet.workspace('Acme', 'ana@example.com')
      const made = await quiet.api('POST', `/api/v1/workspaces/${a.id}/invites`, a.owner.token, { email: 'bia@example.com', role: 'member' })
      expect(made.body.link).toMatch(`${quiet.url}/invite?token=`)
      expect((await quiet.api('POST', '/api/v1/auth/magic', null, { email: 'ana@example.com' })).body.error.code).toBe('email_not_set_up')
    } finally { await quiet.close() }
  })

  it('can be accepted on the web page', async () => {
    const a = await s.workspace('Acme <script>alert(1)</script>', 'ana@example.com')
    await s.api('POST', `/api/v1/workspaces/${a.id}/invites`, a.owner.token, { email: 'bia@example.com', role: 'member' })
    const token = s.mailedToken(), b = s.browser()
    const form = await b.get(`/invite?token=${token}`)
    expect(form.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(form.text).not.toContain('<script')
    expect((await b.post('/invite', { token, name: 'Bia', password: 'short' })).text).toContain('A senha precisa ter')
    const joined = await b.post('/invite', { token, name: 'Bia <img src=x onerror=1>', password: PASSWORD })
    expect([joined.status, joined.headers.get('location')]).toEqual([303, '/'])
    const home = await b.get('/')
    expect(home.text).toContain('Bia &lt;img src=x onerror=1&gt;')
    expect(home.text).not.toContain('<img')
  })
})
