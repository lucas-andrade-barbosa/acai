import { fill, type Html } from './html.ts'
import type { Lang } from './i18n.ts'

/** Words of the administration pages. */
const pt = {
  'title': 'Administração', 'none': 'Você não administra nenhum espaço de trabalho.', 'manage': 'Administrar', 'saved': 'Alterações salvas.',
  'members': 'Pessoas', 'name': 'Nome', 'email': 'E-mail', 'role': 'Função', 'since': 'Desde', 'change': 'Mudar', 'remove': 'Remover', 'leave': 'Sair do espaço de trabalho', 'actions': 'Ações',
  'remove.title': 'Remover {name}?',
  'remove.body': '{name} perde o acesso agora. Os links que essa pessoa compartilhou neste espaço de trabalho são apagados, e o que ela oferecia à equipe também. Também sai dos grupos. Não dá para desfazer.',
  'remove.confirm': 'Remover de {workspace}', 'back': 'Voltar',
  'invites': 'Convites em aberto', 'invites.none': 'Nenhum convite em aberto.', 'invites.until': 'Vale até', 'invites.cancel': 'Cancelar convite',
  'invite': 'Convidar', 'invite.send': 'Criar convite', 'invite.sent': 'Convite enviado para {email}.',
  'invite.link': 'O servidor não envia e-mail. Entregue este link somente a {email}; quem o tiver entra com esse endereço. Ele vale por 7 dias e aparece só agora.',
  'policy': 'Regras de compartilhamento', 'policy.publicLinks': 'Permitir links para qualquer pessoa e convites de fora', 'policy.transcripts': 'Permitir incluir a transcrição',
  'policy.maxExpiry': 'Validade máxima de um link, em dias (vazio: sem limite)', 'policy.retention': 'Apagar links que não são atualizados há quantos dias (vazio: nunca)',
  'policy.warning': 'Uma regra mais restrita vale também para o que já está compartilhado, e o que ela apaga não volta.', 'policy.confirm': 'Entendi: aplicar a regra mais restrita',
  'policy.save': 'Salvar regras',
  'usage': 'Uso', 'usage.members': 'Pessoas', 'usage.private': 'Notas compartilhadas com pessoas escolhidas', 'usage.workspace': 'Notas compartilhadas com o espaço de trabalho', 'usage.public': 'Notas com link para qualquer pessoa',
  'usage.storage': 'Texto armazenado', 'storage.limit': 'Cada pessoa pode guardar até {limit} neste servidor, somando todos os espaços de trabalho. Abaixo, o que está guardado neste espaço de trabalho, incluindo links vencidos ainda não apagados.', 'storage.copies': 'Cópias e notas de pastas',
  'yes': 'Sim', 'no': 'Não',
  'sessions': 'Sessões', 'sessions.about': 'Encerrar as sessões faz a pessoa entrar de novo, no aplicativo e no navegador. Não muda a senha nem remove do espaço de trabalho.',
  'sessions.open': 'Abertas', 'sessions.last': 'Último uso (UTC)', 'sessions.count': '{app} no aplicativo, {web} no navegador',
  'sessions.never': 'Nenhum', 'sessions.end': 'Encerrar sessões', 'sessions.end.mine': 'Encerrar minhas outras sessões', 'sessions.elsewhere': 'Também participa de um espaço de trabalho que você não administra: as sessões não aparecem aqui.',
  'links': 'Links abertos', 'links.none': 'Nenhum link aberto.', 'links.owner': 'De', 'links.made': 'Criado em', 'links.who': 'Quem abre', 'links.transcript': 'Transcrição', 'links.expires': 'Vale até',
  'links.never': 'sem prazo', 'links.first': 'Ver os primeiros', 'links.more': 'Ver mais links',
  'links.who.private': 'Pessoas escolhidas', 'links.who.workspace': 'O espaço de trabalho', 'links.who.public': 'Qualquer pessoa com o link',
  'links.revoke': 'Revogar', 'links.revoke.title': 'Revogar o link de {name}?', 'links.revoke.body': 'O link para de funcionar agora e a cópia no servidor é apagada. A nota continua no computador de quem compartilhou. Não dá para desfazer.', 'links.revoke.confirm': 'Revogar o link',
  'offers': 'Modelos e receitas da equipe', 'offers.none': 'Ninguém oferece nada.', 'offers.about': 'Modelos de nota e receitas do chat que alguém oferece aos colegas. O nome e o texto não aparecem aqui.',
  'offers.what': 'O quê', 'offers.template': 'Modelo de nota', 'offers.recipe': 'Receita', 'offers.changed': 'Última mudança', 'offers.who': 'Quem vê', 'offers.who.workspace': 'O espaço de trabalho', 'offers.who.groups': 'Grupos escolhidos', 'offers.more': 'Ver mais',
  'offers.remove': 'Tirar', 'offers.remove.title': 'Tirar o que {name} oferece?', 'offers.remove.body': 'Os colegas deixam de ver, e a cópia no servidor é apagada. O texto continua no computador de quem ofereceu, e com quem já pegou uma cópia. Não dá para desfazer.', 'offers.remove.confirm': 'Tirar da equipe',
  'action.offer.created.workspace': 'Ofereceu um texto ao espaço de trabalho', 'action.offer.created.groups': 'Ofereceu um texto a grupos', 'action.offer.updated.workspace': 'Atualizou um texto oferecido ao espaço de trabalho', 'action.offer.updated.groups': 'Atualizou um texto oferecido a grupos', 'action.offer.deleted': 'Tirou um texto oferecido',
  'action.sessions.ended': 'Encerrou sessões',
  'groups': 'Grupos', 'groups.about': 'Um grupo reúne pessoas do espaço de trabalho. Cada pessoa pode estar em vários; quem sai do espaço de trabalho sai dos grupos.',
  'groups.none': 'Nenhum grupo ainda.', 'groups.name': 'Nome do grupo', 'groups.people': 'Pessoas', 'groups.nobody': 'Ninguém ainda', 'groups.edit': 'Editar',
  'groups.new': 'Nome do novo grupo', 'groups.create': 'Criar grupo', 'groups.title': 'Grupo {name}', 'groups.save': 'Salvar grupo',
  'groups.delete': 'Apagar este grupo', 'groups.delete.title': 'Apagar o grupo {name}?', 'groups.delete.body': 'O grupo deixa de existir, e os espaços dele são apagados. As pessoas continuam no espaço de trabalho. Não dá para desfazer.', 'groups.delete.confirm': 'Apagar o grupo',
  'spaces': 'Espaços do grupo', 'spaces.heading': 'Espaços do grupo · {name}', 'spaces.about': 'Cada espaço é de um grupo: quem participa dele lê as notas que os autores puserem ali. Você não vê as notas por aqui. As notas visíveis a todo o espaço de trabalho já têm uma lista própria.',
  'spaces.group': 'Grupo', 'spaces.notes': 'Notas', 'spaces.none': 'Nenhum espaço do grupo ainda.', 'spaces.new': 'Nome do novo espaço do grupo', 'spaces.create': 'Criar espaço', 'spaces.needs_group': 'Crie um grupo primeiro.',
  'spaces.delete': 'Apagar', 'spaces.delete.title': 'Apagar o espaço {name}?', 'spaces.delete.body': 'O grupo deixa de ler as notas por este espaço. As notas continuam com quem as compartilhou.', 'spaces.delete.confirm': 'Apagar espaço',
  'action.space.created': 'Criou espaço do grupo', 'action.space.deleted': 'Apagou espaço do grupo', 'action.space.note_added': 'Pôs uma nota num espaço do grupo', 'action.space.note_removed': 'Tirou uma nota de um espaço do grupo',
  'action.group.created': 'Criou grupo', 'action.group.changed': 'Mudou grupo', 'action.group.deleted': 'Apagou grupo',
  'log.group.was': 'antes {name}', 'log.group.added': 'entraram {people}', 'log.group.removed': 'saíram {people}',
  'unchanged': 'Nada mudou.', 'people.range': '{from} a {to} de {all} pessoas.', 'people.previous': 'Anteriores', 'people.next': 'Próximas',
  'storage.more': 'Mostrando as {count} pessoas que mais ocupam espaço.',
  'log.publicLinks': 'Links para qualquer pessoa', 'log.transcripts': 'Transcrição', 'log.maxExpiryDays': 'Validade máxima (dias)', 'log.retentionDays': 'Retenção (dias)', 'log.none': 'sem limite',
  'audit': 'Registro de atividades', 'audit.when': 'Quando (UTC)', 'audit.who': 'Quem', 'audit.what': 'O quê', 'audit.target': 'Sobre', 'audit.ip': 'Endereço', 'audit.older': 'Ver anteriores', 'audit.newest': 'Ver os mais recentes',
  'action.auth.signed_in': 'Entrou', 'action.auth.password_changed': 'Trocou a senha', 'action.member.joined': 'Entrou no espaço de trabalho', 'action.member.invited': 'Convidou', 'action.member.left': 'Saiu', 'action.member.removed': 'Removeu',
  'action.member.role.owner': 'Tornou proprietário', 'action.member.role.admin': 'Tornou administrador', 'action.member.role.member': 'Tornou membro', 'action.member.role.viewer': 'Tornou leitor',
  'action.folder.created': 'Compartilhou uma pasta', 'action.folder.changed': 'Mudou uma pasta compartilhada', 'action.folder.deleted': 'Parou de compartilhar uma pasta', 'action.folder.left': 'Saiu de uma pasta compartilhada',
  'action.invite.cancelled': 'Cancelou convite', 'action.policy.changed': 'Mudou as regras',
  'action.share.created.private': 'Compartilhou (pessoas escolhidas)', 'action.share.created.workspace': 'Compartilhou com o espaço de trabalho', 'action.share.created.public': 'Criou link para qualquer pessoa',
  'action.share.updated.private': 'Restringiu a pessoas escolhidas', 'action.share.updated.workspace': 'Atualizou para o espaço de trabalho', 'action.share.updated.public': 'Atualizou link para qualquer pessoa', 'action.share.deleted': 'Revogou um compartilhamento',
  'action.share.guest_invited': 'Convidou para ler uma nota', 'action.share.guest_removed': 'Retirou um convite de fora', 'action.share.guest_paused': 'Suspendeu um convite de fora', 'action.share.guest_resumed': 'Devolveu o acesso a alguém de fora', 'links.guests': '+{count} de fora',
  'action.share.access_granted': 'Liberou o acesso pedido', 'action.share.access_declined': 'Recusou o acesso pedido',
  'action.share.questions.none': 'Fechou as perguntas de um link', 'action.share.questions.readers': 'Permitiu perguntas a quem entrou', 'action.share.questions.anyone': 'Permitiu perguntas a qualquer pessoa',
  'action.questions.on': 'Ligou as perguntas', 'action.questions.off': 'Desligou as perguntas', 'action.questions.removed': 'Apagou o serviço de perguntas',
}

type AdminKey = keyof typeof pt

const en: Record<AdminKey, string> = {
  'title': 'Administration', 'none': 'You do not administer any workspace.', 'manage': 'Administer', 'saved': 'Changes saved.',
  'members': 'People', 'name': 'Name', 'email': 'Email', 'role': 'Role', 'since': 'Since', 'change': 'Change', 'remove': 'Remove', 'leave': 'Leave workspace', 'actions': 'Actions',
  'remove.title': 'Remove {name}?',
  'remove.body': '{name} loses access now. The links they shared in this workspace are deleted, and what they offered to the team. They also leave its groups. This cannot be undone.',
  'remove.confirm': 'Remove from {workspace}', 'back': 'Back',
  'invites': 'Open invitations', 'invites.none': 'No open invitations.', 'invites.until': 'Valid until', 'invites.cancel': 'Cancel invitation',
  'invite': 'Invite', 'invite.send': 'Create invitation', 'invite.sent': 'Invitation emailed to {email}.',
  'invite.link': 'This server sends no email. Give this link to {email} only; whoever holds it joins with that address. It is valid for 7 days and shown only now.',
  'policy': 'Sharing rules', 'policy.publicLinks': 'Allow links for anyone and invitations to outsiders', 'policy.transcripts': 'Allow the transcript to be included',
  'policy.maxExpiry': 'Longest a link may live, in days (empty: no limit)', 'policy.retention': 'Delete links not updated for how many days (empty: never)',
  'policy.warning': 'A stricter rule also applies to what is already shared, and what it deletes does not come back.', 'policy.confirm': 'I understand: apply the stricter rule',
  'policy.save': 'Save rules',
  'usage': 'Usage', 'usage.members': 'People', 'usage.private': 'Notes shared with chosen people', 'usage.workspace': 'Notes shared with the workspace', 'usage.public': 'Notes with a link for anyone',
  'usage.storage': 'Text stored', 'storage.limit': 'Each person may store up to {limit} on this server, across all workspaces. Below is what is stored in this workspace, including expired links not yet deleted.', 'storage.copies': 'Copies and folder notes',
  'yes': 'Yes', 'no': 'No',
  'sessions': 'Sessions', 'sessions.about': 'Ending sessions makes the person sign in again, in the app and in the browser. It does not change their password or remove them.',
  'sessions.open': 'Open', 'sessions.last': 'Last used (UTC)', 'sessions.count': '{app} in the app, {web} in the browser',
  'sessions.never': 'None', 'sessions.end': 'End sessions', 'sessions.end.mine': 'End my other sessions', 'sessions.elsewhere': 'Also belongs to a workspace you do not administer: their sessions are not shown here.',
  'links': 'Open links', 'links.none': 'No open links.', 'links.owner': 'From', 'links.made': 'Made on', 'links.who': 'Who can open', 'links.transcript': 'Transcript', 'links.expires': 'Valid until',
  'links.never': 'no end date', 'links.first': 'Back to the first', 'links.more': 'More links',
  'links.who.private': 'Chosen people', 'links.who.workspace': 'The workspace', 'links.who.public': 'Anyone with the link',
  'links.revoke': 'Revoke', 'links.revoke.title': 'Revoke the link from {name}?', 'links.revoke.body': 'The link stops working now and the copy on the server is deleted. The note stays on the computer of whoever shared it. This cannot be undone.', 'links.revoke.confirm': 'Revoke the link',
  'offers': 'Templates and recipes of the team', 'offers.none': 'Nobody offers anything.', 'offers.about': 'Note templates and chat recipes that someone offers to colleagues. Their name and text are not shown here.',
  'offers.what': 'What', 'offers.template': 'Note template', 'offers.recipe': 'Recipe', 'offers.changed': 'Last change', 'offers.who': 'Who sees it', 'offers.who.workspace': 'The workspace', 'offers.who.groups': 'Chosen groups', 'offers.more': 'More',
  'offers.remove': 'Remove', 'offers.remove.title': 'Remove what {name} offers?', 'offers.remove.body': 'Colleagues stop seeing it and the copy on the server is deleted. The text stays on the computer of whoever offered it, and with those who already took a copy. This cannot be undone.', 'offers.remove.confirm': 'Remove from the team',
  'action.offer.created.workspace': 'Offered a text to the workspace', 'action.offer.created.groups': 'Offered a text to groups', 'action.offer.updated.workspace': 'Updated a text offered to the workspace', 'action.offer.updated.groups': 'Updated a text offered to groups', 'action.offer.deleted': 'Removed an offered text',
  'action.sessions.ended': 'Ended sessions',
  'groups': 'Groups', 'groups.about': 'A group gathers people of the workspace. A person can be in several; leaving the workspace leaves its groups.',
  'groups.none': 'No groups yet.', 'groups.name': 'Group name', 'groups.people': 'People', 'groups.nobody': 'Nobody yet', 'groups.edit': 'Edit',
  'groups.new': 'Name of the new group', 'groups.create': 'Create group', 'groups.title': 'Group {name}', 'groups.save': 'Save group',
  'groups.delete': 'Delete this group', 'groups.delete.title': 'Delete the group {name}?', 'groups.delete.body': 'The group stops existing, and its spaces are deleted. The people stay in the workspace. This cannot be undone.', 'groups.delete.confirm': 'Delete the group',
  'spaces': 'Group spaces', 'spaces.heading': 'Group spaces · {name}', 'spaces.about': 'Each space belongs to a group: its people read the notes their authors put there. You do not see the notes from here. The notes visible to the whole workspace already have a list of their own.',
  'spaces.group': 'Group', 'spaces.notes': 'Notes', 'spaces.none': 'No group spaces yet.', 'spaces.new': 'Name of the new space', 'spaces.create': 'Create space', 'spaces.needs_group': 'Create a group first.',
  'spaces.delete': 'Delete', 'spaces.delete.title': 'Delete the space {name}?', 'spaces.delete.body': 'The group no longer reads the notes through this space. The notes stay with whoever shared them.', 'spaces.delete.confirm': 'Delete space',
  'action.space.created': 'Created group space', 'action.space.deleted': 'Deleted group space', 'action.space.note_added': 'Put a note in a group space', 'action.space.note_removed': 'Took a note out of a group space',
  'action.group.created': 'Created group', 'action.group.changed': 'Changed group', 'action.group.deleted': 'Deleted group',
  'log.group.was': 'was {name}', 'log.group.added': 'added {people}', 'log.group.removed': 'removed {people}',
  'unchanged': 'Nothing changed.', 'people.range': '{from} to {to} of {all} people.', 'people.previous': 'Previous', 'people.next': 'Next',
  'storage.more': 'Showing the {count} people who store the most.',
  'log.publicLinks': 'Links for anyone', 'log.transcripts': 'Transcript', 'log.maxExpiryDays': 'Longest life (days)', 'log.retentionDays': 'Retention (days)', 'log.none': 'no limit',
  'audit': 'Activity log', 'audit.when': 'When (UTC)', 'audit.who': 'Who', 'audit.what': 'What', 'audit.target': 'About', 'audit.ip': 'Address', 'audit.older': 'Older entries', 'audit.newest': 'Newest entries',
  'action.auth.signed_in': 'Signed in', 'action.auth.password_changed': 'Changed password', 'action.member.joined': 'Joined', 'action.member.invited': 'Invited', 'action.member.left': 'Left', 'action.member.removed': 'Removed',
  'action.member.role.owner': 'Made owner', 'action.member.role.admin': 'Made administrator', 'action.member.role.member': 'Made member', 'action.member.role.viewer': 'Made viewer',
  'action.folder.created': 'Shared a folder', 'action.folder.changed': 'Changed a shared folder', 'action.folder.deleted': 'Stopped sharing a folder', 'action.folder.left': 'Left a shared folder',
  'action.invite.cancelled': 'Cancelled invitation', 'action.policy.changed': 'Changed the rules',
  'action.share.created.private': 'Shared (chosen people)', 'action.share.created.workspace': 'Shared with the workspace', 'action.share.created.public': 'Made a link for anyone',
  'action.share.updated.private': 'Narrowed to chosen people', 'action.share.updated.workspace': 'Updated for the workspace', 'action.share.updated.public': 'Updated a link for anyone', 'action.share.deleted': 'Revoked a share',
  'action.share.guest_invited': 'Invited someone to read a note', 'action.share.guest_removed': 'Removed an outside invitation', 'action.share.guest_paused': 'Paused an outside invitation', 'action.share.guest_resumed': 'Gave access back to someone outside', 'links.guests': '+{count} outside',
  'action.share.access_granted': 'Gave the access asked for', 'action.share.access_declined': 'Declined a request for access',
  'action.share.questions.none': 'Closed questions on a link', 'action.share.questions.readers': 'Allowed questions from people signed in', 'action.share.questions.anyone': 'Allowed questions from anyone',
  'action.questions.on': 'Turned questions on', 'action.questions.off': 'Turned questions off', 'action.questions.removed': 'Deleted the questions service',
}

const DICTS: Record<Lang, Record<AdminKey, string>> = { 'pt-BR': pt, en }

/** `a` for a text that holds names, which go in as markup (see `bdi`). */
export function ax(lang: Lang, key: AdminKey, vars: Record<string, Html | string>): Html {
  return fill(DICTS[lang][key], vars)
}

export function a(lang: Lang, key: AdminKey, vars: Record<string, string> = {}): string {
  return DICTS[lang][key].replace(/\{(\w+)\}/g, (_m, name: string) => vars[name] ?? '')
}
/** A recorded action in words; one without words is shown as it was recorded. */
export function actionText(lang: Lang, action: string): string {
  return DICTS[lang][`action.${action}` as AdminKey] ?? action
}
