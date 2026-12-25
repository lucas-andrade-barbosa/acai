/** When someone asks to stop: the recording is already paused, and the person decides. */
import { useEffect, useRef, useState } from 'react'
import { recordingContract } from '@shared/contracts/recording'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { Button, Select, toast, toastError } from '../../ui'
import { removeLines, removeSound, useRecording } from '../recording/live'
import { stopLink, useStopLink } from './state'

const recording = client(recordingContract)

function Card({ noteId }: { noteId: string }) {
  const { t } = useT()
  const [minutes, setMinutes] = useState('5')
  const sound = useQuery(`stoplink.sound:${noteId}`, () => recording.sound({ noteId }))
  // the sound being kept right now is not in the list yet
  const keeping = useRecording((s) => s.noteId === noteId && !!s.keeping)
  const remove = async (): Promise<void> => {
    const [{ elapsedMs }, lines] = await Promise.all([recording.state(), recording.transcript({ noteId })])
    // recorded time: a pause takes no room
    const since = elapsedMs - Number(minutes) * 60_000
    const ids = lines.filter((l) => l.endMs > since && !l.redacted).map((l) => l.id)
    if (!ids.length) return toast(t('stoplink.nothing'))
    await removeLines(noteId, ids)
    sound.reload()
  }
  const card = useRef<HTMLElement>(null)
  // announced, without putting Enter on a button that ends the recording while the person is typing
  useEffect(() => { card.current?.focus() }, [])
  const removeAndContinue = async (): Promise<void> => {
    await stopLink.answer({ what: 'continue' })
    await stopLink.remove()
  }
  const answer = (what: 'stop' | 'continue') => () => { stopLink.answer({ what }).catch(toastError) }
  return (
    <section ref={card} tabIndex={-1} role="alertdialog" aria-labelledby="stoplink-title" aria-describedby="stoplink-body" className="fixed right-4 bottom-[calc(1rem+var(--toasts,0px))] z-40 w-[22rem] max-w-[calc(100vw-2rem)] space-y-3 rounded-2xl border border-line bg-elevated p-4 shadow-pop">
      <h2 id="stoplink-title" className="text-[14px] font-semibold">{t('stoplink.asked')}</h2>
      <p id="stoplink-body" className="text-[13px] text-ink-2">{t('stoplink.asked.body')}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={answer('stop')}>{t('stoplink.end')}</Button>
        <Button size="sm" onClick={answer('continue')}>{t('stoplink.continue')}</Button>
        <Button size="sm" variant="ghost" onClick={() => { removeAndContinue().catch(toastError) }}>{t('stoplink.remove.continue')}</Button>
      </div>
      <div className="space-y-2 border-t border-line pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select label={t('stoplink.since')} value={minutes} onChange={setMinutes} options={[1, 5, 15].map((n) => ({ value: String(n), label: t('stoplink.last', { n }) }))} />
          <Button size="sm" variant="ghost" onClick={() => { remove().catch(toastError) }}>{t('stoplink.delete')}</Button>
        </div>
        {(keeping || !!sound.data?.length) && (
          <>
            <p className="text-[12px] text-ink-2">{t('stoplink.sound')}</p>
            <Button size="sm" variant="ghost" onClick={() => { void removeSound(noteId).then(sound.reload) }}>{t('stoplink.sound.delete')}</Button>
          </>
        )}
      </div>
    </section>
  )
}

function Asked() {
  const link = useStopLink()
  return link?.asked && link.noteId ? <Card noteId={link.noteId} /> : null
}

export default defineUi({
  id: 'stoplink',
  slots: { overlay: { order: 45, component: Asked } },
  strings: {
    'pt-BR': {
      'stoplink.button': 'Link para pedir para parar', 'stoplink.hint': 'Quem estiver na conversa abre o link e pode pedir que você pare de transcrever, sem ter conta. O pedido pausa a gravação, e quem decide é você. O link vale só para esta gravação.',
      'stoplink.make': 'Criar o link', 'stoplink.copy': 'Copiar o link', 'stoplink.inNotice': 'Criar o link em toda gravação e pô-lo no aviso que copio',
      'stoplink.deaf.offline': 'O link não está sendo ouvido: o servidor não responde. Um pedido pode não chegar.',
      'stoplink.deaf.account': 'O link não está sendo ouvido: você não está na conta que o criou. Um pedido pode não chegar.',
      'stoplink.deaf.refused': 'O link não está sendo ouvido: o servidor não aceitou a consulta. Um pedido pode não chegar.',
      'stoplink.deaf.pause': 'Alguém pediu para parar, mas não foi possível pausar: a gravação continua.',
      'stoplink.remove': 'Remover o link', 'stoplink.remove.continue': 'Remover o link e continuar', 'stoplink.missing': 'O aviso foi copiado sem o link para pedir para parar.',
      'error.notice_without_link': 'O aviso foi copiado sem o link para pedir para parar.',
      'stoplink.asked': 'Alguém pediu para parar de transcrever', 'stoplink.asked.body': 'A gravação está pausada. Você decide. Depois, diga às pessoas o que decidiu.',
      'stoplink.end': 'Encerrar', 'stoplink.continue': 'Continuar gravando',
      'stoplink.since': 'Quanto apagar', 'stoplink.last': 'Últimos {n} min', 'stoplink.delete': 'Apagar o que foi transcrito', 'stoplink.nothing': 'Não há texto transcrito nesse intervalo.',
      'stoplink.sound': 'Apagar o texto não apaga o áudio guardado desta nota. Você pode excluí-lo agora, ou depois no menu da transcrição.', 'stoplink.sound.delete': 'Excluir o áudio desta nota',
      'error.stoplink_not_recording': 'O link é criado durante a gravação.', 'error.stoplink_unsupported': 'Este servidor não faz esse link. Pode ser preciso atualizá-lo.',
    },
    en: {
      'stoplink.button': 'Link to ask to stop', 'stoplink.hint': 'Anyone in the conversation can open the link and ask you to stop transcribing, with no account. A request pauses the recording, and you decide. The link is for this recording only.',
      'stoplink.make': 'Make the link', 'stoplink.copy': 'Copy the link', 'stoplink.inNotice': 'Make the link for every recording and put it in the notice I copy',
      'stoplink.deaf.offline': 'The link is not being heard: the server does not answer. A request may not arrive.',
      'stoplink.deaf.account': 'The link is not being heard: you are not in the account that made it. A request may not arrive.',
      'stoplink.deaf.refused': 'The link is not being heard: the server turned the question down. A request may not arrive.',
      'stoplink.deaf.pause': 'Someone asked to stop, but the recording could not be paused: it goes on.',
      'stoplink.remove': 'Remove the link', 'stoplink.remove.continue': 'Remove the link and continue', 'stoplink.missing': 'The notice was copied without the link to ask to stop.',
      'error.notice_without_link': 'The notice was copied without the link to ask to stop.',
      'stoplink.asked': 'Someone asked to stop transcribing', 'stoplink.asked.body': 'The recording is paused. You decide. Then tell people what you decided.',
      'stoplink.end': 'End', 'stoplink.continue': 'Keep recording',
      'stoplink.since': 'How much to delete', 'stoplink.last': 'Last {n} min', 'stoplink.delete': 'Delete what was transcribed', 'stoplink.nothing': 'No transcribed text in that stretch.',
      'stoplink.sound': 'Deleting text does not delete the audio kept for this note. You can delete it now, or later from the transcript menu.', 'stoplink.sound.delete': 'Delete the audio of this note',
      'error.stoplink_not_recording': 'The link is made while recording.', 'error.stoplink_unsupported': 'This server does not make this link. It may need updating.',
    },
  },
})
