import type { TemplateSuggestion } from '@shared/contracts/enhance'
import { fold } from '@shared/text'
import { titleHas, type Signals } from './rules'

/**
 * Words of a title that say what the meeting is, in Portuguese and English, as `titleHas` reads them. The first that
 * fits decides, so the more telling come first: an "entrevista com usuário" is research, a "treinamento da equipe" a class.
 */
const BY_TITLE: [templateId: string, words: string][] = [
  ['acai-user-research', 'user research, user interview, usability, usabilidade, entrevista usuario, pesquisa usuario, teste usuario'],
  ['acai-job-interview', 'entrevista, interview, candidato, candidata, candidate, processo seletivo'],
  ['acai-one-on-one', '1:1, 1-1, 1on1, one on one, one-on-one, one a one, conversa individual'],
  ['acai-client-discovery', 'primeira conversa, primeira reuniao, primeiro contato, discovery, prospeccao, intro call, sales call, reuniao comercial'],
  ['acai-client-follow-up', 'acompanhamento cliente, follow cliente, follow client, check-in cliente, client check-in, qbr, customer success'],
  ['acai-ideas', 'brainstorm, brainstorming, ideacao, ideation, ideias'],
  ['acai-class', 'aula, palestra, workshop, treinamento, training, webinar, lecture'],
  ['acai-board', 'conselho, diretoria, board'],
  ['acai-team', 'daily, standup, stand-up, stand up, squad, equipe, team, reuniao time, alinhamento time'],
  ['acai-project', 'projeto, project, kickoff, kick-off, sprint, roadmap'],
]

/** Words that begin too many others ("teams", "boarding", "teamviewer"), and a "1-1" that can be part of a date: only as they are. */
const WHOLE = new Set(['team', 'board', 'squad', 'daily', '1on1', '1:1', '1-1'])
/** The names of programs for calls say where a meeting is, not what it is. */
const PROGRAMS = /\b(?:(?:microsoft|ms) teams|google meet|zoom|webex|skype|discord|whereby|jitsi|slack huddle)\b/giu

function says(title: string, words: string): boolean {
  const named = title.replace(PROGRAMS, ' '), text = fold(named.normalize('NFC'))
  return words.split(',').some((way) => {
    const word = way.trim()
    if (!WHOLE.has(word)) return titleHas(named, word)
    return new RegExp(`(?<![\\p{L}\\p{N}]|\\d[-./])${word}(?![\\p{L}\\p{N}]|[-./]\\d)`, 'u').test(text)
  })
}

/** The template that seems to fit: by the title first, then by who is there and whether the meeting repeats. */
export function suggest({ titles, who, others, repeats, met }: Signals, offered: (templateId: string) => boolean): TemplateSuggestion | null {
  const named = BY_TITLE.find(([id, words]) => offered(id) && titles.some((title) => says(title, words)))
  if (named) return { templateId: named[0], why: 'title' }
  const found: TemplateSuggestion | null =
    who === 'outside' ? (repeats || met ? { templateId: 'acai-client-follow-up', why: 'outsideKnown' } : { templateId: 'acai-client-discovery', why: 'outsideNew' })
    : others === 1 ? { templateId: 'acai-one-on-one', why: 'oneToOne' }
    : others > 1 && repeats && who === 'company' ? { templateId: 'acai-team', why: 'team' }
    : null
  return found && offered(found.templateId) ? found : null
}
