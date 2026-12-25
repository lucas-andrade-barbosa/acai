/** Changing or deleting an event Açaí created: the person sees what will change, then says whether the guests hear of it. */
import { useT } from '../../core/i18n'
import { Button, Dialog, Field, Input, Spinner, Switch } from '../../ui'
import { changesOf, closeEdit, edit, fieldsNow, look, openStep, sendEdit, telling, useEditEvent, type EditState } from './edit-state'
import { CopyNotice, MOST, NoticeButton } from './notice'
import { fieldValue, skippedTo, whenText } from './when'

const AREA = 'selectable w-full rounded-lg border border-line bg-fill px-3 py-2 text-[13px] disabled:opacity-60'

function Change({ label, was, now }: { label: string; was: string; now: string }) {
  const { t } = useT()
  const empty = t('calendar.edit.empty')
  return (
    <li className="rounded-lg border border-line px-3 py-2">
      <p className="text-[12px] font-medium text-ink-2">{label}</p>
      <p className="selectable text-[12px] break-words whitespace-pre-wrap text-ink-3 line-through">{was || empty}</p>
      <p className="selectable text-[13px] break-words whitespace-pre-wrap">{now || empty}</p>
    </li>
  )
}

export function EditScreen({ state }: { state: EditState }) {
  const { t, lang } = useT()
  const { event, stale, failed, notice, edits, step, tell, busy } = state
  const known = failed && t(`error.${failed.code}`)
  const problem = failed && (known === `error.${failed.code}` ? failed.message : known)
  const again = <Button size="sm" variant="soft" onClick={() => void look()}>{t('calendar.edit.again')}</Button>

  if (!event) {
    return (
      <Dialog open onClose={closeEdit} title={t('calendar.edit')} width={520} footer={<Button variant="ghost" onClick={closeEdit}>{t('common.close')}</Button>}>
        {failed ? <div className="space-y-2"><p role="alert" className="text-[13px] text-danger">{problem}</p>{again}</div> : <Spinner />}
      </Dialog>
    )
  }

  const now = fieldsNow(event, edits)
  const { changes, added, removed, wrong, times } = changesOf(event, edits)
  const any = Object.keys(changes).length > 0
  const from = new Date(now.start).getTime(), to = new Date(now.end).getTime()
  const { guests: hasGuests, must: mustTell, twice } = telling(state)
  const skipped = (value: string): string | null => {
    const at = skippedTo(value)
    return at === null ? null : t('calendar.new.skipped', { time: new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) })
  }

  const consent = hasGuests && (
    <div className="space-y-1 rounded-lg bg-fill px-3 py-2">
      <label className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-[13px]">{t(mustTell ? 'calendar.edit.tell.must' : 'calendar.edit.tell')}</span>
        <Switch checked={tell} onChange={(on) => useEditEvent.setState({ tell: on })} label={t(mustTell ? 'calendar.edit.tell.must' : 'calendar.edit.tell')} disabled={busy} />
      </label>
      <p role="status" className="text-[12px] text-ink-2">
        {t(mustTell ? 'calendar.edit.tell.outlook' : tell ? 'calendar.edit.tell.on' : step === 'delete' ? 'calendar.edit.tell.offDelete' : added.length ? 'calendar.edit.tell.offAdded' : 'calendar.edit.tell.off')}
      </p>
      {twice && <p role="alert" className="text-[12px] text-danger">{t('calendar.edit.twice')}</p>}
    </div>
  )
  const place = t('calendar.edit.in', { name: `${event.calendarName} · ${event.accountName}` })

  if (step === 'delete') {
    return (
      <Dialog open onClose={closeEdit} title={t('calendar.edit.delete.title')} width={520} footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => openStep('form')}>{t('calendar.edit.back')}</Button>
          <Button variant="danger" disabled={busy || (mustTell && !tell)} onClick={() => void sendEdit()}>
            {t(busy ? 'calendar.edit.deleting' : tell && hasGuests ? 'calendar.edit.deleteTell' : 'calendar.edit.delete')}
          </Button>
        </>
      }>
        <div className="space-y-3">
          <p className="text-[13px] break-words">{t('calendar.edit.delete.body', { title: event.title || t('common.untitled') })}</p>
          <p className="text-[12px] text-ink-2 first-letter:uppercase">{whenText(event.startsAt, event.endsAt, lang)}</p>
          <p className="text-[12px] break-words text-ink-2">{place}</p>
          {event.guests.length > 0 && <p className="selectable text-[12px] break-words text-ink-2">{t('calendar.new.guests')}: {event.guests.join(', ')}</p>}
          {consent}
        </div>
      </Dialog>
    )
  }

  if (step === 'review') {
    const startsAt = changes.startsAt ?? event.startsAt, endsAt = changes.endsAt ?? event.endsAt
    return (
      <Dialog open onClose={closeEdit} title={t('calendar.edit.review')} width={520} footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => openStep('form')}>{t('calendar.edit.back')}</Button>
          <Button variant="primary" disabled={busy || (mustTell && !tell)} onClick={() => void sendEdit()}>
            {t(busy ? 'calendar.edit.saving' : tell && hasGuests ? 'calendar.edit.saveTell' : 'calendar.edit.save')}
          </Button>
        </>
      }>
        <div className="space-y-3">
          <p className="text-[12px] break-words text-ink-2">{place}</p>
          <ul aria-label={t('calendar.edit.review')} className="max-h-[45vh] space-y-2 overflow-y-auto">
            {changes.title !== undefined && <Change label={t('calendar.new.title')} was={event.title} now={changes.title} />}
            {(changes.startsAt !== undefined || changes.endsAt !== undefined) && <Change label={t('calendar.edit.when')} was={whenText(event.startsAt, event.endsAt, lang)} now={whenText(startsAt, endsAt, lang)} />}
            {changes.location !== undefined && <Change label={t('calendar.new.location')} was={event.location} now={changes.location} />}
            {changes.description !== undefined && <Change label={t('calendar.new.description')} was={event.description} now={changes.description} />}
            {changes.guests && <Change label={t('calendar.new.guests')} was={event.guests.join(', ')} now={changes.guests.join(', ')} />}
          </ul>
          {added.length > 0 && <p className="text-[12px] break-words text-ink-2">{t('calendar.edit.added', { list: added.join(', ') })}</p>}
          {removed.length > 0 && <p className="text-[12px] break-words text-ink-2">{t('calendar.edit.removed', { list: removed.join(', ') })}</p>}
          {consent}
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog open onClose={closeEdit} title={t('calendar.edit')} width={520} footer={
      <>
        <Button variant="danger" className="mr-auto" disabled={stale} onClick={() => openStep('delete')}>{t('calendar.edit.delete')}</Button>
        <Button variant="ghost" onClick={closeEdit}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={stale || !any || !times || !now.title.trim() || wrong.length > 0 || added.length > 50} onClick={() => openStep('review')}>{t('calendar.edit.next')}</Button>
      </>
    }>
      <div className="space-y-3">
        {notice && <p role="alert" className="text-[12px] text-danger">{t(`calendar.edit.${notice}${stale ? '.unread' : ''}`)}</p>}
        {stale && (failed ? <div className="space-y-2"><p role="alert" className="text-[12px] text-danger">{problem}</p>{again}</div> : <Spinner />)}
        <p className="text-[12px] break-words text-ink-2">{place}</p>
        <Field label={t('calendar.new.title')}><Input value={now.title} maxLength={500} onChange={(e) => edit({ title: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-48 flex-1"><Field label={t('calendar.new.start')} error={skipped(now.start)}><Input type="datetime-local" value={now.start} onChange={(e) => {
            // the length stays when the start moves: an end the person chose is moved here, any other follows by itself
            const at = new Date(e.target.value).getTime()
            edit({ start: e.target.value, ...(edits.end !== undefined && Number.isFinite(at) && to > from ? { end: fieldValue(at + (to - from)) } : {}) })
          }} /></Field></div>
          <div className="min-w-48 flex-1"><Field label={t('calendar.new.end')} error={times ? skipped(now.end) : t('calendar.new.badTimes')}><Input type="datetime-local" value={now.end} onChange={(e) => edit({ end: e.target.value })} /></Field></div>
        </div>
        <Field label={t('calendar.new.guests')} hint={t('calendar.new.guests.hint')} error={wrong.length ? t('calendar.new.badGuests', { list: wrong.join(', ') }) : null}>
          <Input value={now.guests} onChange={(e) => edit({ guests: e.target.value })} />
        </Field>
        <Field label={t('calendar.new.location')}><Input value={now.location} maxLength={500} onChange={(e) => edit({ location: e.target.value })} /></Field>
        <label className="block space-y-1.5">
          <span className="block text-[12px] font-medium text-ink-2">{t('calendar.new.description')}</span>
          <textarea value={now.description} disabled={event.online} maxLength={MOST} rows={3} onChange={(e) => edit({ description: e.target.value })} className={AREA} />
          {(event.online || changes.description !== undefined) && <span className="block text-[12px] text-ink-3">{t(event.online ? 'calendar.edit.online' : 'calendar.edit.plain')}</span>}
        </label>
        {event.online ? <CopyNotice /> : <NoticeButton description={now.description} onChange={(description) => edit({ description })} />}
      </div>
    </Dialog>
  )
}

export function EditEventHost() {
  const state = useEditEvent()
  return state.eventId ? <EditScreen key={state.eventId} state={state} /> : null
}
