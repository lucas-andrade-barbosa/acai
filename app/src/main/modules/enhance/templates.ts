import { AppError } from '@shared/contract'
import type { TemplateText } from '@shared/contracts/team'
import { USUAL_TEMPLATE, type TemplateChoice, type TemplateInput } from '@shared/contracts/enhance'
import type { Id, Template } from '@shared/types'
import { fromJson, newId, type Db } from '../../core/db'
import type { HandedTexts } from '../../services'

type Lang = 'pt-BR' | 'en'
type Text = Record<Lang, string>
interface Starter { id: Id; name: Text; context: Text; sections: { title: Text; instructions?: Text }[] }
const x = (pt: string, en: string): Text => ({ 'pt-BR': pt, en })

/** The templates that come with the app. The ids never change: notes point at them. */
export const STARTERS: Starter[] = [
  {
    id: 'acai-one-on-one', name: x('Conversa individual', 'One-on-one'), context: x('Conversa recorrente entre duas pessoas que trabalham juntas. Seja discreto com assuntos pessoais: registre o combinado, não a intimidade.', 'A recurring talk between two people who work together. Be discreet about personal matters: record what was agreed, not the private details.'),
    sections: [
      { title: x('Como as coisas estão', 'How things are going') }, { title: x('Conquistas', 'Wins') }, { title: x('Dificuldades', 'Difficulties'), instructions: x('O que atrapalha e que ajuda foi pedida.', 'What is in the way and what help was asked for.') },
      { title: x('Retorno dado e recebido', 'Feedback given and received') }, { title: x('Combinados', 'Agreements') },
    ],
  },
  {
    id: 'acai-team', name: x('Reunião de equipe', 'Team meeting'), context: x('Reunião regular em que cada pessoa conta o que fez.', 'A regular meeting where each person says what they have been doing.'),
    sections: [
      { title: x('Novidades por pessoa', 'Updates by person'), instructions: x('Um item por pessoa, com o que avançou e o que vem a seguir.', 'One item per person: what moved forward and what comes next.') },
      { title: x('Impedimentos', 'Blockers') }, { title: x('Decisões', 'Decisions') }, { title: x('Tarefas', 'Tasks') },
    ],
  },
  {
    id: 'acai-client-discovery', name: x('Primeira conversa com cliente', 'First client call'), context: x('Conversa para entender se e como podemos ajudar. As palavras do cliente valem mais que as nossas.', 'A conversation to find out whether and how we can help. The client\'s words matter more than ours.'),
    sections: [
      { title: x('Quem é o cliente', 'Who the client is') }, { title: x('Situação de hoje', 'Where they are today') }, { title: x('Problemas e o custo deles', 'Problems and what they cost') }, { title: x('O que esperam', 'What they hope for') },
      { title: x('Como decidem', 'How they decide'), instructions: x('Pessoas envolvidas, orçamento, prazo e alternativas em análise.', 'People involved, budget, timing and alternatives being considered.') },
      { title: x('Dúvidas e objeções', 'Questions and objections') }, { title: x('Próximos passos', 'Next steps') },
    ],
  },
  {
    id: 'acai-client-follow-up', name: x('Acompanhamento de cliente', 'Client check-in'), context: x('Conversa com quem já é cliente.', 'A talk with someone who is already a client.'),
    sections: [{ title: x('O que mudou desde a última conversa', 'What changed since last time') }, { title: x('Satisfação e reclamações', 'Satisfaction and complaints') }, { title: x('Pedidos', 'Requests') }, { title: x('Riscos e oportunidades', 'Risks and opportunities') }, { title: x('Combinados', 'Agreements') }],
  },
  {
    id: 'acai-job-interview', name: x('Entrevista de emprego', 'Job interview'), context: x('Entrevista em que a pessoa das notas avalia alguém. Separe fatos ditos pelo candidato de impressões. Não registre idade, família, saúde, religião nem outros dados que não dizem respeito ao trabalho.', 'An interview where the note taker assesses someone. Keep facts the candidate stated apart from impressions. Do not record age, family, health, religion or anything else unrelated to the job.'),
    sections: [{ title: x('Experiência relevante', 'Relevant experience') }, { title: x('Exemplos concretos', 'Concrete examples'), instructions: x('Situação, o que a pessoa fez e o resultado.', 'The situation, what the person did and the result.') }, { title: x('Motivação e expectativas', 'Motivation and expectations') }, { title: x('Pontos a verificar', 'Points to check') }, { title: x('Perguntas do candidato', 'Questions from the candidate') }, { title: x('Próximos passos', 'Next steps') }],
  },
  {
    id: 'acai-project', name: x('Projeto', 'Project'), context: x('Início ou acompanhamento de um projeto.', 'The start or a review of a project.'),
    sections: [{ title: x('Objetivo', 'Goal') }, { title: x('Situação', 'Status') }, { title: x('Decisões e motivos', 'Decisions and reasons') }, { title: x('Riscos', 'Risks') }, { title: x('Prazos', 'Dates') }, { title: x('Quem faz o quê', 'Who does what') }],
  },
  {
    id: 'acai-user-research', name: x('Conversa com usuário', 'User research'), context: x('Pesquisa para aprender com quem usa um produto. Prefira o que a pessoa fez ao que ela acha que faria.', 'Research to learn from someone who uses a product. Prefer what the person did over what they think they would do.'),
    sections: [{ title: x('Quem é a pessoa', 'Who the person is') }, { title: x('Como faz hoje', 'How they do it today') }, { title: x('Dificuldades', 'Struggles') }, { title: x('Frases marcantes', 'Telling quotes'), instructions: x('Até cinco, com as palavras exatas da transcrição.', 'Up to five, in the exact words of the transcript.') }, { title: x('Aprendizados', 'Learnings') }],
  },
  {
    id: 'acai-ideas', name: x('Sessão de ideias', 'Brainstorm'), context: x('Conversa aberta para gerar ideias. Registre também as descartadas e por quê.', 'An open conversation to come up with ideas. Record the discarded ones too, and why.'),
    sections: [{ title: x('Pergunta de partida', 'Starting question') }, { title: x('Ideias', 'Ideas'), instructions: x('Agrupe as parecidas e diga quem propôs.', 'Group similar ones and say who proposed them.') }, { title: x('Favoritas e descartadas', 'Favourites and discarded') }, { title: x('O que testar', 'What to try') }],
  },
  {
    id: 'acai-class', name: x('Aula ou palestra', 'Class or talk'), context: x('Uma pessoa explica e as outras aprendem. Escreva para estudar depois.', 'One person explains and the others learn. Write for studying later.'),
    sections: [{ title: x('Ideia central', 'Main idea') }, { title: x('Conceitos', 'Concepts'), instructions: x('Cada conceito com uma explicação curta e o exemplo usado.', 'Each concept with a short explanation and the example used.') }, { title: x('Perguntas e respostas', 'Questions and answers') }, { title: x('Para aprofundar', 'To look into') }],
  },
  {
    id: 'acai-board', name: x('Conselho ou diretoria', 'Board meeting'), context: x('Registro formal, em tom neutro.', 'A formal record in a neutral tone.'),
    sections: [{ title: x('Resultados apresentados', 'Results presented') }, { title: x('Assuntos discutidos', 'Matters discussed') }, { title: x('Deliberações', 'Resolutions'), instructions: x('O que foi aprovado ou recusado, e por quem quando houve divergência.', 'What was approved or rejected, and by whom when views differed.') }, { title: x('Encaminhamentos', 'Follow-ups') }],
  },
]

interface Row { id: string; name: string; icon: string | null; category: string; context: string; sections: string; builtin: number; enabled: number; position: number; style: string; favorite: number }
const toTemplate = (r: Row): Template => ({ id: r.id, name: r.name, icon: r.icon, category: r.category, context: r.context, sections: fromJson(r.sections, []), builtin: !!r.builtin, enabled: !!r.enabled, position: r.position, style: fromJson(r.style, {}), favorite: !!r.favorite })

/** `builtin` means "as it came with the app"; once edited, a starter is the person's and keeps its id. */
export class Templates {
  constructor(private db: Db, private changed: () => void) {}

  /** Writes the starters in the app's language, leaving alone the ones the person edited or hid. */
  seed(lang: Lang): void {
    this.db.tx(() => {
      for (const [i, s] of STARTERS.entries()) {
        this.db.run(`INSERT INTO templates (id, name, context, sections, builtin, position) VALUES (:id, :name, :context, :sections, 1, :position)
          ON CONFLICT(id) DO UPDATE SET name = excluded.name, context = excluded.context, sections = excluded.sections, style = '{}' WHERE builtin = 1`,
        { id: s.id, name: s.name[lang], context: s.context[lang], sections: JSON.stringify(s.sections.map((c) => ({ title: c.title[lang], instructions: c.instructions?.[lang] ?? '' }))), position: i })
      }
    })
    this.changed()
  }
  /** The favourites first; every place where one is chosen keeps this order. */
  list(): Template[] { return this.db.all<Row>('SELECT * FROM templates ORDER BY favorite DESC, position, name COLLATE NOCASE').map(toTemplate) }
  get(id: Id): Template | null { const r = this.db.get<Row>('SELECT * FROM templates WHERE id = :id', { id }); return r ? toTemplate(r) : null }
  /**
   * The template a note gets from its folder, or from the closest folder around it; null when none has one, and
   * `usual` when it says to use the usual one. With several folders, the one it was added to first decides: they can be added in the same
   * millisecond, and then the order they were written in tells.
   */
  forNote(noteId: Id): TemplateChoice | typeof USUAL_TEMPLATE | null { return this.around('SELECT folder_id, added_at, rowid FROM note_folders WHERE note_id = :id', noteId) }
  /** The same for a folder and the ones around it. */
  forFolder(folderId: Id): TemplateChoice | typeof USUAL_TEMPLATE | null { return this.around('SELECT id, 0, 0 FROM folders WHERE id = :id', folderId) }
  private around(from: string, id: Id): TemplateChoice | typeof USUAL_TEMPLATE | null {
    const found = this.db.get<{ template_id: string; folder_id: string; name: string }>(`WITH RECURSIVE start(folder_id, added_at, nth) AS (${from}),
      up(folder_id, added_at, nth, depth) AS (
        SELECT folder_id, added_at, nth, 0 FROM start
        UNION ALL SELECT f.parent_id, up.added_at, up.nth, up.depth + 1 FROM up JOIN folders f ON f.id = up.folder_id WHERE f.parent_id IS NOT NULL AND up.depth < 50)
      SELECT d.template_id, f.id AS folder_id, f.name FROM up JOIN folder_templates d ON d.folder_id = up.folder_id JOIN folders f ON f.id = up.folder_id
      ORDER BY up.added_at, up.nth, up.depth LIMIT 1`, { id })
    if (!found || found.template_id === USUAL_TEMPLATE) return found ? USUAL_TEMPLATE : null
    return { templateId: found.template_id, from: { by: 'folder', folderId: found.folder_id, folder: found.name } }
  }
  folderName(id: Id): string | null { return this.db.get<{ name: string }>('SELECT name FROM folders WHERE id = :id', { id })?.name ?? null }
  byFolder(): Record<Id, Id> {
    return Object.fromEntries(this.db.all<{ folder_id: string; template_id: string }>('SELECT * FROM folder_templates').map((r) => [r.folder_id, r.template_id]))
  }
  setForFolder(folderId: Id, templateId: Id | null): void {
    if (this.folderName(folderId) === null) throw new AppError('folder_not_found', 'This folder no longer exists.')
    if (templateId && templateId !== USUAL_TEMPLATE && !this.get(templateId)) throw new AppError('template_not_found', 'This template no longer exists.')
    if (templateId) this.db.run('INSERT INTO folder_templates (folder_id, template_id) VALUES (:folderId, :templateId) ON CONFLICT(folder_id) DO UPDATE SET template_id = excluded.template_id', { folderId, templateId })
    else this.db.run('DELETE FROM folder_templates WHERE folder_id = :folderId', { folderId })
    this.changed()
  }
  save(input: TemplateInput): Template {
    const old = input.id ? this.get(input.id) : null
    if (input.id && !old) throw new AppError('template_not_found', 'This template no longer exists.')
    const id = old?.id ?? newId()
    const next = { name: input.name, context: input.context ?? '', sections: (input.sections ?? []).map((s) => ({ title: s.title, instructions: s.instructions ?? '' })), enabled: input.enabled ?? true }
    const style = JSON.stringify(input.style ?? old?.style ?? {}), favorite = input.favorite ?? old?.favorite ?? false
    // hiding a starter or making it a favourite does not make it the person's own
    const same = !!old?.builtin && old.name === next.name && old.context === next.context && JSON.stringify(old.sections) === JSON.stringify(next.sections) && JSON.stringify(old.style) === style
    this.db.run(`INSERT INTO templates (id, name, context, sections, builtin, enabled, style, favorite, position) VALUES (:id, :name, :context, :sections, 0, :enabled, :style, :favorite, (SELECT COALESCE(MAX(position), 0) + 1 FROM templates))
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, context = excluded.context, sections = excluded.sections, enabled = excluded.enabled, style = excluded.style, favorite = excluded.favorite, builtin = :same`,
    { id, name: next.name, context: next.context, sections: JSON.stringify(next.sections), enabled: next.enabled, style, favorite, same })
    this.changed()
    return this.get(id)!
  }
  /** The templates as they go from one person to another; `chosen` says which are used without being asked for. */
  handed(chosen: (id: Id) => boolean): HandedTexts<TemplateText> {
    const free = (name: string, but?: Id): string => {
      const taken = new Set(this.list().filter((t) => t.id !== but).map((t) => t.name.toLowerCase()))
      let next = name
      for (let n = 2; taken.has(next.toLowerCase()); n++) next = `${name.slice(0, 75).trimEnd()} ${n}`
      return next
    }
    return {
      read: (id) => { const t = this.get(id); return t && !t.builtin ? { name: t.name, text: { context: t.context, sections: t.sections, style: t.style } } : null },
      add: (name, text) => this.save({ ...text, name: free(name) }).id,
      put: (id, name, text) => { const old = this.get(id); this.save({ ...text, id, name: free(name, id), enabled: old?.enabled ?? true }) },
      runs: (id) => chosen(id) || Object.values(this.byFolder()).includes(id),
    }
  }
  /** The order counts all templates, favourites or not, so one that stops being a favourite goes back to its place. */
  place(id: Id, beside: Id, where: 'before' | 'after'): void {
    const order = this.db.all<{ id: string }>('SELECT id FROM templates ORDER BY position, name COLLATE NOCASE').map((r) => r.id)
    if (!order.includes(id) || !order.includes(beside)) throw new AppError('template_not_found', 'This template no longer exists.')
    if (id === beside) return
    const next = order.filter((x) => x !== id)
    next.splice(next.indexOf(beside) + (where === 'after' ? 1 : 0), 0, id)
    this.db.tx(() => { for (const [position, x] of next.entries()) this.db.run('UPDATE templates SET position = :position WHERE id = :x', { position, x }) })
    this.changed()
  }
  remove(id: Id, lang: Lang): void {
    if (STARTERS.some((s) => s.id === id)) { this.db.run('UPDATE templates SET builtin = 1, enabled = 1 WHERE id = :id', { id }); this.seed(lang) } else {
      this.db.tx(() => {
        this.db.run('DELETE FROM folder_templates WHERE template_id = :id', { id })
        // notes that only know their template lose it with this; what they were written with is kept, so that they can say so
        this.db.run(`INSERT INTO enhance_state (note_id, choice) SELECT id, :choice FROM notes WHERE template_id = :id
          ON CONFLICT(note_id) DO UPDATE SET choice = excluded.choice WHERE choice IS NULL`, { id, choice: JSON.stringify({ templateId: id, by: 'note' }) })
        this.db.run('DELETE FROM templates WHERE id = :id', { id })
      })
      this.changed()
    }
  }
}
