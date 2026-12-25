import type { Comment } from '../protocol.ts'
import { bdi, html, type Html } from './html.ts'
import { t, type Lang } from './i18n.ts'

/** The comments under a note. `action` receives new ones; `back` is the page to return to, and `link` the shared link it shows, if any. */
export function commentsSection(lang: Lang, list: Comment[], action: string, back: string, csrf: string, link = ''): Html {
  const when = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
  const hidden = html`<input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="back" value="${back}">${link ? html`<input type="hidden" name="link" value="${link}">` : null}`
  return html`<section aria-labelledby="comments"><h2 id="comments">${t(lang, 'comments.title')}</h2>
${list.length ? list.map((c) => html`<div class="${c.resolved ? 'card resolved' : 'card'}">
<p class="muted"><strong>${bdi(c.author)}</strong> · <time datetime="${new Date(c.createdAt).toISOString()}">${when.format(c.createdAt)} UTC</time>${c.resolved ? html` · ${t(lang, 'comments.resolved')}` : null}</p>
<p class="body">${c.body}</p>
<div class="actions">
<form method="post" action="/comments/${c.id}/resolve">${hidden}<input type="hidden" name="resolved" value="${c.resolved ? '0' : '1'}"><button class="quiet">${t(lang, c.resolved ? 'comments.reopen' : 'comments.resolve')}</button></form>
${c.canDelete ? html`<form method="post" action="/comments/${c.id}/delete">${hidden}<button class="danger">${t(lang, 'comments.delete')}</button></form>` : null}
</div>
</div>`) : html`<p class="muted">${t(lang, 'comments.none')}</p>`}
<form method="post" action="${action}">${hidden}
<label for="comment">${t(lang, 'comments.add')}</label>
<textarea id="comment" name="body" required maxlength="4000" aria-describedby="comment-hint"></textarea>
<p class="muted" id="comment-hint">${t(lang, 'comments.hint')}</p>
<button>${t(lang, 'comments.submit')}</button>
</form>
</section>`
}
