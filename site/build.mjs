// Makes the website: `node site/build.mjs <new folder>`. It needs nothing installed.
// The home page is written here. The privacy policy comes from PRIVACY.md and PRIVACY.pt-BR.md, so it says the same as the repository.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const here = import.meta.dirname, root = join(here, '..')
const out = process.argv[2] && resolve(process.argv[2])
if (!out || existsSync(out)) throw new Error('Give the path of a folder that does not exist yet')

const ORIGIN = 'https://lucas-andrade-barbosa.github.io'
const REPO = 'https://github.com/lucas-andrade-barbosa/acai'
const SIGNATURE = readFileSync(join(root, 'app/src/renderer/src/modules/about/signature.tsx'), 'utf8').match(/<path d="([^"]+)"/)[1]

const TEXT = {
  en: {
    lang: 'en', home: '/acai/', policy: '/acai/privacy/', other: { lang: 'pt-BR', name: 'Português', home: '/acai/pt/', policy: '/acai/pt/privacy/' },
    file: 'PRIVACY.md', readme: `${REPO}#readme`,
    title: 'Açaí: AI meeting notes without a bot in the call', about: 'Açaí is a free, open source AI notetaker for Windows. It transcribes meetings on your computer, with no bot in the call, and the AI you choose writes the notes.',
    skip: 'Skip to the content', nav: ['What it does', 'Your data', 'Google Calendar', 'Privacy policy'],
    slogan: 'Do you like Açaí with granola? It’s delicious.', lead: 'AI meeting notes. No bots invited.',
    intro: 'Açaí is a free and open source notepad for meetings. It hears your microphone and your computer’s sound, turns the conversation into text on your computer, and the AI service you choose writes the notes.',
    get: 'Download for Windows', small: 'Early version, for Windows 10 or newer, 64 bit.',
    alt: { hero: 'A meeting note in Açaí beside its transcript', transcript: 'Typed notes in Açaí beside the transcript of the meeting', chat: 'An answer in Açaí with links to the notes it came from', widget: 'The small recording window with the live transcript', connections: 'The page of Açaí where services are connected' },
    rows: [
      ['transcript', 'Transcribes on your computer', 'Your lines appear apart from everyone else’s while people talk. It works with Zoom, Google Meet, Microsoft Teams and others, because Açaí hears what your computer plays. Nobody extra joins the call.'],
      ['chat', 'Answers questions about your meetings', 'Ask about one note, a folder or everything. Each answer shows where it came from. If the AI suggests a change to a note, nothing changes until you accept it.'],
      ['widget', 'Stays small while you record', 'A small icon stays above your other windows. Rest the mouse on it to see the live transcript and the controls.'],
      ['connections', 'Works with what you already use', 'Connect ChatGPT, Claude, Gemini, Ollama and others to write the notes. Send a note to Notion, Slack, Obsidian or HubSpot, with a preview before anything goes.'],
    ],
    edge: 'What leaves your computer', edgeText: 'Açaí has no account of its own and we run no server that receives your data. What goes out goes straight to the services you connect.',
    stay: ['Stays on your computer', ['Notes, transcripts, people and attached files. They are not encrypted.', 'The sound of the meeting, if you transcribe on the computer. It is not kept after it becomes text, unless you turn that on.', 'The keys and sign-ins of the services you connect, encrypted by Windows.']],
    go: ['Goes to the AI service you choose', ['The text of the meeting, its title and the names in it. With a service connected, this happens by itself after each recording, and you can turn it off.', 'With Ollama on your own computer, that text stays there too.']],
    edgeMore: ['The privacy policy says everything that can go out, and when.', 'Read the privacy policy'],
    google: 'What Açaí does with your Google Calendar', googleText: ['Connecting Google Calendar is optional. Açaí uses it to show your meetings, remind you when they start, name the notes and list who takes part.', 'Your events are kept on your computer. The title, the time and the names go to the AI service you connected when it writes the notes. Açaí does not sell Google data, use it for ads or use it to train AI models.'],
    head: ['What Açaí asks Google for', 'Why'],
    scopes: [['See the list of your calendars', 'So that you can choose which ones appear'], ['See your events', 'To show your meetings and prepare the notes'], ['See and edit events', 'Asked only when you want to create an event in Açaí. It changes or deletes only events created in Açaí, and only when you click']],
    end: 'You can disconnect at any time in Settings → Calendar. Açaí then deletes the events from your computer.',
    install: 'Install', steps: ['Download the installer and open it. It is not signed, so Windows may show a warning.', 'Follow the first steps in the app: language, sound, calendar and AI. You can skip any of them.', 'In Settings → Audio, turn on “Record with this computer” and run the test.'],
    note: 'Recording is still being tested and stays off until you turn it on. Transcripts and AI notes have mistakes, so check names, numbers and dates. Tell people when you record them.', guide: 'The full guide and the current limits',
    foot: ['Source code', 'Report a problem', 'Privacy policy'], by: 'Created by',
    legal: 'Free and open source, under the MIT license. Açaí is an independent project and is not affiliated with Granola or Google. This website uses no cookies and no trackers. GitHub hosts it and may record the addresses of visitors for security.',
    source: ['This policy is also in the', 'project on GitHub', 'where its history is kept.'],
  },
  pt: {
    lang: 'pt-BR', home: '/acai/pt/', policy: '/acai/pt/privacy/', other: { lang: 'en', name: 'English', home: '/acai/', policy: '/acai/privacy/' },
    file: 'PRIVACY.pt-BR.md', readme: `${REPO}/blob/main/README.pt-BR.md`,
    title: 'Açaí: notas de reunião com IA, sem robô na chamada', about: 'O Açaí é um aplicativo gratuito e de código aberto para Windows. Transcreve as reuniões no seu computador, sem robô na chamada, e a IA que você escolher escreve as notas.',
    skip: 'Ir para o conteúdo', nav: ['O que ele faz', 'Seus dados', 'Google Agenda', 'Política de privacidade'],
    slogan: 'Você gosta de açaí com granola? É uma delícia.', lead: 'Notas de reunião com IA, sem robô na chamada.',
    intro: 'O Açaí é um bloco de notas para reuniões, gratuito e de código aberto. Ele ouve o seu microfone e o som do computador, transforma a conversa em texto no seu computador, e o serviço de IA que você escolher escreve as notas.',
    get: 'Baixar para Windows', small: 'Uma das primeiras versões, para Windows 10 ou mais novo, de 64 bits.',
    alt: { hero: 'Uma nota de reunião no Açaí ao lado da transcrição', transcript: 'Notas digitadas no Açaí ao lado da transcrição da reunião', chat: 'Uma resposta no Açaí com links para as notas de onde ela veio', widget: 'A janelinha de gravação com a transcrição ao vivo', connections: 'A página do Açaí em que se conectam os serviços' },
    rows: [
      ['transcript', 'Transcreve no seu computador', 'As suas falas aparecem separadas das dos outros enquanto as pessoas conversam. Funciona com Zoom, Google Meet, Microsoft Teams e outros, porque o Açaí ouve o que o seu computador toca. Ninguém a mais entra na chamada.'],
      ['chat', 'Responde perguntas sobre as suas reuniões', 'Pergunte sobre uma nota, uma pasta ou tudo. Cada resposta mostra de onde saiu. Se a IA sugerir uma mudança em uma nota, nada muda antes de você aceitar.'],
      ['widget', 'Fica pequeno enquanto você grava', 'Um ícone pequeno fica sobre as outras janelas. Passe o mouse nele para ver a transcrição ao vivo e os controles.'],
      ['connections', 'Funciona com o que você já usa', 'Conecte ChatGPT, Claude, Gemini, Ollama e outros para escrever as notas. Envie uma nota para o Notion, Slack, Obsidian ou HubSpot, com uma prévia antes de qualquer envio.'],
    ],
    edge: 'O que sai do seu computador', edgeText: 'O Açaí não tem conta própria, e nós não temos nenhum servidor que receba os seus dados. O que sai vai direto para os serviços que você conecta.',
    stay: ['Fica no seu computador', ['Notas, transcrições, pessoas e anexos. Eles não são criptografados.', 'O som da reunião, se você transcreve no computador. Ele não é guardado depois de virar texto, a não ser que você ligue isso.', 'As chaves e os acessos dos serviços que você conecta, criptografados pelo Windows.']],
    go: ['Vai para o serviço de IA que você escolher', ['O texto da reunião, o título e os nomes que aparecem nela. Com um serviço conectado, isso acontece sozinho depois de cada gravação, e dá para desligar.', 'Com o Ollama no seu próprio computador, esse texto também fica nele.']],
    edgeMore: ['A política de privacidade diz tudo o que pode sair, e quando.', 'Ler a política de privacidade'],
    google: 'O que o Açaí faz com o seu Google Agenda', googleText: ['Conectar o Google Agenda é opcional. O Açaí usa a agenda para mostrar as suas reuniões, avisar quando começam, dar nome às notas e listar quem participa.', 'Os eventos ficam no seu computador. O título, o horário e os nomes vão para o serviço de IA que você conectou quando ele escreve as notas. O Açaí não vende dados do Google, não os usa para anúncios e não os usa para treinar modelos de IA.'],
    head: ['O que o Açaí pede ao Google', 'Para quê'],
    scopes: [['Ver a lista das suas agendas', 'Para você escolher quais aparecem'], ['Ver os seus eventos', 'Para mostrar as suas reuniões e preparar as notas'], ['Ver e editar eventos', 'Só é pedida quando você quer criar um evento no Açaí. Ele só muda ou apaga eventos criados no Açaí, e só quando você clica']],
    end: 'Você pode desconectar quando quiser em Configurações → Calendário. O Açaí então apaga os eventos do seu computador.',
    install: 'Instalar', steps: ['Baixe o instalador e abra. Ele não é assinado, então o Windows pode mostrar um aviso.', 'Siga os primeiros passos no aplicativo: idioma, som, agenda e IA. Dá para pular qualquer um.', 'Em Configurações → Áudio, ligue “Gravar com este computador” e faça o teste.'],
    note: 'A gravação ainda está em teste e vem desligada até você ligar. Transcrições e notas da IA têm erros, então confira nomes, números e datas. Avise as pessoas quando for gravar.', guide: 'O guia completo e os limites de hoje',
    foot: ['Código-fonte', 'Contar um problema', 'Política de privacidade'], by: 'Criado por',
    legal: 'Gratuito e de código aberto, com licença MIT. O Açaí é um projeto independente e não é ligado ao Granola nem ao Google. Este site não usa cookies nem rastreadores. O GitHub hospeda as páginas e pode registrar o endereço de quem visita, por segurança.',
    source: ['Esta política também está no', 'projeto no GitHub', 'onde fica o histórico dela.'],
  },
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The little of Markdown that the policy uses. Anything else stops the build, so that nothing comes out wrong in silence. */
function markdown(text, t) {
  const link = (to) => {
    if (/^https:\/\//.test(to)) return to
    const [file, hash] = to.split('#')
    if (!existsSync(join(root, file))) throw new Error(`The policy links to ${to}, which does not exist`)
    return `${REPO}/blob/main/${file}${hash ? `#${encodeURI(hash)}` : ''}`
  }
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, to) => `<a href="${link(to)}">${label}</a>`)
  const cells = (row) => row.replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()))
  return text.trim().split(/\n{2,}/).map((block) => {
    const lines = block.split('\n')
    const title = /^(#{1,3}) (.+)$/.exec(block)
    if (title) return `<h${title[1].length}>${inline(title[2])}</h${title[1].length}>`
    if (lines.every((l) => l.startsWith('- '))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`
    if (lines.every((l) => /^\d+\. /.test(l))) return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\d+\. /, ''))}</li>`).join('')}</ol>`
    if (lines[0].startsWith('|')) return `<div class="scroll"><table><thead><tr>${cells(lines[0]).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${lines.slice(2).map((l) => `<tr>${cells(l).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    if (/^[<>|#]|^\s|^```|^!\[/.test(block)) throw new Error(`The policy has something this page cannot show: ${block.slice(0, 60)}`)
    return `<p>${inline(lines.join(' '))}</p>`
  }).join('\n')
}

function page(t, { path, title, about, other, body }) {
  const nav = [`${t.home}#does`, `${t.home}#data`, `${t.home}#google`, t.policy]
  const twin = t.lang === 'en' ? { en: path, pt: other } : { en: other, pt: path }
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${esc(title)}</title>
<meta name="description" content="${esc(about)}">
<link rel="canonical" href="${ORIGIN}${path}">
<link rel="alternate" hreflang="en" href="${ORIGIN}${twin.en}">
<link rel="alternate" hreflang="pt-BR" href="${ORIGIN}${twin.pt}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(about)}">
<meta property="og:url" content="${ORIGIN}${path}">
<meta property="og:image" content="${ORIGIN}/acai/img/card.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#2a1038">
<link rel="icon" href="/acai/img/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/acai/style.css">
</head>
<body>
<a class="skip" href="#main">${t.skip}</a>
<header class="top"><div class="wrap bar">
<a href="${t.home}"><img src="/acai/img/logo.svg" alt="Açaí" width="116" height="40"></a>
<nav>${t.nav.map((n, i) => `<a href="${nav[i]}">${n}</a>`).join('')}<a href="${other}" lang="${t.other.lang}" hreflang="${t.other.lang}">${t.other.name}</a></nav>
</div></header>
<main id="main">
${body}
</main>
<footer class="foot"><div class="wrap">
<div><nav><a href="${REPO}">${t.foot[0]}</a><a href="${REPO}/issues">${t.foot[1]}</a><a href="${t.policy}">${t.foot[2]}</a></nav><p class="legal">${t.legal}</p></div>
<div class="by"><span>${t.by}</span><svg viewBox="0 0 372 142" width="92" height="35" fill="currentColor" aria-hidden="true"><path d="${SIGNATURE}"/></svg><a href="https://github.com/lucas-andrade-barbosa">lucas-andrade-barbosa</a></div>
</div></footer>
</body>
</html>
`
}

const get = (t) => `<a class="get" href="${REPO}/releases/latest">${t.get}</a>`
const home = (t) => `<section class="top hero"><div class="wrap">
<div class="say"><h1>${t.slogan}</h1><p class="lead">${t.lead}</p><p>${t.intro}</p>${get(t)}<p class="small">${t.small}</p></div>
<div class="shot"><img class="fruit" src="/acai/img/fruit.svg" alt="" width="230" height="230"><img class="screen" src="/acai/img/note.webp" alt="${t.alt.hero}" width="1400" height="1089"></div>
</div></section>
<section class="does" id="does"><div class="wrap">
${t.rows.map(([img, title, text]) => `<div class="row"><div><h2>${title}</h2><p>${text}</p></div>${img === 'widget' ? `<div class="panel"><img src="/acai/img/widget.webp" alt="${t.alt.widget}" width="760" height="885" loading="lazy"></div>` : `<img class="screen" src="/acai/img/${img}.webp" alt="${t.alt[img]}" width="1400" height="1089" loading="lazy">`}</div>`).join('\n')}
</div></section>
<section class="edge" id="data"><div class="wrap">
<h2>${t.edge}</h2><p>${t.edgeText}</p>
<div class="sides">${[['stay', t.stay], ['go', t.go]].map(([name, [title, list]]) => `<div class="${name}"><h3>${title}</h3><ul>${list.map((l) => `<li>${l}</li>`).join('')}</ul></div>`).join('')}</div>
<p>${t.edgeMore[0]} <a href="${t.policy}">${t.edgeMore[1]}</a></p>
</div></section>
<section class="google" id="google"><div class="wrap">
<div><h2>${t.google}</h2>${t.googleText.map((p) => `<p>${p}</p>`).join('')}</div>
<div><div class="scroll"><table><thead><tr>${t.head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${t.scopes.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p>${t.end}</p></div>
</div></section>
<section class="install" id="install"><div class="wrap">
<h2>${t.install}</h2><ol>${t.steps.map((s) => `<li>${s}</li>`).join('')}</ol>${get(t)}
<p class="note">${t.note} <a href="${t.readme}">${t.guide}</a></p>
</div></section>`

const write = (path, text) => { mkdirSync(join(out, path, '..'), { recursive: true }); writeFileSync(join(out, path), text) }
for (const t of Object.values(TEXT)) {
  write(`${t.home}index.html`, page(t, { path: t.home, other: t.other.home, title: t.title, about: t.about, body: home(t) }))
  // the first line of the file only switches between the languages, which the page has at the top
  const policy = readFileSync(join(root, t.file), 'utf8').replace(/\r\n/g, '\n').replace(/^.*\n/, '')
  const title = /^# (.+)$/m.exec(policy)[1]
  write(`${t.policy}index.html`, page(t, { path: t.policy, other: t.other.policy, title, about: title,
    body: `<div class="wrap paper"><article>${markdown(policy, t)}<p>${t.source[0]} <a href="${REPO}/blob/main/${t.file}">${t.source[1]}</a>, ${t.source[2]}</p></article></div>` }))
}
write('index.html', `<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<title>Açaí</title>\n<link rel="canonical" href="${ORIGIN}/acai/">\n<meta http-equiv="refresh" content="0; url=/acai/">\n<p><a href="/acai/">Açaí</a></p>\n</html>\n`)
write('.nojekyll', '')
// tells Google who the site belongs to. It has to stay for as long as Google shows Açaí's name when people sign in
write('googleea93d7d88f0a2f94.html', 'google-site-verification: googleea93d7d88f0a2f94.html')
write('README.md', `# lucas-andrade-barbosa.github.io\n\nThe website of [Açaí](${REPO}), at <${ORIGIN}/acai/>.\n`)
const brand = join(root, 'design/marca')
for (const [from, to] of [
  [join(here, 'style.css'), 'style.css'], [join(here, 'img'), 'img'],
  [join(brand, 'logos/svg/acai-horizontal-cor-fundo-escuro.svg'), 'img/logo.svg'], [join(brand, 'logos/svg/acai-fruta-grande.svg'), 'img/fruit.svg'], [join(brand, 'logos/svg/acai-simbolo-pequeno-cor.svg'), 'img/icon.svg'],
  ...['inter-latin-wght-normal.woff2', 'source-serif-4-latin-wght-normal.woff2', 'OFL-Inter.txt', 'OFL-SourceSerif4.txt'].map((f) => [join(brand, 'fonte/fontes', f), `fonts/${f}`]),
]) cpSync(from, join(out, 'acai', to), { recursive: true })
console.log(`Made in ${out}`)
