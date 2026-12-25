import { notFound } from '../errors.ts'
import { json, noContent, page, redirect, type Call, type Reply, type Route } from '../http.ts'
import type { StopLink, StopLinkState } from '../protocol.ts'
import { askToStop, confirmStopRequest, createStopLink, endStopLink, hearStopLink, viewStopLink } from '../stop-links.ts'
import { bdi, html } from '../web/html.ts'
import { t, tx } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'

export const stopLinkRoutes: Route[] = [
  {
    method: 'POST', path: '/api/v1/stop-links',
    run: ({ app, session }) => {
      const token = createStopLink(app, session!.userId)
      return json({ token, url: `${app.config.publicUrl}/r/${token}` } satisfies StopLink, 201)
    },
  },
  { method: 'GET', path: '/api/v1/stop-links/:token', run: ({ app, params, session }) => json(hearStopLink(app, params.token!, session!.userId) satisfies StopLinkState) },
  { method: 'POST', path: '/api/v1/stop-links/:token/received', run: ({ app, params, session }) => { confirmStopRequest(app, params.token!, session!.userId); return noContent() } },
  { method: 'DELETE', path: '/api/v1/stop-links/:token', run: ({ app, params, session }) => { endStopLink(app, params.token!, session!.userId); return noContent() } },
]

function view(call: Call) {
  const found = viewStopLink(call.app, call.params.token!)
  if (!found) {
    // after many addresses that lead nowhere, more of them are answered "too many"; a link that exists still opens
    call.app.limiter.take(`stopmiss:${call.ip}`, 30, 600_000)
    throw notFound()
  }
  return found
}

function stopPage(call: Call): Reply {
  const { lang, params, session } = call
  const { name, request, listening } = view(call)
  const path = `/r/${params.token}`
  const who = { name: bdi(name) }
  const dropped = call.query.get('not')
  const not = dropped === 'soon' || dropped === 'limit' || dropped === 'yours' ? dropped : null
  return page(layout({
    lang, title: t(lang, 'stop.title'), session, path, body: html`
<h1>${t(lang, 'stop.title')}</h1>
<p>${tx(lang, listening ? 'stop.who' : 'stop.who.before', who)}</p>
${request === 'sent' ? html`<p class="card" role="status">${tx(lang, 'stop.sent', who)}</p>` : null}
${not ? html`<p class="card alert" role="alert">${tx(lang, `stop.not.${not}`, who)}</p>` : null}
${request === 'received' && !not ? html`<p class="card ok" role="status">${tx(lang, 'stop.received', who)}</p>` : null}
${listening ? null : html`<p class="card alert" role="alert">${tx(lang, 'stop.deaf', who)}</p>`}
${request === 'sent' ? null : html`<p>${tx(lang, 'stop.what', who)}</p>
<form method="post" action="${path}?lang=${lang}" class="card">${session ? html`<input type="hidden" name="csrf" value="${session.csrf}">` : null}<div><button>${t(lang, request === 'received' ? 'stop.again' : 'stop.submit')}</button></div></form>`}
<p><a href="${path}?lang=${lang}">${t(lang, 'stop.reload')}</a></p>`,
  }))
}

export const stopPages: Route[] = [
  { method: 'GET', path: '/r/:token', open: true, run: stopPage },
  {
    method: 'POST', path: '/r/:token', open: true,
    run(call) {
      call.app.limiter.take(`stopask:${call.ip}`, 10, 60_000)
      view(call)
      const not = askToStop(call.app, call.params.token!, call.ip)
      // reloading the answer must not send again
      return redirect(`/r/${call.params.token}?lang=${call.lang}${not ? `&not=${not}` : ''}`)
    },
  },
]
