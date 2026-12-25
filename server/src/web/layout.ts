import { createHash } from 'node:crypto'
import type { Session } from '../sessions.ts'
import { bdi, html, type Html } from './html.ts'
import { errorText, t, type Lang } from './i18n.ts'
import { STYLE } from './style.ts'

/** In the stylesheet's address, so an upgraded server is not shown with the old one from a browser's cache. */
const STYLE_VERSION = createHash('sha256').update(STYLE).digest('hex').slice(0, 8)

export interface Frame { lang: Lang; title: string; session?: Session | null; body: Html; /** this page's own address, for the language switch */ path?: string }

export function layout({ lang, title, session, body, path }: Frame): string {
  const other: Lang = lang === 'en' ? 'pt-BR' : 'en'
  const doc = html`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>${title} · Açaí</title>
<link rel="stylesheet" href="/style.css?v=${STYLE_VERSION}">
</head>
<body>
<a class="skip" href="#content">${t(lang, 'skip')}</a>
<header class="site">
<a class="brand" href="/">Açaí</a>
<nav aria-label="${t(lang, 'home')}">
${session ? html`<a href="/shared">${t(lang, 'shared.title')}</a>
<a href="/spaces">${t(lang, 'spaces.title')}</a>
<a href="/">${bdi(session.name)}</a>
<form method="post" action="/logout"><input type="hidden" name="csrf" value="${session.csrf}"><button class="quiet">${t(lang, 'account.signout')}</button></form>` : null}
${path ? html`<a href="${path}?lang=${other}" hreflang="${other}" lang="${other}">${other === 'en' ? 'English' : 'Português'}</a>` : null}
</nav>
</header>
<main id="content">
${body}
</main>
</body>
</html>`
  return doc.value
}

export function errorPage(lang: Lang, code: string): string {
  return layout({ lang, title: t(lang, 'error.title'), body: html`<h1>${t(lang, 'error.title')}</h1><p class="card alert" role="alert">${errorText(lang, code)}</p><p><a href="/">${t(lang, 'home')}</a></p>` })
}
