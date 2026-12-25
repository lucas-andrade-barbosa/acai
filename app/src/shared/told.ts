/**
 * The person's own note that those in one recording were told it was transcribed and, as a second thing to confirm, that they
 * agreed. A note recorded more than once has one mark for each recording that was noted.
 */
export interface Told {
  /** when that recording started; null for a meeting that was not recorded here */
  recording: number | null
  /** when the person noted that they had told */
  at: number
  /** when the person noted that they had agreed */
  agreedAt: number | null
  /** it came in an imported file, so somebody else may have made it */
  imported: boolean
}

/** The notice to copy, with the link by which someone asks to stop when there is one. The stored notice never holds it. */
export function noticeWith(text: string, link: string | null, lang: 'pt-BR' | 'en'): string {
  return link ? `${text}\n\n${lang === 'en' ? 'To ask me to stop transcribing: ' : 'Para me pedir que pare de transcrever: '}${link}` : text
}

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The marks kept on a note, oldest recording first; whatever cannot be read is left out. */
export function toldMarks(meta: Record<string, unknown>): Told[] {
  const stored: unknown[] = Array.isArray(meta.told) ? meta.told : []
  return stored.flatMap((v): Told[] => {
    const m = (v ?? {}) as Partial<Record<keyof Told, unknown>>
    if (!isTime(m.at)) return []
    return [{ recording: isTime(m.recording) ? m.recording : null, at: m.at, agreedAt: isTime(m.agreedAt) ? m.agreedAt : null, imported: m.imported === true }]
  }).sort((a, b) => (a.recording ?? 0) - (b.recording ?? 0))
}

export type NoticeLang = 'pt-BR' | 'en'
/**
 * `event` is for an invitation: it is read before the meeting, where there is no chat to answer in. `channel` is read by people who may
 * not be in the meeting, from an app and not from the person.
 */
const STANDARD: Record<NoticeLang, Record<'call' | 'event' | 'channel', { plain: string; sound: string }> & { sound: string }> = {
  'pt-BR': {
    sound: 'O som da reunião também fica guardado no meu computador.',
    call: {
      plain: 'Pessoal, um aviso: estou usando um aplicativo de notas com inteligência artificial que transcreve esta reunião para me ajudar com o resumo. Quem preferir que ela não seja transcrita pode avisar aqui no chat ou falar na hora, que eu desligo.',
      sound: 'Pessoal, um aviso: estou usando um aplicativo de notas com inteligência artificial que transcreve esta reunião para me ajudar com o resumo. O som da reunião também fica guardado no meu computador. Quem preferir que ela não seja gravada nem transcrita pode avisar aqui no chat ou falar na hora, que eu desligo.',
    },
    event: {
      plain: 'Um aviso: nesta reunião vou usar um aplicativo de notas com inteligência artificial que transcreve a conversa para me ajudar com o resumo. Quem preferir que ela não seja transcrita pode me avisar antes, respondendo a este convite, ou falar na hora, que eu desligo.',
      sound: 'Um aviso: nesta reunião vou usar um aplicativo de notas com inteligência artificial que transcreve a conversa para me ajudar com o resumo. O som da reunião também fica guardado no meu computador. Quem preferir que ela não seja gravada nem transcrita pode me avisar antes, respondendo a este convite, ou falar na hora, que eu desligo.',
    },
    channel: {
      plain: 'Um aviso para quem está na reunião deste canal que começou agora: ela está sendo transcrita por um aplicativo de notas com inteligência artificial, para ajudar com o resumo. Quem preferir que ela não seja transcrita pode responder aqui ou falar na reunião.',
      sound: 'Um aviso para quem está na reunião deste canal que começou agora: ela está sendo transcrita por um aplicativo de notas com inteligência artificial, para ajudar com o resumo. O som da reunião também fica guardado no meu computador. Quem preferir que ela não seja gravada nem transcrita pode responder aqui ou falar na reunião.',
    },
  },
  en: {
    sound: 'The sound of the meeting is also kept on my computer.',
    call: {
      plain: "Hi all, a quick heads-up: I'm using an AI notes app that transcribes this meeting to help me with the summary. If you would rather it wasn't transcribed, just say so here in the chat or out loud and I'll turn it off.",
      sound: "Hi all, a quick heads-up: I'm using an AI notes app that transcribes this meeting to help me with the summary. The sound of the meeting is also kept on my computer. If you would rather it wasn't recorded or transcribed, just say so here in the chat or out loud and I'll turn it off.",
    },
    event: {
      plain: "A quick heads-up: in this meeting I'll be using an AI notes app that transcribes the conversation to help me with the summary. If you would rather it wasn't transcribed, let me know beforehand by replying to this invitation, or say so during the meeting, and I'll turn it off.",
      sound: "A quick heads-up: in this meeting I'll be using an AI notes app that transcribes the conversation to help me with the summary. The sound of the meeting is also kept on my computer. If you would rather it wasn't recorded or transcribed, let me know beforehand by replying to this invitation, or say so during the meeting, and I'll turn it off.",
    },
    channel: {
      plain: "A heads-up for everyone in this channel's meeting that just began: it is being transcribed by an AI notes app, to help with the summary. If you would rather it wasn't transcribed, reply here or say so in the meeting.",
      sound: "A heads-up for everyone in this channel's meeting that just began: it is being transcribed by an AI notes app, to help with the summary. The sound of the meeting is also kept on my computer. If you would rather it wasn't recorded or transcribed, reply here or say so in the meeting.",
    },
  },
}

/**
 * The notice for the people in a meeting: the person's own text, or the standard one while they have none. Nobody is told less than
 * is true: their own words get the sentence about the sound while it is kept, and `added` holds it, for them to see.
 */
export function noticeText({ own, lang, sound, event = false, channel = false }: { own: string; lang: NoticeLang; sound: boolean; event?: boolean; channel?: boolean }): { text: string; added: string } {
  const standard = STANDARD[lang], mine = own.trim()
  if (!mine) return { text: standard[channel ? 'channel' : event ? 'event' : 'call'][sound ? 'sound' : 'plain'], added: '' }
  const added = sound && !mine.includes(standard.sound) ? standard.sound : ''
  return { text: added ? `${mine} ${added}` : mine, added }
}
/** Whether a notice says that the sound is kept, as every one made here while it is does. */
export const saysSound = (text: string, lang: NoticeLang): boolean => text.includes(STANDARD[lang].sound)
/** Every wording the notice of an invitation may have been given here: in both languages, with the sound kept or not, and the standard ones. */
export const noticeWordings = (own: Record<NoticeLang, string>): string[] =>
  [...new Set((['pt-BR', 'en'] as const).flatMap((lang) => [own[lang], ''].flatMap((mine) => [true, false].map((sound) => noticeText({ own: mine, lang, sound, event: true }).text))))]
/** The setting that holds the person's own text in this language. */
export const noticeSetting = (lang: NoticeLang): 'privacy.consentEn' | 'privacy.consentPt' => (lang === 'en' ? 'privacy.consentEn' : 'privacy.consentPt')
