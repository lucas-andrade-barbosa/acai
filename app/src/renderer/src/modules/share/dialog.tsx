import { useEffect, useState } from 'react'
import { Copy, ExternalLink, Globe, Lock, Users } from 'lucide-react'
import { notesContract } from '@shared/contracts/notes'
import { shareContract, shareLabel, type NoteShare, type OtherLink, type ServerStatus, type ShareSource, type Visibility, type WorkspaceRef } from '@shared/contracts/share'
import { AppError } from '@shared/contract'
import { client, useEvent } from '../../core/api'
import { t, useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, Chip, confirm, cx, Dialog, IconButton, Input, Select, Spinner, Switch, toast, toastError } from '../../ui'
import { Questions } from './questions'
import { closeShare, copyLink, openExternal, openShare, share, useServer, useShareDialog } from './state'

const ICON = { private: Lock, workspace: Users, public: Globe }
const notes = client(notesContract)

function useNoteShare(noteId: string) {
  const q = useQuery(`share:${noteId}`, () => share.get({ noteId }))
  useEvent(shareContract, 'shareChanged', (e) => { if (e.noteId === noteId) q.reload() })
  useEvent(shareContract, 'changed', q.reload)
  return q
}

export const onChip = (s: NoteShare, t: ReturnType<typeof useT>['t']): string => t(`share.chip.${shareLabel(s)}`) + (s.byProgram && !s.held && !s.pendingRemoval ? t('share.chip.program') : '')
/** Under the note's title: that it is shared, how widely, and that the page waits when a program changed the note. */
export function ShareChip({ noteId }: { noteId: string }) {
  const { t } = useT()
  const { data } = useNoteShare(noteId)
  if (!data) return null
  return <Chip icon={ICON[data.open]} onClick={() => openShare(noteId)}>{onChip(data, t)}</Chip>
}

/** The account of a link, with its server when that is not the one in use. */
function useAccount(): (link: { account: string; server: string }) => string {
  const { t } = useT()
  const url = useServer()?.url
  return (link) => (link.server === url ? link.account : t('share.account.on', { account: link.account, server: link.server }))
}

/** Puts the person's own notes where a withdrawn summary still shows. */
export const replace = (current: NoteShare): Promise<void> => send(current, 'mine')

/** Sends the note's text as it is now. Everything else about the link stays. */
export async function send({ noteId, workspaceId, wanted }: NoteShare, source: ShareSource | null): Promise<void> {
  try {
    const saved = await share.save({ noteId, workspaceId, visibility: wanted.visibility, transcript: wanted.transcript, people: wanted.people, ...(source ? { source } : {}), text: true, expiresInDays: wanted.expiresAt ? 'keep' : null })
    toast(t(saved?.confirmed ? 'share.saved' : 'share.saved.waiting'), saved?.confirmed ? {} : { tone: 'error', ms: 8000 })
  } catch (e) { toastError(e) }
}

/** Which notes the form shows as chosen: what was picked in it counts until the link itself changes to something else. */
export const chosen = (picked: { source: ShareSource; over: ShareSource | null } | null, saved: ShareSource | null, hasSummary: boolean): ShareSource =>
  picked && picked.over === saved ? picked.source : saved ?? (hasSummary ? 'ai' : 'mine')

/** The link that exists, and what state it is in. */
export function Published({ current }: { current: NoteShare }) {
  const { t, lang } = useT()
  const account = useAccount()
  const ended = !!current.expiresAt && current.expiresAt <= Date.now()
  const extra = current.visibility === 'private' ? current.people.filter((p) => !current.wanted.people.includes(p)) : []
  const status = current.signedOut ? (current.pendingRemoval ? 'share.signedOut.removing' : 'share.signedOut.open')
    : current.pendingRemoval ? 'share.stop.pending' : current.byProgram && !current.held ? (current.confirmed ? 'share.program' : 'share.program.waiting')
    : current.older && !current.held && !current.elsewhere ? (!current.confirmed ? 'share.older.waiting' : current.serverBack ? 'share.older.server' : 'share.older') : !current.confirmed ? `share.maybe.${current.visibility}` : current.held ? 'share.held' : current.elsewhere && (current.differs.includes('text') || !current.differs.length) ? 'share.elsewhere' : current.replaced ? 'share.replaced' : current.elsewhere ? 'share.elsewhere.parts' : current.stale ? 'share.stale' : 'share.upToDate'
  return (
    <div className="space-y-1.5">
      {current.url && (
        <div className="flex items-center gap-1">
          <Input readOnly value={current.url} aria-label={t('share.link')} onFocus={(e) => e.target.select()} />
          <IconButton icon={Copy} label={t('common.copy')} onClick={() => void copyLink(current.url)} />
          <IconButton icon={ExternalLink} label={t('share.open')} onClick={() => openExternal(current.url)} />
        </div>
      )}
      <p role="status" className={cx('text-[12px]', ['share.held', 'share.older', 'share.older.waiting', 'share.older.server', 'share.program', 'share.program.waiting'].includes(status) ? 'text-danger' : 'text-ink-3')}>{t(status, { account: account(current) })}</p>
      {current.older && !current.held && !current.pendingRemoval && current.differs.filter((part) => part !== 'text').map((part) => <p key={part} className="text-[12px] text-ink-3">{t(`share.differs.${part as 'title' | 'transcript'}`)}</p>)}
      {current.transcriptOff && !current.pendingRemoval && <p className="text-[12px] text-danger">{t(`share.transcriptOff.${current.transcriptOff}`)}</p>}
      {current.linesRemoved && !current.pendingRemoval && <p className="text-[12px] text-ink-3">{t('share.linesRemoved')}</p>}
      {current.cleanedAgain && !current.pendingRemoval && <p className="text-[12px] text-ink-3">{t('share.cleanedAgain')}</p>}
      {status === 'share.held' && <Button size="sm" onClick={() => void replace(current)}>{t('share.held.replace')}</Button>}
      {status.startsWith('share.program') && !ended && <Button size="sm" onClick={() => void send(current, current.source)}>{t('share.program.send')}</Button>}
      {(status.startsWith('share.older') || (current.elsewhere && current.older && !['share.held', 'share.stop.pending', 'share.program', 'share.program.waiting'].includes(status) && current.confirmed && !current.signedOut)) && !ended && <Button size="sm" onClick={() => void send(current, current.source)}>{t('share.older.send')}</Button>}
      {!current.confirmed && !current.pendingRemoval && <>
        {current.parts.length > 1 && <p className="text-[12px] text-ink-3">{t('share.maybe.parts')}</p>}
        {current.transcript && !current.wanted.transcript && <p className="text-[12px] text-ink-3">{t('share.maybe.transcript')}</p>}
        {!!extra.length && <p className="text-[12px] text-ink-3">{t('share.maybe.people', { people: extra.join(', ') })}</p>}
      </>}
      {current.others.map((other) => <Other key={other.id} link={other} />)}
      {current.expiresAt && <p className="text-[12px] text-ink-3">{t(ended ? 'share.expiredOn' : 'share.expiresOn', { date: new Date(current.expiresAt).toLocaleDateString(lang) })}</p>}
    </div>
  )
}

/** Another link of the same note: whose it is, who can open it and what can be done about it. */
function Other({ link }: { link: OtherLink }) {
  const { t } = useT()
  const account = useAccount()
  const next = link.pendingRemoval ? (link.signedOut ? 'removingSignedOut' : 'removing') : link.signedOut ? 'signedOut' : 'open'
  return <p className="text-[12px] text-ink-3">{t('share.other', { account: account(link), who: t(`share.who.${link.visibility}`) })} {t(`share.other.${next}`)}</p>
}

/** Offered whenever a link exists and nobody has asked to stop it yet, whatever else the person may not do. */
function Stop({ current }: { current: NoteShare }) {
  const { t } = useT()
  if (current.pendingRemoval && current.others.every((o) => o.pendingRemoval)) return <span />
  const stop = async (): Promise<void> => {
    if (!(await confirm({ title: t('share.stop.title'), body: t(current.others.length ? 'share.stop.body.all' : 'share.stop.body'), confirm: t('share.stop'), danger: true }))) return
    try {
      const left = await share.remove({ noteId: current.noteId })
      if (!left) toast(t('share.stopped'))
      else toast(t(!left.pendingRemoval ? 'share.stop.more' : left.signedOut ? 'share.signedOut.removing' : 'share.stop.pending', { account: left.account }), { tone: 'error' })
    } catch (e) { toastError(e) }
  }
  return <Button variant="danger" onClick={() => void stop()}>{t('share.stop')}</Button>
}

function Form({ noteId, server, current, workspaces }: { noteId: string; server: ServerStatus; current: NoteShare | null; workspaces: WorkspaceRef[] }) {
  const { t } = useT()
  const [workspaceId, setWorkspace] = useState(() => workspaces.find((w) => w.id === current?.workspaceId)?.id ?? workspaces[0]!.id)
  const [visibility, setVisibility] = useState<Visibility>(current?.wanted.visibility ?? 'private')
  const [transcript, setTranscript] = useState(current?.wanted.transcript ?? false)
  // the page lost it while this window was open: a switch still on would put it back unseen
  const off = current?.transcriptOff
  useEffect(() => { if (off) setTranscript(false) }, [off])
  // an ended link has no date worth keeping, and saving must not make it permanent by accident
  const until = current?.wanted.expiresAt ?? null
  const ended = !!until && until <= Date.now()
  const [expiry, setExpiry] = useState(!until ? 'never' : ended ? '7' : 'keep')
  const [people, setPeople] = useState<string[]>(current?.wanted.people ?? [])
  const [busy, setBusy] = useState(false)
  const members = useQuery(visibility === 'private' ? `members:${workspaceId}` : null, () => share.members({ workspaceId }))
  const others = members.data?.filter((m) => m.id !== server.user?.id)

  const note = useQuery(`share-note:${noteId}`, () => notes.get({ id: noteId }))
  useEvent(notesContract, 'docChanged', (change) => { if (change.id === noteId) note.reload() })
  useEvent(notesContract, 'changed', ({ ids }) => { if (ids.includes(noteId)) note.reload() })
  const hasSummary = !!note.data?.aiDoc
  // what was chosen before stays chosen; a new link starts with the summary when there is one
  const saved = current?.source ?? null
  const [picked, setPicked] = useState<{ source: ShareSource; over: ShareSource | null } | null>(null)
  const source = chosen(picked, saved, hasSummary)

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      const days = expiry === 'never' ? null : expiry === 'keep' ? 'keep' : Number(expiry)
      // a link moved to another workspace is a new one: nobody invited to the old one can read it
      const moved = !!current && workspaceId !== current.workspaceId
      if (moved) {
        const invited = await share.guests({ noteId, workspaceId: current.workspaceId })
        if ((!invited || invited.length) && !(await confirm({
          title: t('share.guests.move.title'), confirm: t('share.guests.move'), danger: true,
          body: invited ? t('share.guests.move.body', { people: invited.map((g) => g.email).join(', ') }) : t('share.guests.move.unknown'),
        }))) return
      }
      // making a note private ends what people outside were given: said first, with who they are
      if (!moved && current && visibility === 'private' && (current.visibility !== 'private' || current.wanted.visibility !== 'private')) {
        const invited = await share.guests({ noteId, workspaceId })
        if ((!invited || invited.length) && !(await confirm({
          title: t('share.guests.end.title'), confirm: t('share.guests.end'), danger: true,
          body: invited ? t('share.guests.end.body', { people: invited.map((g) => g.email).join(', ') }) : t('share.guests.end.unknown'),
        }))) return
      }
      // a link that does not say which notes it shows is not made to show others unasked
      const part = !current || (picked && picked.over === current.source) ? { source } : {}
      const saved = await share.save({ noteId, workspaceId, visibility, transcript, ...part, expiresInDays: days, people: visibility === 'private' ? people : [] })
      // null or pending: stopped while this was on its way
      if (!saved || saved.pendingRemoval) return
      // the date is set now: saving again must not move it
      setExpiry(saved.wanted.expiresAt ? 'keep' : 'never')
      if (!saved.confirmed) toast(t('share.saved.waiting'), { tone: 'error', ms: 8000 })
      else if (!current) await copyLink(saved.url); else toast(t('share.saved'))
      // an ended link renewed: who was invited before gets in again only on a yes
      if (ended && saved.confirmed) {
        const paused = (await share.guests({ noteId, workspaceId }))?.filter((g) => g.paused) ?? []
        if (paused.length && await confirm({
          title: t('share.guests.back.title'), confirm: t('share.guests.back'), cancel: t('share.guests.back.no'),
          body: t('share.guests.back.body', { people: paused.map((g) => g.email).join(', ') }),
        })) await share.resumeGuests({ noteId, workspaceId })
      }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      {current && <><Published current={current} /><Questions link={current} /></>}
      {workspaces.length > 1 && <Line label={t('share.workspace')}><Select label={t('share.workspace')} value={workspaceId} onChange={(v) => { setWorkspace(v); setPeople([]) }} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} /></Line>}
      <Line label={t('share.source')}><Select label={t('share.source')} value={source} onChange={(source) => setPicked({ source, over: saved })} options={[
        ...(hasSummary || source === 'ai' ? [{ value: 'ai' as const, label: t(hasSummary ? 'share.source.ai' : 'share.source.ai.gone') }] : []),
        { value: 'mine' as const, label: t('share.source.mine') },
      ]} /></Line>
      <Line label={t('share.who')}><Select label={t('share.who')} value={visibility} onChange={setVisibility} options={(['private', 'workspace', 'public'] as const).map((v) => ({ value: v, label: t(`share.who.${v}`) }))} /></Line>
      <p className="text-[12px] text-ink-2">{t(`share.who.${visibility}.hint`)}</p>
      {visibility === 'private' && (
        <fieldset className="max-h-36 overflow-y-auto rounded-lg border border-line px-3 py-2">
          <legend className="px-1 text-[12px] font-medium text-ink-2">{t('share.people')}</legend>
          {members.loading ? <Spinner /> : !others?.length ? <p className="text-[12px] text-ink-3">{t('share.people.none')}</p> : others.map((m) => (
            <label key={m.id} className="flex h-7 items-center gap-2 text-[13px]">
              <input type="checkbox" checked={people.includes(m.email)} onChange={(e) => setPeople(e.target.checked ? [...people, m.email] : people.filter((p) => p !== m.email))} />
              <span className="truncate">{m.name}</span><span className="truncate text-ink-3">{m.email}</span>
            </label>
          ))}
        </fieldset>
      )}
      <Line label={t('share.transcript')} hint={t('share.transcript.hint')}><Switch label={t('share.transcript')} checked={transcript} onChange={setTranscript} /></Line>
      <Line label={t('share.expiry')}><Select label={t('share.expiry')} value={expiry} onChange={setExpiry} options={[
        ...(until && !ended ? [{ value: 'keep', label: t('share.expiry.keep') }] : []),
        { value: 'never', label: t('share.expiry.never') }, ...[1, 7, 30, 90].map((d) => ({ value: String(d), label: t('share.expiry.days', { n: d }) })),
      ]} /></Line>
      <div className="flex justify-between gap-2 pt-1">
        {current ? <Stop current={current} /> : <span />}
        <Button variant="primary" disabled={busy || note.loading} onClick={() => void save()}>{t(current ? 'common.save' : 'share.create')}</Button>
      </div>
    </div>
  )
}

function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-4"><div><p className="text-[13px] font-medium">{label}</p>{hint && <p className="text-[12px] text-ink-2">{hint}</p>}</div>{children}</div>
}

function Body({ noteId }: { noteId: string }) {
  const { t } = useT()
  const server = useServer()
  const q = useNoteShare(noteId)
  const again = useQuery(`share-again:${noteId}`, () => share.endedAgain({ noteId }))
  useEvent(shareContract, 'shareChanged', (e) => { if (e.noteId === noteId) again.reload() })
  if (!server || q.loading) return <Spinner />
  const found = q.data ?? null
  // a link nobody here can change: signed out, or made with another account
  const locked = found?.signedOut ? <><Published current={found} /><div><Stop current={found} /></div></> : null
  const current = found?.signedOut ? null : found
  if (!server.user) return (
    <div className="space-y-3">
      {locked}
      <p className="text-[13px] text-ink-2">{t(locked ? 'share.signedOut.how' : 'share.needServer', { account: found?.account ?? '' })}</p>
      <Button variant="primary" onClick={() => { closeShare(); go('/settings/server') }}>{t(locked ? 'share.signIn' : 'share.setUp')}</Button>
    </div>
  )
  // a viewer keeps the workspace of what they already shared, to take it back
  const writable = server.workspaces.filter((w) => w.role !== 'viewer' || w.id === current?.workspaceId)
  return (
    <div className="space-y-4">
      {locked}
      {again.data && !current && <p role="status" className="text-[12px] text-ink-2">{t('error.server_share_back')}</p>}
      {writable.length ? <Form key={server.user.id} noteId={noteId} server={server} current={current} workspaces={writable} />
        : <>
            {current && <><Published current={current} /><Questions link={current} /></>}
            <p className="text-[13px] text-ink-2">{t('share.noWorkspace')}</p>
            {current && <div><Stop current={current} /></div>}
          </>}
    </div>
  )
}

export function ShareDialog() {
  const { t } = useT()
  const noteId = useShareDialog()
  useEvent(shareContract, 'removalWaiting', ({ signedOut }) => toast(t(signedOut ? 'share.removal.signedOut' : 'share.stop.pending'), { tone: 'error', ms: 8000 }))
  useEvent(shareContract, 'refused', ({ code }) => toastError(new AppError(code, code)))
  if (!noteId) return null
  return (
    <Dialog open onClose={closeShare} title={t('share.title')} description={t('share.description')} width={460}>
      <Body key={noteId} noteId={noteId} />
    </Dialog>
  )
}
