import { useState } from 'react'
import type { NoteDetail } from '@shared/contracts/notes'
import { unnamed, type Turn } from '@shared/transcript'
import type { Segment } from '@shared/types'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { Button, Dialog, Input, toastError } from '../../ui'
import { recording } from './live'
import { useQuery } from '../../core/query'

/** Someone known only by an address by the part before the @, as everywhere else. */
const called = (name: string): string => name.split('@')[0]!.trim()

/** Asks who is speaking, and names the voice in the whole note or only this part. */
export function NameVoice({ turn, ...rest }: { note: NoteDetail; turn: Turn | null; lines: Segment[]; onClose(): void }) {
  // starts anew for each turn, with its name already in the field when it appears
  return turn && <Ask key={turn.key} turn={turn} {...rest} />
}
const Names = ({ names, onPick }: { names: string[]; onPick(name: string): void }) => (
  <div className="flex flex-wrap gap-1.5">{names.map((n) => <button key={n} type="button" onClick={() => onPick(n)} className="max-w-full truncate rounded-full border border-line px-2.5 py-0.5 text-[12px] text-ink-2 hover:bg-fill hover:text-ink">{n}</button>)}</div>
)
function Ask({ note, turn, lines, onClose }: { note: NoteDetail; turn: Turn; lines: Segment[]; onClose(): void }) {
  const { t } = useT()
  const source = turn.lines[0]!.source, before = useQuery(`known-names:${note.id}:${source}`, () => recording.knownNames({ noteId: note.id, source }))
  // whoever has a voice here already is among the others
  const given = new Set(lines.map((l) => l.speaker))
  const known = (before.data ?? []).filter((n) => !given.has(n)).slice(0, 8)
  const nameless = turn.lines.every(unnamed)
  const [name, setName] = useState(nameless ? '' : turn.speaker ?? '')
  const [only, setOnly] = useState(false)
  // one of the people at the microphone is the person themself
  const [own] = useSetting<string>('profile.name')
  const others = [...new Set([...(turn.side === 'me' ? [own] : []), ...note.people.map((p) => p.name), ...lines.filter((l) => !unnamed(l)).map((l) => l.speaker ?? '')].map(called))].filter((n) => n && n !== turn.speaker).slice(0, 8)
  const save = (value: string) => {
    if (value.trim() || !nameless) recording.nameVoice({ noteId: note.id, ids: turn.lines.map((l) => l.id), name: value.trim() || null, everywhere: !only }).catch(toastError)
    onClose()
  }
  return (
    <Dialog open onClose={onClose} title={t('transcript.who')} width={400}>
      <form onSubmit={(e) => { e.preventDefault(); save(name) }}>
        <Input autoFocus aria-label={t('transcript.who.name')} placeholder={t('transcript.who.name')} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        {others.some((n) => !known.includes(n)) && <div className="mt-2"><Names names={others.filter((n) => !known.includes(n))} onPick={save} /></div>}
        {known.length > 0 && (
          <div role="group" aria-label={t('transcript.who.before')} className="mt-3">
            <p className="mb-1.5 text-[12px] text-ink-2">{t('transcript.who.before')}</p>
            <Names names={known} onPick={save} />
            <p className="mt-1.5 text-[12px] text-ink-3">{t('transcript.who.before.hint')}</p>
          </div>
        )}
        <label className="mt-3 flex items-center gap-2 text-[13px]"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} className="accent-[var(--accent)]" />{t('transcript.who.only')}</label>
        <p className="mt-1 text-[12px] text-ink-3">{t(only ? 'transcript.who.only.hint' : 'transcript.who.hint')}</p>
        <div className="mt-5 flex justify-end gap-2"><Button type="button" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary">{t('common.save')}</Button></div>
      </form>
    </Dialog>
  )
}
