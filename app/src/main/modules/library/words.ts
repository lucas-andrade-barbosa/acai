import type { Lang } from '../../language'

/** The few words main writes into exported text. */
export const words: Record<Lang, { untitled: string; myNotes: string; aiNotes: string; transcript: string; me: string; them: string }> = {
  'pt-BR': { untitled: 'Sem título', myNotes: 'Minhas notas', aiNotes: 'Notas da IA', transcript: 'Transcrição', me: 'Eu', them: 'Outros' },
  en: { untitled: 'Untitled', myNotes: 'My notes', aiNotes: 'AI notes', transcript: 'Transcript', me: 'Me', them: 'Others' },
}
