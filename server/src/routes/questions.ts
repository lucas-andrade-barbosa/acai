/** Questions about a shared note: asking on the link's page, allowing it on a link, and the workspace's AI service. */
import { AiError, SERVICES } from '../ai.ts'
import { z } from 'zod'
import { HttpError, notFound } from '../errors.ts'
import { json, page, redirect, type Call, type Reply, type Route } from '../http.ts'
import type { Block, Piece } from '../material.ts'
import { answer, DEFAULT_MONTH, LINK_MONTH, linkQuestions, linkState, LONGEST_QUESTION, ownNote, PERSON_DAY, removeSetup, saveSetup, setLink, setupInput, setupOf, trySetup, VISITOR_DAY, type Note, type Reading } from '../questions.ts'
import { readLink } from '../shares.ts'
import { bdi, html, type Html } from '../web/html.ts'
import { t, type Lang } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { askForm, csrfField, keep } from '../web/questions.ts'
import { q, questionError, type QuestionKey } from '../web/questions-i18n.ts'
import { mine } from './admin.ts'
import { actor } from './workspaces.ts'

const piece = (lang: Lang, p: Piece): Html | string => ('link' in p ? html`<a href="${p.link}" rel="noopener noreferrer nofollow ugc">${p.link}</a>`
  : 'bold' in p ? html`<strong>${p.bold}</strong>` : 'gone' in p ? html`<em class="muted">${q(lang, 'answer.gone')}</em>` : p.text)
const block = (lang: Lang, b: Block): Html => ('items' in b ? html`<ul>${b.items.map((i) => html`<li>${i.map((p) => piece(lang, p))}</li>`)}</ul>`
  : html`<p>${b.lines.map((l, i) => html`${i ? html`<br>` : null}${l.map((p) => piece(lang, p))}`)}</p>`)

/** The note as its link shows it to this person, or what they get instead. */
function noteHere(call: Call): Note {
  const note = readLink(call.app, call.params.token!, call.session?.userId ?? null)
  if (note === 'sign_in') throw new HttpError(401, 'sign_in')
  return note
}

function answerPage(call: Call, note: Note, question: string, result: Reading | Html, status = 200): Reply {
  const { lang, session, params } = call
  const state = linkState(call.app, note)
  const read = 'answer' in result ? result : null
  const title = q(lang, 'answer.title', { title: bdi(note.title || t(lang, 'untitled')) })
  return page(layout({
    lang, session, path: `/s/${params.token}`, title: note.title || 'Açaí', body: html`
<h1>${title}</h1>
${read ? html`<h2>${q(lang, 'answer.question')}</h2><p>${question}</p>
<section class="card" aria-labelledby="answer"><h2 id="answer">${q(lang, 'answer.answer')}</h2><div class="doc">${read.answer.map((b) => block(lang, b))}</div></section>
${read.cut ? html`<p class="card alert">${q(lang, 'answer.cut')}</p>` : null}${read.whole ? null : html`<p class="card alert">${q(lang, 'answer.part')}</p>`}
<p class="muted">${q(lang, 'answer.check')}</p>` : html`<p class="card alert" role="alert">${result as Html}</p>`}
${state && state.who !== 'none' ? html`${read ? html`<h2>${q(lang, 'ask.again')}</h2>` : null}${askForm(call, note, state, read ? '' : question)}` : null}
<p><a href="/s/${params.token}${keep(call)}">${q(lang, 'answer.back')}</a></p>`,
  }), status)
}

const choice = z.object({ who: z.enum(['none', 'readers', 'anyone']), agreed: z.string().max(600) })

/** The same choice for the app's share window. `null` when the workspace has no service in use. */
const linkApi: Route[] = [
  { method: 'GET', path: '/api/v1/shares/:share/questions', run: ({ app, params, session }) => json(linkQuestions(app, ownNote(app, params.share!, session!.userId))) },
  {
    method: 'PUT', path: '/api/v1/shares/:share/questions',
    run(call) {
      const { who, agreed } = choice.parse(call.json), userId = call.session!.userId
      const note = ownNote(call.app, call.params.share!, userId)
      setLink(call.app, note, userId, who, agreed, actor(call))
      return json(linkQuestions(call.app, note))
    },
  },
]

const linkPages: Route[] = [
  {
    method: 'POST', path: '/s/:token/ask', open: true,
    async run(call) {
      const note = noteHere(call)
      const asked = (call.form.get('question') ?? '').replace(/\r\n/g, '\n').trim()
      try {
        if (!asked || asked.length > LONGEST_QUESTION) throw new HttpError(400, 'questions_empty')
        return answerPage(call, note, asked, await answer(call.app, call.params.token!, { userId: call.session?.userId ?? null, ip: call.ip, lang: call.lang }, asked))
      } catch (e) {
        const said = e instanceof HttpError && questionError(call.lang, e.code, { max: String(LONGEST_QUESTION) })
        if (!said) throw e
        // still only for someone who may read it: it can have been taken back in the meantime
        return answerPage(call, noteHere(call), asked, said, (e as HttpError).status)
      }
    },
  },
  {
    method: 'POST', path: '/s/:token/questions',
    run(call) {
      const note = noteHere(call), who = call.form.get('who')
      if (who !== 'none' && who !== 'readers' && who !== 'anyone') throw new HttpError(400, 'invalid_input')
      try {
        setLink(call.app, note, call.session!.userId, who, call.form.get('agreed') ?? '', actor(call))
      } catch (e) {
        const said = e instanceof HttpError && questionError(call.lang, e.code)
        if (!said) throw e
        return page(layout({
          lang: call.lang, session: call.session, path: `/s/${call.params.token}`, title: note.title || 'Açaí',
          body: html`<h1>${q(call.lang, 'link')}</h1><p class="card alert" role="alert">${said}</p><p><a href="/s/${call.params.token}${keep(call)}">${q(call.lang, 'answer.back')}</a></p>`,
        }), e.status)
      }
      return redirect(`/s/${call.params.token}${keep(call, { questions: '1' })}#questions`)
    },
  },
]

type Typed = Record<'choice' | 'model' | 'monthly', string> & { enabled: boolean }

/** `typed` is what a refused save asked for; the key is never given back. */
function setupPage(call: Call, note?: { said: Html; ok?: boolean }, status = 200, typed?: Typed): Reply {
  const workspace = mine(call)
  const { app, lang, session } = call
  const setup = setupOf(app, workspace.id)
  const path = `/admin/${workspace.id}/questions`
  const gone = setup?.service === 'own' && !app.config.aiAddresses.includes(setup.address)
  const now: Typed = typed ?? { choice: setup ? (setup.service === 'own' ? setup.address : setup.service) : 'anthropic', model: setup?.model ?? '', monthly: String(setup?.monthly ?? DEFAULT_MONTH), enabled: setup?.enabled ?? false }
  const option = (value: string, text: Html | string) => html`<option value="${value}"${value === now.choice ? html` selected` : null}>${text}</option>`
  const flag = (['saved', 'removed', 'tested'] as const).find((name) => call.query.has(name))
  const shown = note ?? (flag ? { ok: true, said: q(lang, flag === 'tested' ? 'admin.test.ok' : `admin.${flag}`) } : null)
  const live = setup?.enabled && linkState(app, { id: '', workspaceId: workspace.id, visibility: 'private' }) !== null
  return page(layout({
    lang, session, path, title: q(lang, 'admin').value, body: html`
<h1>${q(lang, 'admin')}</h1>
<p class="muted">${bdi(workspace.name)} · ${q(lang, live ? 'admin.state.on' : 'admin.state.off')}${setup ? html` · ${q(lang, 'admin.used', { asked: String(setup.asked), monthly: String(setup.monthly) })}` : null}</p>
${shown ? html`<p class="card ${shown.ok ? 'ok' : 'alert'}" role="${shown.ok ? 'status' : 'alert'}">${shown.said}</p>` : null}
<p>${q(lang, 'admin.about')}</p><p>${q(lang, 'admin.pays')}</p>
${app.config.secret ? html`${gone ? html`<p class="card alert">${q(lang, 'admin.gone', { address: setup.address })}</p>` : null}
<form method="post" action="${path}${keep(call)}" class="card" autocomplete="off">${csrfField(call)}
<label for="service">${q(lang, 'admin.service')}</label><select id="service" name="choice">${Object.entries(SERVICES).map(([id, s]) => option(id, s.name))}${app.config.aiAddresses.map((address) => option(address, q(lang, 'admin.own', { address })))}</select>
<label for="model">${q(lang, 'admin.model')}</label><input id="model" name="model" maxlength="120" value="${now.model}" autocapitalize="none" spellcheck="false" aria-describedby="model-about">
<p class="muted" id="model-about">${q(lang, 'admin.model.hint', { models: Object.values(SERVICES).map((s) => `${s.name}, ${s.model}`).join('; ') })}</p>
<label for="key">${q(lang, 'admin.key')}</label><input id="key" name="key" type="password" maxlength="500" autocomplete="new-password" aria-describedby="key-about">
<p class="muted" id="key-about">${q(lang, `admin.key.${setup?.key ?? 'none'}`)}</p>
<label for="monthly">${q(lang, 'admin.monthly')}</label><input id="monthly" name="monthly" type="number" min="1" max="1000000" value="${now.monthly}" required>
<p class="muted">${q(lang, 'admin.fixed', { person: String(PERSON_DAY), visitor: String(VISITOR_DAY), link: String(LINK_MONTH) })}</p>
<fieldset><label><input type="checkbox" name="enabled"${now.enabled ? html` checked` : null}> ${q(lang, 'admin.enabled')}</label></fieldset>
<div><button>${q(lang, 'admin.save')}</button></div></form>` : html`<p class="card alert">${q(lang, 'admin.no_secret')}</p>`}
${setup && app.config.secret && !gone && setup.key !== 'lost' ? html`<form method="post" action="${path}/test${keep(call)}" class="card">${csrfField(call)}<p>${q(lang, 'admin.test.about')}</p><div><button class="quiet">${q(lang, 'admin.test')}</button></div></form>` : null}
${setup ? html`<form method="post" action="${path}/remove${keep(call)}">${csrfField(call)}<button class="danger">${q(lang, 'admin.remove')}</button></form>` : null}
<p><a href="/admin/${workspace.id}${keep(call)}">${q(lang, 'back')}</a></p>`,
  }), status)
}

const adminPages: Route[] = [
  { method: 'GET', path: '/admin/:ws/questions', run: (call) => setupPage(call) },
  {
    method: 'POST', path: '/admin/:ws/questions',
    run(call) {
      const workspace = mine(call)
      const field = (name: string) => call.form.get(name) ?? ''
      const typed: Typed = { choice: field('choice'), model: field('model'), monthly: field('monthly'), enabled: call.form.has('enabled') }
      const input = setupInput.safeParse({ ...typed, key: field('key') })
      if (!input.success) return setupPage(call, { said: questionError(call.lang, 'invalid')! }, 400, typed)
      try {
        saveSetup(call.app, workspace.id, input.data, actor(call))
      } catch (e) {
        if (!(e instanceof HttpError)) throw e
        return setupPage(call, { said: questionError(call.lang, e.code) ?? questionError(call.lang, 'invalid')! }, e.status, typed)
      }
      return redirect(`/admin/${workspace.id}/questions${keep(call, { saved: '1' })}`)
    },
  },
  {
    method: 'POST', path: '/admin/:ws/questions/test',
    async run(call) {
      const workspace = mine(call)
      call.app.limiter.take(`questions-test:${workspace.id}`, 20, 3_600_000)
      try {
        await trySetup(call.app, workspace.id)
      } catch (e) {
        if (e instanceof AiError) return setupPage(call, { said: q(call.lang, `test.${e.code}` as QuestionKey) }, 502)
        const said = e instanceof HttpError && questionError(call.lang, e.code)
        if (!said) throw e
        return setupPage(call, { said }, e.status)
      }
      return redirect(`/admin/${workspace.id}/questions${keep(call, { tested: '1' })}`)
    },
  },
  {
    method: 'POST', path: '/admin/:ws/questions/remove',
    run(call) {
      const workspace = mine(call)
      if (!setupOf(call.app, workspace.id)) throw notFound()
      removeSetup(call.app, workspace.id, actor(call))
      return redirect(`/admin/${workspace.id}/questions${keep(call, { removed: '1' })}`)
    },
  },
]

export const questionRoutes: Route[] = [...linkApi, ...linkPages, ...adminPages]
