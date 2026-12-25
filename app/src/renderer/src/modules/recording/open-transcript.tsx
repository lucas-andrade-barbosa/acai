import { MessageSquareText } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { useT } from '../../core/i18n'
import { queryOf, useRouter } from '../../core/router'
import { Button } from '../../ui'
import { goWith } from '../notes/go-with'

/** Under a note's title, beside the button that writes the notes: what the icon above does too, in words. */
export function OpenTranscript({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const open = queryOf(useRouter((s) => s.path)).get('panel') === 'transcript'
  if (note.startedAt === null && note.source !== 'import') return null
  return <Button size="sm" icon={MessageSquareText} aria-expanded={open} onClick={() => goWith(note.id, { panel: open ? null : 'transcript', line: null, t: null })}>{t(open ? 'transcript.close' : 'transcript.open')}</Button>
}
