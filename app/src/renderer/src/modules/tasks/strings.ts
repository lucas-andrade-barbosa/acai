import type { Dict, Lang } from '../../core/i18n'

export const strings: Record<Lang, Dict> = {
  'pt-BR': {
    'tasks.title': 'Tarefas', 'tasks.views': 'Quais tarefas mostrar', 'tasks.state.open': 'Abertas', 'tasks.state.done': 'Concluídas', 'tasks.mine': 'Minhas',
    'tasks.search': 'Buscar tarefas', 'tasks.by': 'Agrupar por', 'tasks.by.due': 'Por prazo', 'tasks.by.person': 'Por pessoa', 'tasks.by.meeting': 'Por reunião',
    'tasks.group.late': 'Atrasadas', 'tasks.group.today': 'Hoje', 'tasks.group.tomorrow': 'Amanhã', 'tasks.group.week': 'Próximos 7 dias', 'tasks.group.later': 'Mais adiante', 'tasks.group.dated': 'Com prazo', 'tasks.group.none': 'Sem prazo', 'tasks.group.nobody': 'Sem responsável',
    'tasks.empty': 'Nenhuma tarefa ainda', 'tasks.empty.body': 'O que ficou combinado nas reuniões aparece aqui, e também os itens com caixinha das suas notas.',
    'tasks.empty.open': 'Nada em aberto', 'tasks.empty.done': 'Nada concluído ainda', 'tasks.nothing': 'Nada encontrado',
    'tasks.check': 'Concluir: {title}', 'tasks.edit': 'Editar: {title}', 'tasks.text': 'Texto da tarefa', 'tasks.owner': 'Responsável', 'tasks.owner.of': 'Responsável: {name}', 'tasks.owner.proposed': 'Responsável sugerido pela IA: {name}', 'tasks.owner.search': 'Buscar uma pessoa', 'tasks.proposed': 'sugestão',
    'tasks.due': 'Prazo', 'tasks.due.of': 'Prazo: {date}', 'tasks.due.late': 'Atrasada, prazo: {date}', 'tasks.due.of.proposed': 'Prazo sugerido pela IA: {date}', 'tasks.due.late.proposed': 'Atrasada, prazo sugerido pela IA: {date}', 'tasks.due.clear': 'Sem prazo',
    'tasks.note': 'Abrir a nota: {title}', 'tasks.line.at': 'Ver na conversa, em {time}', 'tasks.options': 'Opções: {title}', 'tasks.reword': 'Editar texto',
    'tasks.completed': 'Tarefa concluída', 'tasks.reopened': 'Tarefa reaberta', 'tasks.delete.confirm': 'Excluir esta tarefa?', 'tasks.delete.body': 'O item também sai da nota. Não dá para desfazer.',
    'error.task_not_found': 'Esta tarefa não existe mais.', 'error.task_writing': 'As notas desta reunião estão sendo escritas. Tente de novo quando terminarem.',
  },
  en: {
    'tasks.title': 'Tasks', 'tasks.views': 'Which tasks to show', 'tasks.state.open': 'Open', 'tasks.state.done': 'Done', 'tasks.mine': 'Mine',
    'tasks.search': 'Search tasks', 'tasks.by': 'Group by', 'tasks.by.due': 'By due date', 'tasks.by.person': 'By person', 'tasks.by.meeting': 'By meeting',
    'tasks.group.late': 'Overdue', 'tasks.group.today': 'Today', 'tasks.group.tomorrow': 'Tomorrow', 'tasks.group.week': 'Next 7 days', 'tasks.group.later': 'Later', 'tasks.group.dated': 'With a due date', 'tasks.group.none': 'No due date', 'tasks.group.nobody': 'Nobody yet',
    'tasks.empty': 'No tasks yet', 'tasks.empty.body': 'What was agreed in your meetings shows up here, along with the checkboxes in your own notes.',
    'tasks.empty.open': 'Nothing open', 'tasks.empty.done': 'Nothing done yet', 'tasks.nothing': 'Nothing found',
    'tasks.check': 'Done: {title}', 'tasks.edit': 'Edit: {title}', 'tasks.text': 'Text of the task', 'tasks.owner': 'Owner', 'tasks.owner.of': 'Owner: {name}', 'tasks.owner.proposed': 'Owner suggested by AI: {name}', 'tasks.owner.search': 'Search people', 'tasks.proposed': 'suggested',
    'tasks.due': 'Due date', 'tasks.due.of': 'Due: {date}', 'tasks.due.late': 'Overdue, due: {date}', 'tasks.due.of.proposed': 'Due, suggested by AI: {date}', 'tasks.due.late.proposed': 'Overdue, due date suggested by AI: {date}', 'tasks.due.clear': 'No due date',
    'tasks.note': 'Open the note: {title}', 'tasks.line.at': 'Show in the conversation, at {time}', 'tasks.options': 'Options: {title}', 'tasks.reword': 'Edit text',
    'tasks.completed': 'Task done', 'tasks.reopened': 'Task open again', 'tasks.delete.confirm': 'Delete this task?', 'tasks.delete.body': 'It also leaves the note. This cannot be undone.',
    'error.task_not_found': 'This task no longer exists.', 'error.task_writing': 'The notes of this meeting are being written. Try again when they are done.',
  },
}
