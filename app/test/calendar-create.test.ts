/** Creating events against stand-in services that remember what they made and can lose their answer. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { calendarContract, isGuest, type NewEvent } from '@shared/contracts/calendar'
import { oauthContract } from '@shared/contracts/oauth'
import { Db } from '@main/core/db'
import { calendarModule } from '@main/modules/calendar'
import { MIGRATIONS } from '@main/modules/calendar/service'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { testHost } from './helpers'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const until = async (done: () => unknown) => { for (let i = 0; i < 400 && !(await done()); i++) await new Promise((r) => setTimeout(r, 5)); expect(await done()).toBeTruthy() }

describe('creating events', () => {
  let t: ReturnType<typeof testHost>
  let now: number
  let posts: { calendar: string; body: any }[]
  let made: { calendar: string; body: any; deleted?: boolean }[]
  /** how the next creations go: made and answered, made and the answer lost, never arrived, or refused */
  let mode: 'ok' | 'lost' | 'offline' | number
  /** the scopes the person leaves ticked on the sign-in page */
  let allow: (scope: string) => boolean
  let scope: string
  let hold: { until: Promise<void>; reached: boolean } | null
  let postHold: Promise<void> | null
  let tokens: string[]

  const google = async (path: string, init: RequestInit | undefined, token: string): Promise<Response> => {
    if (path === '/users/me/calendarList/primary') return json({ id: 'ana@exemplo.com.br' })
    if (path === '/users/me/calendarList') return json({ items: [{ id: 'bia@exemplo.com.br', summary: 'Agenda da Bia', accessRole: 'writer' }, { id: 'ana@exemplo.com.br', summary: 'Pessoal', primary: true, accessRole: 'owner' }] })
    const [, , id, , event] = path.split('/').map(decodeURIComponent)
    if (init?.method === 'POST') return create(id!, JSON.parse(init.body as string), (b) => ({ htmlLink: `https://calendar.google.com/e/${b.id}` }), (b) => b.id)
    if (!token.includes('calendar.events')) return json({}, 403)
    if (event) {
      const found = made.find((m) => m.calendar === id && m.body.id === event)
      return found ? json({ id: event, status: found.deleted ? 'cancelled' : 'confirmed', htmlLink: `https://calendar.google.com/e/${event}` }) : json({}, 404)
    }
    // what is read is as of the question, however late the answer comes
    const items = made.filter((m) => m.calendar === id && !m.deleted).map((m) => ({ ...m.body, status: 'confirmed' }))
    if (hold && !hold.reached) { hold.reached = true; await hold.until }
    return json({ items })
  }
  const microsoft = async (path: string, init: RequestInit | undefined): Promise<Response> => {
    if (path === '/me') return json({ mail: 'ana@empresa.exemplo.com.br' })
    if (path === '/me/calendars') return json({ value: [{ id: 'main', name: 'Calendar', isDefaultCalendar: true, canEdit: true }] })
    if (init?.method === 'POST') return create('main', JSON.parse(init.body as string), (b) => ({ webLink: `https://outlook.office365.com/${b.transactionId}` }), (b) => b.transactionId)
    return json({ value: made.map((m) => ({ id: `ms-${m.body.transactionId}`, ...m.body, webLink: `https://outlook.office365.com/${m.body.transactionId}` })) })
  }
  const create = async (calendar: string, body: any, answer: (b: any) => unknown, idOf: (b: any) => string): Promise<Response> => {
    posts.push({ calendar, body })
    if (postHold) await postHold
    if (mode === 'offline') throw new TypeError('fetch failed')
    if (typeof mode === 'number') return json({}, mode)
    if (made.some((m) => m.calendar === calendar && idOf(m.body) === idOf(body))) return json({}, 409)
    made.push({ calendar, body })
    if (mode === 'lost') throw new TypeError('fetch failed')
    return json(answer(body))
  }

  beforeEach(async () => {
    now = Date.now(); posts = []; made = []; mode = 'ok'; allow = () => true; hold = null; postHold = null; tokens = []
    t = testHost([notesModule, oauthModule, calendarModule({
      now: () => now,
      http: async (url, init) => {
        const u = new URL(url), token = new Headers(init?.headers).get('authorization') ?? ''
        if (u.pathname.endsWith('/token')) {
          const given = scope.split(' ').filter(allow).join(' ')
          tokens.push(given)
          return json({ access_token: given, refresh_token: 'r', expires_in: 3600, scope: given })
        }
        return u.hostname === 'graph.microsoft.com' ? microsoft(u.pathname.replace('/v1.0', ''), init) : google(u.pathname.replace('/calendar/v3', ''), init, token)
      },
      open: async (address) => {
        const u = new URL(address)
        scope = u.searchParams.get('scope')!
        await fetch(`${u.searchParams.get('redirect_uri')}?code=c&state=${u.searchParams.get('state')}`)
      },
    })], { fake: false })
    await t.client(oauthContract).save({ provider: 'google', clientId: 'g', clientSecret: 's' })
    await t.client(oauthContract).save({ provider: 'microsoft', clientId: 'm' })
  })
  afterEach(() => t.dispose())
  const api = () => t.client(calendarContract)
  const event = (accountId: string, more: Partial<NewEvent> = {}): NewEvent => ({
    accountId, calendarId: 'ana@exemplo.com.br', requestId: '0b9f7c1e-2222-4d3a-9d1e-000000000001', title: 'Retorno', startsAt: now + 3 * HOUR, endsAt: now + 4 * HOUR, guests: [], location: '', description: '', ...more,
  })
  const titles = async () => (await api().upcoming({})).map((e) => e.title)

  it('says which calendar is the person’s own', async () => {
    const { calendars } = await api().connect({ kind: 'google', write: true })
    expect(calendars.map((c) => [c.name, c.main])).toEqual([['Agenda da Bia', false], ['Pessoal', true]])
    expect((await api().connect({ kind: 'microsoft' })).calendars.map((c) => c.main)).toEqual([true])
  })

  it('keeps the old access when the wider permission is left out', async () => {
    const { id } = await api().connect({ kind: 'google' })
    const before = t.host.ctx('test').secrets.get(`calendar.token.${id}`)
    allow = (s) => !s.includes('events')
    await expect(api().connect({ kind: 'google', write: true })).rejects.toMatchObject({ code: 'calendar_write_denied' })
    expect(t.host.ctx('test').secrets.get(`calendar.token.${id}`)).toBe(before)
    await expect(api().connect({ kind: 'google' })).rejects.toMatchObject({ code: 'calendar_read_denied' })
    await api().sync()
    expect(await api().accounts()).toMatchObject([{ id, canWrite: false, error: null }])
    allow = (s) => s !== 'Calendars.ReadWrite'
    await expect(api().connect({ kind: 'microsoft', write: true })).rejects.toMatchObject({ code: 'calendar_write_denied' })
    expect(await api().accounts()).toHaveLength(1)
  })

  it('tells after a restart what became of an event that got no answer', async () => {
    for (const [kind, calendarId, link] of [['google', 'ana@exemplo.com.br', 'https://calendar.google.com/e/'], ['microsoft', 'main', 'https://outlook.office365.com/']] as const) {
      made = []; mode = 'lost'
      const { id } = await api().connect({ kind, write: true })
      const sent = event(id, { calendarId, requestId: crypto.randomUUID() })
      await expect(api().createEvent(sent)).rejects.toMatchObject({ code: 'calendar_uncertain' })
      // what is on disk is all a new start has
      expect(t.host.db.all('SELECT account_id, calendar_id, title FROM calendar_unconfirmed')).toMatchObject([{ account_id: id, calendar_id: calendarId, title: 'Retorno' }])
      await api().sync()
      const [row] = await api().unconfirmed()
      expect(row).toMatchObject({ requestId: sent.requestId, title: 'Retorno', outcome: 'found' })
      expect(row!.url).toContain(link)
      await api().dismissUnconfirmed({ requestId: sent.requestId })
      expect(await api().unconfirmed()).toEqual([])
      await api().remove({ id })
    }
  })

  it('calls an event missing only when it can no longer be on its way', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    mode = 'offline'
    await api().createEvent(event(id)).catch(() => undefined)
    await api().sync()
    expect(await api().unconfirmed()).toMatchObject([{ outcome: null, url: expect.stringMatching(/^https:\/\/calendar\.google\.com\/calendar\/r\/day\/\d{4}\/\d+\/\d+$/) }])
    now += 3 * MINUTE
    await api().sync()
    expect(await api().unconfirmed()).toMatchObject([{ outcome: 'missing' }])
    // the same event goes again, and is no longer in doubt
    mode = 'ok'
    await api().createEvent(event(id))
    expect(await api().unconfirmed()).toEqual([])
    expect(made).toHaveLength(1)
  })

  it('counts the time from the end of the last try, however long that took', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    for (const answer of ['offline', 400] as const) {
      let go!: () => void
      postHold = new Promise((r) => { go = r })
      posts = []; mode = answer
      const sent = api().createEvent(event(id)).catch(() => undefined)
      await until(() => posts.length)
      now += 10 * MINUTE
      go()
      await sent
      await api().sync()
      expect(await api().unconfirmed()).toMatchObject([{ outcome: null }])
      now += 2 * MINUTE - 1
      await api().sync()
      expect(await api().unconfirmed()).toMatchObject([{ outcome: null }])
      now += 1
      await api().sync()
      expect(await api().unconfirmed()).toMatchObject([{ outcome: 'missing' }])
    }
  })

  it('says that the event may exist also when the end of the try cannot be written down', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    let go!: () => void
    postHold = new Promise((r) => { go = r })
    mode = 'lost'
    const sent = api().createEvent(event(id))
    const refused = expect(sent).rejects.toMatchObject({ code: 'calendar_uncertain', message: expect.not.stringContaining('twice') })
    await until(() => posts.length)
    const hold = t.host.db.hold(new Error('held'))
    go()
    await refused
    hold.release()
    expect(await api().unconfirmed()).toHaveLength(1)
  })

  it('counts as something still being written while an event is on its way, until the answer', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    const busy = () => t.host.ctx('test').busy()
    for (const answer of ['ok', 'lost'] as const) {
      let go!: () => void
      postHold = new Promise((r) => { go = r })
      posts = []; mode = answer
      const sent = api().createEvent(event(id, { requestId: crypto.randomUUID() })).catch(() => undefined)
      await until(() => posts.length)
      expect(busy()).toBe('calendar_sending')
      go()
      await sent
      expect(busy()).toBeNull()
    }
  })

  it('takes exactly the guests that the screen takes', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    const good = ['caio@cliente.com.br', 'caio+agenda@cliente.com.br', "o'brien@cliente.com.br", 'p&d@cliente.com.br', 'vendas/sp@cliente.com.br', 'a=b@cliente.com.br', '_caio-@sub.cliente.com.br', 'Caio@Cliente.COM', 'caio@xn--clnica-5va.com.br', 'caio@cliente.xn--p1ai', '1@2.travel']
    const bad = ['josé@exemplo.com.br', 'caio@clínica.com.br', 'caio@cliente', 'caio@@cliente.com.br', 'caio..souza@cliente.com.br', '.caio@cliente.com.br', 'caio.@cliente.com.br', 'caio@cliente.com.', 'caio@-cliente.com', 'caio@cliente..com', '<caio@cliente.com.br>', '"caio"@cliente.com.br', 'caio souza@cliente.com.br', 'caio@cliente.com.br\n', 'caio@10.0.0.1', '@cliente.com.br', '']
    for (const guest of [...good, ...bad]) {
      const code = await api().createEvent(event(id, { requestId: crypto.randomUUID(), guests: [guest] })).then(() => 'taken', (e: { code: string }) => e.code)
      expect([guest, isGuest(guest), code]).toEqual(good.includes(guest) ? [guest, true, 'taken'] : [guest, false, 'invalid_input'])
    }
    expect(made.map((m) => m.body.attendees[0].email)).toEqual(good)
  })

  it('writes the event down before it is sent, and a refusal leaves nothing behind', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    let go!: () => void
    postHold = new Promise((r) => { go = r })
    const first = api().createEvent(event(id)), second = api().createEvent(event(id))
    await until(() => posts.length)
    expect(t.host.db.all('SELECT request_id FROM calendar_unconfirmed')).toHaveLength(1)
    // the screen shows this one itself
    expect(await api().unconfirmed()).toEqual([])
    go()
    await Promise.all([first, second])
    expect(posts).toHaveLength(1)
    mode = 400
    await expect(api().createEvent(event(id, { requestId: crypto.randomUUID() }))).rejects.toMatchObject({ code: 'calendar_refused' })
    expect(t.host.db.all('SELECT * FROM calendar_unconfirmed')).toEqual([])
  })

  it('sends an unconfirmed event again only to the same calendar', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    mode = 'lost'
    await api().createEvent(event(id)).catch(() => undefined)
    mode = 'ok'
    await expect(api().createEvent(event(id, { calendarId: 'bia@exemplo.com.br' }))).rejects.toMatchObject({ code: 'calendar_refused' })
    expect(posts.map((p) => p.calendar)).toEqual(['ana@exemplo.com.br'])
    // the service says it already has it, and it is ours
    expect(await api().createEvent(event(id))).toEqual({ url: 'https://calendar.google.com/e/0b9f7c1e22224d3a9d1e000000000001' })
  })

  it('takes "already exists" as created only when the event is there', async () => {
    const google = await api().connect({ kind: 'google', write: true }), microsoft = await api().connect({ kind: 'microsoft', write: true })
    mode = 409
    // another event at the same time is not the one that was sent
    const time = (at: number) => ({ dateTime: new Date(at).toISOString().slice(0, 19), timeZone: 'UTC' })
    made.push({ calendar: 'main', body: { subject: 'Outro', transactionId: crypto.randomUUID(), start: time(now + 3 * HOUR), end: time(now + 4 * HOUR) } })
    await expect(api().createEvent(event(google.id))).rejects.toMatchObject({ code: 'calendar_refused' })
    await expect(api().createEvent(event(microsoft.id, { calendarId: 'main', requestId: crypto.randomUUID() }))).rejects.toMatchObject({ code: 'calendar_refused' })
    mode = 'ok'
    await api().createEvent(event(google.id))
    made.at(-1)!.deleted = true
    await expect(api().createEvent(event(google.id))).rejects.toMatchObject({ code: 'calendar_refused' })
  })

  it('does not lose the new event to a reading that began before it', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    let go!: () => void
    hold = { until: new Promise((r) => { go = r }), reached: false }
    const older = api().sync()
    await until(() => hold!.reached)
    await api().createEvent(event(id))
    // time for the newer reading to end first, if it did not wait
    await new Promise((r) => setTimeout(r, 50))
    go()
    await older
    await until(async () => (await titles()).includes('Retorno'))
    await new Promise((r) => setTimeout(r, 50))
    expect(await titles()).toEqual(['Retorno'])
  })

  it('writes the description so that Google shows it as typed', async () => {
    const { id } = await api().connect({ kind: 'google', write: true })
    const description = 'Preço < 10 & prazo > 5\n<b>não é negrito</b>'
    await api().createEvent(event(id, { description }))
    expect(posts[0]!.body.description).toBe('Preço &lt; 10 &amp; prazo &gt; 5\n&lt;b&gt;não é negrito&lt;/b&gt;')
    await until(async () => (await titles()).length)
    expect((await api().upcoming({}))[0]!.description).toBe(description)
  })

  it('adds to a database that already creates events', () => {
    const db = new Db(':memory:')
    db.migrate(notesModule.migrations ?? [])
    db.migrate(MIGRATIONS.slice(0, 4))
    db.run(`INSERT INTO calendar_accounts (id, kind, name, created_at, can_write) VALUES ('a', 'google', 'ana@exemplo.com.br', 1, 1)`)
    db.run(`INSERT INTO calendar_lists (account_id, id, name, writable) VALUES ('a', 'c', 'Pessoal', 1)`)
    db.migrate(MIGRATIONS)
    expect(db.all('SELECT name, writable, main FROM calendar_lists')).toMatchObject([{ name: 'Pessoal', writable: 1, main: 0 }])
  })
})
