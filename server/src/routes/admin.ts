/** Administration in the browser: people, groups, sessions, invitations, open links, sharing rules, storage and the activity log. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { emailSchema } from '../accounts.ts'
import type { App } from '../app.ts'
import { audit, auditLog } from '../audit.ts'
import { newToken } from '../crypto.ts'
import { HttpError, notFound } from '../errors.ts'
import { groups, type GroupEntry } from '../groups.ts'
import type { SpaceEntry } from '../spaces.ts'
import { page, redirect, type Call, type Reply, type Route } from '../http.ts'
import { deleteOffer, offersIn, type OfferSeen } from '../offers.ts'
import { policyOf, policySchema, setPolicy } from '../policy.ts'
import type { AuditEntry, Policy, Role, WorkspaceRef } from '../protocol.ts'
import { FOLDER_BYTES, OFFER_BYTES, SHARE_BYTES } from '../quota.ts'
import { endSessions, SESSION_MAX_DAYS } from '../sessions.ts'
import { deleteShare } from '../shares.ts'
import { a, actionText, ax } from '../web/admin-i18n.ts'
import { bdi, html, plain, type Html } from '../web/html.ts'
import { errorText, t, type Lang } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { q } from '../web/questions-i18n.ts'
import { atLeast, cancelInvite, invite, invites, members, removeMember, requireRole, ROLES, setRole, workspacesOf } from '../workspaces.ts'
import { actor } from './workspaces.ts'

const LOG_PAGE = 100
const LINK_PAGE = 100
const OFFER_PAGE = 100
/** How many of a group's people are named in the list. */
const NAMED = 8
/** A workspace can have thousands of people; a page shows this many. */
const PEOPLE_PAGE = 50
const STORAGE_ROWS = 100
const role = z.enum(ROLES as [Role, ...Role[]])
const when = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')
const day = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** The workspace, for someone who may administer it. Anyone else gets the same answer as for one that does not exist. */
export function mine(call: Call): WorkspaceRef {
  requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
  return workspacesOf(call.app, call.session!.userId).find((w) => w.id === call.params.ws)!
}

export const csrf = (call: Call): Html => html`<input type="hidden" name="csrf" value="${call.session!.csrf}">`

/** What of the address survives a change: the chosen language and the page of people. */
export function kept(call: Call, add: Record<string, string> = {}): string {
  const query = new URLSearchParams()
  for (const name of ['lang', 'people']) {
    const value = call.query.get(name)
    if (value !== null) query.set(name, value)
  }
  for (const [name, value] of Object.entries(add)) query.set(name, value)
  const text = query.toString()
  return text ? `?${text}` : ''
}

/** A position in a list, from the address; anything that is not one means the start. */
const position = (call: Call, name: string): number => {
  const n = Number(call.query.get(name))
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

/**
 * Names a link in the address that stops it. It cannot be turned back into the share's id or its link, and opens
 * nothing: an administrator may stop a link without being able to read what is behind it.
 */
export const linkHandle = (workspaceId: string, shareId: string): string => createHash('sha256').update(`revoke:${workspaceId}:${shareId}`).digest('base64url')

/** A link is open until it is revoked or runs out. */
const LIVE = '(expires_at IS NULL OR expires_at > :now)'

function usage(app: App, workspaceId: string) {
  return app.db.get<Record<'members' | 'private' | 'workspace' | 'public' | 'bytes', number>>(`SELECT
    (SELECT COUNT(*) FROM members WHERE workspace_id = :id) AS members,
    (SELECT COUNT(*) FROM shares WHERE workspace_id = :id AND visibility = 'private' AND ${LIVE}) AS private,
    (SELECT COUNT(*) FROM shares WHERE workspace_id = :id AND visibility = 'workspace' AND ${LIVE}) AS workspace,
    (SELECT COUNT(*) FROM shares WHERE workspace_id = :id AND visibility = 'public' AND ${LIVE}) AS public,
    COALESCE((SELECT SUM(${SHARE_BYTES}) FROM shares WHERE workspace_id = :id), 0)
      + COALESCE((SELECT SUM(${FOLDER_BYTES}) FROM folder_notes WHERE folder_id IN (SELECT id FROM folders WHERE workspace_id = :id)), 0)
      + COALESCE((SELECT SUM(${OFFER_BYTES}) FROM offers WHERE workspace_id = :id), 0) AS bytes`, { id: workspaceId, now: Date.now() })!
}

/**
 * What an administrator learns about a link: whose it is, who can open it and until when. Nothing of the note, not
 * even its title or the link's address, so that the page is not a way to read what people shared.
 */
interface OpenLink {
  id: string; owner: string; visibility: 'private' | 'workspace' | 'public'
  has_transcript: number; expires_at: number | null; created_at: number; updated_at: number; guests: number
}
const SELECT_LINK = `SELECT s.id, u.name AS owner, s.visibility, s.transcript IS NOT NULL AS has_transcript, s.expires_at, s.created_at, s.updated_at,
  (SELECT COUNT(*) FROM share_guests g WHERE g.share_id = s.id) AS guests
  FROM shares s JOIN users u ON u.id = s.owner_id WHERE s.workspace_id = :id AND (s.expires_at IS NULL OR s.expires_at > :now)`

/** Public links first: they reach furthest. */
const openLinks = (app: App, workspaceId: string, from: number): OpenLink[] =>
  app.db.all<OpenLink>(`${SELECT_LINK} ORDER BY s.visibility = 'public' DESC, s.updated_at DESC, s.id LIMIT :limit OFFSET :from`,
    { id: workspaceId, now: Date.now(), limit: LINK_PAGE + 1, from })

/** The people who store the most here, counted as the limit counts it: shared copies, folder notes by who wrote them last, and offers; one more than is shown, to tell that there are others. */
const storageByPerson = (app: App, workspaceId: string) =>
  app.db.all<{ name: string; email: string; copies: number; bytes: number }>(`SELECT u.name, u.email, COUNT(*) AS copies, SUM(s.bytes) AS bytes
    FROM (SELECT owner_id AS user_id, ${SHARE_BYTES} AS bytes FROM shares WHERE workspace_id = :id
      UNION ALL SELECT updated_by, ${FOLDER_BYTES} FROM folder_notes WHERE deleted = 0 AND folder_id IN (SELECT id FROM folders WHERE workspace_id = :id)
      UNION ALL SELECT owner_id, ${OFFER_BYTES} FROM offers WHERE workspace_id = :id) s
    JOIN users u ON u.id = s.user_id GROUP BY u.id ORDER BY bytes DESC LIMIT :limit`, { id: workspaceId, limit: STORAGE_ROWS + 1 })

interface SessionRow { user_id: string; kind: 'app' | 'web'; created_at: number; seen_at: number }

/**
 * A session belongs to a person, not to a workspace. It is shown and ended here only when this workspace is the
 * only one the person is in, or the administrator also administers the others: otherwise one workspace would see
 * and interrupt what a person does in another. Owners' sessions are for owners.
 */
function sessionsInReach(app: App, workspaceId: string, me: string, userId: string): boolean {
  const theirs = app.db.all<{ workspace_id: string; role: Role; mine: Role | null }>(`SELECT t.workspace_id, t.role, m.role AS mine FROM members t
    LEFT JOIN members m ON m.workspace_id = t.workspace_id AND m.user_id = :me WHERE t.user_id = :userId`, { me, userId })
  if (!theirs.some((w) => w.workspace_id === workspaceId)) return false
  return userId === me || theirs.every((w) => w.mine !== null && atLeast(w.mine, w.role === 'owner' ? 'owner' : 'admin'))
}

/** Sessions that still sign someone in, of these people. */
function liveSessions(app: App, userIds: string[]): SessionRow[] {
  const now = Date.now()
  return app.db.all<SessionRow>(`SELECT user_id, kind, created_at, seen_at FROM sessions WHERE user_id IN (SELECT value FROM json_each(:ids))
    AND expires_at > :now AND created_at > :oldest ORDER BY seen_at DESC`, { ids: JSON.stringify(userIds), now, oldest: now - SESSION_MAX_DAYS * 86_400_000 })
}

const size = (lang: Lang, bytes: number): string => {
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / 1024 / 1024, 'MB']
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value)} ${unit}`
}

/** `rules` are those the person chose and has yet to confirm. */
interface Notice { error?: string; saved?: boolean; unchanged?: boolean; sent?: string; link?: { email: string; url: string }; rules?: Policy }

/**
 * An invitation just made, kept in memory for a few minutes so that reloading the page shows it again instead of
 * making another one, which would kill the link just shown. Only the session that made it sees it.
 */
const invited = new Map<string, { session: string; workspace: string; email: string; url: string | null; until: number }>()
function remember(call: Call, email: string, url: string | null): string {
  const now = Date.now()
  for (const [key, entry] of invited) if (entry.until <= now || invited.size >= 500) invited.delete(key)
  const key = newToken()
  invited.set(key, { session: call.session!.hash, workspace: call.params.ws!, email, url, until: now + 10 * 60_000 })
  return key
}
function recalled(call: Call): Notice {
  const entry = invited.get(call.query.get('invited') ?? '')
  if (!entry || entry.session !== call.session!.hash || entry.workspace !== call.params.ws || entry.until <= Date.now()) return {}
  return entry.url ? { link: { email: entry.email, url: entry.url } } : { sent: entry.email }
}

/** A group entry in words: the addresses of those who came in and went out, a few of them by name. */
function groupText(lang: Lang, target: string, emails: Map<string, string>): Html {
  const { name, was, added, removed } = JSON.parse(target) as GroupEntry
  const some = (ids: string[]) => ids.slice(0, NAMED).map((id) => emails.get(id) ?? id).join(', ') + (ids.length > NAMED ? ` +${ids.length - NAMED}` : '')
  return html`${was === undefined ? bdi(name) : html`${bdi(name)} (${ax(lang, 'log.group.was', { name: bdi(was) })})`}${added ? `; ${a(lang, 'log.group.added', { people: some(added) })}` : ''}${removed ? `; ${a(lang, 'log.group.removed', { people: some(removed) })}` : ''}`
}

/** The addresses behind the ids that the shown group entries name. */
function groupEmails(app: App, log: AuditEntry[]): Map<string, string> {
  const ids = log.filter((e) => e.action.startsWith('group.')).flatMap((e) => {
    const { added = [], removed = [] } = JSON.parse(e.target) as GroupEntry
    return [...added.slice(0, NAMED), ...removed.slice(0, NAMED)]
  })
  return new Map(app.db.all<{ id: string; email: string }>('SELECT id, email FROM users WHERE id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify(ids) }).map((u) => [u.id, u.email]))
}

/** What an entry was done to, in words. Share, folder and offer entries name an internal id, which says nothing to a reader. */
function targetText(lang: Lang, entry: AuditEntry, emails: Map<string, string>): Html | string {
  if (entry.action.startsWith('share.guest_')) return entry.target
  if (/^(share|folder|offer)\./.test(entry.action)) return ''
  if (entry.action.startsWith('space.')) {
    const { space, group } = JSON.parse(entry.target) as SpaceEntry
    return html`${bdi(space)} · ${a(lang, 'spaces.group')}: ${bdi(group)}`
  }
  if (entry.action.startsWith('group.')) return groupText(lang, entry.target, emails)
  if (entry.action !== 'policy.changed') return entry.target
  const value = (v: string) => (v === 'true' ? a(lang, 'yes') : v === 'false' ? a(lang, 'no') : v === 'none' ? a(lang, 'log.none') : v)
  return entry.target.split(' ').filter(Boolean).map((part) => {
    const [, rule, from, to] = /^(\w+)=([^>]+)>(.+)$/.exec(part) ?? []
    return rule ? `${a(lang, `log.${rule as keyof Policy}`)}: ${value(from!)} → ${value(to!)}` : part
  }).join('; ')
}

function adminPage(call: Call, notice: Notice = {}, status = 200): Reply {
  const workspace = mine(call)
  const { app, lang, session } = call
  const me = session!.userId
  const base = `/admin/${workspace.id}`
  const owner = workspace.role === 'owner'
  const offered = ROLES.filter((r) => owner || r !== 'owner')
  const roles = (selected: Role) => offered.map((r) => html`<option value="${r}"${r === selected ? html` selected` : null}>${t(lang, `role.${r}`)}</option>`)
  const all = members(app, workspace.id)
  // the last page still shows someone when the list has shrunk
  const start = Math.min(position(call, 'people'), Math.floor((all.length - 1) / PEOPLE_PAGE) * PEOPLE_PAGE)
  const people = all.slice(start, start + PEOPLE_PAGE)
  const pageOf = (at: number) => `${base}${kept(call, { people: String(at), lang })}`
  const pager = all.length > PEOPLE_PAGE ? html`<p class="muted">${a(lang, 'people.range', { from: String(start + 1), to: String(start + people.length), all: String(all.length) })}
${start ? html` <a href="${pageOf(start - PEOPLE_PAGE)}">${a(lang, 'people.previous')}</a>` : null}${start + PEOPLE_PAGE < all.length ? html` <a href="${pageOf(start + PEOPLE_PAGE)}">${a(lang, 'people.next')}</a>` : null}</p>` : null
  const names = new Map(all.map((p) => [p.id, p.name]))
  const teams = groups(app, workspace.id)
  const open = invites(app, workspace.id)
  const current = policyOf(app, workspace.id)
  const rules = notice.rules ?? current
  const keep = kept(call)
  const counts = usage(app, workspace.id)
  const from = position(call, 'links')
  const links = openLinks(app, workspace.id, from)
  const fromOffer = position(call, 'offers')
  const teamTexts = offersIn(app, workspace.id, fromOffer, OFFER_PAGE + 1)
  const sessions = liveSessions(app, people.map((p) => p.id))
  const stored = storageByPerson(app, workspace.id)
  const before = Number(call.query.get('before'))
  const log = auditLog(app.db, workspace.id, Number.isSafeInteger(before) && before > 0 ? before : undefined, LOG_PAGE)
  const emails = groupEmails(app, log)
  const checked = (on: boolean) => (on ? html` checked` : null)

  return page(layout({
    lang, title: `${a(lang, 'title')} · ${plain(workspace.name)}`, session, path: base, body: html`
<h1>${a(lang, 'title')} · ${bdi(workspace.name)}</h1>
${notice.error ? html`<p class="card alert" role="alert">${errorText(lang, notice.error)}</p>` : null}
${notice.saved ? html`<p class="card ok" role="status">${a(lang, 'saved')}</p>` : null}
${notice.unchanged ? html`<p class="card" role="status">${a(lang, 'unchanged')}</p>` : null}
${notice.sent ? html`<p class="card ok" role="status">${a(lang, 'invite.sent', { email: notice.sent })}</p>` : null}
${notice.link ? html`<div class="card ok" role="status"><p>${a(lang, 'invite.link', { email: notice.link.email })}</p><p><code>${notice.link.url}</code></p></div>` : null}

<h2>${a(lang, 'members')}</h2>
<div class="table"><table><thead><tr><th scope="col">${a(lang, 'name')}</th><th scope="col">${a(lang, 'role')}</th><th scope="col">${a(lang, 'since')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${people.map((p) => {
  const may = owner || p.role !== 'owner'
  return html`<tr><th scope="row">${bdi(p.name)}<br><span class="muted">${p.email}</span></th>
<td>${may ? html`<form method="post" action="${base}/members/${p.id}/role${keep}">${csrf(call)}<label class="sr" for="role-${p.id}">${a(lang, 'role')}: ${bdi(p.name)}</label><select id="role-${p.id}" name="role">${roles(p.role)}</select> <button class="quiet">${a(lang, 'change')}</button></form>` : t(lang, `role.${p.role}`)}</td>
<td>${day(p.joinedAt)}</td>
<td>${may ? html`<a href="${base}/members/${p.id}/remove${keep}">${p.id === me ? a(lang, 'leave') : a(lang, 'remove')}</a>` : null}</td></tr>`
})}
</tbody></table></div>
${pager}

<h2 id="groups">${a(lang, 'groups')}</h2>
<p><a href="${base}/spaces${keep}">${a(lang, 'spaces')}</a></p>
<p class="muted">${a(lang, 'groups.about')}</p>
${teams.length ? html`<div class="table"><table><thead><tr><th scope="col">${a(lang, 'groups.name')}</th><th scope="col">${a(lang, 'groups.people')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${teams.map((g) => html`<tr><th scope="row">${bdi(g.name)}</th>
<td>${g.people.length ? html`${g.people.slice(0, NAMED).map((id, i) => html`${i ? ', ' : ''}${bdi(names.get(id)!)}`)}${g.people.length > NAMED ? ` +${g.people.length - NAMED}` : ''}` : a(lang, 'groups.nobody')}</td>
<td><a href="${base}/groups/${g.id}${keep}">${a(lang, 'groups.edit')}<span class="sr">: ${bdi(g.name)}</span></a></td></tr>`)}
</tbody></table></div>` : html`<p class="muted">${a(lang, 'groups.none')}</p>`}
<form method="post" action="${base}/groups${keep}" class="card">${csrf(call)}
<label for="group-name">${a(lang, 'groups.new')}</label><input id="group-name" name="name" maxlength="60" required>
<div><button>${a(lang, 'groups.create')}</button></div></form>

<h2 id="sessions">${a(lang, 'sessions')}</h2>
<p class="muted">${a(lang, 'sessions.about')}</p>
<div class="table"><table><thead><tr><th scope="col">${a(lang, 'name')}</th><th scope="col">${a(lang, 'sessions.open')}</th><th scope="col">${a(lang, 'sessions.last')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${people.map((p) => {
  if (!sessionsInReach(app, workspace.id, me, p.id)) return html`<tr><th scope="row">${bdi(p.name)}</th><td colspan="3" class="muted">${a(lang, 'sessions.elsewhere')}</td></tr>`
  const theirs = sessions.filter((x) => x.user_id === p.id)
  const inApp = theirs.filter((x) => x.kind === 'app').length
  // one's own page is open in one of these: that one stays
  const others = theirs.length - (p.id === me ? 1 : 0)
  return html`<tr><th scope="row">${bdi(p.name)}</th>
<td>${a(lang, 'sessions.count', { app: String(inApp), web: String(theirs.length - inApp) })}</td>
<td class="nowrap">${theirs[0] ? when(theirs[0].seen_at) : a(lang, 'sessions.never')}</td>
<td>${others > 0 ? html`<form method="post" action="${base}/members/${p.id}/sessions${keep}">${csrf(call)}<button class="quiet">${p.id === me ? a(lang, 'sessions.end.mine') : a(lang, 'sessions.end')}<span class="sr">: ${bdi(p.name)}</span></button></form>` : null}</td></tr>`
})}
</tbody></table></div>
${pager}

<h2>${a(lang, 'invite')}</h2>
<form method="post" action="${base}/invites${keep}" class="card">${csrf(call)}
<label for="invite-email">${a(lang, 'email')}</label><input id="invite-email" name="email" type="email" required>
<label for="invite-role">${a(lang, 'role')}</label><select id="invite-role" name="role">${roles('member')}</select>
<div><button>${a(lang, 'invite.send')}</button></div></form>

<h2>${a(lang, 'invites')}</h2>
${open.length ? html`<div class="table"><table><thead><tr><th scope="col">${a(lang, 'email')}</th><th scope="col">${a(lang, 'role')}</th><th scope="col">${a(lang, 'invites.until')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${open.map((i) => html`<tr><th scope="row">${i.email}</th><td>${t(lang, `role.${i.role}`)}</td><td>${day(i.expiresAt)}</td>
<td><form method="post" action="${base}/invites/${i.id}/cancel${keep}">${csrf(call)}<button class="danger">${a(lang, 'invites.cancel')}</button></form></td></tr>`)}
</tbody></table></div>` : html`<p class="muted">${a(lang, 'invites.none')}</p>`}

<h2 id="links">${a(lang, 'links')}</h2>
${links.length ? html`<div class="table"><table><thead><tr><th scope="col">${a(lang, 'links.owner')}</th><th scope="col">${a(lang, 'links.made')}</th><th scope="col">${a(lang, 'links.who')}</th><th scope="col">${a(lang, 'links.transcript')}</th><th scope="col">${a(lang, 'links.expires')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${links.slice(0, LINK_PAGE).map((l) => html`<tr><th scope="row">${bdi(l.owner)}</th><td class="nowrap">${day(l.created_at)}</td><td>${a(lang, `links.who.${l.visibility}`)}${l.guests ? ` ${a(lang, 'links.guests', { count: String(l.guests) })}` : ''}</td>
<td>${a(lang, l.has_transcript ? 'yes' : 'no')}</td><td class="nowrap">${l.expires_at === null ? a(lang, 'links.never') : day(l.expires_at)}</td>
<td><a href="${base}/links/${linkHandle(workspace.id, l.id)}/revoke${keep}">${a(lang, 'links.revoke')}<span class="sr">: ${bdi(l.owner)}, ${day(l.created_at)}</span></a></td></tr>`)}
</tbody></table></div>` : html`<p class="muted">${a(lang, 'links.none')}</p>`}
<p>${from ? html`<a href="${base}?lang=${lang}#links">${a(lang, 'links.first')}</a> ` : null}${links.length > LINK_PAGE ? html`<a href="${base}?links=${from + LINK_PAGE}&amp;lang=${lang}#links">${a(lang, 'links.more')}</a>` : null}</p>

<h2 id="offers">${a(lang, 'offers')}</h2>
<p class="muted">${a(lang, 'offers.about')}</p>
${teamTexts.length ? html`<div class="table"><table><thead><tr><th scope="col">${a(lang, 'links.owner')}</th><th scope="col">${a(lang, 'offers.what')}</th><th scope="col">${a(lang, 'offers.changed')}</th><th scope="col">${a(lang, 'offers.who')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${teamTexts.slice(0, OFFER_PAGE).map((o) => html`<tr><th scope="row">${bdi(o.owner)}</th><td>${a(lang, `offers.${o.kind}`)}</td><td class="nowrap">${day(o.updated_at)}</td><td>${a(lang, `offers.who.${o.audience}`)}</td>
<td><a href="${base}/offers/${o.id}/remove${keep}">${a(lang, 'offers.remove')}<span class="sr">: ${bdi(o.owner)}, ${a(lang, `offers.${o.kind}`)}, ${day(o.updated_at)}</span></a></td></tr>`)}
</tbody></table></div>` : html`<p class="muted">${a(lang, 'offers.none')}</p>`}
<p>${fromOffer ? html`<a href="${base}?lang=${lang}#offers">${a(lang, 'links.first')}</a> ` : null}${teamTexts.length > OFFER_PAGE ? html`<a href="${base}?offers=${fromOffer + OFFER_PAGE}&amp;lang=${lang}#offers">${a(lang, 'offers.more')}</a>` : null}</p>

<h2>${a(lang, 'policy')}</h2>
<form method="post" action="${base}/policy${keep}" class="card">${csrf(call)}<input type="hidden" name="was" value="${JSON.stringify(current)}">
<label><input type="checkbox" name="publicLinks"${checked(rules.publicLinks)}> ${a(lang, 'policy.publicLinks')}</label>
<label><input type="checkbox" name="transcripts"${checked(rules.transcripts)}> ${a(lang, 'policy.transcripts')}</label>
<label for="max-expiry">${a(lang, 'policy.maxExpiry')}</label><input id="max-expiry" name="maxExpiryDays" type="number" min="1" max="3650" value="${rules.maxExpiryDays ?? ''}">
<label for="retention">${a(lang, 'policy.retention')}</label><input id="retention" name="retentionDays" type="number" min="1" max="3650" value="${rules.retentionDays ?? ''}">
<p class="muted">${a(lang, 'policy.warning')}</p>
<label><input type="checkbox" name="confirm"> ${a(lang, 'policy.confirm')}</label>
<div><button>${a(lang, 'policy.save')}</button></div></form>

<h2>${q(lang, 'admin')}</h2>
<p><a href="${base}/questions${keep}">${q(lang, 'admin.open')}</a></p>

<h2>${a(lang, 'usage')}</h2>
<div class="table"><table><tbody>
${(['members', 'private', 'workspace', 'public'] as const).map((k) => html`<tr><th scope="row">${a(lang, `usage.${k}`)}</th><td>${counts[k]}</td></tr>`)}
<tr><th scope="row">${a(lang, 'usage.storage')}</th><td>${size(lang, counts.bytes)}</td></tr>
</tbody></table></div>
<p class="muted">${a(lang, 'storage.limit', { limit: size(lang, app.config.shareQuotaBytes) })}</p>
${stored.length ? html`<div class="table"><table><thead><tr><th scope="col">${a(lang, 'name')}</th><th scope="col">${a(lang, 'storage.copies')}</th><th scope="col">${a(lang, 'usage.storage')}</th></tr></thead><tbody>
${stored.slice(0, STORAGE_ROWS).map((p) => html`<tr><th scope="row">${bdi(p.name)}<br><span class="muted">${p.email}</span></th><td>${p.copies}</td><td class="nowrap">${size(lang, p.bytes)}</td></tr>`)}
</tbody></table></div>` : null}
${stored.length > STORAGE_ROWS ? html`<p class="muted">${a(lang, 'storage.more', { count: String(STORAGE_ROWS) })}</p>` : null}

<h2 id="log">${a(lang, 'audit')}</h2>
<div class="table"><table><thead><tr><th scope="col">${a(lang, 'audit.when')}</th><th scope="col">${a(lang, 'audit.who')}</th><th scope="col">${a(lang, 'audit.what')}</th><th scope="col">${a(lang, 'audit.target')}</th><th scope="col">${a(lang, 'audit.ip')}</th></tr></thead><tbody>
${log.map((e) => html`<tr><td class="nowrap">${when(e.at)}</td><td>${e.actor}</td><td>${actionText(lang, e.action)}</td><td>${targetText(lang, e, emails)}</td><td class="nowrap">${e.ip}</td></tr>`)}
</tbody></table></div>
<p>${call.query.has('before') ? html`<a href="${base}?lang=${lang}#log">${a(lang, 'audit.newest')}</a> ` : null}${log.length === LOG_PAGE ? html`<a href="${base}?before=${log.at(-1)!.id}&amp;lang=${lang}#log">${a(lang, 'audit.older')}</a>` : null}</p>`,
  }), status)
}

/** Runs a change and shows the page again with what happened. */
export async function change(call: Call, run: () => Promise<Reply> | Reply): Promise<Reply> {
  mine(call)
  try { return await run() } catch (e) {
    const known = e instanceof HttpError ? e : e instanceof z.ZodError ? new HttpError(400, 'invalid_input') : null
    if (!known) throw e
    // someone who just lost their standing gets the plain error page, not the workspace's data
    return adminPage(call, { error: known.code }, known.status)
  }
}

const back = (call: Call, add: Record<string, string>): Reply => redirect(`/admin/${call.params.ws}${kept(call, add)}`)
const saved = (call: Call): Reply => back(call, { saved: '1' })

const stricter = (old: Policy, next: Policy): boolean =>
  (old.publicLinks && !next.publicLinks) || (old.transcripts && !next.transcripts) ||
  (['maxExpiryDays', 'retentionDays'] as const).some((k) => next[k] !== null && (old[k] === null || next[k] < old[k]))

function removePage(call: Call): Reply {
  const workspace = mine(call)
  const { app, lang, session } = call
  const person = members(app, workspace.id).find((p) => p.id === call.params.user)
  if (!person) throw notFound()
  const title = a(lang, 'remove.title', { name: plain(person.name) })
  const name = bdi(person.name)
  return page(layout({
    lang, title, session, path: `/admin/${workspace.id}/members/${person.id}/remove`, body: html`
<h1>${ax(lang, 'remove.title', { name })}</h1>
<p>${person.email} · ${t(lang, `role.${person.role}`)}</p>
<p class="card alert">${ax(lang, 'remove.body', { name })}</p>
<form method="post" action="/admin/${workspace.id}/members/${person.id}/remove${kept(call)}">${csrf(call)}<button class="danger">${a(lang, 'remove.confirm', { workspace: plain(workspace.name) })}</button></form>
<p><a href="/admin/${workspace.id}${kept(call)}">${a(lang, 'back')}</a></p>`,
  }))
}

/** An open link of this workspace; one from another workspace does not exist here. */
function linkHere(call: Call, workspaceId: string): OpenLink {
  const link = call.app.db.all<OpenLink>(SELECT_LINK, { id: workspaceId, now: Date.now() }).find((l) => linkHandle(workspaceId, l.id) === call.params.link)
  if (!link) throw notFound()
  return link
}

function revokePage(call: Call): Reply {
  const workspace = mine(call)
  const { app, lang, session } = call
  const link = linkHere(call, workspace.id)
  const title = a(lang, 'links.revoke.title', { name: plain(link.owner) })
  const path = `/admin/${workspace.id}/links/${call.params.link}/revoke`
  return page(layout({
    lang, title, session, path, body: html`
<h1>${ax(lang, 'links.revoke.title', { name: bdi(link.owner) })}</h1>
<p>${a(lang, `links.who.${link.visibility}`)} · ${a(lang, 'links.made')} ${day(link.created_at)} · ${a(lang, 'links.expires')}: ${link.expires_at === null ? a(lang, 'links.never') : day(link.expires_at)}</p>
<p class="card alert">${a(lang, 'links.revoke.body')}</p>
<form method="post" action="${path}${kept(call)}">${csrf(call)}<button class="danger">${a(lang, 'links.revoke.confirm')}</button></form>
<p><a href="/admin/${workspace.id}${kept(call)}">${a(lang, 'back')}</a></p>`,
  }))
}

/** Something offered in this workspace; of another one, it does not exist here. */
function offerHere(call: Call, workspaceId: string): OfferSeen {
  const offer = offersIn(call.app, workspaceId, 0, -1).find((o) => o.id === call.params.offer)
  if (!offer) throw notFound()
  return offer
}

function removeOfferPage(call: Call): Reply {
  const workspace = mine(call)
  const { lang, session } = call
  const offer = offerHere(call, workspace.id)
  const path = `/admin/${workspace.id}/offers/${offer.id}/remove`
  return page(layout({
    lang, title: a(lang, 'offers.remove.title', { name: plain(offer.owner) }), session, path, body: html`
<h1>${ax(lang, 'offers.remove.title', { name: bdi(offer.owner) })}</h1>
<p>${a(lang, `offers.${offer.kind}`)} · ${a(lang, `offers.who.${offer.audience}`)} · ${a(lang, 'offers.changed')}: ${day(offer.updated_at)}</p>
<p class="card alert">${a(lang, 'offers.remove.body')}</p>
<form method="post" action="${path}${kept(call)}">${csrf(call)}<button class="danger">${a(lang, 'offers.remove.confirm')}</button></form>
<p><a href="/admin/${workspace.id}${kept(call)}">${a(lang, 'back')}</a></p>`,
  }))
}

export const adminPages: Route[] = [
  {
    method: 'GET', path: '/admin',
    run(call) {
      const { app, lang, session } = call
      const list = workspacesOf(app, session!.userId).filter((w) => atLeast(w.role, 'admin'))
      return page(layout({
        lang, title: a(lang, 'title'), session, path: '/admin', body: html`
<h1>${a(lang, 'title')}</h1>
${list.length ? html`<ul>${list.map((w) => html`<li><a href="/admin/${w.id}">${bdi(w.name)}</a></li>`)}</ul>` : html`<p>${a(lang, 'none')}</p>`}`,
      }))
    },
  },
  { method: 'GET', path: '/admin/:ws', run: (call) => adminPage(call, { ...recalled(call), saved: call.query.has('saved'), unchanged: call.query.has('unchanged') }) },
  {
    method: 'POST', path: '/admin/:ws/members/:user/role',
    run: (call) => change(call, () => {
      setRole(call.app, call.params.ws!, call.params.user!, role.parse(call.form.get('role')), actor(call))
      // someone who took away their own standing cannot be shown this page any more
      return atLeast(requireRole(call.app, call.params.ws!, call.session!.userId), 'admin') ? saved(call) : redirect(`/${kept(call)}`)
    }),
  },
  { method: 'GET', path: '/admin/:ws/members/:user/remove', run: removePage },
  {
    method: 'POST', path: '/admin/:ws/members/:user/remove',
    run: (call) => change(call, () => {
      removeMember(call.app, call.params.ws!, call.params.user!, actor(call))
      return call.params.user === call.session!.userId ? redirect(`/${kept(call)}`) : saved(call)
    }),
  },
  {
    method: 'POST', path: '/admin/:ws/members/:user/sessions',
    run: (call) => change(call, () => {
      const me = call.session!.userId, userId = call.params.user!
      if (!sessionsInReach(call.app, call.params.ws!, me, userId)) throw notFound()
      endSessions(call.app.db, userId, userId === me ? call.session!.hash : '')
      audit(call.app.db, call.params.ws!, actor(call), 'sessions.ended', members(call.app, call.params.ws!).find((p) => p.id === userId)!.email)
      return saved(call)
    }),
  },
  { method: 'GET', path: '/admin/:ws/links/:link/revoke', run: revokePage },
  {
    method: 'POST', path: '/admin/:ws/links/:link/revoke',
    run: (call) => change(call, () => {
      deleteShare(call.app, linkHere(call, call.params.ws!).id, call.session!.userId, actor(call))
      return saved(call)
    }),
  },
  { method: 'GET', path: '/admin/:ws/offers/:offer/remove', run: removeOfferPage },
  {
    method: 'POST', path: '/admin/:ws/offers/:offer/remove',
    run: (call) => change(call, () => {
      deleteOffer(call.app, offerHere(call, call.params.ws!).id, actor(call))
      return saved(call)
    }),
  },
  {
    method: 'POST', path: '/admin/:ws/invites',
    run: (call) => change(call, async () => {
      const actorRole = requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      const email = emailSchema.parse(call.form.get('email'))
      call.app.limiter.take(`invite:by:${call.session!.userId}`, 60, 3_600_000)
      const made = await invite(call.app, { workspaceId: call.params.ws!, email, role: role.parse(call.form.get('role')), actor: actor(call), actorRole })
      return back(call, { invited: remember(call, email, made.link) })
    }),
  },
  {
    method: 'POST', path: '/admin/:ws/invites/:invite/cancel',
    run: (call) => change(call, () => {
      cancelInvite(call.app, call.params.ws!, call.params.invite!, actor(call))
      return saved(call)
    }),
  },
  {
    method: 'POST', path: '/admin/:ws/policy',
    run: (call) => change(call, () => {
      const days = (name: string) => (call.form.get(name)?.trim() ? Number(call.form.get(name)) : null)
      const chosen = policySchema.parse({ publicLinks: call.form.has('publicLinks'), transcripts: call.form.has('transcripts'), maxExpiryDays: days('maxExpiryDays'), retentionDays: days('retentionDays') })
      // only what this person changed on the page they saw: an old page must not undo what someone else did since
      let shown: unknown
      try { shown = JSON.parse(call.form.get('was') ?? '') } catch { throw new HttpError(400, 'invalid_input') }
      const was = policySchema.parse(shown)
      const current = policyOf(call.app, call.params.ws!)
      const rules = Object.keys(chosen) as (keyof Policy)[]
      const next = policySchema.parse({ ...current, ...Object.fromEntries(rules.filter((k) => chosen[k] !== was[k]).map((k) => [k, chosen[k]])) })
      if (rules.every((k) => next[k] === current[k])) return back(call, { unchanged: '1' })
      if (stricter(current, next) && !call.form.has('confirm')) return adminPage(call, { error: 'confirm_needed', rules: next }, 400)
      setPolicy(call.app, call.params.ws!, next, actor(call))
      return saved(call)
    }),
  },
]
