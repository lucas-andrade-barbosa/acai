/** The team space and the groups' spaces: the API, the pages people read and the administrator's page. */
import { HttpError, notFound } from '../errors.ts'
import { groups } from '../groups.ts'
import { json, noContent, page, redirect, type Call, type Reply, type Route } from '../http.ts'
import type { WorkspaceRef } from '../protocol.ts'
import { addToSpace, allSpaces, createSpace, deleteSpace, MAX_NOTES, mySpaces, type Notes, removeFromSpace, spaceChoices, spaceInput, spaceNotes, teamNotes, workspaceSpaces } from '../spaces.ts'
import { a, ax } from '../web/admin-i18n.ts'
import { bdi, html, type Html } from '../web/html.ts'
import { errorText, t, tx } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { atLeast, requireRole, workspacesOf } from '../workspaces.ts'
import { change, csrf, kept, mine } from './admin.ts'
import { actor } from './workspaces.ts'

export const spaceRoutes: Route[] = [
  { method: 'GET', path: '/api/v1/workspaces/:ws/spaces', run: ({ app, params, session }) => json(workspaceSpaces(app, params.ws!, session!.userId)) },
  {
    method: 'POST', path: '/api/v1/workspaces/:ws/spaces',
    run(call) {
      // membership first, so an outsider learns nothing from how the body is judged
      requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      return json(createSpace(call.app, call.params.ws!, spaceInput.parse(call.json), actor(call)), 201)
    },
  },
  { method: 'GET', path: '/api/v1/spaces/:space', run: ({ app, params, session }) => json(spaceNotes(app, params.space!, session!.userId)) },
  { method: 'DELETE', path: '/api/v1/spaces/:space', run(call) { deleteSpace(call.app, call.params.space!, actor(call)); return noContent() } },
  { method: 'PUT', path: '/api/v1/spaces/:space/shares/:share', run(call) { addToSpace(call.app, call.params.space!, call.params.share!, call.session!.userId, actor(call)); return noContent() } },
  { method: 'DELETE', path: '/api/v1/spaces/:space/shares/:share', run(call) { removeFromSpace(call.app, call.params.space!, call.params.share!, call.session!.userId, actor(call)); return noContent() } },
]

const list = (call: Call, { items, more }: Notes): Html => html`${more ? html`<p class="muted">${tx(call.lang, 'spaces.newest', { count: String(MAX_NOTES) })}</p>` : null}${items.length
  ? items.map((i) => html`<div class="card"><h2><a href="${i.url}">${i.title || t(call.lang, 'untitled')}</a></h2><p class="muted">${tx(call.lang, 'share.by', { name: bdi(i.owner) })} · ${new Intl.DateTimeFormat(call.lang, { dateStyle: 'long' }).format(i.updatedAt)}</p></div>`)
  : html`<p>${t(call.lang, 'spaces.empty')}</p>`}`

function spacePage(call: Call, path: string, title: string, about: Html | string, body: Html): Reply {
  return page(layout({
    lang: call.lang, title, session: call.session, path,
    body: html`<h1><bdi>${title}</bdi></h1><p class="muted">${about}</p>${body}<p><a href="/spaces${kept(call)}">${t(call.lang, 'spaces.all')}</a></p>`,
  }))
}

/** On the owner's reading page: which spaces the note is in. */
export function spacesSection(call: Call, shareId: string): Html | null {
  const all = spaceChoices(call.app, shareId, call.session!.userId)
  if (!all.length) return null
  // a viewer cannot share: they are only offered what they can still take back
  const viewer = !atLeast(requireRole(call.app, all[0]!.workspaceId, call.session!.userId), 'member')
  const choices = viewer ? all.filter((s) => s.has) : all
  if (!choices.length) return null
  return html`<section class="card" aria-labelledby="spaces"><h2 id="spaces">${t(call.lang, 'spaces.title')}</h2>${viewer ? null : html`<p>${t(call.lang, 'spaces.about_add')}</p>`}
${choices.map((s) => html`<form method="post" action="/spaces/${s.id}/shares/${shareId}${kept(call)}">${csrf(call)}<input type="hidden" name="do" value="${s.has ? 'remove' : 'add'}">
<p><bdi>${s.name}</bdi> <span class="muted"><bdi>${s.group}</bdi>${s.has ? html` · ${t(call.lang, 'spaces.in')}` : null}</span> <button${s.has ? html` class="quiet"` : null}>${t(call.lang, s.has ? 'spaces.remove' : 'spaces.add')}<span class="sr">: ${s.name}</span></button></p></form>`)}</section>`
}

/** A workspace's spaces on the administration pages. */
function adminPage(call: Call, workspace: WorkspaceRef, error?: string, status = 200, typed = { name: '', groupId: '' }): Reply {
  const { app, lang, session } = call
  const base = `/admin/${workspace.id}/spaces`
  const spaces = allSpaces(app, workspace.id), teams = groups(app, workspace.id)
  const title = ax(lang, 'spaces.heading', { name: workspace.name })
  return page(layout({
    lang, title: `${a(lang, 'spaces')} · ${workspace.name}`, session, path: base, body: html`
<h1>${title}</h1>
<p class="muted">${a(lang, 'spaces.about')} ${t(lang, 'spaces.not_folders')}</p>
${error ? html`<p class="card alert" role="alert">${errorText(lang, error)}</p>` : null}
${call.query.has('saved') ? html`<p class="card ok" role="status">${a(lang, 'saved')}</p>` : null}
${spaces.length ? html`<div class="table"><table><thead><tr><th scope="col">${a(lang, 'name')}</th><th scope="col">${a(lang, 'spaces.group')}</th><th scope="col">${a(lang, 'spaces.notes')}</th><th scope="col">${a(lang, 'actions')}</th></tr></thead><tbody>
${spaces.map((s) => html`<tr><th scope="row"><bdi>${s.name}</bdi></th><td><bdi>${s.group}</bdi></td><td>${s.notes}</td>
<td><a href="${base}/${s.id}/delete${kept(call)}">${a(lang, 'spaces.delete')}<span class="sr">: ${s.name}</span></a></td></tr>`)}
</tbody></table></div>` : html`<p class="muted">${a(lang, 'spaces.none')}</p>`}
${teams.length ? html`<form method="post" action="${base}${kept(call)}" class="card">${csrf(call)}
<label for="space-name">${a(lang, 'spaces.new')}</label><input id="space-name" name="name" maxlength="60" value="${typed.name}" required>
<label for="space-group">${a(lang, 'spaces.group')}</label><select id="space-group" name="groupId">${teams.map((g) => html`<option value="${g.id}"${g.id === typed.groupId ? html` selected` : null}>${g.name}</option>`)}</select>
<div><button>${a(lang, 'spaces.create')}</button></div></form>` : html`<p class="card">${a(lang, 'spaces.needs_group')}</p>`}
<p><a href="/admin/${workspace.id}${kept(call)}">${a(lang, 'back')}</a></p>`,
  }), status)
}

function spaceHere(call: Call, workspace: WorkspaceRef) {
  const found = allSpaces(call.app, workspace.id).find((s) => s.id === call.params.space)
  if (!found) throw notFound()
  return found
}

export const spacePages: Route[] = [
  {
    method: 'GET', path: '/spaces',
    run(call) {
      const { app, session, lang } = call
      const own = mySpaces(app, session!.userId)
      return page(layout({
        lang, title: t(lang, 'spaces.title'), session, path: '/spaces', body: html`
<h1>${t(lang, 'spaces.title')}</h1>
<p class="muted">${t(lang, 'spaces.not_folders')}</p>
${workspacesOf(app, session!.userId).map((w) => html`<section class="card"><h2><bdi>${w.name}</bdi></h2><ul>
<li><a href="/spaces/everyone/${w.id}${kept(call)}">${t(lang, 'spaces.team')}</a></li>
${own.filter((s) => s.workspaceId === w.id).map((s) => html`<li><a href="/spaces/${s.id}${kept(call)}"><bdi>${s.name}</bdi></a> <span class="muted"><bdi>${s.group}</bdi></span></li>`)}</ul></section>`)}`,
      }))
    },
  },
  {
    method: 'GET', path: '/spaces/everyone/:ws',
    run(call) {
      const found = teamNotes(call.app, call.params.ws!, call.session!.userId)
      return spacePage(call, `/spaces/everyone/${call.params.ws}`, t(call.lang, 'spaces.team'), t(call.lang, 'spaces.team_about'), list(call, found))
    },
  },
  {
    method: 'GET', path: '/spaces/:space',
    run(call) {
      const space = spaceNotes(call.app, call.params.space!, call.session!.userId)
      return spacePage(call, `/spaces/${space.id}`, space.name, html`${t(call.lang, 'spaces.group_about')} ${t(call.lang, 'spaces.not_folders')}`, list(call, space))
    },
  },
  {
    method: 'POST', path: '/spaces/:space/shares/:share',
    run(call) {
      const todo = call.form.get('do')
      if (todo !== 'add' && todo !== 'remove') throw new HttpError(400, 'invalid_input')
      const { space, share } = call.params
      const act = todo === 'add' ? addToSpace : removeFromSpace
      act(call.app, space!, share!, call.session!.userId, actor(call))
      // the note's address goes to its owner alone: an administrator knows ids from the log, not the links behind them
      const own = call.app.db.get<{ token: string }>('SELECT token FROM shares WHERE id = :share AND owner_id = :me', { share: share!, me: call.session!.userId })
      return redirect(`${own ? `/s/${own.token}` : '/spaces'}${kept(call)}`)
    },
  },
  { method: 'GET', path: '/admin/:ws/spaces', run: (call) => adminPage(call, mine(call)) },
  {
    method: 'POST', path: '/admin/:ws/spaces',
    run(call) {
      const workspace = mine(call)
      const typed = { name: call.form.get('name') ?? '', groupId: call.form.get('groupId') ?? '' }
      try {
        createSpace(call.app, workspace.id, spaceInput.parse(typed), actor(call))
      } catch (e) {
        if (e instanceof HttpError && e.status === 409) return adminPage(call, workspace, e.code, 409, typed)
        if (e instanceof HttpError) throw e
        return adminPage(call, workspace, 'invalid_input', 400, typed)
      }
      return redirect(`/admin/${workspace.id}/spaces${kept(call, { saved: '1' })}`)
    },
  },
  {
    method: 'GET', path: '/admin/:ws/spaces/:space/delete',
    run(call) {
      const workspace = mine(call), found = spaceHere(call, workspace)
      const { lang, session } = call
      const path = `/admin/${workspace.id}/spaces/${found.id}/delete`
      return page(layout({
        lang, title: a(lang, 'spaces.delete'), session, path, body: html`
<h1>${ax(lang, 'spaces.delete.title', { name: found.name })}</h1>
<p class="card alert">${a(lang, 'spaces.delete.body')}</p>
<form method="post" action="${path}${kept(call)}">${csrf(call)}<button class="danger">${a(lang, 'spaces.delete.confirm')}</button></form>
<p><a href="/admin/${workspace.id}/spaces${kept(call)}">${a(lang, 'back')}</a></p>`,
      }))
    },
  },
  {
    method: 'POST', path: '/admin/:ws/spaces/:space/delete',
    run: (call) => change(call, () => {
      const workspace = mine(call)
      deleteSpace(call.app, spaceHere(call, workspace).id, actor(call))
      return redirect(`/admin/${workspace.id}/spaces${kept(call, { saved: '1' })}`)
    }),
  },
]
