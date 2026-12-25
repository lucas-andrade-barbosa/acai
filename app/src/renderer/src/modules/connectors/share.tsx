/** Sending a note: where, what goes, and the exact text, before anything leaves. */
import { useEffect, useState } from 'react'
import { Copy, Plug } from 'lucide-react'
import type { AppError } from '@shared/contract'
import { connectorsContract, type Destination, type Include, type ProviderInfo } from '@shared/contracts/connectors'
import { aroundContract } from '@shared/contracts/around'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, Dialog, Field, Input, Select, Spinner, Switch, Textarea, toast, toastError } from '../../ui'
import { useReason, saveTyped, app, closeShare as close, connectors, useCatalog, useShare, useText } from './common'
import { Change, Former, type Approved } from './change'
import { Items } from './items'
import { DeliveryRow } from './page'

const around = client(aroundContract)
export const PARTS = ['summary', 'notes', 'people', 'transcript'] as const

export interface Target { value: string; label: string; connectionId: string; action: ProviderInfo['actions'][number] }

/** `onReady` gets what may be sent: the value on screen, or null while there is none to see. */
export function Choice({ target, option, noteId, value, onChange, onReady }: { target: Target; option: Target['action']['options'][number]; noteId?: string; value: string; onChange: (v: string) => void; onReady: (v: string | null, label: string) => void }) {
  const { t } = useT()
  const text = useText()
  const { search } = option
  const [typed, setTyped] = useState('')
  // a search goes out only when it is asked for: opening the dialog sends no address and no name anywhere
  const [asked, setAsked] = useState<string | null>(null)
  const choices = useQuery(search && asked === null ? null : `connectors.choices:${target.value}:${option.id}:${noteId ?? ''}:${asked ?? ''}`, () => connectors.choices({
    connectionId: target.connectionId, action: target.action.id, option: option.id,
    ...(search === 'people' && noteId ? { noteId } : {}), ...(search === 'typed' && asked ? { query: asked } : {}),
  }))
  const label = text(option.label)
  // a remembered value that is not in the list is not sent: it could not be seen
  const shown = choices.data?.some((c) => c.value === value) ? value : ''
  const ready = !choices.data || (search && choices.error) || (option.requiredIfListed && choices.data.length && !shown) ? null : shown
  const name = choices.data?.find((c) => c.value === ready)?.label ?? ''
  useEffect(() => onReady(ready, name), [ready, name]) // eslint-disable-line react-hooks/exhaustive-deps
  if (search) {
    const words = search === 'typed' ? typed.trim() : ''
    const find = () => { if (search === 'typed' && words.length < 2) return; if (asked === words) choices.reload(); else setAsked(words) }
    return (
      <div className="space-y-1.5">
        <span className="block text-[12px] font-medium text-ink-2">{label}</span>
        <div className="flex gap-2">
          {search === 'typed' && <Input aria-label={t('connectors.findBy', { name: label })} className="flex-1" value={typed} maxLength={200} placeholder={option.placeholder ?? ''}
            onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find() } }} />}
          <Button disabled={choices.loading || (search === 'typed' && words.length < 2)} onClick={find}>{t(search === 'people' ? 'connectors.findPeople' : 'connectors.find')}</Button>
        </div>
        {asked === null ? null : choices.error ? <p role="alert" className="text-[12px] text-danger">{choices.error.message}</p>
          : !choices.data ? <Spinner size={12} />
            : !choices.data.length ? <p role="status" className="text-[12px] text-ink-2">{t('connectors.foundNone')}</p>
              : <Select label={label} className="w-full" value={shown} onChange={onChange} options={[{ value: '', label: t('connectors.choose') }, ...choices.data]} />}
      </div>
    )
  }
  if (choices.error) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="min-w-40 flex-1 text-[12px] text-danger">{label}: {choices.error.message}</p>
        <Button size="sm" onClick={choices.reload}>{t('common.retry')}</Button>
      </div>
    )
  }
  if (!choices.data) return <p className="flex items-center gap-2 text-[12px] text-ink-2"><Spinner size={12} />{label}</p>
  if (!choices.data.length) return null
  return (
    <div className="space-y-1.5">
      <span className="block text-[12px] font-medium text-ink-2">{label}</span>
      <Select label={label} className="w-full" value={shown} onChange={onChange} options={[{ value: '', label: option.optional && !option.requiredIfListed ? t('connectors.noChoice') : t('connectors.choose') }, ...choices.data]} />
    </div>
  )
}

function Share({ noteId }: { noteId: string }) {
  const { t } = useT()
  const reason = useReason()
  const text = useText()
  const catalog = useCatalog()
  const last = useQuery('connectors.last', async () => ({ destination: await connectors.lastDestination() }))
  const history = useQuery(`connectors.history:${noteId}`, () => connectors.history({ noteId, limit: 5 }))
  useEvent(connectorsContract, 'changed', history.reload)
  const asked = useShare((s) => s.destination)
  const message = useShare((s) => s.message)
  const own = message && 'text' in message ? message : null, followUp = !!message && !own
  // the person may be about to draft text made from lines that are no longer in the note
  const kept = useQuery(followUp ? `connectors.followUp:${noteId}` : null, () => around.followUp({ noteId }))
  const [picked, setPicked] = useState<Partial<Destination>>(asked ?? {})
  useEffect(() => { if (asked) setPicked(asked) }, [asked])
  const [ready, setReady] = useState<Record<string, string | null>>({})
  const [approved, setApproved] = useState<Approved>(null)
  const [busy, setBusy] = useState(false)

  const [title, setTitle] = useState(own?.title ?? '')
  const [words, setWords] = useState(own?.text ?? '')
  // what the preview was made of: it follows the typing, and Send waits for it
  const [settled, setSettled] = useState({ title, words })
  useEffect(() => {
    if (settled.title === title && settled.words === words) return
    const timer = setTimeout(() => setSettled({ title, words }), 250)
    return () => clearTimeout(timer)
  }, [title, words, settled])
  const writing = settled.title !== title || settled.words !== words
  const written = own ? { title: settled.title, text: settled.words, lines: own.lines } : message && { followUp: true as const }

  const targets: (Target & { provider: string; category: string })[] = (catalog.data ?? []).flatMap((p) => p.connections.flatMap((c) => p.actions.filter((a) => !a.events && (!message || a.takesText === 'draft' || (own && a.takesText))).map((action) => (
    { provider: p.id, category: p.category, value: `${c.id}:${action.id}`, label: `${p.name} · ${c.account} · ${text(action.label)}`, connectionId: c.id, action }))))
  const before = last.data?.destination
  // a message goes where it was asked to, and where the person sent last only when that is such a place
  const meant = own ? targets.filter((x) => own.where === x.category || own.where === x.provider) : targets
  const target = targets.find((x) => x.value === `${picked.connectionId}:${picked.action}`)
    ?? meant.find((x) => x.value === `${before?.connectionId}:${before?.action}`) ?? meant[0]
  // the last choices come back only with the destination they were made for
  const same = !!before && target?.value === `${before.connectionId}:${before.action}`
  const options = picked.options ?? { ...(same ? before.options : {}), ...(own?.to.length ? { to: own.to.join(', ') } : {}) }
  const chosen: Include = picked.include ?? before?.include ?? { summary: true, notes: true, transcript: false, people: true }
  // tasks are picked item by item: of the note's parts only the owners' names are a choice
  const picking = !!target?.action.options.some((o) => o.type === 'items')
  const include: Include = picking ? { summary: true, notes: true, transcript: false, people: chosen.people } : chosen
  const parts = picking ? (['people'] as const) : PARTS
  // exactly what is on screen: a list still loading, or a value it does not have, holds the button
  const sending: Record<string, string> = {}
  let missing = false
  for (const o of target?.action.options ?? []) {
    const value = o.type === 'choice' ? ready[`${target!.value}:${o.id}`] : options[o.id] ?? ''
    if (value === null || value === undefined || (!o.optional && !value)) missing = true
    else if (value) sending[o.id] = value
  }
  // asked for from the history, one item at a time
  if (picking) for (const id of ['update', 'of', 'again']) if (options[id]) sending[id] = options[id]
  // where the tasks go, once that is chosen, with everything about them but what was ticked in the comparison
  const reading: Destination | null = target && picking && !missing ? { connectionId: target.connectionId, action: target.action.id, options: { ...sending }, include } : null
  if (sending.update) {
    if (approved) Object.assign(sending, approved)
    else missing = true
  }
  const placed: Destination | null = reading && { ...reading, options: Object.fromEntries(target!.action.options.flatMap((o) => (o.type === 'choice' && sending[o.id] ? [[o.id, sending[o.id]!]] : []))) }
  // the options go in too: a typed recipient is part of what leaves
  const preview = useQuery(target && !(picking && missing) && (!own || settled.words.trim()) ? `connectors.preview:${noteId}:${target.value}:${PARTS.map((p) => +include[p]).join('')}:${JSON.stringify(sending)}${written ? JSON.stringify(written) : ''}` : null,
    async () => { await saveTyped(); return connectors.preview({ noteId, connectionId: target!.connectionId, action: target!.action.id, options: sending, include, ...(written ? { written } : {}) }) })
  // without a service to send to, the message can still be copied
  const content = preview.data?.text ?? (own && !target ? words : '')
  // after "the note changed", Send waits for the new preview to be on screen for a moment: a second click must not send it unread
  const [refused, setRefused] = useState<typeof preview.data>(undefined)
  useEffect(() => {
    if (!refused || !preview.data || preview.data === refused) return
    const timer = setTimeout(() => setRefused(undefined), 1500)
    return () => clearTimeout(timer)
  }, [refused, preview.data])

  const send = async () => {
    setBusy(true)
    try {
      await connectors.send({ noteId, connectionId: target!.connectionId, action: target!.action.id, options: sending, include, ...(written ? { written } : {}), previewHash: preview.data!.hash })
      toast(t('connectors.queued'), { action: { label: t('connectors.tab.history'), run: () => go('/connect?tab=history') } })
      close()
    } catch (e) {
      if ((e as AppError).code === 'preview_changed') { setRefused(preview.data); preview.reload() }
      toastError(e)
    } finally { setBusy(false) }
  }

  return (
    <Dialog open onClose={() => { if (!busy) close() }} title={t(own ? 'connectors.message' : followUp ? 'connectors.draftFollowUp' : 'connectors.share')} width={560} footer={
      <>
        <Button variant="ghost" icon={Copy} disabled={!content} onClick={() => app.copy({ text: content }).then(() => toast(t('common.copied'))).catch(toastError)}>{t('common.copy')}</Button>
        <div className="flex-1" />
        <Button variant="ghost" disabled={busy} onClick={close}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!target || !content || preview.loading || missing || busy || writing || !!refused} onClick={() => void send()}>{t(!picking ? 'connectors.send' : sending.update && !sending.items?.includes(',') ? 'connectors.change.send' : 'connectors.items.create')}</Button>
      </>
    }>
      <div className="space-y-3">
        {kept.data?.followUp?.outdated && <p role="alert" className="text-[12px] text-danger">{t('connectors.followUpOutdated')}</p>}
        {!catalog.data || !last.data ? <Spinner /> : !target ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line px-4 py-3">
            <p className="min-w-40 flex-1 text-[13px] text-ink-2">{t(followUp ? 'connectors.noDrafts' : 'connectors.nowhere')}</p>
            <Button size="sm" icon={Plug} onClick={() => { close(); go('/connect') }}>{t('connectors.connectOne')}</Button>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <span className="block text-[12px] font-medium text-ink-2">{t('connectors.destination')}</span>
              <Select label={t('connectors.destination')} className="w-full" value={target.value} options={targets.map((x) => ({ value: x.value, label: x.label }))}
                onChange={(value) => { const next = targets.find((x) => x.value === value)!; const { options: _, ...rest } = picked; setPicked({ ...rest, connectionId: next.connectionId, action: next.action.id }) }} />
            </div>
            {target.action.options.map((o) => {
              const set = (v: string) => {
                const next: Record<string, string> = { ...options, [o.id]: v }
                // what was asked about one list does not carry to another
                if (o.type === 'choice') { delete next.update; delete next.of; delete next.again }
                // nor does an item that is not picked any more
                if (o.type === 'items') for (const id of ['update', 'again']) if (next[id] && !v.split(',').includes(next[id])) { delete next[id]; delete next.of }
                setPicked({ ...picked, connectionId: target.connectionId, action: target.action.id, options: next })
              }
              if (o.type === 'items') return <Items key={`${target.value}:${o.id}`} noteId={noteId} value={(options[o.id] ?? '').split(',')} onChange={(ids) => set(ids.join(','))} />
              if (o.type === 'switch') {
                return (
                  <span key={`${target.value}:${o.id}`} className="flex items-center gap-2 text-[13px]">
                    <Switch label={text(o.label)} checked={options[o.id] === '1'} onChange={(v) => set(v ? '1' : '')} />{text(o.label)}
                  </span>
                )
              }
              return o.type === 'choice'
                ? <Choice key={`${target.value}:${o.id}`} target={target} option={o} noteId={noteId} value={options[o.id] ?? ''} onChange={set} onReady={(v) => setReady((r) => ({ ...r, [`${target.value}:${o.id}`]: v }))} />
                : <Field key={`${target.value}:${o.id}`} label={own && o.id === 'to' ? t('connectors.message.to') : text(o.label)}><Input value={options[o.id] ?? ''} placeholder={o.placeholder ?? ''} onChange={(e) => set(e.target.value)} /></Field>
            })}
          </>
        )}
        {reading && !sending.update && !sending.again && placed && (
          <Former noteId={noteId} destination={placed} picked={(sending.items ?? '').split(',')}
            onUpdate={(task, item) => setPicked({ ...picked, connectionId: target!.connectionId, action: target!.action.id, options: { ...options, items: item.id, update: item.id, of: task.item } })} />
        )}
        {reading && sending.update && <Change noteId={noteId} destination={reading} onReady={setApproved} />}
        {own ? (
          <>
            <Field label={t(target?.category === 'mail' ? 'connectors.message.subject' : 'connectors.message.title')}><Input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></Field>
            <Field label={t('connectors.message.text')}><Textarea value={words} maxLength={20_000} onChange={(e) => setWords(e.target.value)} className="min-h-40 text-[13px]/5" /></Field>
          </>
        ) : !followUp && <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
          <legend className="mb-1.5 text-[12px] font-medium text-ink-2">{t('connectors.include')}</legend>
          {parts.map((part) => (
            <span key={part} className="flex items-center gap-2 text-[13px]">
              <Switch label={t(picking ? 'connectors.part.owners' : `connectors.part.${part}`)} checked={include[part]} onChange={(v) => setPicked({ ...picked, include: { ...chosen, [part]: v } })} />{t(picking ? 'connectors.part.owners' : `connectors.part.${part}`)}
            </span>
          ))}
        </fieldset>}
        {target && (!own || !!words.trim()) && <section aria-label={t('connectors.preview')}>
          <h3 className="mb-1.5 text-[12px] font-medium text-ink-2">{t('connectors.preview')}</h3>
          {preview.error ? <p role="alert" className="text-[12px] text-danger">{(preview.error as AppError).code === 'note_unsaved' ? reason('note_unsaved', preview.error.message) : preview.error.message}</p> : picking && missing ? <p className="text-[12px] text-ink-2">{t(reading ? 'connectors.change.tickFirst' : 'connectors.items.pickFirst')}</p> : !preview.data ? <Spinner /> : (
            <pre className="selectable max-h-52 overflow-y-auto rounded-lg border border-line bg-fill px-3 py-2 font-sans text-[12px]/5 break-words whitespace-pre-wrap">{content}</pre>
          )}
        </section>}
        {!followUp && !!history.data?.length && (
          <section aria-label={t('connectors.sent')}>
            <h3 className="mb-1.5 text-[12px] font-medium text-ink-2">{t('connectors.sent')}</h3>
            <ul className="divide-y divide-line rounded-lg border border-line">{history.data.map((d) => <DeliveryRow key={d.id} delivery={d} withNote={false} />)}</ul>
          </section>
        )}
      </div>
    </Dialog>
  )
}

export function ShareHost() {
  const { t } = useT()
  // the send screen is long closed by the time a delivery gives up
  useEvent(connectorsContract, 'delivered', ({ id, status }) => {
    const action = { label: t('connectors.tab.history'), run: () => go('/connect?tab=history') }
    if (status === 'failed') toast(t('connectors.failed'), { tone: 'error', action })
    else void connectors.delivery({ id }).then((d) => { if (d?.items.some((i) => i.result !== 'created' && i.result !== 'updated')) toast(t('connectors.notAllCreated'), { action }) }).catch(() => undefined) // the history says it all the same
  })
  const noteId = useShare((s) => s.noteId)
  return noteId ? <Share key={noteId} noteId={noteId} /> : null
}
