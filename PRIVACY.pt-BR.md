[English](PRIVACY.md) · **Português (Brasil)**

# Política de privacidade do Açaí

Última atualização: 30 de dezembro de 2026

O Açaí é um programa gratuito e de código aberto que grava, transcreve e escreve as notas das suas reuniões, no computador e no celular. Ele não tem conta própria, e nós não temos nenhum servidor que receba os seus dados. Ninguém do projeto vê as suas notas, as suas gravações nem a sua agenda.

Esta página diz o que o Açaí faz com os seus dados, e com os dados que recebe do Google quando você conecta a sua agenda. O aplicativo de iPhone e Android tem uma parte própria, "No celular (iPhone e Android)", e o resto fala do computador. Se houver diferença entre os dois idiomas, vale o texto em inglês.

## O que o Açaí guarda no seu computador

- Notas, transcrições, pessoas, conversas, anexos e configurações, em `%APPDATA%\Acai` no Windows, `~/Library/Application Support/Acai` no Mac e `~/.config/Acai` no Linux. Esses arquivos não são criptografados.
- Os eventos das agendas que você conecta, no mesmo lugar.
- As chaves e os acessos dos serviços que você conecta, criptografados pelo Windows, pelas Chaves no Mac, e pelo GNOME Keyring ou KWallet no Linux. Sem nenhum desses dois, o Linux guarda com uma proteção fraca, e o aplicativo avisa.
- O som de uma reunião só até virar texto, a não ser que você escolha guardar. Se uma parte não puder ser transcrita, o som dela fica na nota até você apagar.

O Açaí não envia dados de uso nem relatórios de erro, e não mostra anúncios.

## Google Agenda

Conectar o Google Agenda é opcional. Você entra na página do próprio Google, no seu navegador. O Açaí nunca vê a sua senha.

O Açaí fala com o Google e com os serviços que você conecta por HTTPS (TLS). A exceção é um endereço http que você mesmo digite, como o de uma agenda por link ou de um programa na sua rede. Nós não temos servidor, então não há cópia dos dados da sua agenda do nosso lado para proteger ou vazar.

### O que o Açaí pede ao Google

| Permissão | Para que serve |
| --- | --- |
| Ver a lista das suas agendas (`calendar.calendarlist.readonly`) | Mostrar as suas agendas, para você escolher quais aparecem |
| Ver os seus eventos (`calendar.events.readonly`) | Mostrar as suas reuniões, avisar quando chegam, dar nome à nota e listar os participantes |
| Ver e editar eventos (`calendar.events`) | Só é pedida quando você quer criar um evento no Açaí |

### O que o Açaí lê e guarda

O endereço da sua conta e o nome e a cor das suas agendas. Dos eventos dos últimos 30 dias até os próximos 60: título, horários, situação, local, link da reunião, descrição e o nome, o endereço e a resposta de cada convidado. Tudo fica no seu computador. O Açaí consulta o Google a cada 5 minutos enquanto está aberto.

Quando você abre a nota de um evento, ou grava durante um, o título vai para a nota e os convidados vão para a sua lista de pessoas.

### O que o Açaí muda na sua agenda

Só o que você pedir. Ele cria um evento quando você clica para criar, e o Google então envia o convite por e-mail aos convidados. Ele só pode mudar ou apagar eventos que foram criados no Açaí, também com o seu clique.

### Quem recebe dados que vieram da sua agenda

O Açaí não vende nada e não envia nada para nós. Os dados da sua agenda só saem do computador nestes casos:

- **O serviço de IA que você conectou (por exemplo ChatGPT, Claude, Gemini ou outro provedor que você escolheu, ou o Ollama rodando no seu próprio computador).** Para escrever as notas de uma reunião, o Açaí envia o título, a data, o horário e os nomes dos participantes, junto com a transcrição e o que você digitou. Se um convidado não tem nome, vai no lugar a parte do endereço antes do @. Isso acontece sozinho depois de cada gravação, se você conectou um serviço de IA. Dá para desligar em **Configurações → Notas da IA**. Os mesmos dados podem ir quando você conversa com a IA sobre as suas notas, ou pede um resumo antes da reunião ou uma mensagem depois dela. O Açaí não envia à IA a descrição, o local nem o link da reunião.
- **Serviços para onde você envia uma nota**, como Slack, Notion ou um CRM, quando você clica para enviar, ou por uma automação que você criou e ligou. O título, a data e os participantes da nota podem ir junto.
- **Um servidor do Açaí que você conectou**, se você compartilha uma nota por link: o título, o horário e o texto da nota.
- **Assistentes e programas que você autorizou** a ler o Açaí no seu computador. Isso fica desligado até você ligar.

Cada serviço trata o que recebe pelas regras dele. Com o Ollama no seu próprio computador, a IA funciona nele e esses dados não saem de lá.

### Os limites que seguimos

O uso e a transferência, para qualquer outro aplicativo, das informações que o Açaí recebe das APIs do Google seguem a [Política de Dados do Usuário dos Serviços de API do Google](https://developers.google.com/terms/api-services-user-data-policy), incluindo os requisitos de Uso Limitado.

Não usamos dados do Google para anúncios, não os vendemos e não os usamos para treinar modelos de IA.

### Como desconectar e apagar

1. Em **Configurações → Calendário**, remova a conta. Isso apaga do seu computador os eventos, as agendas e o acesso, e o Açaí pede ao Google para encerrar a autorização.
2. Para ter certeza de que ela terminou, confira [as conexões da sua conta Google](https://myaccount.google.com/connections) e remova o Açaí por lá. Se você também usa um registro seu no Google para o Google Docs ou o Gmail, o Açaí mantém a autorização, para que eles continuem funcionando.
3. As notas que você fez continuam, com os títulos, e as pessoas da sua lista também. Apague-as no Açaí se não quiser mais.

## Google Docs e Gmail

Esses dois só funcionam com um registro no Google feito por você. O Açaí cria documentos, e só alcança os arquivos que ele criou ou que você abriu com ele. No Gmail ele cria rascunhos, e quem envia é você.

## No celular (iPhone e Android)

Esta parte vale para o aplicativo Açaí de iPhone e Android. O que está nas outras partes desta página sobre o computador não vale para ele.

### O que fica no celular

Notas, transcrições, tarefas, pessoas, conversas, agendas e configurações. Nós não temos conta, servidor nem estatística de uso que receba esses dados, e ninguém do projeto tem acesso a eles.

A fala é transcrita no próprio aparelho. A transcrição precisa de Android 13 ou mais novo, ou de um iPhone com iOS 17 ou mais novo, e de um idioma que o aparelho saiba transcrever. No Android 10, 11 e 12 o Açaí grava o som e o guarda na nota, sem texto. O som é apagado depois de virar texto, a não ser que você escolha guardar, ou enquanto o texto não saiu.

As chaves dos serviços de IA, o acesso às agendas e os endereços de agenda ficam cifrados no cofre do sistema.

O backup do iPhone, se estiver ligado, inclui as notas, sem o som e sem as chaves. No Android, as notas não entram no backup na nuvem. Ao passar os dados direto para um celular novo, as notas e o som guardado vão junto, sem as chaves.

### Permissões

Microfone, para gravar quando você pede. Reconhecimento de fala, no iPhone, para transcrever no aparelho. Agenda, opcional e só para leitura. Notificações e microfone em segundo plano, no Android, para a gravação continuar com a tela apagada e mostrar que está em andamento.

### O que sai do celular, e quando

**Serviço de IA que você conectar.** Sem um serviço conectado, nenhum texto vai para um serviço de IA. Com um conectado, o texto vai direto do celular para ele, e valem as regras de privacidade desse serviço:

- Para escrever as notas: a transcrição, o que você anotou, o título, a data e a hora da reunião, os nomes das pessoas, as instruções que você deu (na hora, na pasta e no modelo de nota), as tarefas que a nota já tem, com o responsável, e o nome e o texto sobre você que preencheu no perfil.
- Para dar um título a uma nota sem nome: o começo das notas escritas.
- Quando você conversa: a pergunta, as perguntas e respostas anteriores da conversa, o texto das notas a que a pergunta se refere (o que você anotou, as notas escritas e a transcrição), os títulos, datas e nomes de participantes de outras notas, o seu perfil e a data de hoje.
- Ao conectar ou trocar o modelo: a chave, para listar os modelos, e uma pergunta de teste sem nada seu.

Um convidado sem nome vai só pela parte do e-mail antes do @. O som nunca é enviado. O local, a descrição e o link dos eventos da agenda não são enviados. As notas são escritas sozinhas ao fim de cada gravação enquanto houver um serviço conectado: dá para desligar em Configurações, Inteligência artificial, "Escrever ao encerrar a gravação".

**Entrada com o ChatGPT.** A OpenAI recebe o nome do aplicativo e um número aleatório que identifica esta instalação.

**Gemini Nano, em alguns Android, só depois do seu aceite.** O texto fica no aparelho, e o Google recebe dados técnicos do uso, como o modelo do aparelho, a versão do app, um identificador da instalação, o tamanho do texto, o tempo e os erros.

**Idioma e modelo do aparelho.** Se faltarem, o próprio sistema do celular os baixa.

**O que você compartilha** vai para o aplicativo que você escolher. Os links que você toca abrem no navegador ou no aplicativo de e-mail.

### Agendas

A agenda é opcional, e o Açaí só a lê: não cria, não muda e não apaga eventos.

- **Agenda do próprio celular:** é lida na hora, no aparelho.
- **Google Agenda:** o Açaí pede para ver a lista das suas agendas (`calendar.calendarlist.readonly`) e os eventos (`calendar.events.readonly`).
- **Outlook:** pede `User.Read`, `Calendars.Read` e `offline_access`.
- **Endereço de uma agenda:** o celular baixa o arquivo desse endereço.

Os pedidos vão direto do celular ao Google, à Microsoft ou ao endereço colado, ao abrir o app, quando a última leitura tem mais de cinco minutos. Das agendas conectadas, ficam no celular o endereço da conta, o nome e a cor das agendas e, para os eventos de ontem até duas semanas à frente, o título, o início e o fim, o local, e o nome, o e-mail e a resposta de cada participante. A descrição do evento vem na resposta do serviço, mas não é guardada.

Quando você começa uma nota a partir de um evento, o título vai para a nota e os participantes vão para a sua lista de pessoas. Dali eles podem ir ao serviço de IA, como descrito acima.

### Dados recebidos do Google

O uso e a transferência, para qualquer outro app, de informações que o Açaí recebe das APIs do Google seguem a [Política de Dados do Usuário dos Serviços de API do Google](https://developers.google.com/terms/api-services-user-data-policy), inclusive os requisitos de Uso Limitado. Não usamos esses dados para anúncios, não os vendemos e não os usamos para treinar modelos de IA.

### Como desconectar e apagar

- **Uma agenda:** Configurações, Agendas, toque na agenda e em "Remover do Açaí". Os eventos e o acesso saem do celular. No Google, o Açaí também pede o fim do acesso: confira em [conexões da sua conta](https://myaccount.google.com/connections) e remova o Açaí ali se ele ainda aparecer. O Google trata o celular e o computador como um acesso só: se o Açaí do computador usa a mesma conta, ele também perde o acesso à agenda, e será preciso conectar de novo lá. O mesmo vale para “Apagar tudo”. Na Microsoft, retire o acesso nas [permissões da sua conta](https://account.live.com/consent/Manage) (contas do trabalho ou da escola: [myapps.microsoft.com](https://myapps.microsoft.com)). As notas que você fez continuam.
- **Um serviço de IA:** em Configurações, Inteligência artificial, "Desconectar". A chave ou o acesso sai do celular. Para apagar o que já foi enviado, peça ao serviço.
- **Tudo:** em Configurações, "Apagar tudo" remove os dados do aparelho. Desinstalar o app também. Cópias em um backup do iPhone ficam no backup.

## O que mais pode sair do seu computador

A [página do projeto](README.pt-BR.md#o-que-sai-do-seu-computador) lista tudo e diz quando acontece: transcrição pela internet, as outras agendas, conexões, compartilhamento, downloads e atualizações.

## Apagar tudo

**Configurações → Seus dados → Apagar todos os dados** apaga as notas, as transcrições, as gravações, os anexos, os eventos da agenda, os acessos e as cópias que o Açaí fez antes de você restaurar um backup. Ele também pede ao Google para encerrar o acesso à sua agenda. Ele não alcança:

- backups e exportações que você salvou em outro lugar;
- o que já foi enviado a outros serviços;
- a autorização na sua conta Google, se não havia internet naquele momento. Você pode remover [na página do Google](https://myaccount.google.com/connections).

Desinstalar o Açaí mantém as suas notas no computador.

## Crianças

O Açaí não é feito para menores de 13 anos.

## Mudanças nesta política

Uma mudança é publicada nesta página com uma data nova. O histórico deste arquivo mostra o que mudou.

## Contato

Escreva para [help@acainotes.com.br](mailto:help@acainotes.com.br). Usamos o seu endereço e o que você escrever só para responder. A mensagem passa pelo Cloudflare e chega em uma caixa do Gmail.

Você também pode [abrir uma issue](https://github.com/lucas-andrade-barbosa/acai/issues). As issues são públicas, então não ponha dados pessoais nelas.

### Como os dados sensíveis são protegidos

Dados sensíveis aqui são os dados que o Açaí recebe do Google (suas agendas e eventos) e os tokens de acesso a eles. Eles são protegidos assim:

- **Em trânsito:** toda chamada ao Google vai por HTTPS (TLS), direto do seu computador ou celular para o Google. Não há servidor nosso no meio, então ninguém do projeto consegue interceptar ou ler.
- **Tokens guardados:** os tokens ficam só no cofre de credenciais do sistema operacional, criptografados pelo Windows, pelas Chaves no Mac, pelo GNOME Keyring ou KWallet no Linux, e pelo cofre do sistema no iPhone e no Android. Eles nunca são escritos nos arquivos do Açaí, nunca são enviados para nós e nunca aparecem no aplicativo.
- **Dados da agenda guardados:** os eventos ficam em cache só no seu aparelho, na sua pasta de usuário, para o aplicativo mostrar suas reuniões. Nós não recebemos cópia. O cache é apagado quando você remove a conta em Configurações → Agenda, ou quando apaga todos os dados.
- **Controle de acesso:** como não há servidor nem conta nossa, nenhum funcionário, contratado ou outro usuário acessa seus dados. Só programas rodando na sua conta de usuário, no seu aparelho, leem o cache local, igual a qualquer arquivo seu.
- **Acesso mínimo:** o Açaí pede só as três permissões de agenda da tabela acima, usa cada uma só para o recurso mostrado nela, e segue a Política de Dados do Usuário dos Serviços de API do Google, incluindo os requisitos de Uso Limitado. Dados do Google não são usados para anúncios, não são vendidos e não são usados para treinar modelos de IA.
- **Revogação:** remover a conta no Açaí apaga os eventos e tokens locais e pede ao Google para revogar o acesso. Você também pode revogar quando quiser na página de conexões da sua conta Google.
