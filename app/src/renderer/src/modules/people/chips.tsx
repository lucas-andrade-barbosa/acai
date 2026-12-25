import { useState } from 'react'
import { UserPlus, X } from 'lucide-react'
import { z } from 'zod'
import { notesContract, type NoteDetail } from '@shared/contracts/notes'
import type { PersonRef } from '@shared/types'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { go } from '../../core/router'
import { Avatar, Chip, IconButton, Popover, toastError } from '../../ui'
import { people, Picker, type Option } from './shared'

const notes = client(notesContract)
type Attendee = { id?: string; name: string; email: string | null }
const WIDE = 8, NARROW = 2
const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0

export function NotePeople({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const [wantAll, setAll] = useState(false)
  const trashed = note.trashedAt !== null
  const all = trashed && wantAll
  const label = (p: PersonRef) => (p.isMe ? t('common.me') : p.name)
  // a note in the trash cannot be edited, so there it shows everyone in place
  const more = (n: number, className: string) => trashed
    ? <Chip className={className} aria-expanded={all} aria-label={all ? undefined : t('people.more', { n })} onClick={() => setAll(!all)}>{all ? t('people.fewer') : `+${n}`}</Chip>
    : <Chip className={className} aria-label={t('people.more', { n })} onClick={() => setOpen(true)}>+{n}</Chip>
  return (
    <>
      {note.people.slice(0, all ? undefined : WIDE).map((p, i) => <Chip key={p.id} className={!all && i >= NARROW ? 'max-[860px]:hidden' : ''} onClick={() => go(`/person/${p.id}`)}>{label(p)}</Chip>)}
      {note.people.length > WIDE && more(note.people.length - WIDE, 'max-[860px]:hidden')}
      {note.people.length > NARROW && more(note.people.length - NARROW, 'min-[861px]:hidden')}
      {!trashed && (
        <Popover open={open} onOpenChange={setOpen} className="w-72" trigger={<button type="button" aria-label={t('people.attendees.edit')}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-line-strong px-2.5 text-[12px] text-ink-2 hover:bg-fill hover:text-ink"><UserPlus size={13} aria-hidden />{note.people.length ? null : t('people.attendees.add')}</button>}>
          <Editor note={note} />
        </Popover>
      )}
    </>
  )
}

/** Attendance is replaced as a whole, so everyone who stays is sent as stored, with the `id` that tells two people with the same name apart. */
function Editor({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const set = (next: Attendee[]) => {
    if (busy) return
    setBusy(true)
    notes.setPeople({ id: note.id, people: next.map(({ id, name, email }) => ({ ...(id ? { id } : {}), name, email })) }).catch(toastError).finally(() => setBusy(false))
  }
  const search = async (query: string): Promise<(Option & { person: Attendee })[]> => {
    const { items } = await people.list({ query, limit: 30, trashed: true })
    const options = items.filter((p) => !note.people.some((a) => a.id === p.id)).slice(0, 6)
      .map((p) => ({ id: p.id, label: p.name, person: { id: p.id, name: p.name, email: p.email } as Attendee, ...(p.email || p.companyName ? { hint: (p.email ?? p.companyName)! } : {}) }))
    const isEmail = z.email().safeParse(query).success
    // someone with this very name or address is offered above, or is already here: a second record would be a duplicate
    const known = [...items, ...note.people].some((p) => (isEmail ? p.email === query.toLowerCase() : same(p.name, query)))
    if (query && !known && (isEmail || !query.includes('@'))) options.push({ id: 'new', label: t('people.attendees.new', { name: query }), person: { name: query, email: isEmail ? query.toLowerCase() : null } })
    return options
  }
  return (
    <div>
      {/* first, so the popover opens with the cursor in it */}
      <Picker key={note.people.map((p) => p.id).join()} label={t('people.attendees.search')} search={search}
        onPick={(o) => set([...note.people, o.person])} />
      <ul aria-label={t('people.attendees')} className="mt-2 max-h-56 overflow-y-auto border-t border-line pt-2">
        {note.people.map((p) => (
          <li key={p.id} className="flex h-8 items-center gap-2 px-1 text-[13px]">
            <Avatar name={p.name} size={20} /><span className="flex-1 truncate" title={p.email ?? undefined}>{p.isMe ? t('common.me') : p.name}</span>
            <IconButton icon={X} size={14} label={t('people.attendees.remove', { name: p.isMe ? t('common.me') : p.name })} onClick={() => set(note.people.filter((o) => o.id !== p.id))} />
          </li>
        ))}
      </ul>
    </div>
  )
}
