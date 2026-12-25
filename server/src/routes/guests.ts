import { z } from 'zod'
import { emailSchema } from '../accounts.ts'
import { guestsOf, inviteGuest, readGuest, removeGuest, resumeGuest, type Invited } from '../guests.ts'
import { json, noContent, page, redirect, type Call, type Reply, type Route } from '../http.ts'
import { bdi, html, type Html } from '../web/html.ts'
import { t, tx } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { noteArticle } from './shares.ts'
import { atLeast, requireRole } from '../workspaces.ts'
import { actor } from './workspaces.ts'

const invitation = z.object({ email: emailSchema })

export const guestRoutes: Route[] = [
  { method: 'GET', path: '/api/v1/shares/:share/guests', run: ({ app, params, session }) => json(guestsOf(app, params.share!, session!.userId)) },
  {
    method: 'POST', path: '/api/v1/shares/:share/guests',
    async run(call) {
      return json(await inviteGuest(call.app, call.params.share!, call.session!.userId, invitation.parse(call.json).email, actor(call)), 201)
    },
  },
  { method: 'POST', path: '/api/v1/shares/:share/guests/:guest/resume', run(call) { resumeGuest(call.app, call.params.share!, call.params.guest!, call.session!.userId, actor(call)); return noContent() } },
  { method: 'DELETE', path: '/api/v1/shares/:share/guests/:guest', run(call) { removeGuest(call.app, call.params.share!, call.params.guest!, call.session!.userId, actor(call)); return noContent() } },
]

const csrfField = (call: Call): Html => html`<input type="hidden" name="csrf" value="${call.session!.csrf}">`
const lang = (call: Call): string => (call.query.has('lang') ? `?lang=${call.lang}` : '')

/** On the owner's own reading page: who outside the workspace can read, and how to invite someone. */
export function guestsSection(call: Call, shareId: string, made?: Invited): Html | null {
  const guests = guestsOf(call.app, shareId, call.session!.userId)
  const share = call.app.db.get<{ workspace_id: string; visibility: string }>('SELECT workspace_id, visibility FROM shares WHERE id = :shareId', { shareId })!
  // a viewer invites nobody, and can still take away who they invited before
  const can = atLeast(requireRole(call.app, share.workspace_id, call.session!.userId), 'member')
  if (!can && !guests.length) return null
  const base = `/shares/${shareId}/guests`
  return html`<section class="card" aria-labelledby="guests"><h2 id="guests">${t(call.lang, 'guests.title')}</h2>
${call.query.has('invited') ? html`<p class="ok" role="status">${t(call.lang, 'guests.sent')}</p>` : null}
${made?.link ? html`<p class="ok" role="status">${t(call.lang, call.app.mail.enabled ? 'guests.not_sent' : 'guests.send_yourself')}<br><code>${made.link}</code></p>` : null}
${guests.length && share.visibility !== 'private' ? html`<p class="muted">${t(call.lang, 'guests.private_ends')}</p>` : null}
${can ? html`<form method="post" action="${base}${lang(call)}">${csrfField(call)}<p>${t(call.lang, 'guests.about')}</p>
<label for="guest-email">${t(call.lang, 'guests.email')}</label><input id="guest-email" name="email" type="email" maxlength="254" required><div><button>${t(call.lang, 'guests.invite')}</button></div></form>` : null}
${guests.some((g) => g.paused) ? html`<p class="alert" role="alert">${t(call.lang, 'guests.paused.about')}</p>` : null}
${guests.map((g) => html`<form method="post" action="${base}/${g.id}/remove${lang(call)}">${csrfField(call)}<p>${g.email}${g.paused ? html` <span class="muted">(${t(call.lang, 'guests.paused')})</span>` : null} <button class="quiet">${t(call.lang, 'guests.remove')}<span class="sr">: ${g.email}</span></button></p></form>
${g.paused && can ? html`<form method="post" action="${base}/${g.id}/resume${lang(call)}">${csrfField(call)}<div><button>${t(call.lang, 'guests.resume')}<span class="sr">: ${g.email}</span></button></div></form>` : null}`)}</section>`
}

/** The owner's reading page again, after a form on it. */
function ownerPage(call: Call, shareId: string, made: Invited): Reply {
  const { app, session } = call
  const note = app.db.get<{ title: string }>('SELECT title FROM shares WHERE id = :shareId', { shareId })!
  return page(layout({ lang: call.lang, title: note.title || 'Açaí', session, path: '/shared', body: html`${guestsSection(call, shareId, made)}` }))
}

const shareToken = (call: Call, shareId: string): string => call.app.db.get<{ token: string }>('SELECT token FROM shares WHERE id = :shareId', { shareId })!.token

export const guestPages: Route[] = [
  {
    // open: the address is the guest's proof, and they have no account
    method: 'GET', path: '/g/:secret', open: true,
    run(call) {
      const note = readGuest(call.app, call.params.secret!)
      return page(layout({
        lang: call.lang, title: note.title || 'Açaí', session: call.session, path: `/g/${call.params.secret}`,
        body: html`<p class="muted">${t(call.lang, 'guests.reading')}</p>${noteArticle(call.lang, note, tx(call.lang, 'share.by', { name: bdi(note.owner) }), Number(call.query.get('part')))}`,
      }))
    },
  },
  {
    method: 'POST', path: '/shares/:share/guests',
    async run(call) {
      const shareId = call.params.share!
      const { email } = invitation.parse({ email: call.form.get('email') })
      const made = await inviteGuest(call.app, shareId, call.session!.userId, email, actor(call))
      // an address to hand over is shown once, on this answer: it is stored nowhere
      if (made.link) return ownerPage(call, shareId, made)
      return redirect(`/s/${shareToken(call, shareId)}?${new URLSearchParams({ invited: '1', ...(call.query.has('lang') ? { lang: call.lang } : {}) })}`)
    },
  },
  {
    method: 'POST', path: '/shares/:share/guests/:guest/resume',
    run(call) {
      resumeGuest(call.app, call.params.share!, call.params.guest!, call.session!.userId, actor(call))
      return redirect(`/s/${shareToken(call, call.params.share!)}${lang(call)}`)
    },
  },
  {
    method: 'POST', path: '/shares/:share/guests/:guest/remove',
    run(call) {
      removeGuest(call.app, call.params.share!, call.params.guest!, call.session!.userId, actor(call))
      return redirect(`/s/${shareToken(call, call.params.share!)}${lang(call)}`)
    },
  },
]
