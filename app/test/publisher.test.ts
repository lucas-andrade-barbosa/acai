/** The clients of whoever publishes a build: how they come in, which one is used, and that an access stays with its own. */
import { afterEach, describe, expect, it } from 'vitest'
import { calendarContract } from '@shared/contracts/calendar'
import { oauthContract } from '@shared/contracts/oauth'
import { calendarModule } from '@main/modules/calendar'
import notesModule from '@main/modules/notes'
import { oauthModule } from '@main/modules/oauth'
import { publisher as built, type Publisher } from '@main/publisher'
import { publisherFrom } from '../publisher.config'
import { testHost } from './helpers'

const GOOGLE = '123-abc.apps.googleusercontent.com', MICROSOFT = '0b9f7c1e-2222-4d3a-9d1e-000000000001'
const NONE: Publisher = { google: null, microsoft: null }
const BOTH: Publisher = { google: { clientId: GOOGLE, clientSecret: 'pub-secret', verified: false }, microsoft: { clientId: MICROSOFT } }

describe('the clients a build is made with', () => {
  it('are none in the repository, and none when the variables are missing or empty', () => {
    expect(built).toEqual(NONE)
    expect(publisherFrom({})).toEqual(NONE)
    expect(publisherFrom({ ACAI_GOOGLE_CLIENT_ID: '', ACAI_GOOGLE_CLIENT_SECRET: ' ', ACAI_MICROSOFT_CLIENT_ID: '' })).toEqual(NONE)
  })
  it('come from the environment, and count as verified only when it says so', () => {
    const env = { ACAI_GOOGLE_CLIENT_ID: ` ${GOOGLE}\n`, ACAI_GOOGLE_CLIENT_SECRET: 'pub-secret', ACAI_MICROSOFT_CLIENT_ID: MICROSOFT }
    expect(publisherFrom(env)).toEqual(BOTH)
    expect(publisherFrom({ ...env, ACAI_GOOGLE_VERIFIED: 'true' }).google!.verified).toBe(true)
    expect(publisherFrom({ ...env, ACAI_GOOGLE_VERIFIED: 'false' }).google!.verified).toBe(false)
  })
  it('stop the build when they cannot be right, without writing them', () => {
    for (const env of [{ ACAI_GOOGLE_CLIENT_ID: 'my-value' }, { ACAI_MICROSOFT_CLIENT_ID: 'my-value' }, { ACAI_GOOGLE_CLIENT_SECRET: 'my-value' }]) {
      const error = (() => { try { publisherFrom(env); return '' } catch (e) { return String(e) } })()
      expect(error).toContain(Object.keys(env)[0])
      expect(error).not.toContain('my-value')
    }
  })
})

describe('which client signs in', () => {
  let t: ReturnType<typeof testHost>
  let asked: { client: string; secret: string | null; grant: string; address: string }[]
  let refuse = false
  let opened: URL
  const start = (publisher: Publisher, dir?: string) => {
    asked = []; refuse = false
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    t = testHost([notesModule, oauthModule(publisher), calendarModule({
      http: async (url, init) => {
        const { pathname } = new URL(url)
        if (pathname.endsWith('/token')) {
          const body = new URLSearchParams(init!.body as string)
          asked.push({ client: body.get('client_id')!, secret: body.get('client_secret'), grant: body.get('grant_type')!, address: url })
          return json({ access_token: `a${asked.length}`, refresh_token: 'r', expires_in: 3600 })
        }
        if (refuse && new Headers(init?.headers).get('authorization') === 'Bearer a1') return json({}, 401)
        if (pathname.endsWith('/primary')) return json({ id: 'ana@exemplo.com.br' })
        if (pathname.endsWith('/calendarList')) return json({ items: [{ id: 'ana@exemplo.com.br', primary: true }] })
        if (pathname.endsWith('/me')) return json({ mail: 'ana@empresa.exemplo.com.br' })
        if (pathname.endsWith('/calendars')) return json({ value: [{ id: 'main', name: 'Calendar', isDefaultCalendar: true }] })
        return json({ items: [], value: [] })
      },
      open: async (address) => {
        opened = new URL(address)
        await fetch(`${opened.searchParams.get('redirect_uri')}?code=c&state=${opened.searchParams.get('state')}`)
      },
    })], { fake: false, ...(dir ? { dir } : {}) })
  }
  const api = () => t.client(calendarContract), oauth = () => t.client(oauthContract)
  const key = (id: string) => `calendar.token.${id}`
  afterEach(() => t.dispose())

  it('says that a build without them cannot sign in, before any browser opens', async () => {
    start(NONE)
    expect(await oauth().status()).toMatchObject({ google: { ready: false, warns: false }, microsoft: { ready: false } })
    await expect(api().connect({ kind: 'google' })).rejects.toMatchObject({ code: 'oauth_no_client' })
    await expect(api().connect({ kind: 'microsoft' })).rejects.toMatchObject({ code: 'oauth_no_client' })
    expect(asked).toEqual([])
  })

  it('signs in with the publisher’s, which the interface never gets to see', async () => {
    start(BOTH)
    const status = await oauth().status()
    expect(status).toEqual({ google: { clientId: '', hasSecret: false, ready: true, warns: true }, microsoft: { clientId: '', tenant: 'common', ready: true } })
    await api().connect({ kind: 'google' })
    expect(asked).toMatchObject([{ client: GOOGLE, secret: 'pub-secret' }])
    // a directory saved for an app of the person's own says nothing about the publisher's
    t.host.settings.set('oauth.microsoft.tenant', 'exemplo.onmicrosoft.com')
    await api().connect({ kind: 'microsoft' })
    expect(opened.pathname).toBe('/common/oauth2/v2.0/authorize')
    expect(asked[1]).toMatchObject({ client: MICROSOFT, secret: null })
  })

  it('does not speak of a warning once Google has verified the app, or when the person uses their own', async () => {
    start({ ...BOTH, google: { ...BOTH.google!, verified: true } })
    expect((await oauth().status()).google.warns).toBe(false)
    await t.dispose()
    start(BOTH)
    await oauth().save({ provider: 'google', clientId: 'own', clientSecret: 'own-secret' })
    expect((await oauth().status()).google).toEqual({ clientId: 'own', hasSecret: true, ready: true, warns: false })
  })

  it('prefers the person’s own for a new sign-in, and renews each access with the client it was given to', async () => {
    start(BOTH)
    const { id } = await api().connect({ kind: 'google' })
    await oauth().save({ provider: 'google', clientId: 'own', clientSecret: 'own-secret' })
    refuse = true
    await api().sync()
    expect(asked[1]).toMatchObject({ client: GOOGLE, secret: 'pub-secret', grant: 'refresh_token' })
    expect(await api().accounts()).toMatchObject([{ id, error: null }])
    // the renewed access still knows where it came from
    expect(JSON.parse(t.host.secrets.get(key(id))!)).toMatchObject({ accessToken: 'a2', clientId: GOOGLE })
    await api().connect({ kind: 'google' })
    expect(asked[2]).toMatchObject({ client: 'own', secret: 'own-secret', grant: 'authorization_code' })
  })

  it('keeps renewing an access from before builds had a client of their own', async () => {
    start(BOTH)
    await oauth().save({ provider: 'google', clientId: 'own', clientSecret: 'own-secret' })
    const { id } = await api().connect({ kind: 'google' })
    const { clientId: _none, ...old } = JSON.parse(t.host.secrets.get(key(id))!)
    t.host.secrets.set(key(id), JSON.stringify({ ...old, expiresAt: 0 }))
    await api().sync()
    expect(asked[1]).toMatchObject({ client: 'own', secret: 'own-secret', grant: 'refresh_token' })
    expect(await api().accounts()).toMatchObject([{ id, error: null }])
    // from then on it is written down: with another client set, that one is never given this access
    const renewed = JSON.parse(t.host.secrets.get(key(id))!)
    expect(renewed).toMatchObject({ accessToken: 'a2', clientId: 'own' })
    await oauth().save({ provider: 'google', clientId: 'another', clientSecret: 'another-secret' })
    t.host.secrets.set(key(id), JSON.stringify({ ...renewed, expiresAt: 0 }))
    await api().sync()
    expect(asked).toHaveLength(2)
    expect(await api().accounts()).toMatchObject([{ id, error: 'auth_expired' }])
  })

  it('asks to sign in again, sending the access to nobody, when its client is no longer here', async () => {
    start(BOTH)
    await oauth().save({ provider: 'google', clientId: 'own', clientSecret: 'own-secret' })
    const { id } = await api().connect({ kind: 'google' })
    await oauth().save({ provider: 'google', clientId: '' })
    refuse = true
    await api().sync()
    expect(asked).toHaveLength(1)
    expect(await api().accounts()).toMatchObject([{ id, error: 'auth_expired' }])
    // signing in again is enough: it is the same account, now with the publisher's client
    expect(await api().connect({ kind: 'google' })).toMatchObject({ id, error: null })
    expect(asked[1]).toMatchObject({ client: GOOGLE })
  })
})
