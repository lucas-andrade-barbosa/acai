// Makes the website: `node site/build.mjs <new folder>`. It needs nothing installed, only the internet: the download page
// links to the files of the latest release, and asks GitHub which they are.
// The home page is written here, and the meeting on it is invented: it comes from design/launch/content.mjs and meeting.pt.mjs.
// The pictures in img/ are of the app with that same meeting, run with ACAI_FAKE=1.
// The pages that compare Açaí with other apps are in guides.mjs.
// The privacy policy and the terms come from the PRIVACY and TERMS files, so they say the same as the repository.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as en from '../design/launch/content.mjs'
import * as pt from './meeting.pt.mjs'
import { GUIDES } from './guides.mjs'

const here = import.meta.dirname, root = join(here, '..')
const out = process.argv[2] && resolve(process.argv[2])
if (!out || existsSync(out)) throw new Error('Give the path of a folder that does not exist yet')

const ORIGIN = 'https://acainotes.com.br'
const MAIL = 'help@acainotes.com.br'
const REPO = 'https://github.com/lucas-andrade-barbosa/acai'
const PLAY = 'https://play.google.com/store/apps/details?id=br.com.acai.app'
const APPSTORE = 'https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499'
const SIGNATURE = readFileSync(join(root, 'app/src/renderer/src/modules/about/signature.tsx'), 'utf8').match(/<path d="([^"]+)"/)[1]

const TEXT = {
  en: {
    key: 'en', lang: 'en', meeting: en, phone: 1849, home: '/', download: '/download/', policy: '/privacy/', terms: '/terms/', other: { lang: 'pt-BR', name: 'Português', home: '/pt/', download: '/pt/download/', policy: '/pt/privacy/', terms: '/pt/terms/' },
    files: { policy: 'PRIVACY.md', terms: 'TERMS.md' }, readme: `${REPO}#readme`,
    title: 'Açaí: AI meeting notes without a bot in the call', about: 'Açaí is a free, open source AI notetaker for Windows, with Mac and Linux in testing. It transcribes meetings on your computer, with no bot in the call, and the AI you choose writes the notes. Also on Android and iPhone.',
    skip: 'Skip to the content', menu: 'Menu', nav: ['What it does', 'Your data', 'Google Calendar', 'Privacy policy'],
    slogan: ['Do you like Açaí with granola?', 'It’s delicious.'], lead: 'AI meeting notes. No bots invited.',
    intro: 'Açaí is a free and open source notepad for meetings. It hears your microphone and your computer’s sound, turns the conversation into text on your computer, and the AI service you choose writes the notes.',
    get: 'Download Açaí', small: `Early version, for Windows. Mac and Linux are in testing. There is an <a href="${PLAY}">Android app</a> and an <a href="${APPSTORE}">iPhone app</a> too.`,
    alt: { hero: 'A meeting note in Açaí beside its transcript', chat: 'An answer in Açaí with the list of notes it came from', panel: 'The small recording window with the live transcript' },
    demo: { title: 'See where each line came from', text: 'The notes keep the time of what was said. Choose a line and find that moment in the transcript.', legend: 'Lines of the note', talk: 'Transcript', me: 'Me', made: 'The meeting is invented, to show how it works.' },
    does: {
      transcript: ['Transcribes on your computer', 'Your lines appear apart from everyone else’s while people talk. It works with Zoom, Google Meet, Microsoft Teams and others, because Açaí hears what your computer plays. Nobody extra joins the call.'],
      chat: ['Answers questions about your meetings', 'Ask about one note, a folder or everything. Each answer shows where it came from. If the AI suggests a change to a note, nothing changes until you accept it.'],
      widget: ['Stays small while you record', 'A small icon stays above your other windows. Rest the mouse on it to see the live transcript and the controls.'],
      services: ['Works with what you already use', 'Connect ChatGPT, Claude, Gemini, Ollama and others to write the notes. Send a note to Notion, Slack, Obsidian or HubSpot, with a preview before anything goes.'],
    },
    names: [['Write the notes', ['ChatGPT', 'Claude', 'Gemini', 'Ollama']], ['Receive a note', ['Notion', 'Slack', 'Obsidian', 'HubSpot']]],
    edge: 'What leaves your computer', edgeText: 'Açaí has no account of its own and we run no server that receives your data. What goes out goes straight to the services you connect.',
    stay: ['Stays on your computer', ['Notes, transcripts, people and attached files. They are not encrypted.', 'The sound of the meeting, if you transcribe on the computer. It is not kept after it becomes text, unless you turn that on.', 'The keys and sign-ins of the services you connect, encrypted by Windows or the Mac’s Keychain. On Linux, that depends on the system’s key store.']],
    go: ['Goes to the AI service you choose', ['The text of the meeting, its title and the names in it. With a service connected, this happens by itself after each recording, and you can turn it off.', 'With Ollama on your own computer, that text stays there too.']],
    edgeMore: ['The privacy policy says everything that can go out, and when.', 'Read the privacy policy'],
    google: 'What Açaí does with your Google Calendar', googleText: ['Connecting Google Calendar is optional. Açaí uses it to show your meetings, remind you when they start, name the notes and list who takes part.', 'Your events are kept on your computer. The title, the time and the names go to the AI service you connected when it writes the notes. Açaí does not sell Google data, use it for ads or use it to train AI models.'],
    head: ['What Açaí asks Google for', 'Why'],
    scopes: [['See the list of your calendars', 'So that you can choose which ones appear'], ['See your events', 'To show your meetings and prepare the notes'], ['See and edit events', 'Asked only when you want to create an event in Açaí. It changes or deletes only events created in Açaí, and only when you click']],
    end: 'You can disconnect at any time in Settings → Calendar. Açaí then deletes the events from your computer.',
    install: 'Install', steps: ['<a href="/download/">Download the file for your system</a> and open it. It is not signed, so Windows may show a warning. A Mac refuses it the first time: open System Settings → Privacy & Security and choose “Open Anyway”.', 'Follow the first steps in the app: language, sound, calendar and AI. You can skip any of them.', 'In Settings → Audio, turn on “Record with this computer” and run the test.'],
    know: 'Good to know', note: 'The Mac and Linux versions passed automatic tests, but were not tested in a whole meeting yet. Recording is still being tested and stays off until you turn it on. Transcripts and AI notes have mistakes, so check names, numbers and dates. Tell people when you record them.', guide: 'The full guide and the current limits',
    downloads: {
      title: 'Download Açaí for Windows, Mac, Linux, Android and iPhone', about: 'Every version of Açaí in one place: the installers for Windows, Mac and Linux, the Android app on Google Play and the iPhone app on the App Store. Free.',
      slogan: ['Download Açaí.', 'It’s free.'], lead: 'For calls, use the computer. For conversations in person, use the phone.',
      computer: ['On the computer', 'It hears calls in Zoom, Google Meet, Microsoft Teams and others.'], phone: ['On the phone', 'It hears the conversation around you, not the calls in other apps.'],
      stage: 'in testing', get: 'Download', scan: 'Or point the phone’s camera here',
      windows: ['Windows', 'Windows 10 or newer, 64 bit'], mac: ['Mac', 'Apple silicon (M1 or newer) and macOS 13 or newer. To hear the computer’s sound, macOS 14.2'],
      deb: ['Linux', 'Ubuntu 22.04 or Debian 12, or newer, 64 bit'], appimage: ['Other Linux', 'glibc 2.35 or newer, 64 bit. On Ubuntu 24.04 or newer, use the .deb'],
      android: ['Android', 'Android 10 or newer. To turn speech into text, Android 13'], iphone: ['iPhone', 'iOS 17 or newer'],
      version: (v) => `Version ${v} for the computer. The AI service you connect may charge you. Notes do not go from the phone to the computer.`,
      after: 'After the download',
      how: {
        windows: ['On Windows', ['Open the file you downloaded.', 'The installer is not signed, so Windows may show a warning. If you downloaded it from this page and want to go on, choose “More info” and then “Run anyway”.', 'Follow the first steps in the app.'], 'Some antivirus programs may still block the installer, because it is new and not signed.'],
        mac: ['On a Mac', ['Open the file and drag Açaí to Applications.', 'Open Açaí. The Mac refuses it the first time, because Apple has not checked the app.', 'If you want to go on, open System Settings → Privacy & Security and choose “Open Anyway”.']],
        linux: ['On Linux', (deb) => [`For the .deb, open a terminal in the folder of the file and run <code>sudo apt install ./${deb}</code>`, 'For the AppImage, allow the file to run as a program in its properties, and open it.']],
      },
      testing: 'The Mac and Linux versions passed automatic tests, but were not tested in a whole meeting yet. If something fails,', tell: 'tell us what happened',
      older: 'Older versions and the codes to check the files', all: 'Download for the computer', play: 'Android, on Google Play', apple: 'iPhone, on the App Store',
    },
    foot: ['Source code', 'Report a problem', 'Privacy policy', 'Terms of use'], by: 'Created by',
    legal: 'Free and open source, under the MIT license. Açaí is an independent project and is not affiliated with Granola or Google. This website uses no cookies and no trackers. If you change the language, your browser remembers it. GitHub hosts it and may record the addresses of visitors for security.',
    source: ['This page is also in the', 'project on GitHub', 'where its history is kept.'],
  },
  pt: {
    key: 'pt', lang: 'pt-BR', meeting: pt, phone: 1638, home: '/pt/', download: '/pt/download/', policy: '/pt/privacy/', terms: '/pt/terms/', other: { lang: 'en', name: 'English', home: '/', download: '/download/', policy: '/privacy/', terms: '/terms/' },
    files: { policy: 'PRIVACY.pt-BR.md', terms: 'TERMS.pt-BR.md' }, readme: `${REPO}/blob/main/README.pt-BR.md`,
    title: 'Açaí: notas de reunião com IA, sem robô na chamada', about: 'O Açaí é um aplicativo gratuito e de código aberto para Windows, com Mac e Linux em teste. Transcreve as reuniões no seu computador, sem robô na chamada, e a IA que você escolher escreve as notas. Também no Android e no iPhone.',
    skip: 'Ir para o conteúdo', menu: 'Menu', nav: ['O que ele faz', 'Seus dados', 'Google Agenda', 'Política de privacidade'],
    slogan: ['Você gosta de açaí com granola?', 'É uma delícia.'], lead: 'Notas de reunião com IA, sem robô na chamada.',
    intro: 'O Açaí é um bloco de notas para reuniões, gratuito e de código aberto. Ele ouve o seu microfone e o som do computador, transforma a conversa em texto no seu computador, e o serviço de IA que você escolher escreve as notas.',
    get: 'Baixar o Açaí', small: `Uma das primeiras versões, para Windows. Mac e Linux estão em teste. Também há um <a href="${PLAY}">aplicativo para Android</a> e um <a href="${APPSTORE}">para iPhone</a>.`,
    alt: { hero: 'Uma nota de reunião no Açaí ao lado da transcrição', chat: 'Uma resposta no Açaí com a lista das notas de onde ela veio', panel: 'A janelinha de gravação com a transcrição ao vivo' },
    demo: { title: 'Veja de onde saiu cada frase', text: 'As notas guardam a hora do que foi dito. Escolha uma frase e encontre aquele momento na transcrição.', legend: 'Frases da nota', talk: 'Transcrição', me: 'Eu', made: 'A reunião é inventada, para mostrar como funciona.' },
    does: {
      transcript: ['Transcreve no seu computador', 'As suas falas aparecem separadas das dos outros enquanto as pessoas conversam. Funciona com Zoom, Google Meet, Microsoft Teams e outros, porque o Açaí ouve o que o seu computador toca. Ninguém a mais entra na chamada.'],
      chat: ['Responde perguntas sobre as suas reuniões', 'Pergunte sobre uma nota, uma pasta ou tudo. Cada resposta mostra de onde saiu. Se a IA sugerir uma mudança em uma nota, nada muda antes de você aceitar.'],
      widget: ['Fica pequeno enquanto você grava', 'Um ícone pequeno fica sobre as outras janelas. Passe o mouse nele para ver a transcrição ao vivo e os controles.'],
      services: ['Funciona com o que você já usa', 'Conecte ChatGPT, Claude, Gemini, Ollama e outros para escrever as notas. Envie uma nota para o Notion, Slack, Obsidian ou HubSpot, com uma prévia antes de qualquer envio.'],
    },
    names: [['Escrevem as notas', ['ChatGPT', 'Claude', 'Gemini', 'Ollama']], ['Recebem uma nota', ['Notion', 'Slack', 'Obsidian', 'HubSpot']]],
    edge: 'O que sai do seu computador', edgeText: 'O Açaí não tem conta própria, e nós não temos nenhum servidor que receba os seus dados. O que sai vai direto para os serviços que você conecta.',
    stay: ['Fica no seu computador', ['Notas, transcrições, pessoas e anexos. Eles não são criptografados.', 'O som da reunião, se você transcreve no computador. Ele não é guardado depois de virar texto, a não ser que você ligue isso.', 'As chaves e os acessos dos serviços que você conecta, criptografados pelo Windows ou pelas Chaves do Mac. No Linux, depende do cofre de chaves do sistema.']],
    go: ['Vai para o serviço de IA que você escolher', ['O texto da reunião, o título e os nomes que aparecem nela. Com um serviço conectado, isso acontece sozinho depois de cada gravação, e dá para desligar.', 'Com o Ollama no seu próprio computador, esse texto também fica nele.']],
    edgeMore: ['A política de privacidade diz tudo o que pode sair, e quando.', 'Ler a política de privacidade'],
    google: 'O que o Açaí faz com o seu Google Agenda', googleText: ['Conectar o Google Agenda é opcional. O Açaí usa a agenda para mostrar as suas reuniões, avisar quando começam, dar nome às notas e listar quem participa.', 'Os eventos ficam no seu computador. O título, o horário e os nomes vão para o serviço de IA que você conectou quando ele escreve as notas. O Açaí não vende dados do Google, não os usa para anúncios e não os usa para treinar modelos de IA.'],
    head: ['O que o Açaí pede ao Google', 'Para quê'],
    scopes: [['Ver a lista das suas agendas', 'Para você escolher quais aparecem'], ['Ver os seus eventos', 'Para mostrar as suas reuniões e preparar as notas'], ['Ver e editar eventos', 'Só é pedida quando você quer criar um evento no Açaí. Ele só muda ou apaga eventos criados no Açaí, e só quando você clica']],
    end: 'Você pode desconectar quando quiser em Configurações → Calendário. O Açaí então apaga os eventos do seu computador.',
    install: 'Instalar', steps: ['<a href="/pt/download/">Baixe o arquivo do seu sistema</a> e abra. Ele não é assinado, então o Windows pode mostrar um aviso. O Mac recusa na primeira vez: abra Ajustes do Sistema → Privacidade e Segurança e escolha “Abrir Mesmo Assim”.', 'Siga os primeiros passos no aplicativo: idioma, som, agenda e IA. Dá para pular qualquer um.', 'Em Configurações → Áudio, ligue “Gravar com este computador” e faça o teste.'],
    know: 'Bom saber', note: 'As versões para Mac e Linux passaram por testes automáticos, mas ainda não foram testadas em uma reunião inteira. A gravação ainda está em teste e vem desligada até você ligar. Transcrições e notas da IA têm erros, então confira nomes, números e datas. Avise as pessoas quando for gravar.', guide: 'O guia completo e os limites de hoje',
    downloads: {
      title: 'Baixar o Açaí para Windows, Mac, Linux, Android e iPhone', about: 'Todas as versões do Açaí em um só lugar: os instaladores para Windows, Mac e Linux, o aplicativo para Android no Google Play e o de iPhone na App Store. De graça.',
      slogan: ['Baixe o Açaí.', 'É de graça.'], lead: 'Para chamadas, use o computador. Para conversas presenciais, use o celular.',
      computer: ['No computador', 'Ele ouve as chamadas do Zoom, Google Meet, Microsoft Teams e outros.'], phone: ['No celular', 'Ele ouve a conversa ao seu redor, e não as chamadas de outros aplicativos.'],
      stage: 'em teste', get: 'Baixar', scan: 'Ou aponte a câmera do celular para cá',
      windows: ['Windows', 'Windows 10 ou mais novo, de 64 bits'], mac: ['Mac', 'Chip da Apple (M1 ou mais novo) e macOS 13 ou mais novo. Para ouvir o som do computador, macOS 14.2'],
      deb: ['Linux', 'Ubuntu 22.04 ou Debian 12, ou mais novo, de 64 bits'], appimage: ['Outro Linux', 'glibc 2.35 ou mais nova, de 64 bits. No Ubuntu 24.04 ou mais novo, use o .deb'],
      android: ['Android', 'Android 10 ou mais novo. Para a fala virar texto, Android 13'], iphone: ['iPhone', 'iOS 17 ou mais novo'],
      version: (v) => `Versão ${v} para o computador. O serviço de IA que você conectar pode cobrar. As notas não passam do celular para o computador.`,
      after: 'Depois de baixar',
      how: {
        windows: ['No Windows', ['Abra o arquivo que você baixou.', 'O instalador não é assinado, então o Windows pode mostrar um aviso. Se você baixou nesta página e quer continuar, escolha “Mais informações” e depois “Executar assim mesmo”.', 'Siga os primeiros passos no aplicativo.'], 'Alguns antivírus ainda podem bloquear o instalador, porque ele é novo e não é assinado.'],
        mac: ['No Mac', ['Abra o arquivo e arraste o Açaí para Aplicativos.', 'Abra o Açaí. O Mac recusa na primeira vez, porque a Apple não verificou o aplicativo.', 'Se quiser continuar, abra Ajustes do Sistema → Privacidade e Segurança e escolha “Abrir Mesmo Assim”.']],
        linux: ['No Linux', (deb) => [`Para o .deb, abra um terminal na pasta do arquivo e rode <code>sudo apt install ./${deb}</code>`, 'Para o AppImage, permita nas propriedades do arquivo que ele rode como programa, e abra.']],
      },
      testing: 'As versões para Mac e Linux passaram por testes automáticos, mas ainda não foram testadas em uma reunião inteira. Se algo falhar,', tell: 'conte o que aconteceu',
      older: 'Versões anteriores e os códigos para conferir os arquivos', all: 'Baixar para o computador', play: 'Android, no Google Play', apple: 'iPhone, na App Store',
    },
    foot: ['Código-fonte', 'Contar um problema', 'Política de privacidade', 'Termos de uso'], by: 'Criado por',
    legal: 'Gratuito e de código aberto, com licença MIT. O Açaí é um projeto independente e não é ligado ao Granola nem ao Google. Este site não usa cookies nem rastreadores. Se você troca o idioma, o seu navegador guarda a escolha. O GitHub hospeda as páginas e pode registrar o endereço de quem visita, por segurança.',
    source: ['Esta página também está no', 'projeto no GitHub', 'onde fica o histórico dela.'],
  },
}

/** the files of the latest release, as GitHub names them. A token, when there is one, only avoids the limit of questions per hour */
const RELEASE = await fetch(`https://api.github.com/repos/${REPO.split('.com/')[1]}/releases/latest`, { headers: process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {} }).then((r) => {
  if (!r.ok) throw new Error(`GitHub did not say which release is the latest: ${r.status}`)
  return r.json()
})
const FILES = Object.fromEntries(Object.entries({ windows: /^Acai-windows-x64-.+\.exe$/, mac: /^Acai-mac-arm64-.+\.dmg$/, deb: /^Acai-linux-x64-.+\.deb$/, appimage: /^Acai-linux-x64-.+\.AppImage$/ }).map(([system, name]) => {
  const file = RELEASE.assets.find((a) => name.test(a.name))
  if (!file) throw new Error(`The release ${RELEASE.tag_name} has no file for ${system}`)
  return [system, { name: file.name, url: file.browser_download_url, about: `.${file.name.split('.').pop()}, ${Math.round(file.size / 1e6)} MB` }]
}))

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** the pages of this website that a text links to. They are checked at the end */
const inside = new Set()
/** The little of Markdown that the policy, the terms and the guides use. Anything else stops the build, so that nothing comes out wrong in silence. */
function markdown(text, t) {
  const link = (to) => {
    if (/^https:\/\//.test(to) || to === `mailto:${MAIL}`) return to
    if (to.startsWith('/')) { inside.add(to.split('#')[0]); return to }
    const [file, hash] = to.split('#')
    const here = Object.keys(t.files).find((k) => t.files[k] === file)
    if (here && !hash) return t[here]
    if (!existsSync(join(root, file))) throw new Error(`The page links to ${to}, which does not exist`)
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
    if (/^[<>|#]|^\s|^```|^!\[/.test(block)) throw new Error(`The text has something this page cannot show: ${block.slice(0, 60)}`)
    return `<p>${inline(lines.join(' '))}</p>`
  }).join('\n')
}

function page(t, { path, title, about, other, body, script }) {
  const nav = [`${t.home}#does`, `${t.home}#data`, `${t.home}#google`, t.policy]
  const twin = t.lang === 'en' ? { en: path, pt: other } : { en: other, pt: path }
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${esc(title)}</title>
<meta name="description" content="${esc(about)}">
<link rel="canonical" href="${ORIGIN}${path}">
<link rel="alternate" hreflang="en" href="${ORIGIN}${twin.en}">
<link rel="alternate" hreflang="pt-BR" href="${ORIGIN}${twin.pt}">
<link rel="alternate" hreflang="x-default" href="${ORIGIN}${twin.en}">
<script src="/language.js?${VERSION}"></script>
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(about)}">
<meta property="og:url" content="${ORIGIN}${path}">
<meta property="og:image" content="${ORIGIN}/img/card.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#faf8fb">
<script src="/theme.js?${VERSION}"></script>
<link rel="icon" href="/img/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css?${VERSION}">
<script src="/menu.js" defer></script>${script ? `\n<script src="/${script}?${VERSION}" defer></script>` : ''}
</head>
<body>
<a class="skip" href="#main">${t.skip}</a>
<header class="head"><div class="wrap">
<a class="logo" href="${t.home}"><picture><source media="not all" data-dark="all" srcset="/img/logo-dark.svg"><img src="/img/logo-light.svg" alt="Açaí" width="103" height="40"></picture></a>
<button class="open" type="button" popovertarget="menu">${t.menu}</button>
<nav id="menu" popover>${t.nav.map((n, i) => `<a href="${nav[i]}">${n}</a>`).join('')}<a href="${other}" lang="${t.other.lang}" hreflang="${t.other.lang}">${t.other.name}</a><a class="get" href="${t.download}">${t.get}</a></nav>
</div></header>
<main id="main">
${body}
</main>
<footer class="foot"><img class="fruit" src="/img/fruit-large.svg" alt="" width="100" height="100" loading="lazy"><div class="wrap">
<img class="sign" src="/img/logo-dark.svg" alt="Açaí" width="129" height="50" loading="lazy">
<div class="apps"><a href="${t.download}">${t.downloads.all}</a><a href="${PLAY}">${t.downloads.play}</a><a href="${APPSTORE}">${t.downloads.apple}</a></div>
<nav><a href="${REPO}">${t.foot[0]}</a><a href="${REPO}/issues">${t.foot[1]}</a><a href="${t.policy}">${t.foot[2]}</a><a href="${t.terms}">${t.foot[3]}</a>${GUIDES.map((g) => `<a href="${g[t.key].path}">${g[t.key].short}</a>`).join('')}<a href="mailto:${MAIL}">${MAIL}</a></nav>
<p class="legal">${t.legal}</p>
<div class="by"><span>${t.by}</span><svg viewBox="0 0 372 142" width="92" height="35" fill="currentColor" aria-hidden="true"><path d="${SIGNATURE}"/></svg><a href="https://github.com/lucas-andrade-barbosa">lucas-andrade-barbosa</a></div>
</div></footer>
</body>
</html>
`
}

const get = (t) => `<a class="get" href="${t.download}">${t.get}</a>`
const PHONE = '(max-width: 860px)'
/** A picture of the app and, when `phone` has its size, another one for narrow screens. The dark ones wait for theme.js, which gives them the media in `data-dark`. */
const picture = (t, name, alt, size, { phone, frame, first } = {}) => {
  const at = `/img/${t.lang.slice(0, 2)}/${name}`
  const source = (media, file, [w, h]) => `<source ${media} srcset="${file}.webp" width="${w}" height="${h}">`
  const dark = (media, file, box) => source(`media="not all" data-dark="${media}"`, `${file}-dark`, box)
  return `<picture${frame ? ' class="window"' : ''}>${phone ? dark(PHONE, `${at}-phone`, phone) : ''}${dark('all', at, size)}${phone ? source(`media="${PHONE}"`, `${at}-phone`, phone) : ''}<img src="${at}.webp" alt="${esc(alt)}" width="${size[0]}" height="${size[1]}" ${first ? 'fetchpriority="high"' : 'loading="lazy"'}></picture>`
}
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** The note beside what was said. Choosing a line of the note marks the lines of the conversation it came from; `marks` has the rules that do it. */
function demo(t) {
  const { NOTE, TALK } = t.meeting
  let k = 0
  const note = NOTE.ai.map(([kind, words, from]) => kind === 'h' ? `<h4>${esc(words)}</h4>` : `<label class="${kind}"><input type="radio" name="line" id="line-${k}"${k++ ? '' : ' checked'}><span><span class="mark">${esc(words)}</span> ${from.map((n) => `<small>${clock(TALK[n][1])}</small>`).join(' ')}</span></label>`).join('\n')
  const talk = TALK.map(([who, at, words], n) => `<li class="said-${n}${who ? '' : ' me'}"><b>${who ?? t.demo.me}</b> <small>${clock(at)}</small><p><span class="mark">${esc(words)}</span></p></li>`).join('\n')
  return `<div class="demo">
<fieldset class="sheet"><legend>${t.demo.legend}</legend><h3>${esc(NOTE.title)}</h3>
${note}</fieldset>
<div class="talk"><h3>${t.demo.talk}</h3><ol aria-live="polite">
${talk}
</ol></div>
</div>`
}
const chosen = en.NOTE.ai.filter(([kind]) => kind !== 'h').map(([, , from], k) => from.map((n) => `.demo:has(#line-${k}:checked) .said-${n}`))
const marks = `\n/* which lines were said for each line of the note */\n${chosen.flat().map((c) => `${c} .mark`).join(',\n')} { background-size: 100% 100%; color: #231d29 }\n@media (max-width: 860px) {\n${chosen.flat().join(',\n')} { display: block }\n}\n`
if (JSON.stringify(en.NOTE.ai.map((l) => l[2])) !== JSON.stringify(pt.NOTE.ai.map((l) => l[2])) || en.TALK.some((l, n) => l[1] !== pt.TALK[n][1])) throw new Error('meeting.pt.mjs is not the same meeting as design/launch/content.mjs')

const STYLE = ['style.css', 'dark.css'].map((file) => readFileSync(join(here, file), 'utf8')).join(marks)
/** changes with the styles, so that a browser never shows a new page with the old ones */
const VERSION = createHash('sha256').update(STYLE + ['theme.js', 'language.js', 'download.js'].map((file) => readFileSync(join(here, file), 'utf8')).join('')).digest('hex').slice(0, 8)

/** The edge of the shadow in the brand's fruit. What is on its dark side stays on the computer. */
const EDGE = 'M54 31.3C59 40 69.5 40.5 74 48.5C79.5 58.5 73.5 72 61 81C50.5 88.5 38 92 25.089 89.465'
const curve = (name, box, turn) => `<svg class="${name}" viewBox="${box}" preserveAspectRatio="none" aria-hidden="true"><g transform="${turn}"><path fill="#4d1f66" d="${EDGE}L-90 89V31Z"/><path fill="#6d2e8c" d="M25.089 89.465C41 87 54 78.5 62.5 67.5C70 57.5 70.5 49.5 65.5 45C61.5 41.5 57 39.5 54 31.3L-90 31V89Z"/></g></svg>`

/** Between two sections: the same edge lying down as a hill, with the fruit resting on it. The fruit's place is a share of the picture, so it stays on the line in any width. */
const hill = `<div class="hill" aria-hidden="true"><svg viewBox="0 0 1000 100" preserveAspectRatio="none"><path class="far" d="M0 78C150 20 330 4 520 30C700 55 850 62 1000 22V101H0Z"/><path class="near" d="M0 92C180 84 330 50 520 46C720 42 860 86 1000 70V101H0Z"/></svg><img src="/img/fruit.svg" alt="" width="72" height="72" loading="lazy"></div>`

/** every version in short, each with its own link. What each one needs is on the download page */
const list = (t) => {
  const d = t.downloads
  const line = ([name], stage, links) => `<li><strong>${name}</strong>${stage ? ` <span>${stage}</span>` : ''}<div>${links.map(([to, label]) => `<a href="${to}" aria-label="${name}, ${label}">${label}</a>`).join(' ')}</div></li>`
  const file = (kind) => [FILES[kind].url, `.${FILES[kind].name.split('.').pop()}`]
  return [line(d.windows, '', [file('windows')]), line(d.mac, d.stage, [file('mac')]), line(d.deb, d.stage, [file('deb'), file('appimage')]), line(d.android, '', [[PLAY, 'Google Play']]), line(d.iphone, '', [[APPSTORE, 'App Store']])].join('')
}

const home = (t) => `<section class="hero"><div class="wrap">
<div class="say"><h1>${t.slogan[0]} <br><span class="mark">${t.slogan[1]}</span></h1><p class="lead">${t.lead}</p><p>${t.intro}</p>${get(t)}<p class="small">${t.small}</p></div>
${picture(t, 'note', t.alt.hero, [2000, 1288], { phone: [900, 1309], frame: true, first: true })}
</div></section>
<section class="source" id="does"><div class="wrap">
<div class="open"><h2>${t.demo.title}</h2><p>${t.demo.text}</p></div>
${demo(t)}
<p class="made">${t.demo.made}</p>
</div></section>
<section class="live"><div class="wrap">
${picture(t, 'panel', t.alt.panel, [760, 885])}
${[t.does.transcript, t.does.widget].map(([title, text]) => `<div><h2>${title}</h2><p>${text}</p></div>`).join('')}
</div></section>
<section class="ask"><div class="wrap">
${picture(t, 'chat', t.alt.chat, [1700, 1320], { phone: [900, t.phone], frame: true })}
<div><h2>${t.does.chat[0]}</h2><p>${t.does.chat[1]}</p></div>
</div></section>
<section class="with"><div class="wrap">
<div><h2>${t.does.services[0]}</h2><p>${t.does.services[1]}</p></div>
${t.names.map(([title, list]) => `<div><h3>${title}</h3><ul>${list.map((l) => `<li>${l}</li>`).join('')}</ul></div>`).join('')}
</div></section>
<section class="edge" id="data">${curve('side', '-152 43 140 23', 'scale(-1 1)')}<div class="wrap">
<div class="stay"><h2>${t.edge}</h2><p>${t.edgeText}</p><h3>${t.stay[0]}</h3><ul>${t.stay[1].map((l) => `<li>${l}</li>`).join('')}</ul></div>
${curve('across', '43 -79 28 23', 'rotate(-90)')}
<div class="go"><h3>${t.go[0]}</h3><ul>${t.go[1].map((l) => `<li>${l}</li>`).join('')}</ul><p>${t.edgeMore[0]} <a href="${t.policy}">${t.edgeMore[1]}</a></p></div>
</div></section>
<section class="google" id="google"><div class="wrap">
<div><h2>${t.google}</h2>${t.googleText.map((p) => `<p>${p}</p>`).join('')}</div>
<div><table><thead><tr>${t.head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${t.scopes.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table><p>${t.end}</p></div>
</div></section>
${hill}
<section class="install" id="install"><div class="wrap">
<div><h2>${t.install}</h2>${get(t)}<ul class="list">${list(t)}</ul></div>
<div><ol>${t.steps.map((s) => `<li><p>${s}</p></li>`).join('')}</ol>
<div class="know"><h3>${t.know}</h3><p>${t.note} <a href="${t.readme}">${t.guide}</a></p></div></div>
</div></section>`

/** Every version in one block: the computer's on one side, the phone's on the other. Windows comes forward until download.js knows the visitor's system. */
function download(t) {
  const d = t.downloads
  const row = (system, [name, need], stage, link) => `<li class="system${system === 'windows' ? ' yours' : ''}" data-system="${system}"><div><h3>${name}${stage ? ` <span>${stage}</span>` : ''}</h3><p>${need}</p></div>${link}</li>`
  const file = (kind, system, stage, how = system) => row(system, d[kind], stage, `<a class="get" href="${FILES[kind].url}" data-steps="${how}" aria-label="${d.get} ${d[kind][0]}, ${FILES[kind].about}">${d.get} <small>${FILES[kind].about}</small></a>`)
  const store = (system, name, url) => row(system, d[system], '', `<a class="get" href="${url}">${name}</a>`)
  const items = (list) => list.map((l) => `<li>${l}</li>`).join('')
  // on Linux they are not steps, but one way for each file
  const steps = Object.entries(d.how).map(([system, [title, list, warning]]) => `<div class="how" id="${system}"><h3><span class="mark">${title}</span></h3>${typeof list === 'function' ? `<ul>${items(list(FILES.deb.name))}</ul>` : `<ol>${items(list)}</ol>`}${warning ? `<p class="small">${warning}</p>` : ''}</div>`).join('\n')
  return `<section class="download"><div class="wrap">
<h1>${d.slogan[0]} <span class="mark">${d.slogan[1]}</span></h1><p class="lead">${d.lead}</p>
<div class="systems">
<div class="computer"><h2>${d.computer[0]}</h2><p>${d.computer[1]}</p><ul>
${file('windows', 'windows')}
${file('mac', 'mac', d.stage)}
${file('deb', 'linux', d.stage)}
${file('appimage', 'linux-other', d.stage, 'linux')}
</ul></div>
<div class="phone"><h2>${d.phone[0]}</h2><p>${d.phone[1]}</p><ul>
${store('android', 'Google Play', PLAY)}
${store('iphone', 'App Store', APPSTORE)}
</ul><div class="scan"><p>${d.scan}</p>${['android', 'iphone'].map((s) => `<figure><img src="/img/qr-${s}.svg" alt="" width="132" height="132"><figcaption>${d[s][0]}</figcaption></figure>`).join('')}</div></div>
</div>
<p class="small">${d.version(RELEASE.tag_name.replace(/^v/, ''))}</p>
</div></section>
<section class="after"><div class="wrap"><h2>${d.after}</h2>
<div class="hows">
${steps}
</div>
<p>${d.testing} <a href="${REPO}/issues">${d.tell}</a>.</p>
<p><a href="${REPO}/releases">${d.older}</a></p>
</div></section>`
}

const made = []
const write = (path, text) => { mkdirSync(join(out, path, '..'), { recursive: true }); writeFileSync(join(out, path), text) }
for (const t of Object.values(TEXT)) {
  made.push([t.home, t.other.home])
  write(`${t.home}index.html`, page(t, { path: t.home, other: t.other.home, title: t.title, about: t.about, body: home(t) }))
  made.push([t.download, t.other.download])
  write(`${t.download}index.html`, page(t, { path: t.download, other: t.other.download, title: t.downloads.title, about: t.downloads.about, body: download(t), script: 'download.js' }))
  for (const [name, file] of Object.entries(t.files)) {
    // the first line of the file only switches between the languages, which the page has at the top
    const text = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n').replace(/^.*\n/, '')
    const title = /^# (.+)$/m.exec(text)[1]
    made.push([t[name], t.other[name]])
    write(`${t[name]}index.html`, page(t, { path: t[name], other: t.other[name], title, about: title,
      body: `<div class="wrap paper"><article>${markdown(text, t)}<p>${t.source[0]} <a href="${REPO}/blob/main/${file}">${t.source[1]}</a>, ${t.source[2]}</p></article></div>` }))
  }
}
for (const g of GUIDES) for (const t of Object.values(TEXT)) {
  const { path, title, about, text } = g[t.key], other = g[t.key === 'en' ? 'pt' : 'en'].path
  made.push([path, other])
  write(`${path}index.html`, page(t, { path, other, title, about, body: `<div class="wrap paper guide"><article>${markdown(text, t)}\n<p>${get(t)}</p><p class="small">${t.small}</p></article></div>` }))
}
for (const to of inside) if (!made.some(([path]) => path === to)) throw new Error(`A page links to ${to}, which does not exist`)
// tells search engines which pages there are, each with its twin in the other language
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${made.map(([path, other]) => {
    const [en, pt] = path.startsWith('/pt/') ? [other, path] : [path, other]
    return `<url><loc>${ORIGIN}${path}</loc><xhtml:link rel="alternate" hreflang="en" href="${ORIGIN}${en}"/><xhtml:link rel="alternate" hreflang="pt-BR" href="${ORIGIN}${pt}"/></url>`
  }).join('\n')}
</urlset>
`)
write('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`)
// tells Google who the site belongs to. It has to stay for as long as Google shows Açaí's name when people sign in
write('googleea93d7d88f0a2f94.html', 'google-site-verification: googleea93d7d88f0a2f94.html')
// tells who finds a security problem where to report it (RFC 9116). The date has to be less than a year ahead, so publish the site again before it passes
write('.well-known/security.txt', `Contact: ${REPO}/security/advisories/new
Contact: mailto:${MAIL}
Expires: ${new Date(Date.now() + 360 * 864e5).toISOString().slice(0, 10)}T00:00:00Z
Preferred-Languages: pt, en
Canonical: ${ORIGIN}/.well-known/security.txt
Policy: ${REPO}/blob/main/SECURITY.md
`)
const brand = join(root, 'design/marca')
for (const [from, to] of [
  [join(here, 'menu.js'), 'menu.js'], [join(here, 'theme.js'), 'theme.js'], [join(here, 'language.js'), 'language.js'], [join(here, 'download.js'), 'download.js'], [join(here, 'img'), 'img'], [join(brand, 'logos/svg/acai-horizontal-cor.svg'), 'img/logo-light.svg'], [join(brand, 'logos/svg/acai-fruta-grande.svg'), 'img/fruit-large.svg'], [join(brand, 'logos/svg/acai-simbolo-cor.svg'), 'img/fruit.svg'], [join(brand, 'logos/svg/acai-horizontal-cor-fundo-escuro.svg'), 'img/logo-dark.svg'], [join(brand, 'logos/svg/acai-simbolo-pequeno-cor.svg'), 'img/icon.svg'],
  ...['inter-latin-wght-normal.woff2', 'source-serif-4-latin-wght-normal.woff2', 'OFL-Inter.txt', 'OFL-SourceSerif4.txt'].map((f) => [join(brand, 'fonte/fontes', f), `fonts/${f}`]),
]) cpSync(from, join(out, to), { recursive: true })
write('style.css', STYLE)
console.log(`Made in ${out}`)
