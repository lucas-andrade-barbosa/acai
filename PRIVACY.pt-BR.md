[English](PRIVACY.md) · **Português (Brasil)**

# Política de privacidade do Açaí

Última atualização: 25 de dezembro de 2026

O Açaí é um programa gratuito e de código aberto que grava, transcreve e escreve as notas das suas reuniões no seu computador. Ele não tem conta própria, e nós não temos nenhum servidor que receba os seus dados. Ninguém do projeto vê as suas notas, as suas gravações nem a sua agenda.

Esta página diz o que o Açaí faz com os seus dados, e com os dados que recebe do Google quando você conecta a sua agenda. Se houver diferença entre os dois idiomas, vale o texto em inglês.

## O que o Açaí guarda no seu computador

- Notas, transcrições, pessoas, conversas, anexos e configurações, em `%APPDATA%\Acai` no Windows, `~/Library/Application Support/Acai` no Mac e `~/.config/Acai` no Linux. Esses arquivos não são criptografados.
- Os eventos das agendas que você conecta, no mesmo lugar.
- As chaves e os acessos dos serviços que você conecta, criptografados pelo Windows, pelas Chaves no Mac, e pelo GNOME Keyring ou KWallet no Linux. Sem nenhum desses dois, o Linux guarda com uma proteção fraca, e o aplicativo avisa.
- O som de uma reunião só até virar texto, a não ser que você escolha guardar. Se uma parte não puder ser transcrita, o som dela fica na nota até você apagar.

O Açaí não envia dados de uso nem relatórios de erro, e não mostra anúncios.

## Google Agenda

Conectar o Google Agenda é opcional. Você entra na página do próprio Google, no seu navegador. O Açaí nunca vê a sua senha.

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

- **O serviço de IA que você conectou.** Para escrever as notas de uma reunião, o Açaí envia o título, a data, o horário e os nomes dos participantes, junto com a transcrição e o que você digitou. Se um convidado não tem nome, vai no lugar a parte do endereço antes do @. Isso acontece sozinho depois de cada gravação, se você conectou um serviço de IA. Dá para desligar em **Configurações → Notas da IA**. Os mesmos dados podem ir quando você conversa com a IA sobre as suas notas, ou pede um resumo antes da reunião ou uma mensagem depois dela. O Açaí não envia à IA a descrição, o local nem o link da reunião.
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
