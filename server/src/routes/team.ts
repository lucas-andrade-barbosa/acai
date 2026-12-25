import { z } from 'zod'
import { addComment, commentBody, comments, deleteComment, markMentionsRead, mentions, resolveComment, type Target } from '../comments.ts'
import {
  putFolder, deleteFolder, folderNote, folderNotes, leaveFolder, myFolders, folderState, noteList, noteWrite, openFolder, removeNote, writeNote,
} from '../folders.ts'
import { json, noContent, page, redirect, safeNext, type Call, type Route } from '../http.ts'
import { sharedWithMe } from '../shares.ts'
import { commentsSection } from '../web/comments.ts'
import { bdi, html, plain } from '../web/html.ts'
import { t, tx, type Lang } from '../web/i18n.ts'
import { layout } from '../web/layout.ts'
import { requireRole } from '../workspaces.ts'
import { noteArticle, requestsSection } from './shares.ts'
import { actor } from './workspaces.ts'

const NOTE_BODY = 4 * 1024 * 1024

const target = ({ params }: Call): Target => (params.share ? { share: params.share } : { folder: params.folder!, note: params.note! })

/** Comments work the same on a shared link and on a note in a shared folder. */
function commentRoutes(base: string): Route[] {
  return [
    { method: 'GET', path: `${base}/comments`, run: (c) => json(comments(c.app, target(c), c.session!.userId)) },
    { method: 'POST', path: `${base}/comments`, run: (c) => { const sent = commentBody.parse(c.json); return json(addComment(c.app, target(c), c.session!.userId, sent.body, sent.id), 201) } },
  ]
}

export const teamRoutes: Route[] = [
  { method: 'GET', path: '/api/v1/folders', run: ({ app, session }) => json(myFolders(app, session!.userId)) },
  {
    method: 'PUT', path: '/api/v1/workspaces/:ws/folders/:folder',
    run(call) {
      requireRole(call.app, call.params.ws!, call.session!.userId, 'member')
      const id = z.uuid().parse(call.params.folder)
      const { folder, created } = putFolder(call.app, call.params.ws!, id, call.session!.userId, folderState.parse(call.json), actor(call))
      return json(folder, created ? 201 : 200)
    },
  },
  { method: 'DELETE', path: '/api/v1/folders/:folder', run(c) { deleteFolder(c.app, c.params.folder!, c.session!.userId, actor(c)); return noContent() } },
  { method: 'DELETE', path: '/api/v1/folders/:folder/membership', run(c) { leaveFolder(c.app, c.params.folder!, c.session!.userId, actor(c)); return noContent() } },

  { method: 'GET', path: '/api/v1/folders/:folder/notes', run: (c) => json(folderNotes(c.app, c.params.folder!, c.session!.userId)) },
  { method: 'GET', path: '/api/v1/folders/:folder/notes/:note', run: (c) => json(folderNote(c.app, c.params.folder!, c.params.note!, c.session!.userId)) },
  { method: 'PUT', path: '/api/v1/folders/:folder/notes/:note', maxBody: NOTE_BODY, run: (c) => json(writeNote(c.app, c.params.folder!, c.params.note!, c.session!.userId, noteWrite.parse(c.json))) },
  {
    method: 'DELETE', path: '/api/v1/folders/:folder/notes/:note',
    run(c) {
      removeNote(c.app, c.params.folder!, c.params.note!, c.session!.userId, z.coerce.number().int().min(0).parse(c.query.get('base')))
      return noContent()
    },
  },

  ...commentRoutes('/api/v1/shares/:share'),
  ...commentRoutes('/api/v1/folders/:folder/notes/:note'),
  {
    method: 'PATCH', path: '/api/v1/comments/:comment',
    run(c) { resolveComment(c.app, c.params.comment!, c.session!.userId, z.object({ resolved: z.boolean() }).parse(c.json).resolved); return noContent() },
  },
  { method: 'DELETE', path: '/api/v1/comments/:comment', run(c) { deleteComment(c.app, c.params.comment!, c.session!.userId); return noContent() } },
  { method: 'GET', path: '/api/v1/mentions', run: ({ app, session }) => json(mentions(app, session!.userId)) },
  { method: 'POST', path: '/api/v1/mentions/read', run({ app, session }) { markMentionsRead(app, session!.userId); return noContent() } },
]

const day = (lang: Lang, at: number): string => new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(at)

export const teamPages: Route[] = [
  {
    method: 'GET', path: '/shared',
    run(call) {
      const { app, session, lang } = call
      const me = session!.userId
      const named = mentions(app, me)
      const folders = myFolders(app, me)
      const items = sharedWithMe(app, me)
      markMentionsRead(app, me)
      return page(layout({
        lang, title: t(lang, 'shared.title'), session, path: '/shared', body: html`
<h1>${t(lang, 'shared.title')}</h1>
${requestsSection(call)}
${named.length ? html`<h2>${t(lang, 'mentions.title')}</h2>${named.map((m) => html`<div class="card"><p><a href="${m.url}">${tx(lang, 'mentions.in', { name: bdi(m.author), title: bdi(m.title || t(lang, 'untitled')) })}</a>${m.read ? null : html` <span class="chip">${t(lang, 'mentions.new')}</span>`}</p><p class="body">${m.body}</p></div>`)}` : null}
${folders.length ? html`<h2>${t(lang, 'shared.folders')}</h2>${folders.map((f) => html`<div class="card"><h3><a href="/folders/${f.id}">${bdi(f.name)}</a></h3><p class="muted">${tx(lang, 'share.by', { name: bdi(f.owner) })}</p></div>`)}` : null}
<h2>${t(lang, 'shared.notes')}</h2>
${items.length ? items.map((i) => html`<div class="card"><h3><a href="${i.url}">${i.title || t(lang, 'untitled')}</a></h3><p class="muted">${tx(lang, 'share.by', { name: bdi(i.owner) })} · ${day(lang, i.updatedAt)}</p></div>`) : html`<p>${t(lang, 'shared.empty')}</p>`}`,
      }))
    },
  },
  {
    method: 'GET', path: '/folders/:folder',
    run({ app, params, session, lang }) {
      const { folder } = openFolder(app, params.folder!, session!.userId)
      const notes = noteList(app, folder.id, session!.userId)
      return page(layout({
        lang, title: plain(folder.name), session, path: `/folders/${folder.id}`, body: html`
<h1>${bdi(folder.name)}</h1>
<p class="muted">${t(lang, 'folders.about')}</p>
${notes.length ? notes.map((n) => html`<div class="card"><h2><a href="/folders/${folder.id}/${n.id}">${n.title || t(lang, 'untitled')}</a></h2><p class="muted">${tx(lang, 'folders.editedBy', { name: bdi(n.updatedBy) })} · ${day(lang, n.updatedAt)}</p></div>`) : html`<p>${t(lang, 'folders.empty')}</p>`}`,
      }))
    },
  },
  {
    method: 'GET', path: '/folders/:folder/:note',
    run({ app, params, session, lang }) {
      const me = session!.userId
      const note = folderNote(app, params.folder!, params.note!, me)
      const { folder } = openFolder(app, params.folder!, me)
      const here = `/folders/${folder.id}/${note.id}`
      return page(layout({
        lang, title: note.title || plain(folder.name), session, path: here,
        body: html`<p class="muted"><a href="/folders/${folder.id}">${tx(lang, 'folders.in', { name: bdi(folder.name) })}</a></p>
${noteArticle(lang, { ...note, doc: note.aiDoc ?? note.userDoc, transcript: null }, tx(lang, 'folders.editedBy', { name: bdi(note.updatedBy) }))}
${commentsSection(lang, comments(app, { folder: folder.id, note: note.id }, me), `${here}/comments`, here, session!.csrf)}`,
      }))
    },
  },
  {
    method: 'POST', path: '/folders/:folder/:note/comments',
    run({ app, params, session, form }) {
      addComment(app, { folder: params.folder!, note: params.note! }, session!.userId, commentBody.parse({ body: form.get('body') }).body)
      return redirect(`/folders/${params.folder}/${params.note}`)
    },
  },
  {
    method: 'POST', path: '/comments/:comment/resolve',
    run({ app, params, session, form }) {
      resolveComment(app, params.comment!, session!.userId, form.get('resolved') === '1', form.get('link') ?? '')
      return redirect(safeNext(form.get('back')))
    },
  },
  {
    method: 'POST', path: '/comments/:comment/delete',
    run({ app, params, session, form }) {
      deleteComment(app, params.comment!, session!.userId, form.get('link') ?? '')
      return redirect(safeNext(form.get('back')))
    },
  },
]
