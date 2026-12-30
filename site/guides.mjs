// The pages that help people choose: Açaí beside other apps, and how to transcribe a meeting without a bot.
// What they say about Granola and Meetily was read on their own websites on the date in CHECKED. Read them again before changing it.
// The texts use the little of Markdown that build.mjs knows. What they say about Açaí has to match the README.
const CHECKED = { en: 'December 26, 2026', pt: '26 de dezembro de 2026' }

export const GUIDES = [
  {
    en: {
      path: '/granola-alternative/', short: 'Açaí and Granola',
      title: 'Free, open source Granola alternative: Açaí',
      about: 'Açaí and Granola side by side: price, where the meeting is transcribed, where notes are kept, which AI writes them, and when Granola is the better choice.',
      text: `# A free, open source alternative to Granola

Granola and Açaí start from the same idea: you take notes in a meeting, the app hears the sound of your computer, and an AI completes the notes. Neither of them sends a bot to the call.

The difference is where things happen. Granola transcribes in the cloud and keeps your notes on its servers. Açaí transcribes on your computer, keeps the notes there, and lets you choose the AI that writes them.

## Side by side

| | Açaí | Granola |
| --- | --- | --- |
| Price | Free. The AI service you connect may charge you | Free plan with 30 days of meeting history. Business costs US$14 per person each month |
| Code | Open, MIT license | We found no open source version |
| Bot in the call | No | No |
| Transcription | On your computer, or an online service you choose | In the cloud |
| Where notes are kept | On your computer, not encrypted | On servers in the United States, encrypted, with a copy on your device |
| Who writes the notes | The AI you connect: ChatGPT, Claude, Gemini, Ollama and others | The AI that Granola provides. You cannot bring your own model |
| Account | None for Açaí | Google or Microsoft sign-in |
| Computers | Windows. Mac and Linux are in testing | Mac and Windows |
| Phones | [Android](https://play.google.com/store/apps/details?id=br.com.acai.app), and [iPhone](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499). Its code is not published | iPhone and Android |
| Language of the app | English and Brazilian Portuguese | English. It transcribes Portuguese too |

We read Granola’s side on its [pricing](https://www.granola.ai/pricing), [security](https://www.granola.ai/security) and [help](https://docs.granola.ai/help-center/taking-notes/transcription) pages on ${CHECKED.en}. Prices and plans change, so check them there.

## When Granola is the better choice

- You want the same notes on your phone and on your computer.
- You want something ready to use, with nothing to connect.
- Your company asks for a supplier with a security certificate and a contract.
- You use a Mac every day and cannot deal with a version that is still in testing.

## When Açaí makes more sense

- You do not want the sound of your meetings to leave your computer.
- You already pay for ChatGPT or Claude, or run Ollama, and want to use it for your notes.
- You want to keep old notes without a monthly plan.
- You want to read the code, or change it.

## What Açaí still does not do well

This is an early version. The Windows installer is not signed, so Windows may show a warning. Recording is still being tested and stays off until you turn it on. Notes do not sync between computers, nor between the phone and the computer. On your computer, the transcript separates you from everyone else, but it does not tell the others apart.

If you connect an online AI, the text of the meeting goes to that service. With Ollama on your own computer, it stays there. The [privacy policy](/privacy/) says everything that can go out.

## Can I bring my notes from Granola?

Yes, with a personal key from Granola. Its documentation says the key needs a Business or Enterprise plan. This import was tested only with a stand-in built from Granola’s documentation, so keep your notes there until you check the result. See [how the import works](docs/connectors/granola-import.md).

## Other pages

- [Açaí and Meetily side by side](/acai-vs-meetily/)
- [How to transcribe a meeting without a bot](/transcribe-meetings-without-a-bot/)

Açaí is an independent project and is not affiliated with Granola. The Granola name belongs to its owner.`,
    },
    pt: {
      path: '/pt/alternativa-ao-granola/', short: 'Açaí e Granola',
      title: 'Alternativa gratuita ao Granola, em português: Açaí',
      about: 'Açaí e Granola lado a lado: preço, onde a reunião é transcrita, onde as notas ficam, qual IA escreve e quando o Granola é a melhor escolha.',
      text: `# Uma alternativa ao Granola gratuita e em português

O Granola e o Açaí partem da mesma ideia: você anota durante a reunião, o aplicativo ouve o som do computador e uma IA completa as notas. Nenhum dos dois coloca um robô na chamada.

A diferença é onde as coisas acontecem. O Granola transcreve na nuvem e guarda as notas nos servidores dele. O Açaí transcreve no seu computador, guarda as notas nele e deixa você escolher a IA que escreve.

## Lado a lado

| | Açaí | Granola |
| --- | --- | --- |
| Preço | Gratuito. O serviço de IA que você conecta pode cobrar | Plano gratuito com 30 dias de histórico. O Business custa US$ 14 por pessoa ao mês |
| Código | Aberto, com licença MIT | Não encontramos versão de código aberto |
| Robô na chamada | Não | Não |
| Transcrição | No seu computador, ou em um serviço online que você escolher | Na nuvem |
| Onde as notas ficam | No seu computador, sem criptografia | Em servidores nos Estados Unidos, com criptografia, e uma cópia no aparelho |
| Quem escreve as notas | A IA que você conecta: ChatGPT, Claude, Gemini, Ollama e outras | A IA que o Granola oferece. Não dá para usar um modelo seu |
| Conta | Nenhuma no Açaí | Entrada com Google ou Microsoft |
| Computador | Windows. Mac e Linux estão em teste | Mac e Windows |
| Celular | [Android](https://play.google.com/store/apps/details?id=br.com.acai.app), e [iPhone](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499). O código dele não está publicado | iPhone e Android |
| Idioma do aplicativo | Português do Brasil e inglês | Inglês. Ele também transcreve português |

Lemos o lado do Granola nas páginas de [preços](https://www.granola.ai/pricing), [segurança](https://www.granola.ai/security) e [ajuda](https://docs.granola.ai/help-center/taking-notes/transcription) dele em ${CHECKED.pt}. Preços e planos mudam, então confira por lá.

## Quando o Granola é a melhor escolha

- Você quer as mesmas notas no celular e no computador.
- Você quer algo pronto, sem conectar nada.
- A sua empresa exige um fornecedor com certificado de segurança e contrato.
- Você usa Mac todos os dias e não pode depender de uma versão em teste.

## Quando o Açaí faz mais sentido

- Você não quer que o som das reuniões saia do seu computador.
- Você já paga o ChatGPT ou o Claude, ou usa o Ollama, e quer aproveitar isso nas notas.
- Você quer guardar notas antigas sem pagar um plano por mês.
- Você quer um aplicativo com menus em português.

## O que o Açaí ainda não faz bem

Esta é uma das primeiras versões. O instalador do Windows não é assinado, então o Windows pode mostrar um aviso. A gravação ainda está em teste e vem desligada até você ligar. As notas não passam sozinhas de um computador para outro, nem do celular para o computador. No seu computador, a transcrição separa você dos outros, mas não diferencia os outros entre si.

Se você conectar uma IA online, o texto da reunião vai para esse serviço. Com o Ollama no seu próprio computador, ele fica nele. A [política de privacidade](/pt/privacy/) diz tudo o que pode sair.

## Dá para trazer as minhas notas do Granola?

Dá, com uma chave pessoal do Granola. A documentação dele diz que a chave precisa do plano Business ou Enterprise. Essa importação só foi testada com uma imitação feita a partir da documentação do Granola, então mantenha as notas lá até conferir o resultado. Veja [como a importação funciona](docs/connectors/granola-import.md), em inglês.

## Outras páginas

- [Açaí e Meetily lado a lado](/pt/acai-ou-meetily/)
- [Como transcrever uma reunião sem robô](/pt/transcrever-reuniao-sem-robo/)

O Açaí é um projeto independente e não é ligado ao Granola. O nome Granola pertence ao dono dele.`,
    },
  },
  {
    en: {
      path: '/acai-vs-meetily/', short: 'Açaí and Meetily',
      title: 'Açaí vs Meetily: two open source AI notetakers compared',
      about: 'Açaí and Meetily both transcribe meetings on your computer, without a bot. See what each one gives for free, what Meetily PRO adds and which one fits you.',
      text: `# Açaí and Meetily side by side

Both are open source, both transcribe on your computer, and neither sends a bot to the call. If that is all you need, either one will do.

They differ in what comes for free. Meetily has a free Community edition and a paid one, PRO. Açaí has one version, with everything in it.

## Side by side

| | Açaí | Meetily |
| --- | --- | --- |
| Price | Free | Community is free. PRO costs US$10 per person each month, billed yearly |
| Code | MIT license | Community has the MIT license. PRO is a separate product |
| Transcription on your computer | Yes, with Whisper | Yes, with Whisper or Parakeet |
| Who writes the notes | ChatGPT, Claude, Gemini, OpenRouter, Ollama and others | Ollama, Claude, Groq, OpenRouter, OpenAI and compatible services |
| Computers | Windows. Mac and Linux are in testing | Windows, Mac with Apple silicon, and Linux. PRO is for Windows and Mac |
| Phones | [Android](https://play.google.com/store/apps/details?id=br.com.acai.app), and [iPhone](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499). Its code is not published | iPhone |
| Calendar | Google, Microsoft 365, iCal | Announced, not available yet |
| Questions about past meetings | Yes | Announced, not available yet |
| Your own note templates | Yes | In PRO |
| Word and PDF files | Yes | In PRO |
| Telling several voices apart | Only with Deepgram, which is online | In PRO, on your computer |

We read Meetily’s side on its [website](https://meetily.ai), its [pricing page](https://meetily.ai/pricing) and its [project on GitHub](https://github.com/Zackriya-Solutions/meetily) on ${CHECKED.en}. It changes quickly, so check there too.

## When Meetily is the better choice

- You use a Mac or Linux and want versions that are not marked as in testing.
- You need the transcript to tell several people apart without sending the sound out, and PRO fits your budget.

## When Açaí makes more sense

- You want calendar reminders, questions about past meetings, templates and Word or PDF files without paying.
- You want to sign in with your ChatGPT account, or use your Claude plan, in place of creating a key.
- You want the app in Brazilian Portuguese.

## What to know about Açaí first

It is an early version and newer than Meetily, so expect more rough edges. The Windows installer is not signed, and Windows may show a warning. Recording is still being tested and stays off until you turn it on. The connections to calendars and other tools were tested with stand-ins built from each service’s documentation, and not all of them with the real service.

## Other pages

- [Açaí and Granola side by side](/granola-alternative/)
- [How to transcribe a meeting without a bot](/transcribe-meetings-without-a-bot/)

Açaí is an independent project and is not affiliated with Meetily. The Meetily name belongs to its owner.`,
    },
    pt: {
      path: '/pt/acai-ou-meetily/', short: 'Açaí e Meetily',
      title: 'Açaí ou Meetily: comparação de dois aplicativos de código aberto',
      about: 'O Açaí e o Meetily transcrevem reuniões no seu computador, sem robô. Veja o que cada um dá de graça, o que o Meetily PRO acrescenta e qual combina com você.',
      text: `# Açaí e Meetily lado a lado

Os dois têm código aberto, os dois transcrevem no seu computador e nenhum coloca um robô na chamada. Se você só precisa disso, qualquer um serve.

A diferença está no que vem de graça. O Meetily tem uma edição gratuita, a Community, e uma paga, a PRO. O Açaí tem uma versão só, com tudo dentro.

## Lado a lado

| | Açaí | Meetily |
| --- | --- | --- |
| Preço | Gratuito | A Community é gratuita. A PRO custa US$ 10 por pessoa ao mês, com cobrança anual |
| Código | Licença MIT | A Community tem licença MIT. A PRO é um produto separado |
| Transcrição no computador | Sim, com Whisper | Sim, com Whisper ou Parakeet |
| Quem escreve as notas | ChatGPT, Claude, Gemini, OpenRouter, Ollama e outros | Ollama, Claude, Groq, OpenRouter, OpenAI e serviços compatíveis |
| Computador | Windows. Mac e Linux estão em teste | Windows, Mac com chip da Apple e Linux. A PRO é para Windows e Mac |
| Celular | [Android](https://play.google.com/store/apps/details?id=br.com.acai.app), e [iPhone](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499). O código dele não está publicado | iPhone |
| Agenda | Google, Microsoft 365, iCal | Anunciada, ainda não disponível |
| Perguntas sobre reuniões passadas | Sim | Anunciadas, ainda não disponíveis |
| Modelos de nota criados por você | Sim | Na PRO |
| Arquivos do Word e PDF | Sim | Na PRO |
| Diferenciar várias vozes | Só com o Deepgram, que é online | Na PRO, no seu computador |

Lemos o lado do Meetily no [site](https://meetily.ai), na [página de preços](https://meetily.ai/pricing) e no [projeto no GitHub](https://github.com/Zackriya-Solutions/meetily) dele em ${CHECKED.pt}. Ele muda rápido, então confira por lá também.

## Quando o Meetily é a melhor escolha

- Você usa Mac ou Linux e quer versões que não estejam marcadas como em teste.
- Você precisa que a transcrição diferencie várias pessoas sem o som sair do computador, e a PRO cabe no seu bolso.

## Quando o Açaí faz mais sentido

- Você quer avisos da agenda, perguntas sobre reuniões passadas, modelos de nota e arquivos do Word ou PDF sem pagar.
- Você prefere entrar com a sua conta do ChatGPT, ou usar o seu plano do Claude, em vez de criar uma chave.
- Você quer o aplicativo em português do Brasil.

## O que saber antes sobre o Açaí

É uma das primeiras versões e é mais novo que o Meetily, então espere mais arestas. O instalador do Windows não é assinado, e o Windows pode mostrar um aviso. A gravação ainda está em teste e vem desligada até você ligar. As conexões com agendas e outras ferramentas foram testadas com imitações feitas a partir da documentação de cada serviço, e nem todas com o serviço de verdade.

## Outras páginas

- [Açaí e Granola lado a lado](/pt/alternativa-ao-granola/)
- [Como transcrever uma reunião sem robô](/pt/transcrever-reuniao-sem-robo/)

O Açaí é um projeto independente e não é ligado ao Meetily. O nome Meetily pertence ao dono dele.`,
    },
  },
  {
    en: {
      path: '/transcribe-meetings-without-a-bot/', short: 'Transcribe without a bot',
      title: 'How to transcribe a meeting without a bot in the call',
      about: 'How to turn a Zoom, Google Meet or Teams call into text and notes without a bot joining, step by step, for free and on your own computer.',
      text: `# How to transcribe a meeting without a bot

Some notetakers join the call as one more participant. Others listen on your computer: they hear your microphone and what the computer plays, so nobody extra shows up in the list of people. Açaí is one of these. It is free, and the transcription happens on your computer.

## Step by step on Windows

1. [Download Açaí](https://github.com/lucas-andrade-barbosa/acai/releases/latest) and open the file that ends in .exe. The installer is not signed, so Windows may show a warning.
2. Follow the first steps: language, sound, calendar and AI. You can skip any of them.
3. In Settings → Audio, turn on “Record with this computer” and run the test.
4. Wait for the transcription model. It is downloaded once and has between 60 and 574 MB.
5. Join your call as usual and start recording in Açaí. The text appears while people talk, with your lines apart from everyone else’s.
6. When it ends, the AI you connected writes the notes. Without one, you still have the transcript.

There are versions for Mac and Linux too. They are in testing and were not tried in a whole meeting yet.

## Does it work with Zoom, Google Meet and Teams?

Yes. Açaí hears what your computer plays, so it does not depend on the program of the call. Discord and WhatsApp calls on the computer work the same way.

## Can I transcribe a recording I already have?

Yes. Açaí opens audio and video files of up to 6 hours.

## And with a phone?

A phone does not let an app hear the calls of other apps, so for Zoom, Meet or Teams use the computer. For a conversation in person, there is [Açaí for Android](https://play.google.com/store/apps/details?id=br.com.acai.app). It records what is said around the phone and turns it into text on the phone itself, on Android 13 or newer. There is also [Açaí for iPhone](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499).

## Does the sound leave my computer?

Not if you transcribe on the computer, which is how Açaí comes. The sound is not kept after it becomes text, unless you turn that on. If a part cannot be transcribed, its sound stays in the note until you delete it.

The text is another matter. If you connect ChatGPT, Claude or another online AI, the text of the meeting goes to that service so it can write the notes. To keep everything on the computer, use Ollama or no AI at all. The [privacy policy](/privacy/) has the details.

## Do I have to tell people?

Tell them, always. Without a bot in the list, nobody can see that the meeting is being transcribed. The law changes from place to place, and in some places you need everyone’s permission. Açaí has a ready text for you to send.

## How to get a better transcript

- Use headphones. With loudspeakers, your microphone may hear the other people too.
- Check names, numbers and dates. Every transcript has mistakes.
- If the meeting mixes languages, look again at the short lines, which may come out in the wrong one.

## Other pages

- [Açaí and Granola side by side](/granola-alternative/)
- [Açaí and Meetily side by side](/acai-vs-meetily/)`,
    },
    pt: {
      path: '/pt/transcrever-reuniao-sem-robo/', short: 'Transcrever sem robô',
      title: 'Como transcrever uma reunião de graça e sem robô na chamada',
      about: 'Como transformar uma chamada do Zoom, Google Meet ou Teams em texto e notas sem um robô entrar, passo a passo, de graça e no seu próprio computador.',
      text: `# Como transcrever uma reunião sem robô na chamada

Alguns aplicativos entram na chamada como mais um participante. Outros ouvem pelo seu computador: captam o seu microfone e o que o computador toca, então ninguém a mais aparece na lista de pessoas. O Açaí é um desses. Ele é gratuito, e a transcrição acontece no seu computador.

## Passo a passo no Windows

1. [Baixe o Açaí](https://github.com/lucas-andrade-barbosa/acai/releases/latest) e abra o arquivo que termina em .exe. O instalador não é assinado, então o Windows pode mostrar um aviso.
2. Siga os primeiros passos: idioma, som, agenda e IA. Dá para pular qualquer um.
3. Em Configurações → Áudio, ligue “Gravar com este computador” e faça o teste.
4. Espere o modelo de transcrição. Ele é baixado uma vez só e tem entre 60 e 574 MB.
5. Entre na chamada como sempre e comece a gravar no Açaí. O texto aparece enquanto as pessoas falam, com as suas falas separadas das dos outros.
6. No fim, a IA que você conectou escreve as notas. Sem nenhuma, você ainda fica com a transcrição.

Também há versões para Mac e Linux. Elas estão em teste e ainda não foram usadas em uma reunião inteira.

## Funciona com Zoom, Google Meet e Teams?

Funciona. O Açaí ouve o que o computador toca, então não depende do programa da chamada. Com o Discord e as chamadas do WhatsApp no computador é igual.

## Dá para transcrever uma gravação que eu já tenho?

Dá. O Açaí abre arquivos de áudio e vídeo de até 6 horas.

## E no celular?

O celular não deixa um aplicativo ouvir as chamadas de outros, então para Zoom, Meet ou Teams use o computador. Para uma conversa presencial, existe o [Açaí para Android](https://play.google.com/store/apps/details?id=br.com.acai.app). Ele grava o que é dito ao redor do celular e transforma em texto no próprio aparelho, no Android 13 ou mais novo. Também existe o [Açaí para iPhone](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499).

## O som sai do meu computador?

Não, se você transcreve no computador, que é como o Açaí vem. O som não é guardado depois de virar texto, a não ser que você ligue isso. Se um trecho não puder ser transcrito, o som dele fica na nota até você apagar.

Com o texto é diferente. Se você conectar o ChatGPT, o Claude ou outra IA online, o texto da reunião vai para esse serviço, para ele escrever as notas. Para manter tudo no computador, use o Ollama ou nenhuma IA. A [política de privacidade](/pt/privacy/) tem os detalhes.

## Preciso avisar as pessoas?

Avise sempre. Sem um robô na lista, ninguém vê que a reunião está sendo transcrita. A lei muda de um lugar para outro, e em alguns é preciso ter a permissão de todos. O Açaí tem um texto pronto para você enviar.

## Como conseguir uma transcrição melhor

- Use fones de ouvido. Com caixas de som, o microfone pode ouvir os outros também.
- Confira nomes, números e datas. Toda transcrição tem erros.
- Se a reunião mistura idiomas, olhe de novo as falas curtas, que podem sair no idioma errado.

## Outras páginas

- [Açaí e Granola lado a lado](/pt/alternativa-ao-granola/)
- [Açaí e Meetily lado a lado](/pt/acai-ou-meetily/)`,
    },
  },
]
