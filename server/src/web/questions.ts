/** What the questions add to a link's page: the box to ask, and the choice of whoever shared the note. */
import type { Call } from '../http.ts'
import type { LinkQuestions } from '../protocol.ts'
import { linkQuestions, linkState, LONGEST_QUESTION, type LinkState, type Note } from '../questions.ts'
import { atLeast, workspacesOf } from '../workspaces.ts'
import { bdi, html, type Html } from './html.ts'
import { q } from './questions-i18n.ts'

/** The language chosen on the page, kept through a form. */
export const keep = (call: Call, more: Record<string, string> = {}): string => {
  const query = new URLSearchParams({ ...more, ...(call.query.has('lang') ? { lang: call.lang } : {}) }).toString()
  return query ? `?${query}` : ''
}
/** Visitors have no session to tie a form to; for them the server checks where the form came from. */
export const csrfField = (call: Call): Html | null => (call.session ? html`<input type="hidden" name="csrf" value="${call.session.csrf}">` : null)

/** The address of a server of one's own is for who shared the note, who agrees to it, and for administrators. */
function seenService(call: Call, note: Note, state: LinkState): Html | string {
  const userId = call.session?.userId
  if (!state.own || userId === note.ownerId) return state.service
  const role = userId && workspacesOf(call.app, userId).find((w) => w.id === note.workspaceId)?.role
  return role && atLeast(role, 'admin') ? state.service : q(call.lang, 'ask.own')
}

export function askForm(call: Call, note: Note, state: LinkState, question = ''): Html {
  const { lang } = call
  return html`<form method="post" action="/s/${call.params.token!}/ask${keep(call)}">${csrfField(call)}
<label for="question">${q(lang, 'ask.label')}</label><textarea id="question" name="question" maxlength="${LONGEST_QUESTION}" required aria-describedby="question-about">${question}</textarea>
<p class="muted" id="question-about">${q(lang, 'ask.about', { service: seenService(call, note, state) })}${note.transcript ? html` ${q(lang, 'ask.transcript')}` : null} ${q(lang, 'ask.wait')}</p>
<div><button>${q(lang, 'ask.button')}</button></div></form>`
}

function ownerForm(call: Call, state: LinkQuestions): Html {
  const { lang } = call
  return html`<details class="card" id="questions"${state.off || state.changed || call.query.has('questions') ? html` open` : null}><summary>${q(lang, 'link')}: ${q(lang, `who.${state.who}`)}</summary>
${call.query.has('questions') ? html`<p role="status"><strong>${q(lang, 'link.saved')}</strong></p>` : null}
${state.changed ? html`<p role="alert"><strong>${q(lang, 'link.changed', { service: state.service })}</strong></p>` : null}
${state.off ? html`<p role="status"><strong>${q(lang, 'link.off')}</strong></p>` : html`<p>${q(lang, 'link.about', { service: state.service, workspace: bdi(state.workspace) })}</p>
<p>${q(lang, 'link.sent', { service: state.service })} ${q(lang, state.transcript ? 'link.sent.transcript' : 'link.sent.no_transcript')}</p>
<p class="muted">${q(lang, 'link.limits', { person: String(state.limits.person), link: String(state.limits.link) })}</p>`}
<form method="post" action="/s/${call.params.token!}/questions${keep(call)}">${csrfField(call)}<input type="hidden" name="agreed" value="${state.agreed}">
<label for="who">${q(lang, 'link.who')}</label><select id="who" name="who">${state.choices.map((w) => html`<option value="${w}"${w === state.who ? html` selected` : null}>${q(lang, `who.${w}`)}</option>`)}</select>
<div><button>${q(lang, 'link.save')}</button></div></form></details>`
}

/** Nothing at all where the workspace has no service in use, or for a reader of a link that takes no questions. */
export function questionsOn(call: Call, note: Note): Html | null {
  const state = linkState(call.app, note)
  const { session, lang, params } = call
  const own = session?.userId === note.ownerId ? linkQuestions(call.app, note) : null
  const form = own && ownerForm(call, own)
  if (!state) return form
  const next = `/login?next=${encodeURIComponent(`/s/${params.token!}${keep(call)}`)}`
  return html`${form}${state.who === 'none' ? null
    : state.who === 'readers' && !session ? html`<p class="card">${q(lang, 'ask.signin', { link: html`<a href="${next}">${q(lang, 'ask.signin.link')}</a>` })}</p>`
      : html`<details class="card"><summary>${q(lang, 'ask')}</summary>${askForm(call, note, state)}</details>`}`
}
