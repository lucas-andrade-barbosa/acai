/** Rules that send without being asked each time, so each says where and what, and starts off. */
import { useEffect, useState } from 'react'
import { ExternalLink, History, Pencil, Trash2, Zap } from 'lucide-react'
import { automationsContract, type Automation, type AutomationRun, type Stopped, type Trigger } from '@shared/contracts/automations'
import { connectorsContract, type Include } from '@shared/contracts/connectors'
import { notesContract } from '@shared/contracts/notes'
import { client, useEvent } from '../../core/api'
import { useT, type Lang } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, confirm, cx, Dialog, Empty, Field, IconButton, Input, Select, Spinner, Switch, toast, toastError } from '../../ui'
import { connectors, open, useCatalog, useReason, useText } from '../connectors/common'
import { Choice, PARTS, type Target } from '../connectors/share'
import { useNotice } from '../privacy/notice'
import { Answers, useAsking } from './ask'
import { sentence } from './sentence'

const automations = client(automationsContract)
const notes = client(notesContract)

const KINDS = ['ready', 'folder', 'tag', 'recording', 'created', 'edited', 'shared'] as const
/** told only to destinations made for it, such as a webhook, and as often as it happens */
const isEvent = (kind: Trigger['kind']): boolean => kind === 'created' || kind === 'edited' || kind === 'shared'
const isGroup = (kind: Trigger['kind']): kind is 'folder' | 'tag' | 'recording' => kind === 'folder' || kind === 'tag' || kind === 'recording'
const NOTHING: Include = { summary: false, notes: false, transcript: false, people: false }

function useTargets(): (Target & { unsigned: boolean })[] {
  const text = useText()
  return (useCatalog().data ?? []).flatMap((p) => p.connections.flatMap((c) => p.actions.map((action) => (
    { value: `${c.id}:${action.id}`, label: `${p.name} · ${c.account} · ${text(action.label)}`, connectionId: c.id, action, unsigned: c.unsigned }))))
}

function useGroups() {
  const folders = useQuery('automations.folders', () => notes.folders())
  const tags = useQuery('automations.tags', () => notes.tags())
  useEvent(notesContract, 'foldersChanged', folders.reload)
  useEvent(notesContract, 'tagsChanged', tags.reload)
  return { folder: folders.data ?? [], tag: tags.data ?? [] }
}

const groupOf = (kind: 'folder' | 'tag' | 'recording') => (kind === 'tag' ? 'tag' : 'folder')

/** Says what a change to a rule stopped, when it stopped something. */
function useStopped(): (stopped: Stopped) => void {
  const { t } = useT()
  return ({ cancelled, sending }) => {
    const said = [cancelled && t('automations.stopped', { n: cancelled }), sending && t('automations.onTheirWay', { n: sending })].filter(Boolean)
    if (said.length) toast(said.join(' '))
  }
}

function Edit({ rule, onClose }: { rule: Automation | null; onClose: () => void }) {
  const { t, lang } = useT()
  const text = useText()
  const reason = useReason()
  const stopped = useStopped()
  const all = useTargets()
  const groups = useGroups()
  const [name, setName] = useState(rule?.name ?? '')
  const [kind, setKind] = useState<Trigger['kind']>(rule?.trigger.kind ?? 'ready')
  const [groupId, setGroupId] = useState(rule && 'targetId' in rule.trigger ? rule.trigger.targetId : '')
  const [picked, setPicked] = useState(rule ? `${rule.destination.connectionId}:${rule.destination.action}` : '')
  const [options, setOptions] = useState<Record<string, string>>(rule?.destination.options ?? {})
  const [ready, setReady] = useState<Record<string, string | null>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [include, setInclude] = useState<Include>(rule?.destination.include ?? { summary: true, notes: false, transcript: false, people: false })
  const [busy, setBusy] = useState(false)
  const [followEdits, setFollowEdits] = useState(rule?.followEdits ?? false)
  // in the language of the channel, which may not be the app's
  const [noticeLang, setNoticeLang] = useState<Lang>(rule?.notice?.lang ?? lang)
  const notice = useNotice({ lang: noticeLang, channel: true }).text

  const about = kind === 'recording'
  const targets = about ? all.filter((x) => x.action.takesText === 'post') : isEvent(kind) ? all.filter((x) => x.action.events) : all
  const target = targets.find((x) => x.value === picked)
  const canFollow = kind === 'folder' && !!target?.action.updates
  const pick = (value: string) => {
    setPicked(value)
    setOptions({})
    // an event says which note it was; anything of what the note says is for the person to add
    if (all.find((x) => x.value === value)?.action.events && !target?.action.events) setInclude(NOTHING)
  }
  const sending: Record<string, string> = {}
  let missing = !target || !name.trim() || (isGroup(kind) && !groups[groupOf(kind)].some((g) => g.id === groupId))
  // what belongs to one note is not offered: every note would go to the same one
  const offered = target?.action.options.filter((o) => !o.perNote) ?? []
  const refused = !target ? null : target.action.options.some((o) => o.perNote && !o.optional) ? 'per_note' : !about && target.action.people === 'lookup' && !include.people ? 'people_needed' : null
  if (refused) missing = true
  for (const o of offered) {
    const value = o.type === 'choice' ? ready[`${target!.value}:${o.id}`] : options[o.id] ?? ''
    if (value === null || value === undefined || (!o.optional && !value)) missing = true
    else if (value) sending[o.id] = value
  }

  const place = offered.flatMap((o) => (sending[o.id] ? [(o.type === 'choice' && names[`${target!.value}:${o.id}`]) || sending[o.id]!] : [])).join(', ')

  const save = async () => {
    setBusy(true)
    try {
      stopped(await automations.save({
        ...(rule ? { id: rule.id } : {}), name, trigger: isGroup(kind) ? { kind, targetId: groupId } : { kind },
        destination: { connectionId: target!.connectionId, action: target!.action.id, options: sending, include },
        followEdits: canFollow && followEdits,
        ...(about ? { notice: { lang: noticeLang, text: notice } } : {}),
      }))
      onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }

  return (
    <Dialog open onClose={onClose} title={t(rule ? 'automations.edit' : 'automations.new')} description={t(about ? 'automations.consent.recording' : kind === 'edited' || kind === 'shared' ? 'automations.consent.again' : kind === 'created' ? 'automations.consent.created' : 'automations.consent')} width={560} footer={
      <>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={missing || busy} onClick={() => void save()}>{t('common.save')}</Button>
      </>
    }>
      <div className="space-y-3">
        <Field label={t('automations.name')}><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-ink-2">{t('automations.when')}</span>
          <Select label={t('automations.when')} className="w-full" value={kind} onChange={(v) => { setKind(v); setGroupId('') }}
            options={KINDS.map((value) => ({ value, label: t(`automations.when.${value}`) }))} />
          {isGroup(kind) && (groups[groupOf(kind)].length
            ? <Select label={t(`automations.${groupOf(kind)}`)} className="w-full" value={groupId} onChange={setGroupId}
                options={[{ value: '', label: t('connectors.choose') }, ...groups[groupOf(kind)].map((g) => ({ value: g.id, label: g.name }))]} />
            : <p className="text-[12px] text-ink-3">{t(`automations.no.${groupOf(kind)}`)}</p>)}
        </div>
        <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-ink-2">{t('connectors.destination')}</span>
          <Select label={t('connectors.destination')} className="w-full" value={target?.value ?? ''} onChange={pick}
            options={[{ value: '', label: t('connectors.choose') }, ...targets.map((x) => ({ value: x.value, label: x.label }))]} />
          {!targets.length && <p className="text-[12px] text-ink-3">{t(about ? 'automations.no.place' : 'automations.no.webhook')}</p>}
        </div>
        {offered.map((o) => {
          const set = (v: string) => setOptions((was) => ({ ...was, [o.id]: v }))
          return o.type === 'choice'
            ? <Choice key={`${target!.value}:${o.id}`} target={target!} option={o} value={options[o.id] ?? ''} onChange={set}
                onReady={(v, label) => { setReady((r) => ({ ...r, [`${target!.value}:${o.id}`]: v })); setNames((n) => ({ ...n, [`${target!.value}:${o.id}`]: label })) }} />
            : <Field key={`${target!.value}:${o.id}`} label={text(o.label)}><Input value={options[o.id] ?? ''} placeholder={o.placeholder ?? ''} onChange={(e) => set(e.target.value)} /></Field>
        })}
        {about ? (
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-ink-2">{t('privacy.consent.language')}</span>
            <Select label={t('privacy.consent.language')} value={noticeLang} onChange={setNoticeLang} options={[{ value: 'pt-BR', label: 'Português (Brasil)' }, { value: 'en', label: 'English' }]} />
          </div>
        ) : <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
          <legend className="mb-1.5 text-[12px] font-medium text-ink-2">{t('connectors.include')}</legend>
          {PARTS.map((part) => (
            <span key={part} className="flex items-center gap-2 text-[13px]">
              <Switch label={t(`connectors.part.${part}`)} checked={include[part]} onChange={(v) => setInclude({ ...include, [part]: v })} />{t(`connectors.part.${part}`)}
            </span>
          ))}
        </fieldset>}
        {canFollow && (
          <div className="flex items-start gap-2 text-[13px]">
            <Switch label={t('automations.follow')} checked={followEdits} onChange={setFollowEdits} />
            <div>
              <p>{t('automations.follow')}</p>
              <p className="text-[12px] text-ink-2">{t('automations.follow.hint')}</p>
            </div>
          </div>
        )}
        {about ? (
          <div role="note" aria-label={t('privacy.consent.text')} className="space-y-1 rounded-lg bg-tint px-3 py-2 text-[12px]">
            <p>{target ? t('automations.notice.goes', { where: place ? `${target.label} (${place})` : target.label }) : t('automations.notice.text')}</p>
            <p className="selectable whitespace-pre-wrap" lang={noticeLang}>{notice}</p>
            <p className="text-ink-2">{t('automations.notice.edit')}</p>
          </div>
        ) : refused ? <p role="alert" className="text-[12px] text-danger">{reason(refused, null)}</p> : target && (
          <p className="rounded-lg bg-tint px-3 py-2 text-[12px]" role="note">{sentence(t, lang, place ? `${target.label} (${place})` : target.label, target.action, include)}{(kind === 'ready' || include.summary) && ` ${t('automations.waits')}`}{(kind === 'created' || kind === 'edited') && ` ${t(`automations.quiet.${kind === 'created' && (include.notes || include.transcript) ? 'content' : kind}`)}`}{target.unsigned && ` ${t('automations.unsigned')}`}</p>
        )}
      </div>
    </Dialog>
  )
}

function Rule({ rule, onEdit }: { rule: Automation; onEdit: () => void }) {
  const { t, lang } = useT()
  const stopped = useStopped()
  const reason = useReason()
  const target = useTargets().find((x) => x.value === `${rule.destination.connectionId}:${rule.destination.action}`)
  const groups = useGroups()
  const { trigger } = rule
  const group = 'targetId' in trigger ? groups[groupOf(trigger.kind)].find((g) => g.id === trigger.targetId) : undefined
  const remove = async () => {
    if (!(await confirm({ title: t('automations.removeAsk', { name: rule.name }), body: t('automations.removeBody'), confirm: t('common.delete'), danger: true }))) return
    automations.remove({ id: rule.id }).then(stopped).catch(toastError)
  }
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" aria-label={rule.name}>
      <div className="min-w-52 flex-1">
        <h2 className="text-[13px] font-semibold">{rule.name}</h2>
        <p className="text-[12px] text-ink-2">{t(`automations.rule.${rule.trigger.kind}`, { name: group?.name ?? '?' })}</p>
        {target && rule.notice ? <p className="text-[12px] text-ink-2">{t('automations.notice.goes', { where: rule.place ? `${target.label} (${rule.place})` : target.label })} “{rule.notice.text}”</p> : target && <p className="text-[12px] text-ink-2">{sentence(t, lang, rule.place ? `${target.label} (${rule.place})` : target.label, target.action, rule.destination.include)}{target.unsigned && ` ${t('automations.unsigned')}`}</p>}
        {rule.followEdits && target?.action.updates && <p className="text-[12px] text-ink-2">{t('automations.follow.on')}</p>}
        {rule.paused && <p className="text-[12px] text-danger">{t(`automations.paused.${rule.paused}`)}</p>}
        {rule.problem && <p className="text-[12px] text-danger">{reason(rule.problem, rule.problem)}</p>}
      </div>
      <Switch label={t('automations.on', { name: rule.name })} checked={rule.enabled} onChange={(enabled) => automations.setEnabled({ id: rule.id, enabled }).then(stopped).catch(toastError)} />
      <IconButton icon={Pencil} label={`${t('automations.edit')}: ${rule.name}`} onClick={onEdit} />
      <IconButton icon={Trash2} label={`${t('common.delete')}: ${rule.name}`} onClick={() => void remove()} />
    </li>
  )
}

function Run({ run }: { run: AutomationRun }) {
  const { t, lang } = useT()
  const reason = useReason()
  const why = run.waiting ? t(`connectors.waiting.${run.waiting}`) : run.status === 'done' ? '' : reason(run.errorCode, run.errorMessage, run.cause)
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
      <div className="min-w-52 flex-1">
        <button type="button" onClick={() => go(`/note/${run.noteId}`)} className="block max-w-full truncate text-left text-[13px] font-medium hover:underline">{run.noteTitle || t('common.untitled')}</button>
        <p className="text-[12px] text-ink-2">{run.automationName} · <time>{new Date(run.at).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })}</time></p>
        {why && <p className={cx('text-[12px]', run.status === 'failed' ? 'text-danger' : 'text-ink-3')}>{why}</p>}
      </div>
      <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-medium', run.status === 'failed' ? 'bg-danger-soft text-danger' : 'bg-fill text-ink-2')}>{t(`connectors.status.${run.status}`)}</span>
      {run.url && <IconButton icon={ExternalLink} label={t('connectors.openThere')} onClick={() => open(run.url!)} />}
      {(run.waiting === 'summary' || run.waiting === 'content') && <Button size="sm" variant="ghost" onClick={() => automations.sendNow({ id: run.id }).catch(toastError)}>{t('automations.sendNow')}</Button>}
      {run.deliveryId && run.status === 'queued' && <Button size="sm" variant="ghost" onClick={() => connectors.cancel({ id: run.deliveryId! }).catch(toastError)}>{t('common.cancel')}</Button>}
      {run.deliveryId && (run.status === 'failed' || run.status === 'cancelled') && <Button size="sm" variant="ghost" onClick={() => connectors.retry({ id: run.deliveryId! }).catch(toastError)}>{t('common.retry')}</Button>}
    </li>
  )
}

export function AutomationsTab() {
  const { t } = useT()
  const list = useQuery('automations.list', () => automations.list())
  const runs = useQuery('automations.runs', () => automations.runs({ limit: 100 }))
  const reload = () => { list.reload(); runs.reload() }
  useEvent(automationsContract, 'changed', reload)
  useEvent(connectorsContract, 'changed', reload)
  useEffect(reload, []) // eslint-disable-line react-hooks/exhaustive-deps
  const asking = useAsking()
  const connected = useTargets().length > 0
  /** undefined: closed; null: a new one */
  const [editing, setEditing] = useState<Automation | null | undefined>(undefined)
  if (!list.data || !runs.data) return <Spinner />
  const add = <Button variant="primary" disabled={!connected} onClick={() => setEditing(null)}>{t('automations.new')}</Button>
  return (
    <>
      {asking.map((a) => (
        <div key={a.id} role="group" aria-label={t('automations.ask', { n: a.count })} className="mb-3 flex flex-wrap items-center gap-3 rounded-xl bg-tint px-4 py-3">
          <p className="min-w-52 flex-1 text-[13px]">{t('automations.ask.body', { name: a.name, n: a.count })}</p>
          <Answers asking={a} />
        </div>
      ))}
      {!list.data.length ? (
        <Empty icon={Zap} title={t('automations.none')} body={t(connected ? 'automations.none.body' : 'automations.connectFirst')}>{add}</Empty>
      ) : (
        <>
          <div className="mb-3 flex justify-end">{add}</div>
          <ul className="divide-y divide-line rounded-xl border border-line bg-raised">{list.data.map((r) => <Rule key={r.id} rule={r} onEdit={() => setEditing(r)} />)}</ul>
        </>
      )}
      {!!runs.data.length && (
        <section aria-label={t('automations.runs')} className="mt-6">
          <h2 className="mb-2 flex items-center gap-2 text-[12px] font-medium text-ink-2"><History size={14} aria-hidden />{t('automations.runs')}</h2>
          <ul className="divide-y divide-line rounded-xl border border-line bg-raised">{runs.data.map((r) => <Run key={r.id} run={r} />)}</ul>
        </section>
      )}
      {editing !== undefined && <Edit rule={editing} onClose={() => setEditing(undefined)} />}
    </>
  )
}
