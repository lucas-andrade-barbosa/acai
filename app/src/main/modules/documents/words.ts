import type { Lang } from '../../language'
export type { Lang }

/** The few words main writes into documents that leave the app. */
export const words: Record<Lang, { untitled: string; myNotes: string; aiNotes: string; transcript: string; me: string; them: string; people: string; copy: string; images: string; image: string; told: (recording: string | null, noted: string, agreed: string | null, imported: boolean) => string }> = {
  'pt-BR': { untitled: 'Sem título', myNotes: 'Minhas notas', aiNotes: 'Notas da IA', transcript: 'Transcrição', me: 'Eu', them: 'Outros', people: 'Participantes', copy: 'cópia', images: 'imagens', image: 'Imagem', told: (recording, noted, agreed, imported) => `${recording ? `Conversa de ${recording}: participantes` : 'Participantes'} avisados (anotado em ${noted})${agreed ? ` e de acordo (anotado em ${agreed})` : ''}${imported ? ', conforme o arquivo importado' : ''}.` },
  en: { untitled: 'Untitled', myNotes: 'My notes', aiNotes: 'AI notes', transcript: 'Transcript', me: 'Me', them: 'Others', people: 'Participants', copy: 'copy', images: 'images', image: 'Image', told: (recording, noted, agreed, imported) => `${recording ? `Conversation of ${recording}: attendees` : 'Attendees'} told (noted on ${noted})${agreed ? ` and agreed (noted on ${agreed})` : ''}${imported ? ', according to the imported file' : ''}.` },
}
