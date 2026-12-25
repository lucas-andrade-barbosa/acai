import type { Id, RecipeScope } from '@shared/types'
import type { Lang } from '../../language'

type Text = Record<Lang, string>
const x = (pt: string, en: string): Text => ({ 'pt-BR': pt, en })

/** The recipes that come with the app. The ids never change. */
export const STARTERS: { id: Id; name: Text; description: Text; prompt: Text; scope: RecipeScope }[] = [
  {
    id: 'acai-missed', name: x('Para quem faltou', 'For someone who missed it'), description: x('O essencial da reunião, para quem não estava lá', 'What matters from the meeting, for someone who was not there'), scope: 'note',
    prompt: x('Escreva um recado para alguém da equipe que não estava nesta reunião. Comece pelo que muda para essa pessoa, depois diga o que foi decidido e por quê, e termine com o que ainda está em aberto. No máximo 200 palavras, sem suposições sobre o que ela já sabe.',
      'Write a message to a teammate who was not in this meeting. Start with what changes for them, then say what was decided and why, and end with what is still open. At most 200 words, assuming nothing about what they already know.'),
  },
  {
    id: 'acai-email', name: x('E-mail depois da reunião', 'Follow-up email'), description: x('Um e-mail pronto para revisar e enviar', 'An email ready to check and send'), scope: 'note',
    prompt: x('Escreva um e-mail para {{destinatário=quem participou}} depois desta reunião, em tom {{tom=cordial e direto}}. Retome em uma frase o motivo da conversa, liste o que ficou combinado com responsável e prazo, e feche com um único pedido claro. Não prometa nada que não foi dito. Inclua uma sugestão de assunto.',
      'Write an email to {{recipient=the people who took part}} after this meeting, in a {{tone=warm and direct}} tone. Recall in one sentence why we talked, list what was agreed with who does it and by when, and close with one clear request. Promise nothing that was not said. Include a suggested subject line.'),
  },
  {
    id: 'acai-commitments', name: x('Quem ficou de fazer o quê', 'Who will do what'), description: x('Compromissos, com responsável e prazo', 'Commitments, with who and when'), scope: 'note',
    prompt: x('Liste cada compromisso assumido nesta reunião, um por linha: quem, o quê e até quando. Quando faltar o responsável ou o prazo, escreva "sem responsável" ou "sem prazo" em vez de adivinhar. Separe no fim as ideias que alguém citou mas ninguém assumiu.',
      'List every commitment made in this meeting, one per line: who, what and by when. When the person or the date is missing, write "nobody named" or "no date" instead of guessing. At the end, list apart the ideas someone raised but nobody took on.'),
  },
  {
    id: 'acai-review', name: x('Como eu conduzi', 'How I did'), description: x('Um retorno honesto sobre a sua participação', 'Honest feedback on your part in the meeting'), scope: 'note',
    prompt: x('Avalie como eu participei desta reunião, como faria uma colega experiente e franca. Aponte dois momentos que ajudaram a conversa e dois que atrapalharam, cada um com o trecho que mostra isso. Diga que pergunta importante eu deixei de fazer e o que eu poderia tentar na próxima.',
      'Assess how I took part in this meeting, the way an experienced and frank colleague would. Point out two moments that helped the conversation and two that got in its way, each with the passage that shows it. Say which important question I did not ask and what I could try next time.'),
  },
  {
    id: 'acai-prepare', name: x('Preparar a próxima conversa', 'Prepare the next talk'), description: x('O que lembrar antes de falar com alguém de novo', 'What to remember before talking to someone again'), scope: 'library',
    prompt: x('Vou conversar com {{pessoa ou empresa}}. Procure nossas reuniões anteriores e me prepare: em que pé ficamos, o que cada lado prometeu e ainda não entregou, assuntos delicados e três perguntas que valem a pena fazer desta vez. Dê as datas.',
      'I am about to talk to {{person or company}}. Look through our earlier meetings and prepare me: where we left things, what each side promised and has not delivered, sensitive subjects, and three questions worth asking this time. Give the dates.'),
  },
  {
    id: 'acai-week', name: x('Minha semana', 'My week'), description: x('O que andou, o que travou e o que ficou pendente', 'What moved, what got stuck and what is pending'), scope: 'library',
    prompt: x('Leia as reuniões dos últimos sete dias e escreva um balanço da minha semana: o que avançou, o que travou e por quê, e o que eu fiquei devendo, do mais urgente ao menos urgente. Agrupe por assunto, não por reunião.',
      'Read the meetings of the last seven days and write a review of my week: what moved forward, what got stuck and why, and what I owe, from most to least urgent. Group by subject, not by meeting.'),
  },
  {
    id: 'acai-patterns', name: x('O que se repete', 'What keeps coming up'), description: x('Temas, pedidos e queixas que voltam em várias reuniões', 'Subjects, requests and complaints that return across meetings'), scope: 'library',
    prompt: x('Encontre o que volta em mais de uma reunião sobre {{assunto=qualquer assunto}}: pedidos, queixas, dúvidas ou decisões refeitas. Para cada ponto, diga em quantas reuniões aparece, quem falou e se algo mudou com o tempo. Ignore o que apareceu uma vez só.',
      'Find what comes back in more than one meeting about {{subject=any subject}}: requests, complaints, doubts or decisions made again. For each point, say in how many meetings it appears, who raised it and whether anything changed over time. Ignore what came up only once.'),
  },
]
