// The invented meeting of design/launch/content.mjs in Portuguese, line by line in the same order. The page and its pictures use it.
export const TALK = [
  [null, 4, 'Bom dia, pessoal. Vamos fechar a página de reservas hoje, para a Inês começar a desenhar.'],
  ['Theo', 11, 'Fiquei no guichê no sábado. Quase ninguém pergunta do assento. Perguntam que horas sai a última barca de volta.'],
  ['Inês', 21, 'Então o horário da volta tem que estar na primeira tela, antes de qualquer assento.'],
  [null, 28, 'Combinado. A última barca de volta vai no alto, em letra grande.'],
  ['Nora', 35, 'Dá para tirar também a etapa de criar conta? As pessoas reservam uma vez por ano. Ninguém vai lembrar a senha.'],
  ['Theo', 44, 'Sem conta, como elas trocam a passagem?'],
  ['Nora', 50, 'Com um link no e-mail de confirmação. O guichê já faz isso à mão.'],
  [null, 58, 'Boa. Sem conta na primeira versão, e um link para trocar a passagem.'],
  ['Inês', 66, 'Preciso da tabela de inverno para desenhar com horários de verdade. Quem tem?'],
  ['Theo', 73, 'Eu tenho. Mando para você até quinta.'],
  ['Nora', 79, 'Falta decidir uma coisa: a vaga de bicicleta também é vendida na página nova, ou só no guichê?'],
  [null, 87, 'Vamos perguntar à tripulação primeiro. Eu passo no píer amanhã de manhã.'],
]
export const NOTE = {
  title: 'Início da página de reservas', at: '2026-11-17T10:00', people: ['Nora', 'Theo', 'Inês'], folder: 'Página de reservas', tags: ['Design'],
  ai: [
    ['h', 'Decisões'],
    ['li', 'O horário da última barca de volta vai no alto da primeira tela, em letra grande.', [2, 3]],
    ['li', 'Sem conta na primeira versão: um link no e-mail troca a passagem.', [6, 7]],
    ['h', 'O que ouvimos no guichê'],
    ['li', 'Quase ninguém pergunta do assento. Perguntam da última barca de volta.', [1]],
    ['li', 'As pessoas reservam uma vez por ano e não lembram a senha.', [4]],
    ['h', 'Próximos passos'],
    ['todo', 'Theo manda a tabela de inverno para a Inês até quinta.', [9]],
    ['todo', 'Inês desenha a primeira tela com horários de verdade.', [2, 8]],
    ['todo', 'Perguntar à tripulação sobre as bicicletas, no píer, amanhã.', [11]],
    ['h', 'Dúvidas em aberto'],
    ['li', 'A vaga de bicicleta é vendida na página ou só no guichê?', [10]],
  ],
  mine: ['última barca de volta = primeira coisa da página', 'sem senha!', 'Theo tem a tabela de inverno', 'bicicletas: perguntar à tripulação'],
}
export const OTHERS = [
  { title: 'Mapa de assentos: primeiros desenhos', at: '2026-11-16T14:30', people: ['Inês'], folder: 'Página de reservas', tags: ['Design'], ai: [['h', 'Decisões'], ['li', 'O mapa vem depois dos horários e dá para pular.'], ['h', 'Próximos passos'], ['todo', 'Inês testa o mapa num celular pequeno.']] },
  { title: 'Uma manhã no guichê', at: '2026-11-14T09:00', people: ['Theo'], folder: 'Entrevistas', tags: ['Pesquisa'], ai: [['h', 'O que perguntaram'], ['li', 'Que horas sai a última barca de volta.'], ['li', 'Se a bicicleta pode ir a bordo, e quanto custa.'], ['li', 'Onde esperar quando chove.']] },
  { title: 'Entrevista: quem vai de bicicleta', at: '2026-11-12T17:30', people: ['Theo'], folder: 'Entrevistas', tags: ['Pesquisa'], ai: [['h', 'O que ouvimos'], ['li', 'Ela pega a primeira barca todo dia e confere os horários num cartão de papel na carteira.'], ['li', 'Pagaria pela vaga da bicicleta na internet, se ficasse guardada até a partida.']] },
  { title: 'Conversa da semana', at: '2026-11-10T09:30', people: ['Nora', 'Theo', 'Inês'], folder: 'Semanais', tags: [], ai: [['h', 'Próximos passos'], ['todo', 'Nora reserva a sala para a reunião de início.']] },
]
export const FOLDERS = ['Página de reservas', 'Entrevistas', 'Semanais']
export const CHAT = {
  title: 'O que sabemos sobre as bicicletas?',
  question: 'O que já sabemos sobre levar bicicleta a bordo?',
  answer: [
    'O assunto aparece em três reuniões, e ainda não há decisão.',
    '',
    '- No guichê, perguntam se a bicicleta pode ir a bordo e quanto custa. [1]',
    '- Uma passageira pagaria pela vaga na internet, se ficasse guardada até a partida. [2]',
    '- Na reunião de início, a dúvida ficou em aberto: vender na página ou só no guichê. [3]',
    '',
    '**Próximo passo:** perguntar à tripulação no píer, antes de a Inês desenhar essa parte.',
  ].join('\n'),
  sources: [['Uma manhã no guichê', null, 'Se a bicicleta pode ir a bordo, e quanto custa.'], ['Entrevista: quem vai de bicicleta', null, 'Pagaria pela vaga da bicicleta na internet, se ficasse guardada até a partida.'], ['Início da página de reservas', 10]],
}
