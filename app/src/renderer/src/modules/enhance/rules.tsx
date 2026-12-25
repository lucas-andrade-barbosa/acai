import { useRef, useState } from 'react'
import { ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react'
import { enhanceContract, type RepeatingMeeting, type TemplateRule } from '@shared/contracts/enhance'
import { calendarContract } from '@shared/contracts/calendar'
import type { Template } from '@shared/types'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, Dialog, Field, IconButton, Input, Row, Section, Select } from '../../ui'
import { enhance } from './live'

type T = (key: string, vars?: Record<string, string | number>) => string
type When = TemplateRule['when']
const ways = (words: string): string[] => words.split(',').map((w) => w.trim()).filter(Boolean)

/** What a rule is about, as the settings and the note say it: "reunião com gente de fora". */
export function ruleName(t: T, when: When): string {
  if (when.is === 'who') return t(`rule.who.${when.who}`)
  if (when.is === 'series') return t('rule.series', { title: when.title.trim() || t('rule.untitled') })
  return t('rule.words', { words: ways(when.words).map((w) => `“${w}”`).join(` ${t('rule.or')} `) })
}

/** Meetings that repeat and the person's company, read again when either may have changed. */
function useSubjects() {
  const q = useQuery('rule-subjects', () => enhance.ruleSubjects())
  useEvent(enhanceContract, 'templatesChanged', q.reload)
  useEvent(calendarContract, 'changed', q.reload)
  return q
}
/** A repeating meeting goes by the name it has now; one no longer in the calendars by the one it had. */
const named = (when: When, repeating: RepeatingMeeting[] = []): When =>
  when.is === 'series' ? { ...when, title: repeating.find((m) => m.seriesId === when.seriesId)?.title ?? when.title } : when

export function RulesSettings({ templates }: { templates: Template[] }) {
  const { t } = useT()
  const [rules, setRules] = useSetting<TemplateRule[]>('enhance.rules')
  const [editing, setEditing] = useState<TemplateRule | 'new' | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const { data } = useSubjects()
  /** The button that was pressed can be gone or off afterwards, and the keyboard must not start again from the top. */
  const focus = (id: string) => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-focus="${id}"]`)?.focus())
  const up = (i: number) => {
    const next = [...rules]; [next[i - 1], next[i]] = [next[i]!, next[i - 1]!]
    setRules(next)
    if (i === 1) focus(next[0]!.id)
  }
  const remove = (i: number) => { setRules(rules.filter((_, k) => k !== i)); focus((rules[i + 1] ?? rules[i - 1])?.id ?? 'new') }
  const save = (rule: TemplateRule) => { setRules(rules.some((r) => r.id === rule.id) ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule]); setEditing(null) }
  return (
    <div ref={box}>
      <Section title={t('rule.title')} description={t('rule.body')}>
        {!rules.length && <p className="px-4 py-3 text-[13px] text-ink-2">{t('rule.example')}</p>}
        {rules.map((r, i) => {
          const name = ruleName(t, named(r.when, data?.repeating))
          return (
            <Row key={r.id} label={`${i + 1}. ${name.charAt(0).toUpperCase()}${name.slice(1)}`} hint={templates.find((x) => x.id === r.templateId)?.name ?? t('enhance.auto.template')}>
              <IconButton icon={ArrowUp} label={t('rule.up', { name })} disabled={i === 0} onClick={() => up(i)} />
              <IconButton icon={Pencil} data-focus={r.id} label={`${t('common.edit')}: ${name}`} onClick={() => setEditing(r)} />
              <IconButton icon={Trash2} label={t('rule.remove', { name })} onClick={() => remove(i)} />
            </Row>
          )
        })}
        <div className="p-3"><Button size="sm" icon={Plus} data-focus="new" disabled={rules.length >= 50} onClick={() => setEditing('new')}>{t('rule.new')}</Button></div>
      </Section>
      {editing && <Editor rule={editing === 'new' ? undefined : editing} templates={templates} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  )
}

function Editor({ rule, templates, onSave, onClose }: { rule?: TemplateRule | undefined; templates: Template[]; onSave: (rule: TemplateRule) => void; onClose: () => void }) {
  const { t, lang } = useT()
  const was = rule?.when
  const [is, setIs] = useState<When['is']>(was?.is ?? 'words')
  const [words, setWords] = useState(was?.is === 'words' ? was.words : '')
  const [who, setWho] = useState(was?.is === 'who' ? was.who : 'outside')
  const [series, setSeries] = useState(was?.is === 'series' ? was.seriesId : '')
  const [template, setTemplate] = useState(rule?.templateId ?? '')
  const q = useSubjects()
  const repeating: Pick<RepeatingMeeting, 'seriesId' | 'title' | 'startsAt'>[] = q.data?.repeating ?? []
  const time = new Intl.DateTimeFormat(lang, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  const meetings = repeating.map((m) => ({ value: m.seriesId, label: `${m.title.trim() || t('rule.untitled')} (${time.format(m.startsAt)})` }))
  // one that is no longer in the calendars stays with the name it had
  if (was?.is === 'series' && !repeating.some((m) => m.seriesId === was.seriesId)) meetings.unshift({ value: was.seriesId, label: was.title.trim() || t('rule.untitled') })
  const when: When | null = is === 'words' ? (ways(words).length ? { is, words: ways(words).join(', ') } : null)
    : is === 'who' ? { is, who }
      : series ? { is, seriesId: series, title: repeating.find((m) => m.seriesId === series)?.title ?? (was?.is === 'series' ? was.title : '') } : null
  const save = () => { if (when) onSave({ id: rule?.id ?? crypto.randomUUID(), templateId: template || null, when }) }
  const pick = (label: string, select: React.ReactNode, hint?: string) => <div className="space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{label}</span>{select}{hint && <span className="block text-[12px] text-ink-3">{hint}</span>}</div>
  return (
    <Dialog open onClose={onClose} title={t(rule ? 'rule.edit' : 'rule.new')} footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!when} onClick={save}>{t('common.save')}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save() }}>
        {pick(t('rule.when'), <Select label={t('rule.when')} className="w-full" value={is} onChange={setIs} options={(['words', 'series', 'who'] as const).map((value) => ({ value, label: t(`rule.is.${value}`) }))} />)}
        {is === 'words' && <Field label={t('rule.words.label')} hint={t('rule.words.hint')}><Input maxLength={180} value={words} onChange={(e) => setWords(e.target.value)} /></Field>}
        {is === 'series' && (meetings.length
          ? pick(t('rule.series.label'), <Select label={t('rule.series.label')} className="w-full" value={series} onChange={setSeries} options={meetings} />)
          : !q.loading && <p className="text-[13px] text-ink-2">{t('rule.series.none')}</p>)}
        {is === 'who' && pick(t('rule.who.label'), <Select label={t('rule.who.label')} className="w-full" value={who} onChange={setWho} options={(['alone', 'company', 'outside'] as const).map((value) => ({ value, label: t(`rule.is.${value}`) }))} />,
          who === 'alone' ? t('rule.alone') : !q.data ? undefined : t(!q.data.company.name ? 'rule.company.none' : q.data.company.address ? 'rule.company' : 'rule.company.address', { name: q.data.company.name ?? '' }))}
        {pick(t('rule.template'), <Select label={t('rule.template')} className="w-full" value={template} onChange={setTemplate} options={[{ value: '', label: t('enhance.auto.template') }, ...templates.filter((x) => x.enabled || x.id === rule?.templateId).map((x) => ({ value: x.id, label: x.name }))]} />)}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
