/** Changing and deleting events the app created, against stand-in services that keep versions and can lose their answer. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { calendarContract, type NewEvent } from '@shared/contracts/calendar'
import { oauthContract } from '@shared/contracts/oauth'
import { calendarModule } from '@main/modules/calendar'
import notesModule from '@main/modules/notes'
import oauthModule from '@main/modules/oauth'
import { testHost } from './helpers'

const HOUR = 3_600_000
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Sent { method: string; path: string; query: string; body: any; ifMatch: string | null }

describe('changing and deleting events', () => {
  let t: ReturnType<typeof testHost>
  let now: number
  /** by the service's own event id */
  let events: Map<string, any>
  let writes: Sent[]
  /** how the next change goes: done and answered, done and the answer lost, or refused */
  let mode: 'ok' | 'lost' | number
  let scope: string
  let hold: Promise<void> | null
  let offline: boolean

  const write = async (path: string, init: RequestInit, query: string, id: string, apply: (body: any) => void): Promise<Response> => {
    const body = init.body ? JSON.parse(init.body as string) : null
    writes.push({ method: init.method!, path, query, body, ifMatch: new Headers(init.headers).get('if-match') })
    if (hold) await hold
    if (typeof mode === 'number') return json({}, mode)
    const found = events.get(id)
    if (!found) return json({}, 404)
    const ifMatch = new Headers(init.headers).get('if-match')
    if (ifMatch && ifMatch !== found.etag) return json({}, 412)
    apply(body)
    if (mode === 'lost') throw new TypeError('fetch failed')
    return new Response(null, { status: 204 })
  }

  const google = async (path: string, init: RequestInit | undefined, query: string): Promise<Response> => {
    if (path === '/users/me/calendarList/primary') return json({ id: 'ana@exemplo.com.br' })
    if (path === '/users/me/calendarList') return json({ items: [{ id: 'ana@exemplo.com.br', summary: 'Pessoal', primary: true, accessRole: 'owner' }] })
    const id = path.split('/')[4]
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body as string)
      const attendees = body.attendees && [{ email: 'ana@exemplo.com.br', self: true, organizer: true, responseStatus: 'accepted' }, ...body.attendees]
      events.set(body.id, { ...body, attendees, status: 'confirmed', organizer: { self: true }, etag: '"1"' })
      return json({ id: body.id, htmlLink: `https://calendar.google.com/e/${body.id}` })
    }
    if (init?.method === 'PATCH') return write(path, init, query, id!, (body) => events.set(id!, { ...events.get(id!), ...body, etag: `"${writes.length + 1}"` }))
    if (init?.method === 'DELETE') return write(path, init, query, id!, () => events.set(id!, { ...events.get(id!), status: 'cancelled' }))
    if (id) return events.has(id) ? json(events.get(id)) : json({}, 404)
    return json({ items: [...events.values()].filter((e) => e.status !== 'cancelled') })
  }
  const microsoft = async (path: string, init: RequestInit | undefined, query: string): Promise<Response> => {
    if (path === '/me') return json({ mail: 'ana@empresa.exemplo.com.br' })
    if (path === '/me/calendars') return json({ value: [{ id: 'main', name: 'Calendar', isDefaultCalendar: true, canEdit: true }] })
    const id = path.split('/')[5]
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body as string)
      events.set('ms-1', { ...body, id: 'ms-1', isOrganizer: true, changeKey: 'k1', type: 'singleInstance', body: { content: body.body.content } })
      return json({ id: 'ms-1', webLink: 'https://outlook.office365.com/ms-1' })
    }
    if (init?.method === 'PATCH') return write(path, init, query, id!, (body) => events.set(id!, { ...events.get(id!), ...body, changeKey: `k${writes.length + 1}` }))
    if (init?.method === 'DELETE') return write(path, init, query, id!, () => events.delete(id!))
    if (path.endsWith('/calendarView')) return json({ value: [...events.values()] })
    return events.has(id!) ? json(events.get(id!)) : json({}, 404)
  }

  beforeEach(async () => {
    now = Date.now(); events = new Map(); writes = []; mode = 'ok'; hold = null; offline = false
    t = testHost([notesModule, oauthModule, calendarModule({
      now: () => now,
      http: async (url, init) => {
        if (offline) throw new TypeError('fetch failed')
        const u = new URL(url)
        if (u.pathname.endsWith('/token')) return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope })
        return u.hostname === 'graph.microsoft.com' ? microsoft(u.pathname.replace('/v1.0', ''), init, u.search) : google(decodeURIComponent(u.pathname.replace('/calendar/v3', '')), init, u.search)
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

  /** Connects, creates one event through the app and waits for it to be read back. */
  async function made(kind: 'google' | 'microsoft', more: Partial<NewEvent> = {}) {
    const { id } = await api().connect({ kind, write: true })
    await api().createEvent({ accountId: id, calendarId: kind === 'google' ? 'ana@exemplo.com.br' : 'main', requestId: crypto.randomUUID(), title: 'Retorno', startsAt: now + 3 * HOUR, endsAt: now + 4 * HOUR, guests: [], location: '', description: 'Pauta', ...more })
    await api().sync()
    const [view] = await api().upcoming({})
    return { accountId: id, view: view!, own: () => api().ownEvent({ eventId: view!.id }) }
  }

  it('offers it only for events it created', async () => {
    events.set('other', { id: 'other', summary: 'De outra pessoa', status: 'confirmed', organizer: { self: true }, etag: '"1"', start: { dateTime: new Date(now + HOUR).toISOString() }, end: { dateTime: new Date(now + 2 * HOUR).toISOString() }, attendees: [{ email: 'bia@exemplo.com.br' }] })
    const { view } = await made('google')
    const all = await api().upcoming({})
    expect(all.map((e) => [e.title, e.mine])).toEqual([['De outra pessoa', false], ['Retorno', true]])
    const other = all.find((e) => e.title === 'De outra pessoa')!
    for (const call of [
      () => api().ownEvent({ eventId: other.id }),
      () => api().updateEvent({ eventId: other.id, version: '"1"', changes: { title: 'x' }, tellGuests: false }),
      () => api().deleteEvent({ eventId: other.id, version: '"1"', tellGuests: false }),
    ]) await expect(call()).rejects.toMatchObject({ code: 'calendar_not_ours' })
    expect(writes).toEqual([])
  })

  it('writes only what changed, keeps the answers of those who stay and tells nobody unless asked', async () => {
    const { view, own } = await made('google', { guests: ['bia@exemplo.com.br', 'caio@exemplo.com.br'] })
    const stored = [...events.values()][0]
    stored.attendees.find((a: any) => a.email === 'bia@exemplo.com.br').responseStatus = 'accepted'
    const before = await own()
    expect(before).toMatchObject({ title: 'Retorno', description: 'Pauta', guests: ['bia@exemplo.com.br', 'caio@exemplo.com.br'], alwaysTells: false })
    await api().updateEvent({ eventId: view.id, version: before.version, changes: { title: 'Retorno novo', guests: ['bia@exemplo.com.br', 'duda@exemplo.com.br'] }, tellGuests: false })
    expect(writes).toEqual([{
      method: 'PATCH', path: expect.stringContaining('/events/'), query: '?sendUpdates=none', ifMatch: '"1"',
      body: { summary: 'Retorno novo', attendees: [{ email: 'ana@exemplo.com.br', self: true, organizer: true, responseStatus: 'accepted' }, { email: 'bia@exemplo.com.br', responseStatus: 'accepted' }, { email: 'duda@exemplo.com.br' }] },
    }])
    await api().sync()
    expect((await api().event({ id: view.id }))?.title).toBe('Retorno novo')
    await api().updateEvent({ eventId: view.id, version: (await own()).version, changes: { location: 'Sala 2' }, tellGuests: true })
    expect(writes[1]).toMatchObject({ query: '?sendUpdates=all', body: { location: 'Sala 2' } })
  })

  it('refuses when the event changed since the person looked', async () => {
    const { view, own } = await made('google')
    const before = await own()
    const [key, stored] = [...events][0]!
    events.set(key, { ...stored, summary: 'Mudado lá', etag: '"9"' })
    await expect(api().updateEvent({ eventId: view.id, version: before.version, changes: { title: 'x' }, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_changed' })
    await expect(api().deleteEvent({ eventId: view.id, version: before.version, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_changed' })
    expect(writes).toEqual([])
    // and when it changes between the check and the write, the service refuses it
    mode = 412
    await expect(api().deleteEvent({ eventId: view.id, version: '"9"', tellGuests: false })).rejects.toMatchObject({ code: 'calendar_changed' })
  })

  it('says so when the answer is lost, and shows the event as it is on the next look', async () => {
    const { view, own } = await made('google')
    mode = 'lost'
    await expect(api().updateEvent({ eventId: view.id, version: (await own()).version, changes: { title: 'Chegou' }, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_edit_uncertain' })
    expect(await own()).toMatchObject({ title: 'Chegou' })
    await expect(api().deleteEvent({ eventId: view.id, version: (await own()).version, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_edit_uncertain' })
    await expect(own()).rejects.toMatchObject({ code: 'calendar_gone' })
    expect(await api().upcoming({})).toEqual([])
  })

  it('says that the calendar did not answer when it cannot even be read', async () => {
    const { view, own } = await made('google')
    const { version } = await own()
    offline = true
    await expect(own()).rejects.toMatchObject({ code: 'calendar_unreachable' })
    await expect(api().updateEvent({ eventId: view.id, version, changes: { title: 'x' }, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_unreachable' })
  })

  it('keeps the event for a note in the trash, so that it is there when the note comes back', async () => {
    const { view, own } = await made('google')
    const { noteId } = await api().openNote({ eventId: view.id })
    t.host.db.run('UPDATE notes SET trashed_at = 1 WHERE id = :noteId', { noteId })
    await api().deleteEvent({ eventId: view.id, version: (await own()).version, tellGuests: false })
    expect(await api().event({ id: view.id })).toMatchObject({ status: 'cancelled', mine: false })
  })

  it('deletes, and keeps the event as cancelled where a note points to it', async () => {
    const { view, own } = await made('google', { guests: ['bia@exemplo.com.br'] })
    const { noteId } = await api().openNote({ eventId: view.id })
    await api().deleteEvent({ eventId: view.id, version: (await own()).version, tellGuests: true })
    expect(writes).toMatchObject([{ method: 'DELETE', query: '?sendUpdates=all', ifMatch: '"1"' }])
    expect(await api().upcoming({})).toEqual([])
    expect(await api().event({ id: view.id })).toMatchObject({ status: 'cancelled', noteId, mine: false })
  })

  it('never offers a series, or an event someone else now organises', async () => {
    const { own } = await made('google')
    const [key, stored] = [...events][0]!
    for (const more of [{ organizer: { self: false } }, { recurrence: ['RRULE:FREQ=WEEKLY'] }]) {
      events.set(key, { ...stored, ...more })
      await expect(own()).rejects.toMatchObject({ code: 'calendar_not_ours' })
    }
  })

  it('counts as something still being written while a change is on its way, and takes one at a time', async () => {
    const { view, own } = await made('google')
    const { version } = await own()
    let go!: () => void
    hold = new Promise((r) => { go = r })
    const first = api().updateEvent({ eventId: view.id, version, changes: { title: 'x' }, tellGuests: false })
    await expect(api().deleteEvent({ eventId: view.id, version, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_busy' })
    expect(t.host.ctx('test').busy()).toBe('calendar_sending')
    go()
    await first
    expect(t.host.ctx('test').busy()).toBeNull()
  })

  it('does not change an Outlook event with guests unless the person lets them be told', async () => {
    const { view, own } = await made('microsoft', { guests: ['bia@exemplo.com.br'] })
    const before = await own()
    expect(before).toMatchObject({ alwaysTells: true, guests: ['bia@exemplo.com.br'] })
    const change = { eventId: view.id, version: before.version, changes: { title: 'Novo' }, tellGuests: false }
    await expect(api().updateEvent(change)).rejects.toMatchObject({ code: 'calendar_must_tell' })
    await expect(api().deleteEvent(change)).rejects.toMatchObject({ code: 'calendar_must_tell' })
    expect(writes).toEqual([])
    await api().updateEvent({ ...change, tellGuests: true })
    expect(writes).toMatchObject([{ method: 'PATCH', body: { subject: 'Novo' } }])
    await api().deleteEvent({ eventId: view.id, version: (await own()).version, tellGuests: true })
    expect(writes[1]).toMatchObject({ method: 'DELETE', body: null })
    expect(await api().upcoming({})).toEqual([])
  })

  it('leaves the text of an online meeting alone', async () => {
    const { view, own } = await made('microsoft')
    const [key, stored] = [...events][0]!
    events.set(key, { ...stored, isOnlineMeeting: true })
    await expect(api().updateEvent({ eventId: view.id, version: (await own()).version, changes: { description: 'Outra' }, tellGuests: false })).rejects.toMatchObject({ code: 'calendar_online' })
    expect(writes).toEqual([])
  })

  it('stops offering it when the account may only read', async () => {
    const { view, accountId } = await made('google')
    t.host.db.run('UPDATE calendar_accounts SET can_write = 0 WHERE id = :accountId', { accountId })
    expect(await api().event({ id: view.id })).toMatchObject({ mine: false })
    await expect(api().ownEvent({ eventId: view.id })).rejects.toMatchObject({ code: 'calendar_read_only' })
  })
})
