import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { auditLog } from '../src/audit.ts'
import type { Doc, Share, SignedIn } from '../src/protocol.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
let ws: string
let owner: SignedIn, ana: SignedIn, bia: SignedIn, vera: SignedIn, outsider: SignedIn

const boot = async (email = true) => {
  s = await testServer({ email })
  const made = await s.workspace('Acme', 'dono@example.com')
  ws = made.id
  owner = made.owner
  ana = await s.join(ws, 'ana@example.com', 'member')
  bia = await s.join(ws, 'bia@example.com', 'member')
  vera = await s.join(ws, 'vera@example.com', 'viewer')
  outsider = (await s.workspace('Beta', 'out@example.com')).owner
  s.mails.length = 0
}
beforeEach(() => boot())
afterEach(() => s.close())

const doc: Doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Orçamento aprovado' }] }] }
const share = async (who: SignedIn, extra: Record<string, unknown> = {}): Promise<Share> => {
  const r = await s.api<Share>('POST', `/api/v1/workspaces/${ws}/shares`, who.token, { noteId: randomUUID(), title: 'Planejamento', doc, visibility: 'private', ...extra })
  expect(r.status).toBe(201)
  return r.body
}
const invite = (who: SignedIn, sh: Share, email: string) => s.api('POST', `/api/v1/shares/${sh.id}/guests`, who.token, { email })
const guests = async (who: SignedIn, sh: Share) => (await s.api<{ id: string; email: string }[]>('GET', `/api/v1/shares/${sh.id}/guests`, who.token)).body
/** The path of the address in the newest message. */
const mailed = () => new URL(/https?:\/\/\S+/.exec(s.mails.at(-1)!.text)![0]).pathname
const read = (at: string) => s.browser().get(at)
const guest = async (sh: Share, email = 'cliente@example.org', who = ana) => {
  expect((await invite(who, sh, email)).status).toBe(201)
  return mailed()
}
const signIn = async (who: SignedIn) => {
  const b = s.browser()
  expect((await b.post('/login', { email: who.user.email, password: PASSWORD })).status).toBe(303)
  const csrf = await b.csrf()
  return { ...b, submit: (to: string, fields: Record<string, string> = {}) => b.post(to, { csrf, ...fields }) }
}

describe('inviting someone from outside', () => {
  it('mails them an address of their own, which reads the note with no account', async () => {
    const sh = await share(ana, { title: 'Compre agora' })
    const r = await invite(ana, sh, 'Cliente@Example.org')
    expect([r.status, r.body]).toEqual([201, { member: false, link: null }])
    expect(s.mails.map((m) => m.to)).toEqual(['cliente@example.org'])
    // whoever invites chooses the title and the address: the message carries none of their words
    expect(s.mails[0]!.text + s.mails[0]!.subject).not.toContain('Compre agora')
    const at = mailed()
    expect(at).toMatch(/^\/g\/[\w-]{20,}$/)
    const page = await read(at)
    expect(page.status).toBe(200)
    expect(page.text).toContain('Orçamento aprovado')
    expect(page.headers.get('x-robots-tag')).toContain('noindex')
    // the address is a secret: it is not kept, and not written to the log
    expect(JSON.stringify(s.app.db.all('SELECT * FROM share_guests'))).not.toContain(at.slice(3))
    expect(s.logs.join('\n')).not.toContain(at.slice(3))
    // and it opens nothing else
    expect((await read(new URL(sh.url).pathname)).status).toBe(303)
    expect((await read('/shared')).status).toBe(303)
  })

  it('shows a transcript only when the share has one', async () => {
    const at = await guest(await share(ana))
    expect((await read(at)).text).not.toContain('id="transcript"')
    const with_ = await guest(await share(ana, { transcript: [{ speaker: null, startMs: 0, text: 'bom dia' }] }))
    expect((await read(with_)).text).toContain('bom dia')
  })

  it('is for the owner of the share alone, and not for a viewer', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    for (const who of [bia, owner, outsider]) {
      expect((await invite(who, sh, 'x@example.org')).status).toBe(404)
      expect((await s.api('GET', `/api/v1/shares/${sh.id}/guests`, who.token)).status).toBe(404)
    }
    expect((await s.api('PATCH', `/api/v1/workspaces/${ws}/members/${ana.user.id}`, owner.token, { role: 'viewer' })).status).toBe(204)
    expect((await invite(ana, sh, 'x@example.org')).status).toBe(403)
    expect(s.mails).toEqual([])
    expect((await s.api('POST', `/api/v1/shares/${sh.id}/guests`, null, { email: 'x@example.org' })).status).toBe(401)
  })

  it('stops when removed, when the share ends and when its owner leaves', async () => {
    const sh = await share(ana)
    const first = await guest(sh), [entry] = await guests(ana, sh)
    // another share's guest cannot be removed through this one, nor by someone else
    const other = await share(bia)
    expect((await s.api('DELETE', `/api/v1/shares/${other.id}/guests/${entry!.id}`, bia.token)).status).toBe(404)
    expect((await s.api('DELETE', `/api/v1/shares/${sh.id}/guests/${entry!.id}`, bia.token)).status).toBe(404)
    expect((await read(first)).status).toBe(200)
    expect((await s.api('DELETE', `/api/v1/shares/${sh.id}/guests/${entry!.id}`, ana.token)).status).toBe(204)
    expect((await read(first)).status).toBe(404)

    const again = await guest(sh)
    s.app.db.run('UPDATE shares SET expires_at = :then WHERE id = :id', { then: Date.now() - 1, id: sh.id })
    expect((await read(again)).status).toBe(404)
    expect((await invite(ana, sh, 'tarde@example.org')).status).toBe(400)
    s.app.db.run('UPDATE shares SET expires_at = NULL WHERE id = :id', { id: sh.id })
    expect((await read(again)).status).toBe(200)

    expect((await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${ana.user.id}`, owner.token)).status).toBe(204)
    expect((await read(again)).status).toBe(404)
  })

  it('replaces the address when the same person is invited again', async () => {
    const sh = await share(ana)
    const old = await guest(sh), fresh = await guest(sh)
    expect([(await read(old)).status, (await read(fresh)).status]).toEqual([404, 200])
    expect(await guests(ana, sh)).toHaveLength(1)
  })

  it('names someone of the workspace on the note instead', async () => {
    const sh = await share(ana)
    const r = await invite(ana, sh, 'bia@example.com')
    expect(r.body).toEqual({ member: true, link: null })
    expect(mailed()).toBe(new URL(sh.url).pathname)
    expect((await (await signIn(bia)).get(new URL(sh.url).pathname)).status).toBe(200)
    expect(await guests(ana, sh)).toEqual([])
    expect((await invite(ana, sh, 'ana@example.com')).status).toBe(400)
  })

  it('is off where the workspace does not allow open links, and taken back when that rule arrives', async () => {
    const sh = await share(ana)
    const at = await guest(sh)
    const rules = { publicLinks: false, transcripts: true, maxExpiryDays: null, retentionDays: null }
    expect((await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, owner.token, rules)).status).toBe(204)
    expect((await read(at)).status).toBe(404)
    const refused = await invite(ana, sh, 'novo@example.org')
    expect([refused.status, refused.body.error.code]).toEqual([403, 'guests_off'])
    // someone of the workspace may still be named
    expect((await invite(ana, sh, 'bia@example.com')).status).toBe(201)
  })

  it('leaves nothing behind when the message cannot be sent', async () => {
    const sh = await share(ana)
    s.app.mail.send = async () => { throw new Error('down') }
    expect((await invite(ana, sh, 'x@example.org')).status).toBe(502)
    expect(await guests(ana, sh)).toEqual([])
  })

  it('keeps the address sent before when a new one cannot be mailed', async () => {
    const sh = await share(ana)
    const at = await guest(sh)
    s.app.mail.send = async () => { throw new Error('down') }
    expect((await invite(ana, sh, 'cliente@example.org')).status).toBe(502)
    expect((await read(at)).status).toBe(200)
    expect(await guests(ana, sh)).toHaveLength(1)
  })

  it('does not fill one address with invitations, whoever sends them', async () => {
    const mine = await share(ana), theirs = await share(bia)
    for (let i = 0; i < 3; i++) expect((await invite(ana, mine, 'alvo@example.org')).status).toBe(201)
    expect((await invite(bia, theirs, 'alvo@example.org')).status).toBe(429)
    expect((await invite(ana, mine, 'alvo@example.org')).status).toBe(429)
    expect(s.mails).toHaveLength(3)
    expect((await invite(ana, mine, 'outro@example.org')).status).toBe(201)
  })

  it('says an invitation to a member was sent only when it was', async () => {
    const sh = await share(ana)
    s.app.mail.send = async () => { throw new Error('down') }
    const r = await invite(ana, sh, 'bia@example.com')
    expect(r.body).toEqual({ member: true, link: sh.url })
    const page = (await (await signIn(ana)).submit(`/shares/${sh.id}/guests`, { email: 'bia@example.com' }))
    expect(page.status).toBe(200)
    expect(page.text).toContain('não pôde ser enviado')
    expect(page.text).not.toContain('Convite enviado')
  })

  it('shows a viewer who they invited before, and no way to invite', async () => {
    const sh = await share(ana)
    await guest(sh)
    expect((await s.api('PATCH', `/api/v1/workspaces/${ws}/members/${ana.user.id}`, owner.token, { role: 'viewer' })).status).toBe(204)
    const page = (await (await signIn(ana)).get(new URL(sh.url).pathname)).text
    expect(page).toContain('cliente@example.org')
    expect(page).not.toContain('id="guest-email"')
  })

  it('ends the access of people outside when the note is made private, not when it stays private', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    const at = await guest(sh)
    expect((await (await signIn(ana)).get(new URL(sh.url).pathname)).text).toContain('estes convites acabam')
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { visibility: 'private' })).status).toBe(200)
    expect((await read(at)).status).toBe(404)
    expect(await guests(ana, sh)).toEqual([])
    expect(auditLog(s.app.db, ws).find((e) => e.action === 'share.guest_removed')).toMatchObject({ target: 'cliente@example.org' })
    // sharing the same note again, as the app does, with more or less
    const again = await share(ana, { noteId: sh.noteId, visibility: 'workspace' })
    const second = await guest(again)
    await share(ana, { noteId: sh.noteId, visibility: 'private' })
    expect((await read(second)).status).toBe(404)
    const third = await guest(again)
    await share(ana, { noteId: sh.noteId, visibility: 'private', title: 'Outro' })
    expect((await read(third)).status).toBe(200)
  })

  it('does not let people outside back into an expired share that is renewed until the owner says so', async () => {
    const sh = await share(ana)
    const at = await guest(sh)
    s.app.db.run('UPDATE shares SET expires_at = 1 WHERE id = :id', { id: sh.id })
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { expiresAt: null })).status).toBe(200)
    expect((await read(at)).status).toBe(404)
    const [entry] = (await s.api<{ id: string; paused: boolean }[]>('GET', `/api/v1/shares/${sh.id}/guests`, ana.token)).body
    expect(entry!.paused).toBe(true)
    const mine = await signIn(ana)
    expect((await mine.get(new URL(sh.url).pathname)).text).toContain('Devolver o acesso')
    expect((await (await signIn(bia)).submit(`/shares/${sh.id}/guests/${entry!.id}/resume`)).status).toBe(404)
    expect((await mine.submit(`/shares/${sh.id}/guests/${entry!.id}/resume`)).status).toBe(303)
    expect((await read(at)).status).toBe(200)
  })

  it('ends the address of someone who joined the workspace and was removed', async () => {
    const sh = await share(ana), other = await share(bia)
    const mine = await guest(sh), theirs = await guest(other, undefined, bia)
    const joined = await s.join(ws, 'cliente@example.org', 'member')
    // inviting a member again leaves them no address from before
    expect((await invite(bia, other, 'cliente@example.org')).body.member).toBe(true)
    expect((await read(theirs)).status).toBe(404)
    expect((await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${joined.user.id}`, owner.token)).status).toBe(204)
    expect((await read(mine)).status).toBe(404)
    expect(await guests(ana, sh)).toEqual([])
  })

  it('writes down each person whose invitation ends or waits', async () => {
    const log = () => auditLog(s.app.db, ws).filter((e) => /^share\.guest_(removed|paused|resumed)$/.test(e.action)).map((e) => [e.action, e.target]).reverse()
    const sh = await share(ana)
    await guest(sh, 'um@example.org')
    s.app.db.run('UPDATE shares SET expires_at = 1 WHERE id = :id', { id: sh.id })
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { expiresAt: null })
    const [entry] = await guests(ana, sh)
    await s.api('POST', `/api/v1/shares/${sh.id}/guests/${entry!.id}/resume`, ana.token)
    await s.api('DELETE', `/api/v1/shares/${sh.id}`, ana.token)
    await guest(await share(bia), 'dois@example.org', bia)
    await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${bia.user.id}`, owner.token)
    await guest(await share(ana), 'tres@example.org')
    await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, owner.token, { publicLinks: false, transcripts: true, maxExpiryDays: null, retentionDays: null })
    expect(log()).toEqual([['share.guest_paused', 'um@example.org'], ['share.guest_resumed', 'um@example.org'], ['share.guest_removed', 'um@example.org'],
      ['share.guest_removed', 'dois@example.org'], ['share.guest_removed', 'tres@example.org']])
  })

  it('limits how many a note has and how fast one person invites', async () => {
    const sh = await share(ana)
    for (let i = 0; i < 50; i++) s.app.db.run('INSERT INTO share_guests (id, share_id, email, token_hash, created_at) VALUES (:id, :share, :email, :id, 0)', { id: `g${i}`, share: sh.id, email: `g${i}@example.org` })
    const full = await invite(ana, sh, 'mais@example.org')
    expect([full.status, full.body.error.code]).toEqual([400, 'too_many_people'])
    // sending again to someone already invited is not one more
    expect((await invite(ana, sh, 'g1@example.org')).status).toBe(201)
    for (let i = 2; i < 20; i++) await invite(ana, sh, `g${i}@example.org`)
    expect((await invite(ana, sh, 'g1@example.org')).status).toBe(429)
  })

  it('is recorded for the administrator, who also sees how many a link has', async () => {
    const sh = await share(ana)
    await guest(sh)
    const [entry] = await guests(ana, sh)
    await s.api('DELETE', `/api/v1/shares/${sh.id}/guests/${entry!.id}`, ana.token)
    expect(auditLog(s.app.db, ws).filter((e) => e.action.startsWith('share.guest_')).map((e) => [e.action, e.target]))
      .toEqual([['share.guest_removed', 'cliente@example.org'], ['share.guest_invited', 'cliente@example.org']])
    await guest(sh)
    const page = (await (await signIn(owner)).get(`/admin/${ws}`)).text
    expect(page).toContain('+1 de fora')
    expect(page).toContain('Convidou para ler uma nota')
    expect(page).toContain('cliente@example.org')
  })

  it('gives the owner the address to send on a server without email', async () => {
    await s.close()
    await boot(false)
    const sh = await share(ana)
    const r = await invite(ana, sh, 'cliente@example.org')
    expect((await read(new URL(r.body.link).pathname)).status).toBe(200)
    expect((await s.api('GET', `/api/v1/shares/${sh.id}/guests`, ana.token)).text).not.toContain('/g/')
  })
})

describe('the owner’s reading page', () => {
  it('invites and removes people, and nobody else sees the list', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    const at = new URL(sh.url).pathname
    const mine = await signIn(ana)
    expect((await mine.get(at)).text).toContain(`action="/shares/${sh.id}/guests"`)
    const sent = await mine.submit(`/shares/${sh.id}/guests`, { email: 'cliente@example.org' })
    expect([sent.status, sent.headers.get('location')]).toEqual([303, `${at}?invited=1`])
    const link = mailed()
    const shown = (await mine.get(`${at}?invited=1`)).text
    expect(shown).toContain('cliente@example.org')
    const theirs = (await (await signIn(bia)).get(at)).text
    expect(theirs).not.toContain('cliente@example.org')
    expect(theirs).not.toContain('/guests')
    expect((await (await signIn(bia)).submit(`/shares/${sh.id}/guests`, { email: 'x@example.org' })).status).toBe(404)
    // a form from another site, or without the page's token, does nothing
    expect((await mine.post(`/shares/${sh.id}/guests`, { email: 'x@example.org' })).status).toBe(403)
    const remove = /action="(\/shares\/[\w-]+\/guests\/[\w-]+\/remove)"/.exec(shown)![1]!
    expect((await mine.submit(remove)).status).toBe(303)
    expect((await read(link)).status).toBe(404)
  })

  it('shows the address to hand over once, on a server without email', async () => {
    await s.close()
    await boot(false)
    const sh = await share(ana)
    const mine = await signIn(ana)
    const made = await mine.submit(`/shares/${sh.id}/guests`, { email: 'cliente@example.org' })
    const link = /<code>([^<]+)<\/code>/.exec(made.text)![1]!
    expect((await read(new URL(link).pathname)).status).toBe(200)
    expect((await mine.get(new URL(sh.url).pathname)).text).not.toContain('/g/')
  })
})
