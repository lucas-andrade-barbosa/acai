import { accessRequests, answerRequest, requestAccess } from '../access-requests.ts'
import type { App } from '../app.ts'
import { addComment, commentBody, comments } from '../comments.ts'
import { HttpError, notFound } from '../errors.ts'
import { json, noContent, page, redirect, type Call, type Reply, type Route } from '../http.ts'
import { policyOf, policySchema, setPolicy } from '../policy.ts'
import type { Doc, SharedNote } from '../protocol.ts'
import { deleteShare, myShares, newShare, readableShare, readLink, readShare, saveShare, shareChange, sharedWithMe, shareId, updateShare } from '../shares.ts'
import { commentsSection } from '../web/comments.ts'
import { renderDoc } from '../web/doc.ts'
import { bdi, html, type Html } from '../web/html.ts'
import { errorText, t, tx, type Lang } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { questionsOn } from '../web/questions.ts'
import { guestsSection } from './guests.ts'
import { requireRole } from '../workspaces.ts'
import { spacesSection } from './spaces.ts'
import { actor } from './workspaces.ts'

/** A long meeting's notes and transcript. */
const SHARE_BODY = 6 * 1024 * 1024

export const shareRoutes: Route[] = [
  { method: 'GET', path: '/api/v1/shares', run: ({ app, session, query }) => json(myShares(app, session!.userId, query.get('after') ?? '')) },
  { method: 'GET', path: '/api/v1/shared-with-me', run: ({ app, session }) => json(sharedWithMe(app, session!.userId)) },
  { method: 'GET', path: '/api/v1/shares/:share', run: ({ app, params, session }) => json(readShare(app, params.share!, session!.userId)) },
  {
    method: 'POST', path: '/api/v1/workspaces/:ws/shares', maxBody: SHARE_BODY,
    run(call) {
      // membership first, so an outsider learns nothing from how the body is judged
      requireRole(call.app, call.params.ws!, call.session!.userId, 'member')
      return json(saveShare(call.app, call.params.ws!, call.session!.userId, newShare.parse(call.json), actor(call)), 201)
    },
  },
  {
    // the app picks the id, so it knows what to revoke even when it never hears the answer
    method: 'PUT', path: '/api/v1/workspaces/:ws/shares/:share', maxBody: SHARE_BODY,
    run(call) {
      requireRole(call.app, call.params.ws!, call.session!.userId, 'member')
      return json(saveShare(call.app, call.params.ws!, call.session!.userId, newShare.parse(call.json), actor(call), shareId.parse(call.params.share)))
    },
  },
  { method: 'PUT', path: '/api/v1/shares/:share', maxBody: SHARE_BODY, run: (call) => json(updateShare(call.app, call.params.share!, call.session!.userId, shareChange.parse(call.json ?? {}), actor(call))) },
  { method: 'DELETE', path: '/api/v1/shares/:share', run(call) { deleteShare(call.app, call.params.share!, call.session!.userId, actor(call)); return noContent() } },
  {
    method: 'GET', path: '/api/v1/workspaces/:ws/policy',
    run({ app, params, session }) {
      requireRole(app, params.ws!, session!.userId)
      return json(policyOf(app, params.ws!))
    },
  },
  {
    method: 'PUT', path: '/api/v1/workspaces/:ws/policy',
    run(call) {
      requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      setPolicy(call.app, call.params.ws!, policySchema.parse(call.json), actor(call))
      return noContent()
    },
  },
]

const date = (lang: Lang, at: number, timeZone: string | null): string => new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: timeZone ?? 'UTC' }).format(at)
const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

type Readable = Pick<SharedNote, 'title' | 'meetingAt' | 'timeZone' | 'updatedAt' | 'transcript'> & { doc: Doc | null }

/** A long meeting's transcript is split, so that no page grows without bound. */
const PART_CHARS = 100_000
function parts(lines: NonNullable<Readable['transcript']>): (typeof lines)[] {
  const out: (typeof lines)[] = []
  let size = PART_CHARS
  for (const line of lines) {
    if (size >= PART_CHARS) { out.push([]); size = 0 }
    out.at(-1)!.push(line)
    size += line.text.length + 40
  }
  return out
}

export function noteArticle(lang: Lang, note: Readable, byline: Html | string, part = 1): Html {
  const pages = parts(note.transcript ?? [])
  const at = Math.min(Math.max(1, Math.trunc(part) || 1), pages.length)
  const to = (n: number, key: 'share.part.previous' | 'share.part.next') => html`<a href="?part=${n}&amp;lang=${lang}#transcript">${t(lang, key)}</a> `
  return html`<article>
<h1>${note.title || t(lang, 'untitled')}</h1>
<p class="muted">${note.meetingAt ? html`${date(lang, note.meetingAt, note.timeZone)} · ` : null}${byline} · ${t(lang, 'share.updated', { date: date(lang, note.updatedAt, note.timeZone) })}</p>
${note.doc ? renderDoc(note.doc, lang) : null}
${pages.length ? html`<section aria-labelledby="transcript"><h2 id="transcript">${t(lang, 'share.transcript')}</h2>
<ol class="transcript">${pages[at - 1]!.map((l) => html`<li><time>${clock(l.startMs)}</time>${l.speaker ? html`<strong>${l.speaker}:</strong> ` : null}${l.text}</li>`)}</ol>
${pages.length > 1 ? html`<p class="muted">${t(lang, 'share.part', { at: String(at), of: String(pages.length) })} ${at > 1 ? to(at - 1, 'share.part.previous') : null}${at < pages.length ? to(at + 1, 'share.part.next') : null}</p>` : null}</section>` : null}
</article>`
}

/** The language chosen on the page, kept through a form. */
const chosen = (call: Call, more: Record<string, string> = {}): string => {
  const query = new URLSearchParams({ ...more, ...(call.query.has('lang') ? { lang: call.lang } : {}) }).toString()
  return query ? `?${query}` : ''
}
const csrfField = (call: Call): Html => html`<input type="hidden" name="csrf" value="${call.session!.csrf}">`

/** Who asks to read this person's notes, with the buttons that answer; and what was just answered. */
export function requestsSection(call: Call): Html {
  const { lang } = call
  const asking = accessRequests(call.app, call.session!.userId)
  const answered = call.query.get('answered')
  return html`${answered === 'allow' || answered === 'decline' ? html`<p class="card ok" role="status">${t(lang, `ask.answered.${answered}`)}</p>` : null}
${asking.length ? html`<section aria-labelledby="requests"><h2 id="requests">${t(lang, 'ask.requests')}</h2>
${asking.map((r) => html`<form method="post" action="/shared/requests/${r.id}${chosen(call)}" class="card">${csrfField(call)}
<p>${tx(lang, 'ask.line', { name: bdi(r.name), email: r.email, title: bdi(r.title || t(lang, 'untitled')) })}<br><span class="muted">${date(lang, r.createdAt, null)}</span></p>
<button name="decision" value="allow">${t(lang, 'ask.allow')}<span class="sr">: ${r.email}</span></button> <button name="decision" value="decline" class="quiet">${t(lang, 'ask.decline')}<span class="sr">: ${r.email}</span></button></form>`)}</section>` : null}`
}

/** Someone signed in who may not read a link is told so, and offered to ask; the same page whether or not there is a note. */
function askPage(call: Call, token: string): Reply {
  const { lang, session } = call
  return page(layout({
    lang, title: t(lang, 'error.title'), session, path: `/s/${token}`, body: html`
<h1>${t(lang, 'error.title')}</h1>
<p class="card alert" role="alert">${errorText(lang, 'not_found')}</p>
${call.query.has('asked') ? html`<p class="card ok" role="status">${t(lang, 'ask.sent')}</p>` : html`<form method="post" action="/s/${token}/request${chosen(call)}" class="card">${csrfField(call)}
<p>${t(lang, 'ask.about')}</p><div><button>${t(lang, 'ask.button')}</button></div></form>`}`,
  }), 404)
}

function linkPage(call: Call) {
  const { app, params, session, lang } = call
  const token = params.token!
  let note: ReturnType<typeof readLink>
  try {
    note = readLink(app, token, session?.userId ?? null)
  } catch (e) {
    if (session && e instanceof HttpError && e.status === 404) return askPage(call, token)
    throw e
  }
  if (note === 'sign_in') return redirect(`/login?next=${encodeURIComponent(`/s/${token}`)}`)
  return page(layout({
    lang, title: note.title || 'Açaí', session, path: `/s/${token}`,
    body: html`<p class="muted">${t(lang, `share.visibility.${note.visibility}`)}</p>${questionsOn(call, note)}${noteArticle(lang, note, tx(lang, 'share.by', { name: bdi(note.owner) }), Number(call.query.get('part')))}
${note.ownerId === session?.userId ? html`${guestsSection(call, note.id)}${spacesSection(call, note.id)}` : null}
${session && mayDiscuss(app, note.id, session.userId, token) ? commentsSection(lang, comments(app, { share: note.id, token }, session.userId), `/s/${token}/comments`, `/s/${token}`, session.csrf, token) : null}`,
  }))
}

/** Comments are for the workspace's people: a reader who only holds a public link sees the note, not the talk. */
function mayDiscuss(app: App, shareId: string, userId: string, token: string): boolean {
  try { readableShare(app, shareId, userId, token); return true } catch (e) { if (e instanceof HttpError) return false; throw e }
}

export const sharePages: Route[] = [
  { method: 'GET', path: '/s/:token', open: true, run: linkPage },
  {
    method: 'POST', path: '/s/:token/comments',
    run({ app, params, session, form }) {
      const note = readLink(app, params.token!, session!.userId)
      if (note === 'sign_in') throw notFound()
      addComment(app, { share: note.id, token: params.token! }, session!.userId, commentBody.parse({ body: form.get('body') }).body)
      return redirect(`/s/${params.token}`)
    },
  },
  {
    method: 'POST', path: '/s/:token/request',
    run(call) {
      // counted whatever the link is, so the limit says nothing about it
      call.app.limiter.take(`ask:${call.session!.userId}`, 20, 3_600_000)
      requestAccess(call.app, call.params.token!, call.session!.userId, call.session!.email)
      return redirect(`/s/${call.params.token}${chosen(call, { asked: '1' })}`)
    },
  },
  {
    method: 'POST', path: '/shared/requests/:request',
    run(call) {
      const decision = call.form.get('decision')
      if (decision !== 'allow' && decision !== 'decline') throw notFound()
      answerRequest(call.app, call.params.request!, call.session!.userId, decision === 'allow', actor(call))
      return redirect(`/shared${chosen(call, { answered: decision })}`)
    },
  },
]
