/// <reference types="vite/client" />
/** The last page of a sign-in, in the person's own browser. */
import { createHash } from 'node:crypto'
import dark from '../../../../design/marca/logos/svg/acai-simbolo-cor-fundo-escuro.svg?raw'
import light from '../../../../design/marca/logos/svg/acai-simbolo-cor.svg?raw'

const WORDS = {
  pt: { lang: 'pt-BR', worked: ['Tudo certo', 'Pode fechar esta janela e voltar ao Açaí.'], failed: ['Não deu certo', 'Volte ao Açaí para ver o motivo e tentar de novo.'] },
  en: { lang: 'en', worked: ['All set', 'You can close this window and go back to Açaí.'], failed: ['That did not work', 'Go back to Açaí to see why and try again.'] },
} as const

/** the address of this page came with the one-time code: it leaves the address bar and the history as soon as the page opens */
const SCRIPT = "history.replaceState(null,'','/')"
const STYLE = `
:root{color-scheme:light dark;--bg:#faf8fb;--card:#fff;--line:#e4dce8;--ink:#231d29;--soft:#665d6e;--good:#2a7a4b;--bad:#b3263b}
*{box-sizing:border-box;margin:0}
body{min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--ink);font:16px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}
main{width:100%;max-width:400px;padding:40px 32px 36px;text-align:center;background:var(--card);border:1px solid var(--line);border-radius:20px}
.logo svg{display:block;width:84px;height:84px;margin:0 auto 24px}
.dark{display:none}
h1{display:flex;align-items:center;justify-content:center;gap:10px;font-size:24px;line-height:1.25;font-weight:600;letter-spacing:-.01em}
h1 svg{flex:none;width:22px;height:22px;fill:none;stroke:var(--good);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}
.failed h1 svg{stroke:var(--bad)}
p{margin-top:8px;color:var(--soft)}
@media (prefers-color-scheme:dark){:root{--bg:#262329;--card:#312d35;--line:#443e4a;--ink:#f3eff5;--soft:#b1a8b8;--good:#7fce9e;--bad:#f2808f}.dark{display:block}.light{display:none}}`

/** the page needs nothing from anywhere, so nothing is allowed but itself */
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
}

/** @param languages what the browser says it prefers, as in Accept-Language */
export function signInPage(worked: boolean, languages = ''): string {
  const words = /^\s*pt\b/i.test(languages) ? WORDS.pt : WORDS.en
  const [title, text] = worked ? words.worked : words.failed
  return `<!doctype html><html lang="${words.lang}"><head><meta charset="utf-8"><script>${SCRIPT}</script><meta name="viewport" content="width=device-width"><title>${title} · Açaí</title><style>${STYLE}</style></head>
<body><main class="${worked ? 'worked' : 'failed'}"><div class="logo"><div class="light">${light}</div><div class="dark">${dark}</div></div>
<h1><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${worked ? 'M4.5 12.5l5 5 10-11' : 'M6 6l12 12M18 6L6 18'}"/></svg>${title}</h1><p>${text}</p></main></body></html>`
}
