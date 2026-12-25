import { useEffect, useState } from 'react'
import { UserCheck, X } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { toldMarks, type Told } from '@shared/told'
import { useT } from '../../core/i18n'
import { Button, Chip, IconButton, toastError } from '../../ui'
import { privacy } from './shared'

export const markTold = (input: Parameters<typeof privacy.setTold>[0]): void => { privacy.setTold(input).catch(toastError) }

/** The marks of a note, and the one of its latest recording; `ready` is false until it is known which recording that is. */
export function useTold(note: NoteDetail): { marks: Told[]; current: Told | null; latest: number | null; ready: boolean } {
  const [found, setFound] = useState<{ id: string; at: number | null } | null>(null)
  // a recording that starts changes the note
  useEffect(() => { privacy.latestRecording({ noteId: note.id }).then((at) => setFound({ id: note.id, at }), toastError) }, [note.id, note.updatedAt])
  const marks = toldMarks(note.meta)
  const latest = found?.id === note.id ? found.at : null
  // in a note with no recording of its own (a merge), what was noted about other conversations says nothing about this one
  const current = marks.find((m) => m.recording === latest) ?? null
  return { marks, current, latest, ready: found?.id === note.id }
}

/** Under a meeting's title: what the person noted about each recording, and the way to note the latest one. */
export function ToldChip({ note }: { note: NoteDetail }) {
  const { t, lang } = useT()
  const { marks, current, latest, ready } = useTold(note)
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })
  if (!ready) return null
  // only where there was a meeting to speak of
  // a copy or a merge has no recording of its own, and says itself whether something is left to note
  const own = marks.some((m) => !m.imported)
  const unmarked = !current && !note.trashedAt && (own ? latest !== null || note.meta.untold === true : note.startedAt !== null || note.source === 'import')
  return (
    <>
      {marks.map((m) => (
        <span key={`${m.recording} ${m.at}`} title={`${m.recording === null ? '' : `${t('privacy.told.recording', { when: when(m.recording) })}. `}${t('privacy.told.hint')}`}
          className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-2xl border border-line pr-0.5 pl-2.5 text-[12px] text-ink-2">
          <UserCheck size={13} className="shrink-0" aria-hidden />
          <span className="min-w-0 py-0.5">
          {[
            m.imported ? t('privacy.told.imported') : '',
            m.recording === latest ? '' : m.recording === null ? t('privacy.told.other') : t('privacy.told.recording', { when: when(m.recording) }),
            t(m.agreedAt === null ? 'privacy.told.at' : 'privacy.told.agreed.at', { when: when(m.agreedAt ?? m.at) }),
          ].filter(Boolean).join(' · ')}
          </span>
          {!note.trashedAt && m.agreedAt === null && !m.imported && <Button size="sm" variant="ghost" onClick={() => markTold({ noteId: note.id, what: 'agreed', recording: m.recording })}>{t('privacy.told.agreed')}</Button>}
          {note.trashedAt ? <span className="w-2" /> : <IconButton icon={X} size={12} label={t('privacy.told.remove')} onClick={() => markTold({ noteId: note.id, what: 'remove', recording: m.recording })} />}
        </span>
      ))}
      {unmarked && <Chip icon={UserCheck} title={t('privacy.told.hint')} onClick={() => markTold({ noteId: note.id, what: 'told' })}>{t('privacy.told.mark')}</Chip>}
    </>
  )
}
