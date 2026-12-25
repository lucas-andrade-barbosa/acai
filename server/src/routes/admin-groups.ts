/** One group on the administration page: its name, who is in it, and deleting it. */
import { z } from 'zod'
import { newId } from '../crypto.ts'
import { HttpError, notFound } from '../errors.ts'
import { deleteGroup, group, groupInput, merged, putGroup, type GroupState } from '../groups.ts'
import { page, redirect, type Call, type Reply, type Route } from '../http.ts'
import type { Group, WorkspaceRef } from '../protocol.ts'
import { a } from '../web/admin-i18n.ts'
import { bdi, html } from '../web/html.ts'
import { errorText } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { members } from '../workspaces.ts'
import { change, csrf, kept, mine } from './admin.ts'
import { actor } from './workspaces.ts'

/** A group of this workspace; one from another workspace does not exist here. */
function groupHere(call: Call, workspace: WorkspaceRef): Group {
  const found = group(call.app, workspace.id, call.params.group!)
  if (!found) throw notFound()
  return found
}

/** A group of 5,000 sends each id twice: once as it was, once as ticked. */
const FORM_BYTES = 1024 * 1024

/** `typed` is what a refused save asked for, so that nothing the person ticked or wrote is lost. */
function groupPage(call: Call, error?: string, status = 200, typed?: GroupState): Reply {
  const workspace = mine(call)
  const { app, lang, session } = call
  const found = groupHere(call, workspace)
  const inside = new Set((typed ?? found).people)
  const path = `/admin/${workspace.id}/groups/${found.id}`
  const title = a(lang, 'groups.title', { name: found.name })
  return page(layout({
    lang, title, session, path, body: html`
<h1>${title}</h1>
${error ? html`<p class="card alert" role="alert">${errorText(lang, error)}</p>` : null}
${call.query.has('saved') ? html`<p class="card ok" role="status">${a(lang, 'saved')}</p>` : null}
${call.query.has('unchanged') ? html`<p class="card ok" role="status">${a(lang, 'unchanged')}</p>` : null}
<form method="post" action="${path}${kept(call)}" class="card">${csrf(call)}
<input type="hidden" name="was-name" value="${found.name}">${found.people.map((id) => html`<input type="hidden" name="had" value="${id}">`)}
<label for="group-name">${a(lang, 'groups.name')}</label><input id="group-name" name="name" maxlength="60" value="${(typed ?? found).name}" required>
<fieldset><legend>${a(lang, 'groups.people')}</legend>
${members(app, workspace.id).map((p) => html`<label><input type="checkbox" name="person" value="${p.id}"${inside.has(p.id) ? html` checked` : null}> ${bdi(p.name)} <span class="muted">${p.email}</span></label>`)}
</fieldset>
<div><button>${a(lang, 'groups.save')}</button></div></form>
<p><a href="${path}/delete${kept(call)}">${a(lang, 'groups.delete')}</a></p>
<p><a href="/admin/${workspace.id}${kept(call)}#groups">${a(lang, 'back')}</a></p>`,
  }), status)
}

function deletePage(call: Call): Reply {
  const workspace = mine(call)
  const { lang, session } = call
  const found = groupHere(call, workspace)
  const path = `/admin/${workspace.id}/groups/${found.id}/delete`
  const title = a(lang, 'groups.delete.title', { name: found.name })
  return page(layout({
    lang, title, session, path, body: html`
<h1>${title}</h1>
<p class="card alert">${a(lang, 'groups.delete.body')}</p>
<form method="post" action="${path}${kept(call)}">${csrf(call)}<button class="danger">${a(lang, 'groups.delete.confirm')}</button></form>
<p><a href="/admin/${workspace.id}/groups/${found.id}${kept(call)}">${a(lang, 'back')}</a></p>`,
  }))
}

export const adminGroupPages: Route[] = [
  {
    method: 'POST', path: '/admin/:ws/groups',
    run: (call) => change(call, () => {
      const id = newId()
      putGroup(call.app, call.params.ws!, id, groupInput.parse({ name: call.form.get('name') ?? '', people: [] }), actor(call))
      return redirect(`/admin/${call.params.ws}/groups/${id}${kept(call)}`)
    }),
  },
  { method: 'GET', path: '/admin/:ws/groups/:group', run: (call) => groupPage(call) },
  {
    method: 'POST', path: '/admin/:ws/groups/:group', maxBody: FORM_BYTES,
    run(call) {
      // saving only changes a group that is here; it never makes one
      const current = groupHere(call, mine(call))
      const was = call.form.get('was-name')
      if (was === null) throw new HttpError(400, 'invalid_input')
      const seen = { name: was, people: call.form.getAll('had') }
      const sent = { name: call.form.get('name') ?? '', people: call.form.getAll('person') }
      // nothing awaits between reading the group and writing it, so no other change can fall in between
      const next = merged(current, seen, sent)
      const had = new Set(seen.people)
      const untouched = sent.name === seen.name && sent.people.length === had.size && sent.people.every((p) => had.has(p))
      try {
        if (!untouched) putGroup(call.app, call.params.ws!, call.params.group!, groupInput.parse(next), actor(call))
      } catch (e) {
        const known = e instanceof HttpError ? e : e instanceof z.ZodError ? new HttpError(400, 'invalid_input') : null
        if (!known) throw e
        return groupPage(call, known.code, known.status, next)
      }
      return redirect(`/admin/${call.params.ws}/groups/${call.params.group}${kept(call, untouched ? { unchanged: '1' } : { saved: '1' })}`)
    },
  },
  { method: 'GET', path: '/admin/:ws/groups/:group/delete', run: deletePage },
  {
    method: 'POST', path: '/admin/:ws/groups/:group/delete',
    run: (call) => change(call, () => {
      deleteGroup(call.app, call.params.ws!, call.params.group!, actor(call))
      return redirect(`/admin/${call.params.ws}${kept(call, { saved: '1' })}`)
    }),
  },
]
