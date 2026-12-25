/** The notice for the people in a meeting, in the language of the app unless another is asked for: to copy, to post or for the description of an event. */
import { noticeSetting, noticeText, noticeWordings, type NoticeLang } from '@shared/told'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { useKeeping, useSpeechComing } from '../recording/coming'

/** Whether the sound is kept now, or would be: also while there is no speech model yet, until the words are written.
 * What is not known counts as kept: people must never be told less than is true. */
export function useSoundKept(): boolean {
  const [keep] = useSetting<boolean>('recording.keepSound')
  const coming = useSpeechComing(), keeping = useKeeping()
  return !!keep || coming !== false || keeping !== false
}
/** `sound`: whether the sound is being kept, where that is known; what the person chose for recordings to come, elsewhere. */
export function useNotice({ sound, event, channel, lang: asked }: { sound?: boolean; event?: boolean; channel?: boolean; lang?: NoticeLang } = {}): { text: string; added: string } {
  const { lang: app } = useT(), lang = asked ?? app
  const [own] = useSetting<string>(noticeSetting(lang))
  const kept = useSoundKept()
  return noticeText({ own: own ?? '', lang, sound: sound ?? kept, event: !!event, channel: !!channel })
}

/** Every wording an event may already hold: what is kept and the language may have changed since. */
export function useNoticeWordings(): string[] {
  const [pt] = useSetting<string>(noticeSetting('pt-BR')), [en] = useSetting<string>(noticeSetting('en'))
  return noticeWordings({ 'pt-BR': pt ?? '', en: en ?? '' })
}
