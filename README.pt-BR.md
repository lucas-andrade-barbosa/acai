<p align="center"><a href="README.md">English</a> · <strong>Português (Brasil)</strong></p>

<p align="center">
  <img src="docs/images/hero.png" width="880" alt="Açaí, o aplicativo de código aberto que faz notas de reunião com IA, com uma nota aberta">
</p>

<h1 align="center">Açaí: notas de reunião com IA, sem robô na chamada</h1>

<p align="center"><em>Você gosta de açaí com granola? É uma delícia.</em></p>

O Açaí é um aplicativo gratuito e de código aberto para Windows, Mac e Linux que faz as notas das suas reuniões. É uma alternativa ao Granola. Ele ouve o seu microfone e o som do computador, então ninguém a mais entra na chamada. A conversa vira texto no seu próprio computador, e o serviço de IA que você escolher escreve as notas.

Para conversas presenciais, existe o [Açaí para Android no Google Play](https://play.google.com/store/apps/details?id=br.com.acai.app). Também existe o [Açaí para iPhone na App Store](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499).

<p align="center">
  <a href="https://acainotes.com.br/pt/download/"><strong>Baixar o Açaí</strong></a> ·
  <a href="#instalar">Como instalar</a> ·
  <a href="#o-que-sai-do-seu-computador">O que sai do seu computador</a> ·
  <a href="https://acainotes.com.br/pt/">Site</a> ·
  <a href="PRIVACY.pt-BR.md">Política de privacidade</a> ·
  <a href="#bom-saber-antes-de-começar">Limites de hoje</a>
</p>

> **Esta é uma das primeiras versões.** As versões para Mac e Linux estão **em teste**: ainda não foram testadas em uma reunião inteira. A gravação ainda está em teste e vem desligada até você ligar. Em um computador, o som do Windows parou por um ou dois minutos durante os testes.

## O que o Açaí faz

### Escreve as notas da reunião

<img src="docs/images/note.png" width="880" alt="Uma nota de reunião no Açaí, com o texto escrito pela IA">

Você pode digitar durante a reunião ou só conversar. Quando a gravação termina, a IA escreve as notas dela a partir da transcrição. O que você digitou fica do jeito que você escreveu, em uma aba separada.

O Açaí traz dez modelos de nota, como conversa individual, reunião de equipe, primeira conversa com cliente e entrevista de emprego. Dá para mudar os que vêm prontos e criar os seus.

### Transcreve no seu computador

<img src="docs/images/transcript.png" width="880" alt="A transcrição de uma reunião no Açaí, com as suas falas separadas das falas dos outros">

A transcrição aparece enquanto as pessoas falam, com as suas falas separadas das dos outros. Funciona com chamadas no Zoom, Google Meet, Microsoft Teams, Discord, WhatsApp e outros, porque o Açaí ouve o que o seu computador toca. Ele também transcreve arquivos de áudio e vídeo de até 6 horas.

Quando uma chamada começa, um aviso pequeno pergunta se você quer gravar. Para saber disso, o Açaí vê quais programas estão usando o microfone. Ele não ouve nada nessa hora, e dá para desligar.

### Responde perguntas sobre as suas reuniões

<img src="docs/images/chat.png" width="880" alt="Uma pergunta sobre reuniões passadas no Açaí, respondida com links para as notas de onde veio a resposta">

Pergunte sobre uma nota, uma pasta ou tudo. Cada resposta mostra de onde saiu. Se a IA sugerir uma mudança em uma nota, nada muda antes de você aceitar.

### Fica no canto enquanto você grava

<img src="docs/images/widget.png" width="480" alt="A janelinha de gravação do Açaí com a transcrição ao vivo e o ícone em que ela se recolhe">

Um ícone pequeno fica sobre as outras janelas. Passe o mouse nele para ver a transcrição ao vivo e os controles. Ele não aparece no compartilhamento de tela, a não ser que você mude isso.

### Conecta com o que você já usa

<img src="docs/images/connections.png" width="880" alt="A página de conexões do Açaí, com os serviços de IA que você pode conectar">

Envie uma nota para o Notion, Slack, Obsidian, HubSpot, Todoist e [outras ferramentas](docs/connectors/README.md). Você vê uma prévia antes de qualquer envio. Com uma agenda conectada, o Açaí avisa das reuniões e dá nome às notas.

<details>
<summary><strong>Tudo o mais que ele faz</strong></summary>

**Notas**
- Pastas, etiquetas e busca nas notas e nas transcrições.
- Notas reunidas por pessoa e por empresa.
- Uma página com as tarefas de todas as notas. O que você marca ali fica marcado também na nota.
- Versões anteriores, capturas de tela e arquivos anexados de até 25 MB.
- Exporta para Word, PDF, Markdown, texto e legendas (VTT e SRT).
- Importa arquivos Markdown, texto, legendas, CSV ou zip, e também [notas do Granola](docs/connectors/granola-import.md), com a sua chave de lá.

**Antes e depois da reunião**
- Um resumo para a próxima reunião, feito a partir das suas notas anteriores.
- Uma mensagem de acompanhamento que você pode editar. Você copia ou deixa como rascunho no e-mail. O Açaí não envia.
- Receitas, que são pedidos prontos para repetir. Até cinco podem rodar sozinhas depois de cada reunião.

**Agenda**
- Google Agenda, Microsoft 365, um endereço iCal ou um arquivo `.ics`.
- Encontra seus horários livres. Cria eventos no Google e no Microsoft 365, se você permitir.

**Para quem gosta de ligar uma coisa na outra**
- [Assistentes de IA do seu computador](docs/connectors/mcp.md), como o Claude ou o Cursor, podem ler suas notas por MCP. Vem desligado.
- [Automações](docs/connectors/automations.md) que enviam notas sem perguntar a cada vez. Só existem se você criar.
- Uma [API local](docs/connectors/local-api.md) para programas do seu computador. Vem desligada.
- [Ferramentas de servidores de fora](docs/connectors/tool-servers.md) que a conversa pode usar, se você adicionar.

**Ditado**
- Você fala, e o texto entra no programa que está usando. Vem desligado.

**Equipe**
- Compartilhe notas por link com um [servidor do Açaí](server/README.md) que você mesmo hospeda. É opcional.

O aplicativo está em português do Brasil e em inglês.

</details>

## Instalar

Abra a [página de downloads](https://acainotes.com.br/pt/download/) e escolha o seu sistema. Os mesmos arquivos estão na [versão mais recente](https://github.com/lucas-andrade-barbosa/acai/releases/latest), aqui no GitHub:

| Sistema | Arquivo | O que você precisa |
| --- | --- | --- |
| Windows | `Acai-windows-x64`, que termina em `.exe` | Windows 10 ou mais novo, de 64 bits (x64) |
| Mac, **em teste** | `Acai-mac-arm64`, que termina em `.dmg` | Chip da Apple (M1 ou mais novo) e macOS 13 ou mais novo. Para ouvir o som do computador e perceber chamadas, macOS 14.2 ou mais novo |
| Linux, **em teste** | `Acai-linux-x64`, que termina em `.deb` | Ubuntu 22.04 ou mais novo, ou Debian 12 ou mais novo, de 64 bits (x64) |
| Outro Linux, **em teste** | `Acai-linux-x64`, que termina em `.AppImage` | glibc 2.35 ou mais nova, de 64 bits (x64). No Ubuntu 24.04 ou mais novo, use o `.deb` |
| Android | [Google Play](https://play.google.com/store/apps/details?id=br.com.acai.app) | Android 10 ou mais novo. Para a fala virar texto, Android 13 ou mais novo |
| iPhone | [App Store](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499) | iOS 17 ou mais novo |

**No Windows**

1. Abra o arquivo. **O Windows pode mostrar um aviso**, porque o instalador não é assinado. Se você baixou pela página acima e quer continuar, clique em **Mais informações** e depois em **Executar assim mesmo**.
2. Siga os primeiros passos no aplicativo: idioma, som, agenda e IA. Dá para pular qualquer um.

**No Mac**

1. Abra o arquivo e arraste o Açaí para Aplicativos.
2. Abra o Açaí. **O macOS recusa na primeira vez**, porque a Apple não verificou o aplicativo. Se você baixou pela página acima e quer continuar, abra **Ajustes do Sistema → Privacidade e Segurança** e escolha **Abrir Mesmo Assim**.
3. O macOS pede permissão para usar o microfone e para ouvir o som do computador. Ele pode pedir de novo depois de uma atualização.

**No Linux**

1. Para o `.deb`, abra um terminal na pasta do arquivo e rode `sudo apt install ./Acai-linux-x64-*.deb`.
2. Para o AppImage, permita nas propriedades do arquivo que ele rode como programa, e abra.

Se algo falhar no Mac ou no Linux, [conte para a gente](https://github.com/lucas-andrade-barbosa/acai/issues/new/choose). Isso ajuda muito agora.

Para gravar a primeira reunião:

1. Em **Configurações → Áudio**, ligue **Gravar com este computador** e faça o teste.
2. Espere o modelo de transcrição. O Açaí escolhe um para o seu computador e baixa uma vez só (60, 190 ou 574 MB). Se você gravar antes disso, o texto aparece depois.
3. Em **Configurações → Inteligência artificial**, conecte um serviço, se quiser que as notas sejam escritas para você. A transcrição funciona sem isso.

Desinstalar não apaga suas notas. Para apagar, use antes **Configurações → Seus dados → Apagar todos os dados**.

## Use a IA que você já tem

O Açaí é gratuito e não tem conta própria. O serviço de IA que você conectar pode cobrar ou descontar do seu plano.

| Serviço | Como conectar |
| --- | --- |
| ChatGPT | Entre com a sua conta. A OpenAI cita os planos Plus e Pro, então uma conta gratuita pode não funcionar |
| Claude | O seu plano do Claude (Pro ou maior), pelo Claude Code instalado no computador, ou uma chave de API |
| OpenRouter | Entre com a sua conta |
| Gemini, Grok, DeepSeek, Muse (Meta), OpenAI, Qwen, Kimi, Mistral, Groq | Uma chave de API, que você cria no site do serviço |
| Ollama | Sem chave. O modelo roda no seu próprio computador |
| Outro servidor compatível com a OpenAI | O endereço dele, e uma chave se ele pedir |

Para as outras conexões:

| Para | O que é preciso |
| --- | --- |
| Transcrever no seu computador | Nada |
| Transcrever pela internet | Uma chave da Deepgram, ou o endereço e a chave de um serviço compatível com a OpenAI |
| Google Agenda | [Entrar com o Google](docs/connectors/google.md). Enquanto o Google não termina de analisar o Açaí, ele mostra um aviso e limita quantas pessoas podem entrar. Se a sua cópia não tiver o botão do Google, cole o endereço iCal da agenda |
| Agenda do Outlook e do Microsoft 365 | [Entrar com a Microsoft](docs/connectors/microsoft.md). Uma conta de empresa pode precisar que o administrador libere o Açaí. O endereço da sua agenda publicada também funciona |
| Google Docs e rascunhos no Gmail ou no Outlook | Um aplicativo que você registra no [Google](docs/connectors/google.md) ou na [Microsoft](docs/connectors/microsoft.md) |
| Outras ferramentas | Veja a [lista de conexões](docs/connectors/README.md) |

## O que o Açaí tem de diferente

Muitos aplicativos de notas de reunião com IA são serviços pagos na internet. O Açaí é um programa no seu computador, e você escolhe quem escreve as suas notas.

| | Açaí | Muitos outros aplicativos de notas com IA |
| --- | --- | --- |
| Preço | Grátis. O seu serviço de IA pode cobrar | Muitas vezes, um plano mensal por pessoa |
| Limites | Nenhum imposto pelo Açaí | Os planos grátis costumam limitar minutos, reuniões ou o tempo que as notas ficam guardadas |
| Código | Aberto, com a licença MIT | Em geral, fechado |
| Quem transcreve | O seu computador, ou um serviço na internet que você escolher | Em geral, um serviço na internet que eles escolhem |
| Quem escreve as notas | O serviço de IA que você conectar | Em geral, uma IA que eles escolhem |
| Onde ficam as notas | No seu computador | Em geral, nos servidores deles |
| Quem entra na chamada | Ninguém. O Açaí ouve pelo seu computador | Alguns mandam um robô |

Cada aplicativo é de um jeito e muda com o tempo, então confira o que você usa.

O Açaí é um projeto independente. Não tem ligação com o Granola, e o nome Granola pertence ao seu dono.

## O que sai do seu computador

**Fica no seu computador**
- Notas, transcrições, pessoas, conversas e anexos. Ficam em `%APPDATA%\Acai` no Windows, `~/Library/Application Support/Acai` no Mac e `~/.config/Acai` no Linux.
- O som da reunião, se você transcreve no computador. Ele não é guardado depois de virar texto, a não ser que você ligue isso. Se uma parte não puder ser transcrita, o som dela fica na nota até você apagar.
- As chaves e os acessos dos serviços que você conecta, criptografados pelo Windows, pelas Chaves no Mac, e pelo GNOME Keyring ou KWallet no Linux. Sem nenhum desses dois, o Linux guarda com uma proteção fraca, e o aplicativo avisa.

**Vai para o serviço de IA que você escolher**
- O texto da reunião, o título, os nomes que aparecem nela e o perfil de trabalho que você preencheu.
- Os arquivos que você anexa a uma conversa com a IA.
- Com um serviço conectado, as notas são escritas sozinhas depois de cada gravação. Dá para desligar em **Configurações → Notas da IA**.
- Com o Ollama no seu próprio computador, esse texto também fica nele.

O que o Açaí envia vai direto do seu computador para o serviço. Não temos nenhum servidor no meio do caminho. O Açaí não envia dados de uso nem relatórios de erro. A [política de privacidade](PRIVACY.pt-BR.md) diz também o que ele faz com a sua agenda do Google.

<details>
<summary><strong>Tudo o mais que pode sair, e quando</strong></summary>

- **Transcrição pela internet:** o som, também o do ditado, e as palavras que você cadastrou. Só se você escolher um serviço da internet no lugar do seu computador.
- **Ditado:** o texto dele só vai para o serviço de IA se você ligar **Arrumar o texto com IA**.
- **Agenda:** os eventos e convites que você cria, muda ou apaga.
- **Conexões:** o que você, ou uma automação sua, mandar enviar.
- **WhatsApp e e-mail:** se você envia um resumo por eles, o texto vai no endereço que o navegador abre, ou para o seu programa de e-mail. Você escolhe para quem e envia por lá.
- **Servidor do Açaí:** uma cópia das notas que você compartilha, se conectar um servidor. A transcrição só vai se você incluir. Se você criar um link para pedirem que a transcrição pare, o aplicativo consulta o servidor durante a gravação, e a página do link mostra o seu nome.
- **Ferramentas que você adiciona à conversa:** o que a conversa pedir a elas, se você adicionar um servidor de fora e ligar as ferramentas dele.
- **Assistentes do seu computador:** as notas e transcrições que eles pedirem, se você permitir. O que eles leem segue para o serviço de IA que cada um usa.
- **Granola:** a sua chave de lá e os pedidos das suas notas, se você importar. Nada das suas notas do Açaí.
- **Downloads:** o modelo de transcrição vem da Hugging Face. Se faltar no Windows o dicionário de português ou de inglês, ele vem do Google. O que você escreve não é enviado.
- **Atualizações:** uma vez por dia, o Açaí pergunta ao GitHub se há uma versão nova. O GitHub vê o endereço da sua internet, como qualquer site, e nada sobre você ou suas notas é enviado. A versão nova só é baixada se você pedir. Dá para desligar em **Configurações > Sobre**.

</details>

**O que o Açaí não protege**
- As notas no disco não são criptografadas, e o backup também não. O bloqueio do aplicativo só esconde a tela.
- Esconder CPF, cartão, telefone e e-mail da IA é uma opção. Ela vem desligada e não pega tudo.
- O que você já enviou a um serviço segue as regras dele.

Avise as pessoas quando for gravar. O Açaí tem um texto pronto para isso. A lei sobre gravação muda de um lugar para outro.

## Bom saber antes de começar

- As versões para Mac e Linux estão em teste. Elas passaram por testes automáticos, e ainda não por uma reunião inteira com som de verdade.
- No Linux com Wayland, os atalhos só funcionam em algumas janelas, e o ditado copia o texto em vez de digitar.
- A transcrição e as notas da IA têm erros. Confira nomes, números e datas.
- No seu computador, a transcrição separa você dos outros. Ela não distingue os outros entre si, mas você pode dar nome a cada fala. Só a Deepgram, que é um serviço da internet, separa várias vozes.
- Com caixas de som, o microfone pode ouvir também as outras pessoas. Fones evitam isso.
- Se a reunião tem mais de um idioma, falas curtas podem sair no idioma errado.
- As notas não são sincronizadas entre computadores. Use o backup para levar tudo a outro.
- O aplicativo de celular é um programa separado, e o código dele não está publicado. Ele grava a conversa ao redor do celular, e não as chamadas de outros aplicativos. As notas dele não passam para o computador.
- A agenda mostra os últimos 30 dias e os próximos 60.
- A IA lê imagens, texto, PDF e Word anexados a uma conversa com ela. Não lê os arquivos anexados a uma nota nem PDF escaneado.
- As conexões e a importação do Granola foram testadas com imitações feitas a partir da documentação de cada serviço. Ainda não foram testadas com os serviços de verdade. O mesmo vale para os serviços de IA mais novos e para o login com conta.

Algo deu errado? [Conte para a gente](https://github.com/lucas-andrade-barbosa/acai/issues/new/choose) ou escreva para [help@acainotes.com.br](mailto:help@acainotes.com.br). Pode ser em português.

## Perguntas comuns

**Entra algum robô na minha reunião?**
Não. O Açaí ouve o seu microfone e o som do seu computador. As outras pessoas não veem isso, então avise.

**Dá para usar sem enviar nada a um serviço de IA?**
Dá. Grave e transcreva sem conectar nenhum, ou conecte o Ollama e rode o modelo no seu computador.

**Funciona sem internet?**
Depois que o modelo é baixado, a transcrição no computador funciona sem internet. As notas também, se você usar o Ollama no mesmo computador.

**Posso trazer as minhas notas do Granola?**
Pode, com uma chave pessoal do Granola. A documentação dele diz que a chave exige o plano Business ou Enterprise. Veja [como funciona](docs/connectors/granola-import.md).

## Participe

Ideias, avisos de erro e código são bem-vindos, em português ou em inglês. O [CONTRIBUTING.md](CONTRIBUTING.md) mostra como rodar e gerar o aplicativo, e o [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explica como o código é organizado (os dois em inglês). Para um problema de segurança, siga o [SECURITY.md](SECURITY.md) e não abra uma issue pública.

O que mudou em cada versão está no [changelog](CHANGELOG.md).

## Licença

[MIT](LICENSE). O código de outros projetos está em [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
