import type { MainLang } from '../../core/lang'

const pt = {
  record: {
    title: 'Começar a gravar?', detail: 'Um link pediu para o Açaí iniciar uma gravação. Se não foi você, cancele.',
    confirm: 'Iniciar gravação', cancel: 'Cancelar',
  },
  new: {
    title: 'Criar uma nota nova?', detail: 'Um link pediu para o Açaí criar uma nota. Se não foi você, cancele.',
    confirm: 'Criar nota', cancel: 'Cancelar',
  },
}
const en: typeof pt = {
  record: {
    title: 'Start recording?', detail: 'A link asked Açaí to start a recording. If this was not you, cancel.',
    confirm: 'Start recording', cancel: 'Cancel',
  },
  new: {
    title: 'Create a new note?', detail: 'A link asked Açaí to create a note. If this was not you, cancel.',
    confirm: 'Create note', cancel: 'Cancel',
  },
}
export const strings = (lang: MainLang): typeof pt => (lang === 'en' ? en : pt)
