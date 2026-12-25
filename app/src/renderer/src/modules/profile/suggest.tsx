import { useEffect, useState, type ReactNode } from 'react'
import { Sparkles } from 'lucide-react'
import { PROFILE_MAX, profileContract, startsTicked, type Colleague, type ProfileProposal } from '@shared/contracts/profile'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { getSetting, useSetting } from '../../core/settings'
import { Button, Dialog, Input, Row, Spinner, Textarea, toast, toastError } from '../../ui'
import { serviceAndModel, useAiStatus } from '../../ui/ModelPicker'

const profile = client(profileContract)
const FIELDS = ['name', 'role', 'company', 'work'] as const
type Key = typeof FIELDS[number] | 'words'
const listed = (text: string): string[] => [...new Set(text.split('\n').map((w) => w.trim().slice(0, PROFILE_MAX.word)).filter(Boolean))]

/** Asks the AI to fill the page from the person's notes. It says what goes where first, and writes only what the person ticks. */
export function Suggest({ onTaken }: { onTaken: () => void }) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  return (
    <Row label={t('profile.suggest')} hint={t('profile.suggest.hint')}>
      <Button size="sm" icon={Sparkles} onClick={() => setOpen(true)}>{t('profile.suggest.open')}</Button>
      {open && <Steps onClose={() => setOpen(false)} onTaken={onTaken} />}
    </Row>
  )
}

function Steps({ onClose, onTaken }: { onClose: () => void; onTaken: () => void }) {
  const { t } = useT()
  const [reading, setReading] = useState(false)
  const [found, setFound] = useState<ProfileProposal | null>(null)
  // closing in the middle stops the request: nobody would see its answer
  useEffect(() => () => { void profile.stop() }, [])
  const ask = async (model: string, notes: string[]) => {
    setReading(true)
    try { setFound(await profile.propose({ model, notes })) } catch (e) { if ((e as { code?: string }).code !== 'ai_stopped') toastError(e) } finally { setReading(false) }
  }
  return (
    <Dialog open onClose={onClose} width={560} title={t('profile.suggest')}>
      {found ? <Review found={found} onClose={onClose} onTaken={onTaken} /> : <Notice reading={reading} onAsk={(model, notes) => void ask(model, notes)} onClose={onClose} />}
    </Dialog>
  )
}
/** Here and not in the dialog's own footer, so that one dialog stays open through all the steps. */
const Buttons = ({ children }: { children: ReactNode }) => <div className="mt-5 flex justify-end gap-2">{children}</div>

/** Before anything leaves: which notes, what of them, and the service that gets it. */
function Notice({ reading, onAsk, onClose }: { reading: boolean; onAsk: (model: string, notes: string[]) => void; onClose: () => void }) {
  const { t } = useT()
  const { status } = useAiStatus()
  const notes = useQuery('profile.material', () => profile.material()).data?.notes
  const known = status && notes
  const n = notes?.length ?? 0
  const name = status && (status.fake ? t('chat.model.demo') : serviceAndModel(status.smart, status, t))
  if (!known) return <Spinner />
  if (reading) return (
    <>
      <p role="status" className="flex items-center gap-2 text-[13px]"><Spinner />{t('profile.suggest.reading')}</p>
      <Buttons><Button autoFocus onClick={() => void profile.stop()}>{t('profile.suggest.stop')}</Button></Buttons>
    </>
  )
  return (
    <>
      <div className="space-y-2 text-[13px]">
        <p>{!status.ready ? t('profile.suggest.noService') : !n ? t('profile.suggest.noNotes') : t('profile.suggest.goesTo', { n: n === 1 ? t('profile.suggest.one') : t('profile.suggest.many', { n }), name: name! })}</p>
        {status.ready && n > 0 && <details>
          <summary className="cursor-pointer text-ink-2">{t('profile.suggest.which')}</summary>
          <ul tabIndex={0} aria-label={t('profile.suggest.which')} className="mt-1.5 max-h-48 list-disc overflow-auto pl-5 text-[12px] text-ink-2">{notes.map((x) => <li key={x.id}>{x.title || t('common.untitled')}</li>)}</ul>
        </details>}
      </div>
      <Buttons>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        {status.ready
          ? <Button variant="primary" disabled={!n} onClick={() => onAsk(status.fake ? '' : status.smart, notes.map((x) => x.id))}>{t('profile.suggest.send')}</Button>
          : <Button variant="primary" onClick={() => go('/settings/ai')}>{t('profile.suggest.connect')}</Button>}
      </Buttons>
    </>
  )
}

function Review({ found, onClose, onTaken }: { found: ProfileProposal; onClose: () => void; onTaken: () => void }) {
  const { t } = useT()
  const [now] = useState(() => ({ ...Object.fromEntries(FIELDS.map((f) => [f, getSetting<string>(`profile.${f}`) ?? ''])), words: '' }) as Record<Key, string>)
  const [text, setText] = useState<Record<Key, string>>({ ...found, words: found.words.join('\n') })
  const offered = ([...FIELDS, 'words'] as const).filter((k) => text[k] || found[k].length)
  const [ticked, setTicked] = useState<Key[]>(() => offered.filter((k) => startsTicked(k, now[k], found.known)))
  const set = { name: useSetting<string>('profile.name')[1], role: useSetting<string>('profile.role')[1], company: useSetting<string>('profile.company')[1], work: useSetting<string>('profile.work')[1] }
  const [saved, setWords] = useSetting<string[]>('profile.words')
  const words = [...new Set([...(saved ?? []), ...listed(text.words)])], over = ticked.includes('words') ? words.length - PROFILE_MAX.words : 0
  const [savedPeople, setPeople] = useSetting<Colleague[]>('profile.people'), [savedMeanings, setMeanings] = useSetting<Record<string, string>>('profile.meanings')
  const [people, choosePeople] = useState(() => found.people.map((p) => ({ name: p.name, text: p.about, on: startsTicked('people', '', found.known) })))
  const [meanings, chooseMeanings] = useState(() => found.meanings.map((m) => ({ name: m.word, text: m.meaning, on: true })))
  // a meaning goes with its word: one that will not be on the list has nothing to explain
  const listedThen = ticked.includes('words') ? words : saved ?? [], explained = meanings.filter((m) => m.on && m.text.trim() && listedThen.includes(m.name))
  const some = ticked.length > 0 || people.some((p) => p.on) || explained.length > 0
  // an emptied field is not used, so it never erases what is on the page
  const change = (k: Key, value: string) => { setText((s) => ({ ...s, [k]: value })); setTicked((s) => (!value.trim() ? s.filter((x) => x !== k) : s.includes(k) ? s : [...s, k])) }
  const use = () => {
    for (const f of FIELDS) if (ticked.includes(f)) set[f](text[f].trim())
    if (ticked.includes('words')) setWords(words)
    if (explained.length) setMeanings({ ...savedMeanings, ...Object.fromEntries(explained.map((m) => [m.name, m.text.trim()])) })
    if (people.some((p) => p.on)) setPeople([...savedPeople ?? [], ...people.filter((p) => p.on).map((p) => ({ name: p.name, about: p.text.trim() }))].slice(0, PROFILE_MAX.people))
    onTaken(); onClose(); toast(t('profile.suggest.done'))
  }
  if (!offered.length && !people.length && !meanings.length) return <><p role="status" className="text-[13px]">{t('profile.suggest.nothing')}</p><Buttons><Button autoFocus onClick={onClose}>{t('common.close')}</Button></Buttons></>
  return (
    <>
      <p className="text-[13px] text-ink-2">{t('profile.suggest.review')}</p>
      <div className="mt-4 space-y-4">
        {offered.map((k, i) => {
          const label = t(`profile.${k}`), props = { 'aria-label': label, value: text[k] }
          return (
            <div key={k}>
              <label className="mb-1.5 flex items-center gap-2 text-[13px] font-medium"><input type="checkbox" autoFocus={i === 0} aria-label={t('profile.suggest.take', { field: label })} checked={ticked.includes(k)} disabled={!text[k].trim()} onChange={(e) => setTicked(e.target.checked ? [...ticked, k] : ticked.filter((x) => x !== k))} className="accent-[var(--accent)]" />{label}</label>
              {k === 'work' || k === 'words'
                ? <Textarea {...props} rows={k === 'words' ? 5 : 3} {...(k === 'work' ? { maxLength: PROFILE_MAX.work } : {})} onChange={(e) => change(k, e.target.value)} />
                : <Input {...props} maxLength={PROFILE_MAX[k]} onChange={(e) => change(k, e.target.value)} />}
              {now[k].trim() && <p className="mt-1 text-[12px] text-ink-2">{t('profile.suggest.now', { value: now[k] })}</p>}
              {k === 'words' && (over > 0 ? <p role="alert" className="mt-1 text-[12px] text-danger">{t('profile.suggest.words.over', { max: PROFILE_MAX.words, n: over })}</p> : <p className="mt-1 text-[12px] text-ink-2">{t('profile.suggest.words')}</p>)}
            </div>
          )
        })}
        <Picks title={t('profile.suggest.meanings')} label={(name) => t('profile.meaning.of', { word: name })} max={PROFILE_MAX.meaning} rows={meanings.map((m) => ({ ...m, off: !listedThen.includes(m.name) }))} onChange={chooseMeanings} />
        <Picks title={t('profile.people')} label={(name) => t('profile.people.about.of', { name })} max={PROFILE_MAX.about} rows={people} onChange={choosePeople} />
      </div>
      <Buttons>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!some || over > 0} onClick={use}>{t('profile.suggest.use')}</Button>
      </Buttons>
    </>
  )
}

interface Pick { name: string; text: string; on: boolean }
/** Things of which each is taken or left by itself, with a text the person can change. `off`: it cannot be taken now. */
function Picks({ title, label, max, rows, onChange }: { title: string; label: (name: string) => string; max: number; rows: (Pick & { off?: boolean })[]; onChange: (rows: Pick[]) => void }) {
  const { t } = useT()
  if (!rows.length) return null
  const set = (i: number, part: Partial<Pick>) => onChange(rows.map(({ off: _off, ...r }, k) => (k === i ? { ...r, ...part } : r)))
  return (
    <div role="group" aria-label={title}>
      <p className="mb-1.5 text-[13px] font-medium">{title}</p>
      <ul className="space-y-1.5">
        {rows.map((r, i) => (
          <li key={r.name} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-2">
            <label className="flex min-w-0 items-center gap-2 text-[13px]"><input type="checkbox" aria-label={t('profile.suggest.take', { field: r.name })} checked={r.on && !r.off} disabled={!!r.off} onChange={(e) => set(i, { on: e.target.checked })} className="accent-[var(--accent)]" /><span className="truncate" title={r.name}>{r.name}</span></label>
            <Input aria-label={label(r.name)} value={r.text} maxLength={max} onChange={(e) => set(i, { text: e.target.value })} />
          </li>
        ))}
      </ul>
    </div>
  )
}
