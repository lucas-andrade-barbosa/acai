import {
  acceptInvite, auditUser, changePassword, emailSchema, previewInvite, redeemMagicLink, requestMagicLink, verifyPassword,
} from '../accounts.ts'
import type { App } from '../app.ts'
import { HttpError } from '../errors.ts'
import { page, redirect, safeNext, sessionCookie, type Call, type Reply, type Route } from '../http.ts'
import type { UserRef } from '../protocol.ts'
import { endSession, SESSION_DAYS, startSession, type SignInMethod } from '../sessions.ts'
import { a } from '../web/admin-i18n.ts'
import { bdi, html, type Html } from '../web/html.ts'
import { errorText, t } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { STYLE } from '../web/style.ts'
import { atLeast, workspacesOf } from '../workspaces.ts'

function signIn(app: App, user: UserRef, via: SignInMethod, ip: string, next = '/'): Reply {
  const session = startSession(app.db, user.id, 'web', via)
  auditUser(app, user.id, user.email, ip, 'auth.signed_in')
  return redirect(next, { 'Set-Cookie': sessionCookie(app, session.token, SESSION_DAYS * 86_400) })
}

const alert = (lang: Call['lang'], code: string | null): Html | null => (code ? html`<p class="card alert" role="alert">${errorText(lang, code)}</p>` : null)
const csrf = (call: Call): Html | null => (call.session ? html`<input type="hidden" name="csrf" value="${call.session.csrf}">` : null)

/** Shows the same page again with the reason, for mistakes the person can fix. */
async function retry(call: Call, run: () => Promise<Reply> | Reply, again: (code: string) => Reply): Promise<Reply> {
  try { return await run() } catch (e) {
    if (!(e instanceof HttpError)) throw e
    return { ...again(e.code), status: e.status }
  }
}

function loginPage(call: Call, next: string, error: string | null = null, sent = false): Reply {
  const { app, lang } = call
  return page(layout({
    lang, title: t(lang, 'login.title'), session: call.session, path: '/login', body: html`
<h1>${t(lang, 'login.title')}</h1>
${alert(lang, error)}
<form method="post" action="/login" class="card">${csrf(call)}<input type="hidden" name="next" value="${next}">
<label for="email">${t(lang, 'login.email')}</label><input id="email" name="email" type="email" autocomplete="username" required>
<label for="password">${t(lang, 'login.password')}</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<div><button>${t(lang, 'login.submit')}</button></div></form>
${app.mail.enabled ? html`<h2>${t(lang, 'login.magic.title')}</h2>
${sent ? html`<p class="card ok" role="status">${t(lang, 'login.magic.sent')}</p>` : null}
<form method="post" action="/login/link" class="card">${csrf(call)}<input type="hidden" name="next" value="${next}">
<label for="magic-email">${t(lang, 'login.email')}</label><input id="magic-email" name="email" type="email" autocomplete="username" required>
<div><button class="quiet">${t(lang, 'login.magic.submit')}</button></div></form>` : null}`,
  }))
}

function invitePage(call: Call, token: string, error: string | null = null): Reply {
  const { app, lang, session } = call
  const invite = previewInvite(app, token)
  const signedInAs = session && session.email.toLowerCase() === invite.email.toLowerCase()
  const title = t(lang, 'invite.title', { workspace: invite.workspace })
  return page(layout({
    lang, title, session, body: html`
<h1>${title}</h1>
<p>${t(lang, 'invite.as', { email: invite.email })} <span class="muted">${t(lang, `role.${invite.role}`)}</span></p>
${alert(lang, error)}
${invite.hasAccount && !invite.hasPassword && !signedInAs ? html`<p class="card">${t(lang, 'invite.magicFirst')} <a href="/login">${t(lang, 'login.title')}</a></p>` : html`
<form method="post" action="/invite" class="card">${csrf(call)}<input type="hidden" name="token" value="${token}">
${!invite.hasAccount ? html`<label for="name">${t(lang, 'invite.name')}</label><input id="name" name="name" autocomplete="name" required maxlength="100">
<label for="password">${t(lang, 'invite.newPassword')}</label><input id="password" name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="200">` : null}
${invite.hasAccount && !signedInAs ? html`<label for="password">${t(lang, 'invite.password')}</label><input id="password" name="password" type="password" autocomplete="current-password" required>` : null}
<div><button>${t(lang, 'invite.submit')}</button></div></form>`}`,
  }))
}

function accountPage(call: Call, error: string | null = null, saved = false): Reply {
  const { app, lang } = call
  const session = call.session!
  const workspaces = workspacesOf(app, session.userId)
  return page(layout({
    lang, title: t(lang, 'account.title'), session, path: '/', body: html`
<h1>${t(lang, 'account.title')}</h1>
<p class="muted">${bdi(session.name)} · ${session.email}</p>
<h2>${t(lang, 'account.workspaces')}</h2>
${workspaces.length ? html`<ul>${workspaces.map((w) => html`<li>${bdi(w.name)} <span class="muted">${t(lang, `role.${w.role}`)}</span>${atLeast(w.role, 'admin') ? html` · <a href="/admin/${w.id}">${a(lang, 'manage')}</a>` : null}</li>`)}</ul>` : html`<p>${t(lang, 'account.none')}</p>`}
<h2>${t(lang, 'account.password')}</h2>
${alert(lang, error)}${saved ? html`<p class="card ok" role="status">${t(lang, 'account.saved')}</p>` : null}
<form method="post" action="/password" class="card">${csrf(call)}
<label for="current">${t(lang, 'account.current')}</label><input id="current" name="current" type="password" autocomplete="current-password">
<label for="next">${t(lang, 'account.next')}</label><input id="next" name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="200">
<div><button>${t(lang, 'account.save')}</button></div></form>`,
  }))
}

export const webRoutes: Route[] = [
  { method: 'GET', path: '/style.css', open: true, run: () => ({ type: 'text/css; charset=utf-8', body: STYLE, headers: { 'Cache-Control': 'public, max-age=3600' } }) },
  { method: 'GET', path: '/healthz', open: true, run: () => ({ type: 'text/plain; charset=utf-8', body: 'ok' }) },
  { method: 'GET', path: '/robots.txt', open: true, run: () => ({ type: 'text/plain; charset=utf-8', body: 'User-agent: *\nAllow: /s/\nDisallow: /\n' }) },

  { method: 'GET', path: '/', run: (call) => accountPage(call, null, call.query.has('saved')) },
  { method: 'GET', path: '/login', open: true, run: (call) => loginPage(call, safeNext(call.query.get('next'))) },
  {
    method: 'POST', path: '/login', open: true,
    run(call) {
      const next = safeNext(call.form.get('next'))
      return retry(call, async () => {
        const email = emailSchema.safeParse(call.form.get('email'))
        if (!email.success) throw new HttpError(401, 'wrong_credentials')
        const user = await verifyPassword(call.app, email.data, (call.form.get('password') ?? '').slice(0, 200), call.ip)
        return signIn(call.app, user, 'password', call.ip, next)
      }, (code) => loginPage(call, next, code))
    },
  },
  {
    method: 'POST', path: '/login/link', open: true,
    run(call) {
      const next = safeNext(call.form.get('next'))
      return retry(call, () => {
        requestMagicLink(call.app, emailSchema.parse(call.form.get('email')), call.ip, next)
        return loginPage(call, next, null, true)
      }, (code) => loginPage(call, next, code))
    },
  },
  // the link only shows a button: mail scanners open links, and must not use it up
  {
    method: 'GET', path: '/magic', open: true,
    run: (call) => page(layout({
      lang: call.lang, title: t(call.lang, 'magic.title'), session: call.session, body: html`
<h1>${t(call.lang, 'magic.title')}</h1><p>${t(call.lang, 'magic.body')}</p>
<form method="post" action="/magic">${csrf(call)}<input type="hidden" name="token" value="${call.query.get('token') ?? ''}"><input type="hidden" name="next" value="${safeNext(call.query.get('next'))}"><button>${t(call.lang, 'magic.submit')}</button></form>`,
    })),
  },
  { method: 'POST', path: '/magic', open: true, run: (call) => signIn(call.app, redeemMagicLink(call.app, call.form.get('token') ?? '', call.ip), 'magic', call.ip, safeNext(call.form.get('next'))) },
  { method: 'GET', path: '/invite', open: true, run: (call) => invitePage(call, call.query.get('token') ?? '') },
  {
    method: 'POST', path: '/invite', open: true,
    run(call) {
      const token = call.form.get('token') ?? ''
      return retry(call, async () => {
        const user = await acceptInvite(call.app, { token, name: call.form.get('name') ?? undefined, password: call.form.get('password') ?? undefined, session: call.session, ip: call.ip })
        return signIn(call.app, user, 'invite', call.ip)
      }, (code) => (code === 'link_expired' ? page(layout({ lang: call.lang, title: t(call.lang, 'error.title'), body: html`<h1>${t(call.lang, 'error.title')}</h1>${alert(call.lang, code)}` })) : invitePage(call, token, code)))
    },
  },
  {
    method: 'POST', path: '/logout',
    run(call) {
      endSession(call.app.db, call.session!.hash)
      return redirect('/login', { 'Set-Cookie': sessionCookie(call.app, '', 0) })
    },
  },
  {
    method: 'POST', path: '/password',
    run(call) {
      return retry(call, async () => {
        await changePassword(call.app, call.session!, call.form.get('current') ?? undefined, call.form.get('password') ?? '', call.ip)
        return redirect('/?saved=1')
      }, (code) => accountPage(call, code))
    },
  },
]
