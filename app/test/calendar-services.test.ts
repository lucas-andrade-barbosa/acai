/** Google and Microsoft calendars against a local server that answers like they do. */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { calendarContract } from '@shared/contracts/calendar'
import { oauthContract } from '@shared/contracts/oauth'
import { privacyContract } from '@shared/contracts/privacy'
import { calendarModule } from '@main/modules/calendar'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { privacyModule } from '@main/modules/privacy/privacy'
import { authorize } from '@main/lib/oauth'
import { testHost } from './helpers'

interface Seen { method: string; path: string; query: URLSearchParams; body: URLSearchParams; text: string; token: string | null }
type Answer = [status: number, body?: unknown, headers?: Record<string, string>]

const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const read = async (req: IncomingMessage) => { let text = ''; for await (const c of req) text += c; return text }

/** Every `https://host/...` request lands on `/host/...` of this server. */
function fakeServices() {
  const seen: Seen[] = []
  const state = {
    challenge: '', redirect: '', issued: 0,
    /** tokens the API no longer accepts */
    refused: new Set<string>(),
    /** held back until the test lets it go */
    holdRefresh: null as Promise<void> | null,
    ownAnswer: 'accepted',
    /** what the next creation of an event is answered with */
    created: 200,
  }

  const token = async (body: URLSearchParams): Promise<Answer> => {
    if (body.get('grant_type') === 'authorization_code') {
      const proof = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url')
      if (body.get('code') !== 'the-code' || proof !== state.challenge || body.get('redirect_uri') !== state.redirect) return [400, { error: 'invalid_grant' }]
    } else {
      if (body.get('refresh_token') !== 'refresh-1') return [400, { error: 'invalid_grant' }]
      await state.holdRefresh
    }
    return [200, { access_token: `access-${++state.issued}`, refresh_token: 'refresh-1', expires_in: 3600 }]
  }

  const google = (path: string, query: URLSearchParams): Answer => {
    if (path === '/users/me/calendarList/primary') return [200, { id: 'ana@exemplo.com.br' }]
    if (path === '/users/me/calendarList') {
      return query.get('pageToken') === 'p2'
        ? [200, { items: [{ id: 'gone@exemplo.com.br', summary: 'Compartilhada', selected: true }] }]
        : [200, { items: [{ id: 'ana@exemplo.com.br', summary: 'Ana', primary: true, accessRole: 'owner' }, { id: 'bia@exemplo.com.br', summary: 'Bia', selected: true, accessRole: 'reader' }], nextPageToken: 'p2' }]
    }
    const calendar = decodeURIComponent(path.split('/')[2] ?? '')
    if (calendar === 'gone@exemplo.com.br') return [404, {}]
    const event = (id: string, at: number, people: object[]) => ({ id, summary: id, start: { dateTime: soon(at) }, end: { dateTime: soon(at + 30) }, attendees: people })
    if (calendar === 'bia@exemplo.com.br') {
      // Google marks the calendar's owner as "self", not who is signed in
      return [200, { items: [event('da-bia', 90, [{ email: 'bia@exemplo.com.br', self: true, responseStatus: 'declined' }, { email: 'caio@cliente.com.br' }])] }]
    }
    return query.get('pageToken') === 'e2'
      ? [200, { items: [event('segunda', 120, [{ email: 'ana@exemplo.com.br', self: true }, { email: 'caio@cliente.com.br' }]),
        { ...event('fora', 240, []), eventType: 'outOfOffice' }, { ...event('lembrete', 1500, []), transparency: 'transparent' }] }]
      : [200, { items: [
        event('primeira', 60, [{ email: 'ana@exemplo.com.br', self: true }, { email: 'caio@cliente.com.br' }]),
        event('recusada-por-apelido', 75, [{ email: 'apelido@exemplo.com.br', self: true, responseStatus: 'declined' }, { email: 'caio@cliente.com.br' }]),
      ], nextPageToken: 'e2' }]
  }

  const microsoft = (path: string, query: URLSearchParams): Answer => {
    if (path === '/me') return [200, { mail: 'ana@exemplo.com.br', userPrincipalName: 'ana@empresa.onmicrosoft.com' }]
    if (path === '/me/calendars') {
      return query.get('$skip')
        ? [200, { value: [{ id: 'other', name: 'Outra' }] }]
        : [200, { value: [{ id: 'main', name: 'Calendar', isDefaultCalendar: true, canEdit: true }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendars?$skip=1' }]
    }
    const event = (id: string, at: number, invited: string, answer: string) => ({
      id, subject: id, start: { dateTime: soon(at).slice(0, -1) }, end: { dateTime: soon(at + 30).slice(0, -1) }, responseStatus: { response: answer },
      organizer: { emailAddress: { address: 'caio@cliente.com.br', name: 'Caio' } }, attendees: [{ emailAddress: { address: invited } }],
    })
    return [200, { value: [
      event('reuniao', 60, 'Ana@Empresa.onmicrosoft.com', state.ownAnswer),
      event('recusada-por-apelido', 120, 'apelido@exemplo.com.br', 'declined'),
    ] }]
  }

  const server: Server = createServer((req, res) => void (async () => {
    const url = new URL(req.url!, 'http://fake')
    const [, host, ...rest] = url.pathname.split('/')
    const path = `/${rest.join('/')}`
    const text = await read(req)
    const call: Seen = { method: req.method!, path: `${host}${path}`, query: url.searchParams, body: new URLSearchParams(text), text, token: req.headers.authorization?.replace('Bearer ', '') ?? null }
    seen.push(call)
    let answer: Answer = [404]
    if (path.endsWith('/token')) answer = await token(call.body)
    else if (path === '/revoke') answer = [200]
    else if (!call.token || state.refused.has(call.token)) answer = [401]
    else if (req.method === 'POST' && path.endsWith('/events')) answer = [state.created, { htmlLink: 'https://calendar.google.com/e/1', webLink: 'https://outlook.office.com/e/1' }]
    else if (host === 'www.googleapis.com') answer = google(path.replace('/calendar/v3', ''), url.searchParams)
    else if (host === 'graph.microsoft.com') answer = microsoft(path.replace('/v1.0', ''), url.searchParams)
    res.writeHead(answer[0], { 'content-type': 'application/json', ...answer[2] }).end(JSON.stringify(answer[1] ?? {}))
  })())
  return { server, seen, state }
}

describe('calendar services', () => {
  let t: ReturnType<typeof testHost>
  let fake: ReturnType<typeof fakeServices>
  let origin: string
  let authorizeUrl: URL

  beforeEach(async () => {
    fake = fakeServices()
    await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`
    t = testHost([notesModule, oauthModule, privacyModule(() => ({
      pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: Date.now,
    })), calendarModule({
      http: (url, init) => fetch(url.replace(/^https:\/\//, `${origin}/`), init),
      // the person's browser: signs in and comes back to the app
      open: async (address) => {
        authorizeUrl = new URL(address)
        fake.state.challenge = authorizeUrl.searchParams.get('code_challenge')!
        fake.state.redirect = authorizeUrl.searchParams.get('redirect_uri')!
        const forged = await fetch(`${fake.state.redirect}?code=stolen&state=wrong`)
        expect(forged.status).toBe(400)
        await fetch(`${fake.state.redirect}?code=the-code&state=${authorizeUrl.searchParams.get('state')}`)
      },
    })], { fake: false })
    await t.client(oauthContract).save({ provider: 'google', clientId: 'google-id', clientSecret: 'google-secret' })
    await t.client(oauthContract).save({ provider: 'microsoft', clientId: 'ms-id' })
  })
  afterEach(async () => {
    await t.dispose()
    fake.server.closeAllConnections()
    fake.server.close()
  })
  const api = () => t.client(calendarContract)
  const tokens = () => fake.seen.filter((c) => c.path.endsWith('/token'))
  const hasToken = (id: string) => t.host.ctx('test').secrets.has(`calendar.token.${id}`)

  const event = (accountId: string, calendarId: string) => ({
    accountId, calendarId, requestId: '0b9f7c1e-2222-4d3a-9d1e-000000000001', title: 'Retorno', startsAt: Date.UTC(2030, 0, 7, 13), endsAt: Date.UTC(2030, 0, 7, 13, 30),
    guests: ['caio@cliente.com.br'], location: 'Sala 2', description: 'Próximos passos',
  })
  const posts = () => fake.seen.filter((c) => c.method === 'POST' && c.path.endsWith('/events'))

  it('creates an event only where the person allowed it, and never twice', async () => {
    const reading = await api().connect({ kind: 'google' })
    expect(authorizeUrl.searchParams.get('scope')).toContain('calendar.events.readonly')
    await expect(api().createEvent(event(reading.id, 'ana@exemplo.com.br'))).rejects.toMatchObject({ code: 'calendar_read_only' })
    const account = await api().connect({ kind: 'google', write: true })
    expect(authorizeUrl.searchParams.get('scope')!.split(' ')).toContain('https://www.googleapis.com/auth/calendar.events')
    expect(account).toMatchObject({ canWrite: true, calendars: expect.arrayContaining([expect.objectContaining({ id: 'bia@exemplo.com.br', writable: false })]) })
    await expect(api().createEvent(event(account.id, 'bia@exemplo.com.br'))).rejects.toMatchObject({ code: 'calendar_read_only' })
    expect(posts()).toHaveLength(0)
    expect(await api().createEvent(event(account.id, 'ana@exemplo.com.br'))).toEqual({ url: 'https://calendar.google.com/e/1' })
    expect(posts()[0]!.query.get('sendUpdates')).toBe('all')
    expect(JSON.parse(posts()[0]!.text)).toMatchObject({ id: '0b9f7c1e22224d3a9d1e000000000001', summary: 'Retorno', start: { dateTime: '2030-01-07T13:00:00.000Z' }, attendees: [{ email: 'caio@cliente.com.br' }] })
    // the service already has it: that is success, not a second event
    fake.state.created = 409
    expect(await api().createEvent(event(account.id, 'ana@exemplo.com.br'))).toEqual({ url: null })
    fake.state.created = 403
    await expect(api().createEvent(event(account.id, 'ana@exemplo.com.br'))).rejects.toMatchObject({ code: 'calendar_read_only' })
    // a failure on their side can come after the event was made: not "refused", and the retry carries the same id
    fake.state.created = 503
    await expect(api().createEvent(event(account.id, 'ana@exemplo.com.br'))).rejects.toMatchObject({ code: 'calendar_uncertain' })
    fake.state.created = 200
    await api().createEvent(event(account.id, 'ana@exemplo.com.br'))
    expect(new Set(posts().map((p) => JSON.parse(p.text).id))).toEqual(new Set(['0b9f7c1e22224d3a9d1e000000000001']))
    await expect(api().createEvent({ ...event(account.id, 'ana@exemplo.com.br'), endsAt: 0 })).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('creates a Microsoft event in UTC with its own transaction id', async () => {
    const account = await api().connect({ kind: 'microsoft', write: true })
    expect(authorizeUrl.searchParams.get('scope')).toContain('Calendars.ReadWrite')
    fake.state.created = 201
    expect(await api().createEvent(event(account.id, 'main'))).toEqual({ url: 'https://outlook.office.com/e/1' })
    expect(posts()[0]!.path).toBe('graph.microsoft.com/v1.0/me/calendars/main/events')
    expect(JSON.parse(posts()[0]!.text)).toMatchObject({ transactionId: '0b9f7c1e-2222-4d3a-9d1e-000000000001', subject: 'Retorno', start: { dateTime: '2030-01-07T13:00:00', timeZone: 'UTC' } })
  })

  it('signs in to Google with PKCE and reads every page, keeping what works when a shared calendar is gone', async () => {
    const account = await api().connect({ kind: 'google' })
    expect(account).toMatchObject({ kind: 'google', name: 'ana@exemplo.com.br', error: 'calendar_unreachable' })
    expect(account.lastSyncAt).not.toBeNull()
    expect(account.calendars.map((c) => c.name)).toEqual(['Ana', 'Bia', 'Compartilhada'])
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(tokens()[0]!.body.get('client_secret')).toBe('google-secret')
    const events = await api().upcoming({ days: 1 })
    // Bia declining does not hide her meeting from Ana, and Bia is not taken for Ana
    expect(events.map((e) => e.title)).toEqual(['primeira', 'da-bia', 'segunda'])
    const bia = events.find((e) => e.title === 'da-bia')!
    expect(bia.attendees.map((a) => a.self)).toEqual([false, false])
    const { noteId } = await api().openNote({ eventId: bia.id })
    expect(t.host.ctx('test').use('notes').get(noteId).people.map((p) => p.isMe)).toEqual([false, false])
  })

  it('takes out-of-office time without listing it, and leaves time marked free', async () => {
    t.host.settings.set('calendar.freeDays', [0, 1, 2, 3, 4, 5, 6])
    t.host.settings.set('calendar.freeFrom', '00:00')
    t.host.settings.set('calendar.freeTo', '23:59')
    t.host.settings.set('calendar.freeZone', 'UTC')
    await api().connect({ kind: 'google' })
    const taken = async (minutes: number) => {
      const at = Date.now() + minutes * 60_000
      return !(await api().freeTimes({ length: 15 })).slots.some((s) => s.startsAt < at + 25 * 60_000 && s.endsAt > at + 5 * 60_000)
    }
    expect(await taken(240)).toBe(true)
    expect(await taken(1500)).toBe(false)
    expect((await api().upcoming({ days: 1 })).map((e) => e.title)).not.toContain('fora')
  })

  it('renews a refused token once, and asks to sign in again when that fails too', async () => {
    const account = await api().connect({ kind: 'google' })
    fake.state.refused.add('access-1')
    await api().sync()
    expect(tokens().map((c) => c.body.get('grant_type'))).toEqual(['authorization_code', 'refresh_token'])
    expect((await api().accounts())[0]!.error).toBe('calendar_unreachable')
    for (let i = 1; i < 10; i++) fake.state.refused.add(`access-${i}`)
    await api().sync()
    expect((await api().accounts())[0]).toMatchObject({ id: account.id, error: 'auth_expired' })
  })

  it('does not put a removed account’s token back when a renewal finishes late, and revokes it at Google', async () => {
    const account = await api().connect({ kind: 'google' })
    let release!: () => void
    fake.state.holdRefresh = new Promise((resolve) => { release = resolve })
    fake.state.refused.add('access-1')
    const syncing = api().sync()
    await expect.poll(() => tokens().length).toBe(2)
    await api().remove({ id: account.id })
    release()
    await syncing
    expect(hasToken(account.id)).toBe(false)
    expect(await api().accounts()).toEqual([])
    expect(await api().upcoming({})).toEqual([])
    await expect.poll(() => fake.seen.find((c) => c.path === 'oauth2.googleapis.com/revoke')?.body.get('token')).toBe('refresh-1')
  })

  it('ends the access at Google when everything is deleted, and deletes everything even if Google does not answer', async () => {
    const revoked = () => fake.seen.filter((c) => c.path === 'oauth2.googleapis.com/revoke').map((c) => c.body.get('token'))
    await api().connect({ kind: 'google' })
    await api().connect({ kind: 'microsoft' })
    await t.client(privacyContract).eraseAll({ confirmation: 'APAGAR' })
    expect(revoked()).toEqual(['refresh-1'])
    expect(await api().accounts()).toEqual([])

    await t.client(oauthContract).save({ provider: 'google', clientId: 'google-id', clientSecret: 'google-secret' })
    const account = await api().connect({ kind: 'google' })
    await new Promise<void>((resolve) => { fake.server.close(() => resolve()); fake.server.closeAllConnections() })
    await t.client(privacyContract).eraseAll({ confirmation: 'APAGAR' })
    expect(revoked()).toHaveLength(1)
    expect(hasToken(account.id)).toBe(false)
    expect(await api().accounts()).toEqual([])
  })

  it('forgets the Google secret when the client changes without a new one', async () => {
    const oauth = t.client(oauthContract)
    await oauth.save({ provider: 'google', clientId: 'google-id' })
    expect((await oauth.status()).google.hasSecret).toBe(true)
    await oauth.save({ provider: 'google', clientId: 'another-id' })
    expect((await oauth.status()).google.hasSecret).toBe(false)
  })

  it('signs in to Microsoft, follows pages and knows the person’s other addresses', async () => {
    const account = await api().connect({ kind: 'microsoft' })
    expect(account).toMatchObject({ kind: 'microsoft', name: 'ana@exemplo.com.br', error: null })
    expect(account.calendars.map((c) => c.name)).toEqual(['Calendar', 'Outra'])
    expect(authorizeUrl.pathname).toBe('/common/oauth2/v2.0/authorize')
    expect(authorizeUrl.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/callback$/)
    expect(tokens()[0]!.body.has('client_secret')).toBe(false)
    const [meeting, ...others] = await api().upcoming({ days: 1 })
    expect(others).toEqual([])
    expect(meeting!.attendees.map((a) => [a.email, a.self, a.response])).toEqual([['caio@cliente.com.br', false, null], ['ana@empresa.onmicrosoft.com', true, 'accepted']])
  })

  it('signs in to the organisation’s own directory when one is set', async () => {
    await t.client(oauthContract).save({ provider: 'microsoft', clientId: 'ms-id', tenant: 'exemplo.onmicrosoft.com' })
    await api().connect({ kind: 'microsoft' })
    expect(authorizeUrl.pathname).toBe('/exemplo.onmicrosoft.com/oauth2/v2.0/authorize')
    expect(tokens()[0]!.path).toBe('login.microsoftonline.com/exemplo.onmicrosoft.com/oauth2/v2.0/token')
  })
})

describe('the sign-in listener', () => {
  const config = { authUrl: 'https://entrar.exemplo.com.br/a', tokenUrl: 'https://entrar.exemplo.com.br/t', clientId: 'id', scopes: [] }
  const answer = async () => new Response(JSON.stringify({ access_token: 'a', expires_in: 60 }), { headers: { 'content-type': 'application/json' } })

  it('stops listening once signed in, refused, cancelled or too late', async () => {
    for (const end of ['code', 'error', 'cancel', 'timeout'] as const) {
      let redirect = ''
      const abort = new AbortController()
      const result = authorize(config, {
        http: answer, signal: abort.signal, ...(end === 'timeout' ? { timeoutMs: 50 } : {}),
        open: async (address) => {
          const url = new URL(address)
          redirect = url.searchParams.get('redirect_uri')!
          if (end === 'cancel') abort.abort()
          else if (end !== 'timeout') await fetch(`${redirect}?${end}=x&state=${url.searchParams.get('state')}`)
        },
      })
      await result.catch(() => undefined)
      expect(redirect, end).toContain('/callback')
      await expect(fetch(redirect), end).rejects.toThrow()
    }
  })
})

describe('calendar address redirects', () => {
  const feed = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR'
  const run = async (location: string, from = 'https://exemplo.com.br/a.ics') => {
    const asked: string[] = []
    const t = testHost([notesModule, oauthModule, calendarModule({
      http: async (url) => { asked.push(url); return asked.length === 1 ? new Response(null, { status: 302, headers: { location } }) : new Response(feed) },
    })])
    const error = await t.client(calendarContract).addLink({ url: from }).then((a) => a.error, (e: { code: string }) => e.code)
    await t.dispose()
    return { error, second: asked[1] }
  }

  it('follows safe ones and refuses the rest', async () => {
    expect(await run('/b.ics')).toEqual({ error: null, second: 'https://exemplo.com.br/b.ics' })
    expect((await run('http://exemplo.com.br/b.ics')).error).toBe('calendar_bad_redirect')
    expect((await run('https://192.168.0.10/b.ics')).error).toBe('calendar_bad_redirect')
    for (const host of ['[::ffff:127.0.0.1]', '[::ffff:192.168.0.10]', 'localhost.', 'servidor.local.', '[::]', '[::1]', '[fd00::1]', '[fe90::1]', '100.64.0.1', '127.1', '2130706433']) {
      expect((await run(`https://${host}/b.ics`)).error, host).toBe('calendar_bad_redirect')
    }
    for (const host of ['outro.exemplo.com.br', '100.128.0.1', '[2001:db8::1]']) expect((await run(`https://${host}/b.ics`)).error, host).toBeNull()
    expect((await run('file:///etc/passwd')).error).toBe('calendar_bad_redirect')
  })
})
