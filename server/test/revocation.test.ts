import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { changePassword, requestMagicLink, verifyPassword } from '../src/accounts.ts'
import { findSession } from '../src/sessions.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
beforeEach(async () => { s = await testServer({ email: true }) })
afterEach(() => s.close())

const NEXT = 'another long password'

describe('invitations made by someone who lost their standing', () => {
  const setUp = async () => {
    const { id, owner } = await s.workspace('Acme', 'ana@example.com')
    const admin = await s.join(id, 'adm@example.com', 'admin')
    s.mails.length = 0
    await s.api('POST', `/api/v1/workspaces/${id}/invites`, admin.token, { email: 'second@example.com', role: 'admin' })
    const token = s.mailedToken()
    const accept = () => s.api('POST', '/api/v1/auth/accept-invite', null, { token, name: 'Second', password: PASSWORD })
    return { id, owner, admin, accept, member: `/api/v1/workspaces/${id}/members/${admin.user.id}` }
  }

  it('are withdrawn when that person is removed', async () => {
    const { id, owner, accept, member } = await setUp()
    expect((await s.api('DELETE', member, owner.token)).status).toBe(204)
    expect((await accept()).body.error.code).toBe('link_expired')
    const log = (await s.api('GET', `/api/v1/workspaces/${id}/audit`, owner.token)).body
    expect(log.map((e: { action: string; target: string }) => `${e.action} ${e.target}`)).toContain('invite.cancelled second@example.com')
  })

  it('are withdrawn when that person leaves', async () => {
    const left = await setUp()
    await s.api('DELETE', left.member, left.admin.token)
    expect((await left.accept()).status).toBe(400)
  })

  it('are withdrawn on demotion, and an ex-owner can no longer hand out ownership', async () => {
    const demoted = await setUp()
    await s.api('PATCH', demoted.member, demoted.owner.token, { role: 'member' })
    expect((await demoted.accept()).status).toBe(400)

    const second = await s.join(demoted.id, 'bia@example.com', 'owner')
    s.mails.length = 0
    await s.api('POST', `/api/v1/workspaces/${demoted.id}/invites`, second.token, { email: 'o2@example.com', role: 'owner' })
    const asOwner = s.mailedToken()
    await s.api('POST', `/api/v1/workspaces/${demoted.id}/invites`, second.token, { email: 'm2@example.com', role: 'member' })
    const asMember = s.mailedToken()
    await s.api('PATCH', `/api/v1/workspaces/${demoted.id}/members/${second.user.id}`, demoted.owner.token, { role: 'admin' })
    const accept = (token: string) => s.api('POST', '/api/v1/auth/accept-invite', null, { token, name: 'N', password: PASSWORD })
    expect((await accept(asOwner)).status).toBe(400)
    expect((await accept(asMember)).status).toBe(200)
  })
})

describe('a password change', () => {
  const setUp = async () => {
    const { owner } = await s.workspace('Acme', 'ana@example.com')
    const session = () => findSession(s.app.db, owner.token, 'app')!
    const overwrite = () => s.app.db.run("UPDATE users SET password = 'scrypt$changed' WHERE id = :id", { id: owner.user.id })
    return { owner, session, overwrite }
  }

  it('beats a sign-in that was still checking the old password', async () => {
    const { overwrite } = await setUp()
    const login = verifyPassword(s.app, 'ana@example.com', PASSWORD, '10.0.0.1')
    overwrite()
    await expect(login).rejects.toMatchObject({ code: 'wrong_credentials' })
  })

  it('beats another change that was still being worked out', async () => {
    const { session, overwrite } = await setUp()
    const late = changePassword(s.app, session(), PASSWORD, NEXT, '10.0.0.1')
    overwrite()
    await expect(late).rejects.toMatchObject({ code: 'sign_in' })
  })

  it('beats a change from a session that ended meanwhile', async () => {
    const { session } = await setUp()
    const late = changePassword(s.app, session(), PASSWORD, NEXT, '10.0.0.1')
    s.app.db.run('DELETE FROM sessions')
    await expect(late).rejects.toMatchObject({ code: 'sign_in' })
  })

  it('beats a request held open across it', async () => {
    const { id, owner } = await s.workspace('Acme', 'ana@example.com')
    const other = (await s.api('POST', '/api/v1/auth/login', null, { email: 'ana@example.com', password: PASSWORD })).body.token as string
    const body = JSON.stringify({ email: 'late@example.com', role: 'owner' })
    let finish = () => {}
    const status = new Promise<number>((resolve, reject) => {
      const held = request(`${s.url}/api/v1/workspaces/${id}/invites`, {
        method: 'POST', headers: { authorization: `Bearer ${other}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
      }, (res) => { res.resume(); resolve(res.statusCode!) })
      held.on('error', reject)
      held.write(body.slice(0, 5))
      finish = () => held.end(body.slice(5))
    })
    await new Promise((r) => setTimeout(r, 200))
    expect((await s.api('POST', '/api/v1/me/password', owner.token, { current: PASSWORD, password: NEXT })).status).toBe(204)
    finish()
    expect(await status).toBe(401)
    expect((await s.api('GET', `/api/v1/workspaces/${id}/invites`, owner.token)).body).toEqual([])
  })
})

describe('the server', () => {
  it('survives a database error while sending a sign-in link', async () => {
    await s.workspace('Acme', 'ana@example.com')
    requestMagicLink(s.app, 'ana@example.com', '10.0.0.1')
    s.app.db.run('DROP TABLE magic_links')
    await new Promise((r) => setTimeout(r, 50))
    expect(s.logs.join('\n')).toContain('magic link failed')
  })

  it('says once when a proxy is there but not trusted', async () => {
    const warnings = () => s.logs.filter((l) => l.includes('X-Forwarded-For')).length
    await s.send('/api/v1/server')
    expect(warnings()).toBe(0)
    for (let i = 0; i < 2; i++) await s.send('/api/v1/server', { headers: { 'x-forwarded-for': '203.0.113.9' } })
    expect(warnings()).toBe(1)
  })
})
