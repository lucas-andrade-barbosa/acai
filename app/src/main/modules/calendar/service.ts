import { serviceOfAddress, type CalendarService as Brand } from '@shared/calendar-address'
import { BlockList, isIP } from 'node:net'
import { AppError } from '@shared/contract'
import { calendarContract } from '@shared/contracts/calendar'
import type { CalendarAccount, CalendarEventView, CalendarKind, FreeTimes, NewEvent, UnconfirmedEvent, OwnEvent, EventChanges, FilingUndone } from '@shared/contracts/calendar'
import { accessEnded, isGuest } from '@shared/contracts/calendar'
import { dayKey, freeSlots, type Busy } from '@shared/free-times'
import type { CalendarEvent, Id } from '@shared/types'
import { fromJson, newId, type Migration } from '../../core/db'
import type { Ctx } from '../../core/module'
import { readText, type Http } from '../../lib/http'
import { authorize, TokenStore, type OAuthConfig, grantedScopes } from '../../lib/oauth'
import type { CalendarService, FreeTimesService, SignInClient, AutomationsService } from '../../services'
import { fakeSource } from './fake'
import { googleAccountName, googleOAuth, googleSource, type Get, type Look, type Post, type Write } from './google'
import { readFeed } from './feed'
import type { Feed } from './ics'
import { microsoftAccountName, microsoftOAuth, microsoftSource } from './microsoft'
import type { CalendarSource, SourceCalendar, SourceEvent } from './source'

export const MIGRATIONS: Migration[] = [{
  id: 'calendar/001-accounts',
  sql: `
CREATE TABLE calendar_accounts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, last_sync_at INTEGER, error TEXT, created_at INTEGER NOT NULL);
CREATE TABLE calendar_lists (
  account_id TEXT NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL, color TEXT, visible INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, id));
CREATE TABLE calendar_files (account_id TEXT PRIMARY KEY REFERENCES calendar_accounts(id) ON DELETE CASCADE, content TEXT NOT NULL);`,
}, {
  // notes the person took off their event: a new recording must not put it back
  id: 'calendar/002-unlinked',
  sql: 'CREATE TABLE calendar_unlinked (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE);',
}, {
  // the person's own address in a calendar read from an address or a file
  id: 'calendar/003-own-address',
  sql: 'ALTER TABLE calendar_accounts ADD COLUMN own_address TEXT;',
}, {
  // permission to create events, asked only of who wants it
  id: 'calendar/004-write',
  sql: `ALTER TABLE calendar_accounts ADD COLUMN can_write INTEGER NOT NULL DEFAULT 0;
ALTER TABLE calendar_lists ADD COLUMN writable INTEGER NOT NULL DEFAULT 0;`,
}, {
  // events sent to a service that has not confirmed them, written before sending so that closing the app loses nothing
  id: 'calendar/005-unconfirmed',
  sql: `ALTER TABLE calendar_lists ADD COLUMN main INTEGER NOT NULL DEFAULT 0;
CREATE TABLE calendar_unconfirmed (
  request_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE, calendar_id TEXT NOT NULL,
  title TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, tried_at INTEGER NOT NULL, outcome TEXT, url TEXT);`,
}, {
  // the events this app created, the only ones it offers to change or delete
  id: 'calendar/006-made',
  sql: `CREATE TABLE calendar_made (
  account_id TEXT NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE, calendar_id TEXT NOT NULL, event_key TEXT NOT NULL,
  PRIMARY KEY (account_id, calendar_id, event_key));`,
}, {
  // the folders a note is in because of its event; one it is taken out of is forgotten here too
  id: 'calendar/007-filed',
  sql: `CREATE TABLE calendar_filed (note_id TEXT NOT NULL, folder_id TEXT NOT NULL, PRIMARY KEY (note_id, folder_id),
  FOREIGN KEY (note_id, folder_id) REFERENCES note_folders(note_id, folder_id) ON DELETE CASCADE);`,
}, {
  // what takes time and what leaves it free, for finding free times
  id: 'calendar/007-free',
  sql: `ALTER TABLE events ADD COLUMN free INTEGER NOT NULL DEFAULT 0;
CREATE TABLE calendar_blocks (
  account_id TEXT NOT NULL REFERENCES calendar_accounts(id) ON DELETE CASCADE, calendar_id TEXT NOT NULL,
  starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, all_day INTEGER NOT NULL DEFAULT 0);
-- shown, but its events not read yet: its hours only look free
ALTER TABLE calendar_lists ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;`,
}]

const DAY = 86_400_000
/** what is kept on the computer around the present */
const PAST = 30 * DAY, FUTURE = 60 * DAY
/** a recording that starts this long before an event, or this long after it ends, still belongs to it */
const EARLY = 15 * 60_000, LATE = 5 * 60_000
/** closer to its start than this, an event counts as much as one that is on: the other may be about to end */
const CLOSE = 10 * 60_000
/** a service that gave no answer may still be creating the event: only this long after the last try ended is it called missing */
const SETTLED = 2 * 60_000

export interface CalendarDeps {
  http: Http; open(url: string): void | Promise<void>; now(): number
  /** how long a sign-in page is waited for */
  signInMs?: number
}
/** finding a password, or the phone with the second step, takes a while */
const SIGN_IN = 10 * 60_000

interface AccountRow { id: string; kind: CalendarKind; name: string; last_sync_at: number | null; error: string | null; own_address: string | null; can_write: number }
interface EventRow {
  id: string; account_id: string; calendar_id: string; title: string; starts_at: number; ends_at: number; all_day: number; location: string | null
  join_url: string | null; description: string; series_id: string | null; status: CalendarEvent['status']; attendees: string
  calendar_name: string; color: string | null
}

interface UnconfirmedRow { request_id: string; account_id: string; calendar_id: string; title: string; starts_at: number; ends_at: number; tried_at: number; outcome: 'found' | 'missing' | null; url: string | null }

/** The day in the service's own calendar page. */
function calendarPage(account: Pick<AccountRow, 'kind' | 'name'>, at: number): string | null {
  const day = new Date(at), path = `${day.getFullYear()}/${day.getMonth() + 1}/${day.getDate()}`
  if (account.kind === 'google') return `https://calendar.google.com/calendar/r/day/${path}`
  if (account.kind !== 'microsoft') return null
  return `https://outlook.${/@(outlook|hotmail|live|msn)\./i.test(account.name) ? 'live' : 'office'}.com/calendar/view/day/${path}`
}

/** What the person allowed, which on Google's page can be less than what was asked. An answer that does not say means all of it. */
function granted(asked: string[], answer: Record<string, unknown>): { read: boolean; write: boolean } {
  const has = grantedScopes(asked, answer)
  const write = has('calendar.events') || has('calendars.readwrite')
  // on Google, seeing which calendars there are is a permission of its own
  const list = !asked.some((s) => s.includes('calendarlist')) || has('calendar.calendarlist.readonly')
  return { write, read: list && (write || has('calendar.events.readonly') || has('calendars.read')) }
}

const oauthConfig = (kind: 'google' | 'microsoft', c: SignInClient, write = false, account?: string): OAuthConfig =>
  (kind === 'google' ? googleOAuth(c.clientId, c.clientSecret, write, account) : microsoftOAuth(c.clientId, c.tenant, write, account))

const sameAddresses = (people: { email: string | null }[], attendees: { email: string }[]): boolean => {
  const list = (all: (string | null)[]): string => all.map((a) => a?.toLowerCase() ?? '').sort().join()
  return list(people.map((p) => p.email)) === list(attendees.map((a) => a.email))
}

/** this computer and the networks around it; IPv4 addresses written as IPv6 ones match too */
const LOCAL = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) LOCAL.addSubnet(net, bits)
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]] as const) LOCAL.addSubnet(net, bits, 'ipv6')

function isLocal(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const family = isIP(host)
  return family ? LOCAL.check(host, family === 4 ? 'ipv4' : 'ipv6') : /(^|\.)(localhost|local)$/i.test(host)
}

/** Where a redirect leads, if it is as safe as where it came from. */
function nextAddress(from: string, location: string | null): string {
  const before = new URL(from)
  const next = location && URL.canParse(location, from) ? new URL(location, from) : null
  if (!next || !/^https?:$/.test(next.protocol) || (before.protocol === 'https:' && next.protocol !== 'https:') || (isLocal(next.hostname) && !isLocal(before.hostname))) {
    throw new AppError('calendar_bad_redirect', 'The calendar address redirects somewhere it should not.')
  }
  return next.href
}

/** the event may or may not be there: the same request id lets the service recognise another try, which it does not promise */
const unsure = (): AppError => new AppError('calendar_uncertain', 'The service did not confirm the event. It may already exist.')

export class Calendar implements CalendarService, FreeTimesService {
  /** events created in demo runs, by account */
  private demo = new Map<Id, SourceEvent[]>()
  private stores = new Map<Id, TokenStore>()
  private syncing: Promise<void> | null = null
  /** the last reading of each account, so that two never cross */
  private reading = new Map<Id, Promise<void>>()
  /** events being changed or deleted */
  private writing = new Set<Id>()
  /** events on their way to a service, by request id */
  private sending = new Map<string, Promise<{ url: string | null }>>()
  private connecting: { abort: AbortController; page: string | null } | null = null

  constructor(private ctx: Ctx, private deps: CalendarDeps, private changed: () => void) {}

  /** an event is on its way to a service: its answer has to find the database as it was */
  busy(): boolean { return this.sending.size > 0 || this.writing.size > 0 }

  /** only whose calendar it is leaves the main process, never the address */
  private serviceOf(accountId: Id): { service?: Brand } {
    const service = serviceOfAddress(this.ctx.secrets.get(`calendar.ics.${accountId}`) ?? '')
    return service ? { service } : {}
  }

  // ---- accounts
  accounts(): CalendarAccount[] {
    const lists = this.ctx.db.all<{ account_id: string; id: string; name: string; color: string | null; visible: number; writable: number; main: number }>('SELECT * FROM calendar_lists ORDER BY name COLLATE NOCASE')
    return this.ctx.db.all<AccountRow>('SELECT * FROM calendar_accounts ORDER BY created_at').map((a) => ({
      id: a.id, kind: a.kind, name: a.name, lastSyncAt: a.last_sync_at, error: a.error, ownAddress: a.own_address, canWrite: !!a.can_write,
      calendars: lists.filter((l) => l.account_id === a.id).map((l) => ({ id: l.id, name: l.name, color: l.color, visible: !!l.visible, writable: !!l.writable, main: !!l.main })),
      ...(a.kind === 'ics' ? this.serviceOf(a.id) : {}),
    }))
  }

  async tryLink(url: string): Promise<void> { await this.readLink(url) }

  private async readLink(url: string): Promise<{ address: string; feed: Feed }> {
    const address = url.replace(/^webcal:\/\//i, 'https://')
    if (!URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) throw new AppError('calendar_bad_link', 'This is not a calendar address.')
    return { address, feed: await this.read(await this.download(address)) }
  }

  async addLink(url: string, name?: string): Promise<CalendarAccount> {
    const { address, feed } = await this.readLink(url)
    // an address that is here already answers with its account, also when two tries cross
    const same = this.ctx.db.all<{ id: string }>("SELECT id FROM calendar_accounts WHERE kind = 'ics'").find((a) => this.ctx.secrets.get(`calendar.ics.${a.id}`) === address)
    if (same) {
      await this.syncAccount(same.id)
      return this.account(same.id)
    }
    const id = newId()
    // the address gives access to the whole calendar, so it is kept like a password
    this.ctx.secrets.set(`calendar.ics.${id}`, address)
    return this.add(id, 'ics', name || feed.name || new URL(address).hostname)
  }

  nextEvent(accountId: Id): { read: boolean; event: { title: string; startsAt: number; allDay: boolean } | null } {
    const row = this.ctx.db.get<{ title: string; starts_at: number; all_day: number }>(`SELECT e.title, e.starts_at, e.all_day FROM events e
      JOIN calendar_lists c ON c.account_id = e.account_id AND c.id = e.calendar_id
      WHERE e.account_id = :accountId AND c.visible = 1 AND e.status <> 'cancelled' AND e.ends_at > :from AND e.starts_at < :to
      ORDER BY e.starts_at LIMIT 1`, { accountId, from: this.deps.now(), to: this.deps.now() + 60 * 86_400_000 })
    return { read: !this.account(accountId).error, event: row ? { title: row.title, startsAt: row.starts_at, allDay: !!row.all_day } : null }
  }

  async addFile(name: string, content: string): Promise<CalendarAccount> {
    const feed = await this.read(content)
    const id = newId()
    return this.add(id, 'file', feed.name || name.replace(/\.ics$/i, '') || 'ICS', () => {
      this.ctx.db.run('INSERT INTO calendar_files (account_id, content) VALUES (:id, :content)', { id, content })
    })
  }

  async connect(kind: 'google' | 'microsoft', wantsWrite = false, accountId?: Id): Promise<CalendarAccount> {
    const again = accountId ? this.ctx.db.get<AccountRow>('SELECT * FROM calendar_accounts WHERE id = :accountId AND kind = :kind', { accountId, kind }) : undefined
    const write = wantsWrite || !!again?.can_write
    const allow = (id: Id) => this.ctx.db.run('UPDATE calendar_accounts SET can_write = :write WHERE id = :id', { id, write: write ? 1 : 0 })
    if (this.ctx.fake && again) { allow(again.id); await this.syncAccount(again.id); return this.account(again.id) }
    if (this.ctx.fake) { const id = newId(); return this.add(id, kind, `${kind === 'google' ? 'Google Calendar' : 'Microsoft 365'} (demo)`, () => allow(id)) }
    const client = this.ctx.use('signInClients').current(kind)
    if (!client) throw new AppError('oauth_no_client', 'This build has no sign-in for this service.')
    const config = oauthConfig(kind, client, write, again?.name)
    this.connecting?.abort.abort()
    const mine = (this.connecting = { abort: new AbortController(), page: null as string | null })
    const { signal } = mine.abort
    const { tokens, raw } = await authorize(config, {
      http: this.deps.http, signal, timeoutMs: this.deps.signInMs ?? SIGN_IN,
      open: async (url) => { mine.page = url; await this.browse(url) },
    }).catch((e) => { throw e instanceof AppError ? e : new AppError('oauth_unreachable', 'The service did not answer.') })
      .finally(() => { if (this.connecting === mine) this.connecting = null })
    // given up after agreeing on the page, while the service was still answering
    if (signal.aborted) throw new AppError('oauth_cancelled', 'Sign-in was cancelled.')
    // checked before anything is kept, so that a smaller permission never replaces one that works
    const allowed = granted(config.scopes, raw)
    if (write && !allowed.write) throw new AppError('calendar_write_denied', 'Permission to create events was not granted. Nothing changed.')
    if (!allowed.read) throw new AppError('calendar_read_denied', 'Access to the calendar was not granted. Nothing changed.')
    const id = newId()
    const store = this.store(id, kind)
    store.save(tokens)
    try {
      const get = this.get(store)
      const name = kind === 'google' ? await googleAccountName(get) : await microsoftAccountName(get)
      // signing in again to the same account renews it instead of listing it twice
      const same = this.ctx.db.get<AccountRow>('SELECT * FROM calendar_accounts WHERE kind = :kind AND name = :name', { kind, name })
      if (same) {
        // one that works and can create events is not traded for one that can only read; without its client it could not be renewed, so it is about to stop
        const replace = (): void => { this.store(same.id, kind).save(tokens); allow(same.id) }
        const { clientId } = fromJson<{ clientId?: string }>(this.ctx.secrets.get(`calendar.token.${same.id}`), {})
        const kept = !write && !!same.can_write && !accessEnded(same.error) && !!this.ctx.use('signInClients').issuer(kind, clientId)
        if (!kept) replace()
        store.clear()
        this.stores.delete(id)
        await this.syncAccount(same.id)
        // it had stopped working and nobody knew yet
        if (kept && accessEnded(this.account(same.id).error)) { replace(); await this.syncAccount(same.id) }
        return this.account(same.id)
      }
      return await this.add(id, kind, name, () => allow(id))
    } catch (e) {
      store.clear()
      throw e
    }
  }
  cancelConnect(): void { this.connecting?.abort.abort() }
  async reopenSignIn(): Promise<void> { if (this.connecting?.page) await this.browse(this.connecting.page) }
  private async browse(url: string): Promise<void> {
    try { await this.deps.open(url) } catch { throw new AppError('oauth_no_browser', 'The browser could not be opened.') }
  }

  remove(id: Id): void {
    this.revoke(id)
    this.ctx.secrets.delete(`calendar.ics.${id}`)
    this.ctx.secrets.delete(`calendar.token.${id}`)
    this.stores.delete(id)
    this.ctx.db.tx(() => {
      const own = this.ctx.db.get<{ own_address: string | null }>('SELECT own_address FROM calendar_accounts WHERE id = :id', { id })?.own_address
      this.ctx.db.run('DELETE FROM events WHERE account_id = :id', { id })
      this.ctx.db.run('DELETE FROM calendar_accounts WHERE id = :id', { id })
      if (own) this.notMe(own)
    })
    this.changed()
  }

  async setCalendarVisible(accountId: Id, calendarId: string, visible: boolean): Promise<void> {
    this.ctx.db.run('UPDATE calendar_lists SET unread = CASE WHEN :visible AND NOT visible THEN 1 ELSE unread END, visible = :visible WHERE account_id = :accountId AND id = :calendarId', { accountId, calendarId, visible })
    this.changed()
    if (visible) await this.syncAccount(accountId)
  }

  /** Marks a calendar read from an address or a file as the person's, by their address in it. Empty takes the mark off. */
  async setOwnAddress(accountId: Id, address: string): Promise<void> {
    const own = address.trim().toLowerCase()
    if (own && !/^[^\s@]+@[^\s@]+$/.test(own)) throw new AppError('calendar_bad_address', 'This is not an e-mail address.')
    const before = this.ctx.db.get<{ own_address: string | null }>('SELECT own_address FROM calendar_accounts WHERE id = :accountId', { accountId })?.own_address
    this.ctx.db.tx(() => {
      this.ctx.db.run(`UPDATE calendar_accounts SET own_address = :own WHERE id = :accountId AND kind IN ('ics', 'file')`, { accountId, own: own || null })
      if (before && before !== own) this.notMe(before)
    })
    this.changed()
    // who the person is changes what every calendar shows, so all are read again, after any reading under way
    await this.syncing
    await this.sync()
  }

  /** Takes back that an address is the person's: mistyped, it may have marked a colleague in a note opened meanwhile. */
  private notMe(address: string): void {
    this.ctx.db.run(`UPDATE people SET is_me = 0 WHERE lower(email) = :address AND NOT EXISTS (
      SELECT 1 FROM calendar_accounts WHERE own_address = :address OR (kind IN ('google', 'microsoft') AND lower(name) = :address))`, { address })
  }

  /** Creates what the New event screen showed the person. There is no other way in: no other module can reach this. */
  createEvent(event: NewEvent): Promise<{ url: string | null }> {
    // asked twice while the first is on its way: one answer for both
    let sent = this.sending.get(event.requestId)
    if (!sent) this.sending.set(event.requestId, (sent = this.send(event).finally(() => { this.sending.delete(event.requestId) })))
    return sent
  }

  private async send({ accountId, calendarId, ...event }: NewEvent): Promise<{ url: string | null }> {
    const { requestId } = event
    const account = this.ctx.db.get<AccountRow>('SELECT * FROM calendar_accounts WHERE id = :accountId', { accountId })
    const writable = this.ctx.db.get('SELECT 1 FROM calendar_lists WHERE account_id = :accountId AND id = :calendarId AND writable = 1', { accountId, calendarId })
    if (!account?.can_write || !writable) throw new AppError('calendar_read_only', 'Events cannot be created in this calendar. Connect the account again, allowing it to create events.')
    const earlier = this.ctx.db.get<UnconfirmedRow>('SELECT * FROM calendar_unconfirmed WHERE request_id = :requestId', { requestId })
    // the service only recognises a repeated id within one calendar
    if (earlier && (earlier.account_id !== accountId || earlier.calendar_id !== calendarId)) throw new AppError('calendar_refused', 'This event was already sent to another calendar.')
    const source = await this.source(account)
    this.ctx.db.run(`INSERT INTO calendar_unconfirmed (request_id, account_id, calendar_id, title, starts_at, ends_at, tried_at) VALUES (:requestId, :accountId, :calendarId, :title, :startsAt, :endsAt, :now)
      ON CONFLICT(request_id) DO UPDATE SET tried_at = excluded.tried_at, outcome = NULL`, { requestId, accountId, calendarId, title: event.title, startsAt: event.startsAt, endsAt: event.endsAt, now: this.deps.now() })
    const forget = (): void => { this.ctx.db.run('DELETE FROM calendar_unconfirmed WHERE request_id = :requestId', { requestId }) }
    let made: { url: string | null; key?: string } | null
    try {
      try { made = await source.create!(calendarId, event) } catch (e) {
        if (!(e instanceof AppError && e.code === 'calendar_duplicate')) throw e
        // the service has something in the way: it is a success only when that is this very event
        try { made = await source.find!(calendarId, event) } catch { throw unsure() }
        if (!made) throw new AppError('calendar_refused', 'The calendar service refused the event.')
      }
    } catch (e) {
      const known = e instanceof AppError && e.code !== 'calendar_uncertain'
      // a refusal settles this try, not an earlier one that got no answer
      if (known && !earlier) forget()
      else this.tried(requestId)
      if (!known) void this.syncAccount(accountId).catch(() => undefined)
      throw known ? e : unsure()
    }
    forget()
    this.remember(accountId, calendarId, made.key)
    // not awaited: the person has their answer, and the event shows up as soon as the calendar is read
    void this.syncAccount(accountId).catch(() => undefined)
    return { url: made.url }
  }

  // ---- changing what Açaí created
  /** Only what is written down here can be changed or deleted from the app. */
  private remember(accountId: Id, calendarId: string, key: string | undefined): void {
    if (key) this.ctx.db.run('INSERT OR IGNORE INTO calendar_made (account_id, calendar_id, event_key) VALUES (:accountId, :calendarId, :key)', { accountId, calendarId, key })
  }

  /** The event as the service has it now, and only when Açaí made it and it is still the person's. */
  private async own(eventId: Id) {
    const row = this.ctx.db.get<EventRow>('SELECT * FROM events WHERE id = :eventId', { eventId })
    const account = row && this.ctx.db.get<AccountRow>('SELECT * FROM calendar_accounts WHERE id = :id', { id: row.account_id })
    const notOurs = new AppError('calendar_not_ours', 'Only events created here, and still yours, can be changed here.')
    if (!row || !account) throw notOurs
    const calendarId = row.calendar_id, key = eventId.slice(`${account.id}:${calendarId}:`.length)
    const ids = { accountId: account.id, calendarId, key }
    if (!this.ctx.db.get('SELECT 1 FROM calendar_made WHERE account_id = :accountId AND calendar_id = :calendarId AND event_key = :key', ids)) throw notOurs
    const list = this.ctx.db.get<{ name: string }>('SELECT name FROM calendar_lists WHERE account_id = :accountId AND id = :calendarId AND writable = 1', { accountId: account.id, calendarId })
    if (!account.can_write || !list) throw new AppError('calendar_read_only', 'Events cannot be changed in this calendar.')
    const source = await this.source(account)
    const current = await source.read!(calendarId, key)
    if (!current) {
      this.dropped(eventId, account.id)
      throw new AppError('calendar_gone', 'This event is no longer in the calendar.')
    }
    if (!current.editable) throw notOurs
    return { account, calendarId, key, source, current, calendarName: list.name }
  }

  async ownEvent(eventId: Id): Promise<OwnEvent> {
    const { account, current, calendarName } = await this.own(eventId)
    const { title, startsAt, endsAt, location, description, guests, online, version } = current
    return { eventId, calendarName, accountName: account.name, alwaysTells: account.kind === 'microsoft', title, startsAt, endsAt, location, description, guests, online, version }
  }

  /** Changes or deletes, after checking that what the person looked at is what is there, and that guests hear of it only by their word. */
  private async change(eventId: Id, version: string, tell: boolean, guests: string[], act: (found: Awaited<ReturnType<Calendar['own']>>) => Promise<void>): Promise<string> {
    if (this.writing.has(eventId)) throw new AppError('calendar_busy', 'This event is being changed already.')
    this.writing.add(eventId)
    try {
      const found = await this.own(eventId)
      if (found.current.version !== version) throw new AppError('calendar_changed', 'The event changed in the calendar since it was opened. Look at it again.')
      if (found.account.kind === 'microsoft' && !tell && (found.current.guests.length || guests.length)) throw new AppError('calendar_must_tell', 'Outlook always e-mails the guests about a change. Allow it, or make the change in Outlook.')
      try { await act(found) } catch (e) {
        // whether it arrived is unknown: the calendar is read again, and the person looks before trying once more
        if (e instanceof AppError && e.code === 'calendar_edit_uncertain') void this.syncAccount(found.account.id).catch(() => undefined)
        throw e
      }
      return found.account.id
    } finally { this.writing.delete(eventId) }
  }

  async updateEvent(eventId: Id, version: string, changes: EventChanges, tell: boolean): Promise<void> {
    if (!Object.keys(changes).length) return
    const accountId = await this.change(eventId, version, tell, changes.guests ?? [], async ({ source, calendarId, key, current }) => {
      const startsAt = changes.startsAt ?? current.startsAt, endsAt = changes.endsAt ?? current.endsAt
      if (!(endsAt > startsAt && endsAt - startsAt <= 14 * DAY)) throw new AppError('calendar_refused', 'It has to end after it starts, within two weeks.')
      const added = changes.guests?.filter((g) => !current.guests.includes(g)) ?? []
      if (added.length > 50 || !added.every(isGuest)) throw new AppError('calendar_refused', 'Some of these addresses cannot be invited.')
      if (changes.description !== undefined && current.online) throw new AppError('calendar_online', 'This event has an online meeting in its description. Change the description in the calendar.')
      await source.update!(calendarId, key, current, changes, tell)
    })
    void this.syncAccount(accountId).catch(() => undefined)
  }

  async deleteEvent(eventId: Id, version: string, tell: boolean): Promise<void> {
    const accountId = await this.change(eventId, version, tell, [], ({ source, calendarId, key, current }) => source.remove!(calendarId, key, current, tell))
    this.dropped(eventId, accountId)
  }

  /** The event is gone from the service: it goes from here too, or stays as cancelled where a note points to it. */
  private dropped(eventId: Id, accountId: Id): void {
    // also a note in the trash: brought back, it still has its event
    if (this.ctx.db.get('SELECT 1 FROM notes WHERE event_id = :eventId', { eventId })) this.ctx.db.run(`UPDATE events SET status = 'cancelled' WHERE id = :eventId`, { eventId })
    else this.ctx.db.run('DELETE FROM events WHERE id = :eventId', { eventId })
    this.changed()
    void this.syncAccount(accountId).catch(() => undefined)
  }

  /** A try ended without settling its event, however long it took. When that cannot be saved, the person still has to hear that the event may exist. */
  private tried(requestId: string): void {
    try { this.ctx.db.run('UPDATE calendar_unconfirmed SET tried_at = :now WHERE request_id = :requestId', { requestId, now: this.deps.now() }) } catch (e) {
      this.ctx.log.error('the end of a try was not saved', { code: (e as { code?: string }).code ?? 'unknown' })
    }
  }

  /** Events that got no answer from the service, for the person to see what became of them. */
  unconfirmed(): UnconfirmedEvent[] {
    const rows = this.ctx.db.all<UnconfirmedRow & { kind: CalendarKind; account_name: string; calendar_name: string | null }>(`SELECT u.*, a.kind, a.name AS account_name, c.name AS calendar_name
      FROM calendar_unconfirmed u JOIN calendar_accounts a ON a.id = u.account_id LEFT JOIN calendar_lists c ON c.account_id = u.account_id AND c.id = u.calendar_id ORDER BY u.tried_at`)
    return rows.filter((r) => !this.sending.has(r.request_id)).map((r) => ({
      requestId: r.request_id, accountId: r.account_id, calendarId: r.calendar_id, calendarName: r.calendar_name ?? '', accountName: r.account_name, title: r.title, startsAt: r.starts_at,
      outcome: r.outcome, url: r.url ?? calendarPage({ kind: r.kind, name: r.account_name }, r.starts_at),
    }))
  }
  dismissUnconfirmed(requestId: string): void {
    this.ctx.db.run('DELETE FROM calendar_unconfirmed WHERE request_id = :requestId', { requestId })
    this.changed()
  }

  /** Looks in the service for the events it never confirmed. */
  private async settle(account: AccountRow, source: CalendarSource, calendars: SourceCalendar[]): Promise<void> {
    const rows = this.ctx.db.all<UnconfirmedRow>(`SELECT * FROM calendar_unconfirmed WHERE account_id = :id AND outcome IS NOT 'found'`, { id: account.id })
    for (const row of rows) {
      // a calendar that is no longer there cannot say whether the event is
      if (!source.find || this.sending.has(row.request_id) || !calendars.some((c) => c.id === row.calendar_id)) continue
      let found: { url: string | null; key?: string } | null
      const asked = this.deps.now()
      try { found = await source.find(row.calendar_id, { requestId: row.request_id, startsAt: row.starts_at, endsAt: row.ends_at }) } catch { continue }
      if (!found && asked - row.tried_at < SETTLED) continue
      this.remember(account.id, row.calendar_id, found?.key)
      // `tried_at`: an answer about an earlier try says nothing of one sent meanwhile
      this.ctx.db.run('UPDATE calendar_unconfirmed SET outcome = :outcome, url = :url WHERE request_id = :id AND tried_at = :triedAt', { id: row.request_id, triedAt: row.tried_at, outcome: found ? 'found' : 'missing', url: found?.url ?? null })
    }
  }

  // ---- reading the calendars
  /** Reads every account. Calls made while one is running share it. */
  sync(): Promise<void> {
    // the database takes no changes while a backup is restored
    if (!this.ctx.db.writable) return Promise.resolve()
    this.syncing ??= (async () => {
      for (const { id } of this.ctx.db.all<{ id: string }>('SELECT id FROM calendar_accounts')) {
        // a restore that begins in the middle refuses the writes that follow it
        await this.syncAccount(id).catch((e) => this.ctx.log.warn('calendar sync stopped', { code: (e as { code?: string }).code }))
      }
    })().finally(() => { this.syncing = null })
    return this.syncing
  }

  /** Reads one account, after any reading of it under way: an older answer must not take away what is newer. */
  private syncAccount(accountId: Id): Promise<void> {
    const next = (this.reading.get(accountId) ?? Promise.resolve()).catch(() => undefined).then(() => this.readAccount(accountId))
    this.reading.set(accountId, next)
    return next
  }

  /** A failure is kept on the account and shown there; the events already read stay. */
  private async readAccount(accountId: Id): Promise<void> {
    const account = this.ctx.db.get<AccountRow>('SELECT * FROM calendar_accounts WHERE id = :accountId', { accountId })
    if (!account) return
    // the person can remove the account while the service is still answering
    const gone = (): boolean => !this.ctx.db.get('SELECT 1 FROM calendar_accounts WHERE id = :accountId', { accountId })
    const codeOf = (e: unknown): string => (e instanceof AppError ? e.code : 'calendar_unreachable')
    try {
      const source = await this.source(account)
      const calendars = await source.calendars()
      if (gone()) return
      this.saveCalendars(accountId, calendars)
      await this.settle(account, source, calendars)
      if (gone()) return
      const from = this.deps.now() - PAST, to = this.deps.now() + FUTURE
      const visible = this.ctx.db.all<{ id: string }>('SELECT id FROM calendar_lists WHERE account_id = :accountId AND visible = 1', { accountId })
      let failed: unknown
      for (const { id } of visible) {
        try {
          const events = await source.events(id, from, to)
          if (gone()) return
          this.saveEvents(accountId, id, this.markSelf(account, id, events), from, to)
          this.ctx.db.run('UPDATE calendar_lists SET unread = 0 WHERE account_id = :accountId AND id = :id', { accountId, id })
        } catch (e) {
          if (codeOf(e) === 'auth_expired') throw e
          // one calendar that cannot be read, such as a shared one that was taken back, must not stop the others
          failed = e
        }
      }
      if (gone()) return
      this.ctx.db.run('UPDATE calendar_accounts SET last_sync_at = :now, error = :error WHERE id = :accountId', { accountId, now: this.deps.now(), error: failed ? codeOf(failed) : null })
      if (failed) this.ctx.log.warn('calendar sync failed', { code: codeOf(failed) })
      this.ctx.bus.emit('calendar.synced', { accountId })
    } catch (e) {
      const code = codeOf(e)
      this.ctx.db.run('UPDATE calendar_accounts SET error = :code WHERE id = :accountId', { accountId, code })
      this.ctx.log.warn('calendar sync failed', { code })
    }
    this.changed()
  }

  /** The addresses known to be the person's: signed-in accounts, calendars marked as theirs and whoever is marked as them. */
  ownAddresses(): Set<string> {
    const rows = this.ctx.db.all<{ address: string }>(`SELECT name AS address FROM calendar_accounts WHERE kind IN ('google', 'microsoft')
      UNION SELECT own_address FROM calendar_accounts WHERE own_address IS NOT NULL
      UNION SELECT email FROM people WHERE is_me = 1 AND email IS NOT NULL`)
    return new Set(rows.map((r) => r.address.toLowerCase()).filter((a) => a.includes('@')))
  }

  /**
   * A calendar's own idea of "self" is its owner, who on a shared calendar is someone else. It is believed on Google's
   * primary calendar (where it also covers aliases) and on Microsoft, which compares with the signed-in account.
   * Elsewhere the person's known addresses decide, once there is one; what they typed for one feed says nothing of another.
   */
  private markSelf(account: AccountRow, calendarId: string, events: SourceEvent[]): SourceEvent[] {
    const own = this.ownAddresses(), typed = new Set(this.ctx.db.all<{ own_address: string }>('SELECT own_address FROM calendar_accounts WHERE own_address IS NOT NULL').map((r) => r.own_address))
    const believed = (!account.own_address && [...own].every((a) => typed.has(a))) || account.kind === 'microsoft' || (account.kind === 'google' && calendarId === account.name)
    return events.map((e) => ({ ...e, attendees: e.attendees.map((a) => ({ ...a, self: own.has(a.email) || (believed && a.self) })) }))
  }

  private saveCalendars(accountId: Id, calendars: SourceCalendar[]): void {
    this.ctx.db.tx(() => {
      // the person's choice of what to show is kept; only new calendars take the service's default
      for (const c of calendars) {
        this.ctx.db.run(`INSERT INTO calendar_lists (account_id, id, name, color, visible, writable, main, unread) VALUES (:accountId, :id, :name, :color, :visible, :writable, :main, 1)
          ON CONFLICT(account_id, id) DO UPDATE SET name = excluded.name, color = excluded.color, writable = excluded.writable, main = excluded.main`, { accountId, ...c })
      }
      this.ctx.db.run('DELETE FROM calendar_lists WHERE account_id = :accountId AND id NOT IN (SELECT value FROM json_each(:ids))', { accountId, ids: JSON.stringify(calendars.map((c) => c.id)) })
    })
  }

  private saveEvents(accountId: Id, calendarId: string, events: SourceEvent[], from: number, to: number): void {
    this.ctx.db.tx(() => {
      const ids: string[] = []
      this.ctx.db.run('DELETE FROM calendar_blocks WHERE account_id = :accountId AND calendar_id = :calendarId', { accountId, calendarId })
      for (const e of events.filter((x) => x.block && !x.free && x.status !== 'cancelled')) {
        this.ctx.db.run('INSERT INTO calendar_blocks (account_id, calendar_id, starts_at, ends_at, all_day) VALUES (:accountId, :calendarId, :startsAt, :endsAt, :allDay)',
          { accountId, calendarId, startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay })
      }
      for (const e of events.filter((x) => !x.block)) {
        const id = `${accountId}:${calendarId}:${e.key}`
        ids.push(id)
        this.ctx.db.run(`INSERT INTO events (id, account_id, calendar_id, title, starts_at, ends_at, all_day, location, join_url, description, series_id, status, attendees, free)
          VALUES (:id, :accountId, :calendarId, :title, :startsAt, :endsAt, :allDay, :location, :joinUrl, :description, :seriesId, :status, :attendees, :free)
          ON CONFLICT(id) DO UPDATE SET title = excluded.title, starts_at = excluded.starts_at, ends_at = excluded.ends_at, all_day = excluded.all_day, location = excluded.location,
            join_url = excluded.join_url, description = excluded.description, series_id = excluded.series_id, status = excluded.status, attendees = excluded.attendees, free = excluded.free`, {
          id, accountId, calendarId, title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay, location: e.location, joinUrl: e.joinUrl,
          description: e.description.slice(0, 20_000), seriesId: e.seriesId, status: e.status, attendees: JSON.stringify(e.attendees), free: !!e.free,
        })
      }
      // what the calendar no longer has is gone; an event a note points to stays, marked as cancelled
      const gone = 'account_id = :accountId AND calendar_id = :calendarId AND starts_at < :to AND ends_at > :from AND id NOT IN (SELECT value FROM json_each(:ids))'
      const noted = 'SELECT event_id FROM notes WHERE event_id IS NOT NULL'
      const params = { accountId, calendarId, from, to, ids: JSON.stringify(ids) }
      this.ctx.db.run(`DELETE FROM events WHERE ${gone} AND id NOT IN (${noted})`, params)
      this.ctx.db.run(`UPDATE events SET status = 'cancelled' WHERE ${gone}`, params)
      this.ctx.db.run(`DELETE FROM events WHERE account_id = :accountId AND calendar_id = :calendarId AND ends_at <= :from AND id NOT IN (${noted})`, { accountId, calendarId, from })
    })
  }

  // ---- free times
  hasCalendar(): boolean { return !!this.ctx.db.get('SELECT 1 FROM calendar_lists WHERE visible = 1') }

  /** Times of the next two weeks with nothing in the shown calendars, inside the person's working hours. */
  freeTimes(o: { length?: number; days?: number } = {}): FreeTimes {
    const now = this.deps.now()
    const setting = <T>(key: string) => this.ctx.settings.get<T>(key)
    const hours = {
      days: setting<number[]>('calendar.freeDays'), from: setting<string>('calendar.freeFrom'), to: setting<string>('calendar.freeTo'),
      zone: setting<string>('calendar.freeZone') || Intl.DateTimeFormat().resolvedOptions().timeZone,
      gap: setting<number>('calendar.freeGap'), length: o.length ?? setting<number>('calendar.freeLength'),
    }
    if (!this.hasCalendar()) return { status: 'no_calendar', now, zone: hours.zone, slots: [], stale: [] }
    const shown = 'JOIN calendar_lists c ON c.account_id = e.account_id AND c.id = e.calendar_id WHERE c.visible = 1 AND e.ends_at > :since'
    const rows = this.ctx.db.all<{ starts_at: number; ends_at: number; all_day: number; status: string; attendees: string }>(
      `SELECT e.starts_at, e.ends_at, e.all_day, e.status, e.attendees FROM events e ${shown} AND e.status <> 'cancelled' AND e.free = 0
       UNION ALL SELECT e.starts_at, e.ends_at, e.all_day, 'confirmed', '[]' FROM calendar_blocks e ${shown}`,
      // what already ended today still counts: the times after it are counted from its end
      { since: now - 2 * DAY })
    const busy: Busy[] = [], whole = new Map<string, { tentative: boolean }>()
    for (const r of rows) {
      const mine = fromJson<CalendarEvent['attendees']>(r.attendees, []).find((a) => a.self)?.response ?? ''
      if (mine === 'declined') continue
      const tentative = r.status === 'tentative' || /tentative|needs/i.test(mine)
      if (!r.all_day) { busy.push({ startsAt: r.starts_at, endsAt: r.ends_at, tentative }); continue }
      // all-day events are kept from midnight to midnight of this computer: the dates are what they say
      for (const d = new Date(r.starts_at); d.getTime() < r.ends_at; d.setDate(d.getDate() + 1)) {
        const key = dayKey(d.getFullYear(), d.getMonth() + 1, d.getDate())
        whole.set(key, { tentative: tentative && (whole.get(key)?.tentative ?? true) })
      }
    }
    // a calendar that could not be read may hide a meeting
    const stale = this.ctx.db.all<{ name: string }>(`SELECT name FROM calendar_accounts a WHERE EXISTS (SELECT 1 FROM calendar_lists c WHERE c.account_id = a.id AND c.visible = 1
      AND (c.unread = 1 OR a.error IS NOT NULL OR a.last_sync_at IS NULL)) ORDER BY created_at`).map((a) => a.name)
    return { status: 'ok', now, zone: hours.zone, slots: freeSlots(busy, whole, hours, now, o.days), stale }
  }

  // ---- events
  /** Events of the shown calendars that touch the period, soonest first, without cancelled or declined ones. */
  upcoming(opts: { from: number; to: number }): CalendarEventView[] {
    const rows = this.ctx.db.all<EventRow>(`SELECT e.*, c.name AS calendar_name, c.color FROM events e JOIN calendar_lists c ON c.account_id = e.account_id AND c.id = e.calendar_id
      WHERE c.visible = 1 AND e.status <> 'cancelled' AND e.ends_at > :from AND e.starts_at < :to ORDER BY e.starts_at, e.ends_at`, { from: opts.from, to: opts.to })
    const alone = this.ctx.settings.get<boolean>('calendar.showWithoutPeople')
    const seen = new Set<string>()
    return this.views(rows).filter((e) => {
      if (e.attendees.some((a) => a.self && a.response === 'declined')) return false
      if (!alone && !e.joinUrl && !e.attendees.some((a) => !a.self)) return false
      // the same meeting often sits in two calendars
      const same = `${e.title}|${e.startsAt}|${e.endsAt}|${e.joinUrl ?? ''}`
      if (seen.has(same)) return false
      seen.add(same)
      return true
    })
  }

  event(id: Id): CalendarEventView | null {
    const rows = this.ctx.db.all<EventRow>(`SELECT e.*, COALESCE(c.name, '') AS calendar_name, c.color FROM events e
      LEFT JOIN calendar_lists c ON c.account_id = e.account_id AND c.id = e.calendar_id WHERE e.id = :id`, { id })
    return this.views(rows)[0] ?? null
  }

  current(at = this.deps.now()): CalendarEventView | null {
    const near = this.upcoming({ from: at - LATE, to: at + EARLY + 1 }).filter((e) => !e.allDay)
    // one that just ended may only be running late, so it comes before one that is still a while away;
    // once it has its note it was recorded, and comes after them all, so that the next meeting is not written into it
    const tier = (e: CalendarEventView): number => (at >= e.endsAt ? (e.noteId ? 3e9 : 1e9) : at < e.startsAt - CLOSE ? 2e9 : 0)
    const score = (e: CalendarEventView): number => tier(e) - (e.joinUrl ? 60_000 : 0) - (e.attendees.length > 1 ? 60_000 : 0) + Math.abs(at - e.startsAt)
    return near.sort((a, b) => score(a) - score(b))[0] ?? null
  }

  /** The event's note, made the first time with the event's title and people. */
  openNote(eventId: Id): { noteId: Id } {
    const existing = this.noteOf(eventId)
    if (existing) return { noteId: existing }
    const event = this.event(eventId)
    if (!event) throw new AppError('event_not_found', 'This event is no longer in the calendar.')
    const notes = this.ctx.use('notes')
    const note = notes.create({ eventId, title: event.title, titleSource: event.title ? 'event' : 'none' })
    this.addPeople(note.id, event)
    this.follow(note.id, this.seriesFolders(event, note.id))
    this.changed()
    return { noteId: note.id }
  }

  link(noteId: Id, eventId: Id | null): void {
    const notes = this.ctx.use('notes')
    const note = notes.get(noteId)
    if (!eventId) {
      notes.update(noteId, { eventId: null })
      this.leave(noteId)
      this.ctx.db.run('INSERT OR IGNORE INTO calendar_unlinked (note_id) VALUES (:noteId)', { noteId })
    } else {
      const event = this.event(eventId)
      if (!event) throw new AppError('event_not_found', 'This event is no longer in the calendar.')
      const takesTitle = (note.titleSource === 'none' || note.titleSource === 'event') && !!event.title
      // people that came from the previous event leave with it; a list the person changed stays
      const before = note.eventId ? this.event(note.eventId) : null
      const fromBefore = !!before && sameAddresses(note.people, before.attendees)
      notes.update(noteId, { eventId, ...(takesTitle ? { title: event.title, titleSource: 'event' as const } : {}) })
      this.addPeople(noteId, event, fromBefore)
      if (note.eventId !== eventId) this.followSeries(note, event, before)
      this.ctx.db.run('DELETE FROM calendar_unlinked WHERE note_id = :noteId', { noteId })
    }
    this.changed()
  }

  suggestions(noteId: Id): CalendarEventView[] {
    const note = this.ctx.use('notes').get(noteId)
    const at = note.startedAt ?? note.createdAt
    return this.upcoming({ from: at - DAY, to: at + DAY }).filter((e) => !e.allDay).sort((a, b) => Math.abs(a.startsAt - at) - Math.abs(b.startsAt - at)).slice(0, 12)
  }

  /** A recording that starts without an event takes the one going on now. */
  onRecording(noteId: Id): void {
    if (!this.ctx.settings.get<boolean>('calendar.linkRecordings')) return
    const note = this.ctx.use('notes').get(noteId)
    if (note.eventId || note.source !== 'live') return
    if (this.ctx.db.get('SELECT 1 FROM calendar_unlinked WHERE note_id = :noteId', { noteId })) return
    const event = this.current()
    // an event that already has its own note is not taken over by a second recording
    if (event && !event.noteId) this.link(noteId, event.id)
  }

  // ---- internals
  /** A meeting that repeats goes where its last note went, in the same order: the first folder can choose the template. */
  private seriesFolders(event: CalendarEvent, noteId: Id): Id[] {
    if (!event.seriesId) return []
    return this.ctx.db.all<{ folder_id: string }>(`SELECT folder_id FROM note_folders WHERE note_id = (
      SELECT n.id FROM notes n JOIN events e ON e.id = n.event_id WHERE e.series_id = :series AND e.account_id = :account AND n.id <> :noteId AND n.trashed_at IS NULL
      ORDER BY n.created_at DESC LIMIT 1) ORDER BY added_at, rowid`, { series: event.seriesId, account: event.accountId, noteId }).map((f) => f.folder_id)
  }
  /** Puts a note linked later where its series goes, and out of where the series it leaves had put it. Folders the person chose stay. */
  private followSeries(note: { id: Id }, event: CalendarEvent, before: CalendarEvent | null): void {
    // another day of the same series: it is in its place, or the person took it out
    if (before?.seriesId && before.seriesId === event.seriesId && before.accountId === event.accountId) return
    const to = this.seriesFolders(event, note.id)
    this.leave(note.id, to)
    const now = this.ctx.use('notes').get(note.id).folderIds
    if (now.every((id) => to.includes(id))) this.follow(note.id, to)
  }
  /** Files a note in the folders of its series and remembers which of them it was not in yet. */
  private follow(noteId: Id, folders: Id[]): void {
    if (!this.ctx.settings.get<boolean>('calendar.fileSeries')) return
    const notes = this.ctx.use('notes'), added: Id[] = []
    for (const folderId of folders) {
      if (!notes.addToFolder([noteId], folderId).length) continue
      this.ctx.db.run('INSERT INTO calendar_filed (note_id, folder_id) VALUES (:noteId, :folderId)', { noteId, folderId })
      added.push(folderId)
      this.ctx.bus.emit('note.seriesFiled', { id: noteId, folderId })
    }
    if (!added.length) return
    const names = new Map(notes.folders().map((f) => [f.id, f.name]))
    this.ctx.broadcast(calendarContract, 'filed', { noteId, title: notes.get(noteId).title, folders: added.map((id) => ({ id, name: names.get(id) ?? '' })) })
  }
  /** Only what the filing itself added and is still there: a folder the person or a rule chose has no row, and one taken out loses it. */
  undoFiling(noteId: Id, folderIds: Id[]): FilingUndone {
    const removed = this.ctx.db.all<{ folder_id: string }>('SELECT folder_id FROM calendar_filed WHERE note_id = :noteId', { noteId }).map((f) => f.folder_id).filter((id) => folderIds.includes(id))
    if (!removed.length) return { removed, sent: [], shared: [] }
    for (const folderId of removed) this.ctx.use('notes').removeFromFolder([noteId], folderId)
    let sent: string[] = []
    // a build or a test without automations has nothing to stop
    let automations: AutomationsService | null = null
    try { automations = this.ctx.use('automations') } catch { /* none */ }
    if (automations) sent = automations.unfiled(noteId, removed).sent
    // a build or a test without shared folders has nobody it could have reached
    let shared: string[] = []
    try { shared = this.ctx.use('sharedFolders').unfiled(noteId, removed) } catch { /* none */ }
    this.changed()
    return { removed, sent, shared }
  }
  /** Takes a note out of the folders its event had put it in: a folder can send its notes elsewhere, which a wrong event must not decide. */
  private leave(noteId: Id, except: Id[] = []): void {
    for (const { folder_id } of this.ctx.db.all<{ folder_id: string }>('SELECT folder_id FROM calendar_filed WHERE note_id = :noteId', { noteId })) if (!except.includes(folder_id)) this.ctx.use('notes').removeFromFolder([noteId], folder_id)
  }
  private addPeople(noteId: Id, event: CalendarEvent, replace = false): void {
    const notes = this.ctx.use('notes')
    // people the person already listed are never replaced
    if (!replace && (notes.get(noteId).people.length || !event.attendees.length)) return
    const own = this.ownAddresses()
    // marking someone as the person is lasting, so only a known address does it
    notes.setPeople(noteId, event.attendees.map((a) => ({ name: a.name ?? '', email: a.email, ...(own.has(a.email) ? { isMe: true } : {}) })))
  }
  private noteOf(eventId: Id): Id | null {
    return this.ctx.db.get<{ id: string }>('SELECT id FROM notes WHERE event_id = :eventId AND trashed_at IS NULL ORDER BY created_at DESC LIMIT 1', { eventId })?.id ?? null
  }
  private views(rows: EventRow[]): CalendarEventView[] {
    const made = new Set(this.ctx.db.all<{ id: string }>(`SELECT m.account_id || ':' || m.calendar_id || ':' || m.event_key AS id FROM calendar_made m
      JOIN calendar_accounts a ON a.id = m.account_id AND a.can_write = 1 JOIN calendar_lists c ON c.account_id = m.account_id AND c.id = m.calendar_id AND c.writable = 1`).map((m) => m.id))
    return rows.map((r) => ({
      mine: made.has(r.id) && !r.all_day && r.status !== 'cancelled',
      id: r.id, accountId: r.account_id, calendarId: r.calendar_id, title: r.title, startsAt: r.starts_at, endsAt: r.ends_at, allDay: !!r.all_day, location: r.location,
      joinUrl: r.join_url, description: r.description, seriesId: r.series_id, status: r.status, attendees: fromJson<CalendarEvent['attendees']>(r.attendees, []),
      calendarName: r.calendar_name, color: r.color, noteId: this.noteOf(r.id),
    }))
  }
  private account(id: Id): CalendarAccount {
    const found = this.accounts().find((a) => a.id === id)
    if (!found) throw new AppError('calendar_not_found', 'This calendar was removed.')
    return found
  }
  private async add(id: Id, kind: CalendarKind, name: string, extra?: () => void): Promise<CalendarAccount> {
    this.ctx.db.tx(() => {
      this.ctx.db.run('INSERT INTO calendar_accounts (id, kind, name, created_at) VALUES (:id, :kind, :name, :now)', { id, kind, name, now: this.deps.now() })
      extra?.()
    })
    await this.syncAccount(id)
    return this.account(id)
  }
  private async download(url: string): Promise<string> {
    let address = url
    // redirects are followed by hand, so each new address is checked like the first
    for (let hop = 0; hop < 6; hop++) {
      let res: Response
      try { res = await this.deps.http(address, { headers: { accept: 'text/calendar, text/plain' }, redirect: 'manual' }) } catch { throw new AppError('calendar_unreachable', 'The calendar address did not answer.') }
      if (res.status >= 300 && res.status < 400) {
        address = nextAddress(address, res.headers.get('location'))
        continue
      }
      if (!res.ok) throw new AppError('calendar_unreachable', `The calendar address answered ${res.status}.`)
      return readText(res)
    }
    throw new AppError('calendar_bad_redirect', 'The calendar address redirects too many times.')
  }
  private read(text: string): Promise<Feed> {
    return readFeed(text, this.deps.now() - PAST, this.deps.now() + FUTURE)
  }
  /** For when everything on this computer is about to be deleted: takes back Google's access to every account. Waits a few seconds at most, and never fails. */
  async endAccess(): Promise<void> {
    if (this.ctx.fake) return
    const tokens = this.ctx.db.all<{ id: Id }>("SELECT id FROM calendar_accounts WHERE kind = 'google'")
      .flatMap(({ id }) => fromJson<{ refreshToken?: string }>(this.ctx.secrets.get(`calendar.token.${id}`), {}).refreshToken ?? [])
    await Promise.all(tokens.map((token) => this.forget(token, AbortSignal.timeout(5_000))))
  }
  /** Takes back Google's access when an account is removed. Best effort: the local copy goes either way. */
  private revoke(accountId: Id): void {
    const stored = fromJson<{ refreshToken?: string; clientId?: string }>(this.ctx.secrets.get(`calendar.token.${accountId}`), {})
    if (!stored.refreshToken || this.ctx.fake) return
    if (!this.ctx.db.get(`SELECT 1 FROM calendar_accounts WHERE id = :accountId AND kind = 'google'`, { accountId })) return
    // Google revokes every grant of the same client at once, which would also cut off Docs and Gmail
    const shared = this.ctx.use('signInClients').issuer('google', stored.clientId)?.clientId === this.ctx.settings.get<string>('oauth.google.clientId')
    try { if (shared && this.ctx.use('connectors').connected().some((c) => c.provider === 'google-docs' || c.provider === 'gmail')) return } catch { /* no connections */ }
    void this.forget(stored.refreshToken)
  }
  private async forget(token: string, signal?: AbortSignal): Promise<void> {
    await this.deps.http('https://oauth2.googleapis.com/revoke', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString(), signal,
    }).catch(() => this.ctx.log.warn('token revocation failed'))
  }
  /** To renew an access: only the client it was given to can. */
  private issuer(kind: 'google' | 'microsoft', clientId: string | undefined): OAuthConfig {
    const client = this.ctx.use('signInClients').issuer(kind, clientId)
    if (!client) throw new AppError('auth_expired', 'Sign in again.')
    return oauthConfig(kind, client)
  }
  private store(accountId: Id, kind: 'google' | 'microsoft'): TokenStore {
    let store = this.stores.get(accountId)
    if (!store) this.stores.set(accountId, (store = new TokenStore(this.ctx.secrets, `calendar.token.${accountId}`, (issuedTo) => this.issuer(kind, issuedTo), this.deps.http,
      () => this.ctx.db.get<{ owner: string }>(`SELECT kind || ' ' || name AS owner FROM calendar_accounts WHERE id = :accountId`, { accountId })?.owner ?? null)))
    return store
  }
  private get(store: TokenStore): Get {
    return async <T>(url: string, headers: Record<string, string> = {}): Promise<T> => {
      const res = await this.ask(store, url, headers)
      if (!res.ok) throw new AppError('calendar_unreachable', `The calendar service answered ${res.status}.`)
      return (await res.json()) as T
    }
  }
  private look(store: TokenStore): Look {
    return async <T>(url: string, headers: Record<string, string> = {}): Promise<T | null> => {
      const res = await this.ask(store, url, headers)
      if (res.status === 404 || res.status === 410) return null
      if (!res.ok) throw new AppError('calendar_unreachable', `The calendar service answered ${res.status}.`)
      return (await res.json()) as T
    }
  }
  private async ask(store: TokenStore, url: string, headers: Record<string, string>): Promise<Response> {
    const call = async (force: boolean) => {
      try { return await this.deps.http(url, { headers: { ...headers, accept: 'application/json', authorization: `Bearer ${await store.access(force)}` } }) } catch (e) {
        throw e instanceof AppError ? e : new AppError('calendar_unreachable', 'The calendar service did not answer.')
      }
    }
    let res = await call(false)
    if (res.status === 401) res = await call(true)
    if (res.status === 401) throw new AppError('auth_expired', 'Sign in again.')
    if (res.status === 403) throw new AppError('calendar_forbidden', 'The account does not allow reading this calendar.')
    return res
  }
  private write(store: TokenStore): Write {
    const lost = (): AppError => new AppError('calendar_edit_uncertain', 'The calendar did not confirm. Open the event again to see how it is before trying once more.')
    return async (method, url, body, extra = {}) => {
      const call = async (force: boolean) => {
        let token: string
        try { token = await store.access(force) } catch (e) { throw e instanceof AppError ? e : new AppError('calendar_unreachable', 'The calendar service did not answer.') }
        const headers = { ...extra, accept: 'application/json', authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
        try { return await this.deps.http(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) } catch { throw lost() }
      }
      let res = await call(false)
      if (res.status === 401) res = await call(true)
      if (res.status === 401) throw new AppError('auth_expired', 'Sign in again.')
      if (res.status === 403) throw new AppError('calendar_read_only', 'The account does not allow changing events in this calendar.')
      if (res.status === 412) throw new AppError('calendar_changed', 'The event changed in the calendar since it was opened. Look at it again.')
      if (res.status === 404 || res.status === 410) throw new AppError('calendar_gone', 'This event is no longer in the calendar.')
      if (res.status >= 500) throw lost()
      if (!res.ok) throw new AppError('calendar_refused', `The calendar service answered ${res.status}.`)
    }
  }
  private post(store: TokenStore): Post {
    return async <T>(url: string, body: unknown): Promise<T> => {
      const call = async (force: boolean) => {
        let token: string
        // nothing was sent yet
        try { token = await store.access(force) } catch (e) { throw e instanceof AppError ? e : new AppError('calendar_unreachable', 'The calendar service did not answer.') }
        const headers = { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}` }
        try { return await this.deps.http(url, { method: 'POST', headers, body: JSON.stringify(body) }) } catch { throw unsure() }
      }
      let res = await call(false)
      if (res.status === 401) res = await call(true)
      if (res.status === 401) throw new AppError('auth_expired', 'Sign in again.')
      if (res.status === 403) throw new AppError('calendar_read_only', 'The account does not allow creating events in this calendar.')
      if (res.status === 409) throw new AppError('calendar_duplicate', 'This event already exists.')
      // a failure on the service's side can come after the event was made
      if (res.status >= 500) throw unsure()
      if (!res.ok) throw new AppError('calendar_refused', `The calendar service answered ${res.status}.`)
      try { return (await res.json()) as T } catch { throw unsure() }
    }
  }
  private address(accountId: Id): string {
    const address = this.ctx.secrets.get(`calendar.ics.${accountId}`)
    // a backup brings the calendar back without its private address
    if (!address) throw new AppError('auth_expired', 'Connect this calendar again.')
    return address
  }
  private async source(account: AccountRow): Promise<CalendarSource> {
    if (account.kind === 'ics' || account.kind === 'file') {
      const text = account.kind === 'file'
        ? this.ctx.db.get<{ content: string }>('SELECT content FROM calendar_files WHERE account_id = :id', { id: account.id })?.content
        : await this.download(this.address(account.id))
      return {
        calendars: async () => [{ id: 'main', name: account.name, color: null, visible: true, writable: false, main: false }],
        events: async (_id, from, to) => (await readFeed(text ?? '', from, to)).events,
      }
    }
    if (this.ctx.fake) {
      let made = this.demo.get(account.id)
      if (!made) this.demo.set(account.id, (made = []))
      return fakeSource(this.deps.now, made)
    }
    const store = this.store(account.id, account.kind)
    const get = this.get(store), post = this.post(store)
    return account.kind === 'google' ? googleSource(get, post, this.look(store), this.write(store)) : microsoftSource(get, post, account.name, this.look(store), this.write(store))
  }
}
