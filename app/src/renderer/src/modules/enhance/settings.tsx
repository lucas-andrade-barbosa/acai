import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Copy, Plus, RotateCcw, Star, Trash2 } from 'lucide-react'
import { LANGUAGES } from '@shared/languages'
import type { Template, TemplateStyle } from '@shared/types'
import { useT } from '../../core/i18n'
import { slots } from '../../core/registry'
import { useSetting } from '../../core/settings'
import { Boundary, Button, confirm, Dialog, Field, IconButton, Input, Row, Section, Select, Spinner, Switch, Textarea, toastError } from '../../ui'
import { languageLabel, styleText } from './control'
import { enhance, useTemplates } from './live'
import { RulesSettings } from './rules'

/** `copyOf` is the template a new one starts from and is put after */
type Draft = { id?: string; copyOf?: string; name: string; context: string; enabled: boolean; style: TemplateStyle; sections: { key: number; title: string; instructions: string }[] }
let nextKey = 1
/** stands for a choice that is left as usual; empty is a language of its own, the one of the meeting */
const AS_USUAL = 'usual'
const draftOf = (x?: Template): Draft => ({ ...(x ? { id: x.id } : {}), name: x?.name ?? '', context: x?.context ?? '', enabled: x?.enabled ?? true, style: x?.style ?? {}, sections: (x?.sections ?? [{ title: '', instructions: '' }]).map((s) => ({ ...s, key: nextKey++ })) })
/** the ones that came with the app can be put back; the person's own can be deleted */
const starter = (x: { id?: string }): boolean => !!x.id?.startsWith('acai-')

export function NotesSettings() {
  const { t, lang } = useT()
  const [auto, setAuto] = useSetting<boolean>('enhance.auto')
  const [title, setTitle] = useSetting<boolean>('enhance.title')
  const [language, setLanguage] = useSetting<string>('enhance.language')
  const [usual, setUsual] = useSetting<string>('enhance.template')
  const q = useTemplates()
  const [draft, setDraft] = useState<Draft | null>(null)
  const list = q.data ?? []
  // a template that changes places keeps the keyboard on the button that moved it. At the top that button does nothing but is not disabled: the keyboard would go to another one, and one more Enter would use it
  const box = useRef<HTMLDivElement>(null), moved = useRef<{ id: string; by: 'star' | 'up' } | null>(null)
  const [told, setTold] = useState('')
  const above = (x: Template): Template | undefined => { const before = list[list.indexOf(x) - 1]; return before?.favorite === x.favorite ? before : undefined }
  useEffect(() => {
    const m = moved.current
    moved.current = null
    if (!m) return
    if (document.activeElement === document.body) box.current?.querySelector<HTMLElement>(`[data-${m.by}="${m.id}"]`)?.focus()
    const x = q.data?.find((y) => y.id === m.id)
    if (x && m.by === 'up') setTold(t('template.moved', { name: x.name, n: q.data!.indexOf(x) + 1, of: q.data!.length }))
  }, [q.data, t])
  const star = (x: Template) => { moved.current = { id: x.id, by: 'star' }; enhance.saveTemplate({ ...x, favorite: !x.favorite }).catch(toastError) }
  const up = (x: Template) => {
    const before = above(x)
    if (!before) return
    moved.current = { id: x.id, by: 'up' }
    enhance.placeTemplate({ id: x.id, beside: before.id, where: 'before' }).catch(toastError)
  }
  const copy = (x: Template) => { const { id: copyOf, ...rest } = draftOf(x); setDraft({ ...rest, copyOf: copyOf!, enabled: true, name: t('template.copy.name', { name: x.name.slice(0, 70) }) }) }
  return (
    <div ref={box}>
      <Section title={t('enhance.settings.when')}>
        <Row label={t('enhance.set.auto')} hint={t('enhance.set.auto.hint')}><Switch label={t('enhance.set.auto')} checked={auto} onChange={setAuto} /></Row>
        <Row label={t('enhance.set.title')}><Switch label={t('enhance.set.title')} checked={title} onChange={setTitle} /></Row>
        <Row label={t('enhance.set.language')} hint={t('enhance.set.language.hint')}><Select label={t('enhance.set.language')} value={language} onChange={setLanguage} options={[{ value: '', label: t('enhance.language.meeting') }, ...LANGUAGES.map((c) => ({ value: c as string, label: languageLabel(c, lang) }))]} /></Row>
        <Row label={t('enhance.set.template')}><Select label={t('enhance.set.template')} value={list.some((x) => x.id === usual) ? usual : ''} onChange={setUsual} options={[{ value: '', label: t('enhance.auto.template') }, ...list.filter((x) => x.enabled || x.id === usual).map((x) => ({ value: x.id, label: x.name }))]} /></Row>
      </Section>
      {!q.loading && <RulesSettings templates={list} />}
      <Section title={t('template.title')} description={t('template.body')}>
        {q.loading ? <div className="p-4"><Spinner /></div> : list.map((x) => (
          <Row key={x.id} label={x.name} hint={[t('template.count', { n: x.sections.length }), x.builtin ? '' : t('template.mine'), styleText(t, x.style, lang)].filter(Boolean).join(' · ')}>
            <IconButton icon={ArrowUp} data-up={x.id} label={t('template.move', { name: x.name })} aria-disabled={!above(x)} className="aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-ink-2" onClick={() => up(x)} />
            <IconButton icon={Copy} label={t('template.copy', { name: x.name })} onClick={() => copy(x)} />
            <IconButton icon={Star} data-star={x.id} active={x.favorite} className={x.favorite ? '[&_svg]:fill-current [&_svg]:text-accent' : undefined} label={t('template.favorite', { name: x.name })} onClick={() => star(x)} />
            {slots('templateRow').map((s) => <Boundary key={s.id}><s.component item={x} /></Boundary>)}
            <Button size="sm" aria-label={`${t('common.edit')}: ${x.name}`} onClick={() => setDraft(draftOf(x))}>{t('common.edit')}</Button>
            <Switch label={t('template.shown', { name: x.name })} checked={x.enabled} onChange={(enabled) => { enhance.saveTemplate({ ...x, enabled }).catch(toastError) }} />
          </Row>
        ))}
        <div className="p-3"><Button size="sm" icon={Plus} onClick={() => setDraft(draftOf())}>{t('template.new')}</Button></div>
        <p role="status" className="sr-only">{told}</p>
      </Section>
      {slots('templatesBelow').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}
      {draft && <Editor draft={draft} onChange={setDraft} edited={!list.find((x) => x.id === draft.id)?.builtin} onClose={() => setDraft(null)} />}
    </div>
  )
}

function Editor({ draft: d, onChange, onClose, edited }: { draft: Draft; onChange: (d: Draft) => void; onClose: () => void; edited: boolean }) {
  const { t, lang } = useT()
  const sections = d.sections
  const choose = (label: string, key: keyof TemplateStyle, options: { value: string; label: string }[]) => (
    <div className="space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{label}</span>
      <Select label={label} className="w-full" value={d.style[key] ?? AS_USUAL} onChange={(v) => onChange({ ...d, style: { ...d.style, [key]: v === AS_USUAL ? undefined : v } })} options={options} /></div>)
  const set = (i: number, patch: Partial<Draft['sections'][number]>) => onChange({ ...d, sections: sections.map((s, k) => (k === i ? { ...s, ...patch } : s)) })
  const save = async () => {
    try {
      const saved = await enhance.saveTemplate({ ...(d.id ? { id: d.id } : {}), name: d.name, context: d.context, enabled: d.enabled, style: d.style, sections: sections.filter((s) => s.title.trim()).map(({ title, instructions }) => ({ title, instructions })) })
      onClose()
      // with the original gone meanwhile, the copy is saved all the same and stays at the end
      if (d.copyOf) await enhance.placeTemplate({ id: saved.id, beside: d.copyOf, where: 'after' }).catch((e: unknown) => { if ((e as { code?: string }).code !== 'template_not_found') throw e })
    } catch (e) { toastError(e) }
  }
  const remove = async () => {
    const how = starter(d) ? 'reset' : 'delete'
    if (!await confirm({ title: t(`template.${how}.ask`, { name: d.name }), body: t(`template.${how}.body`), confirm: t(how === 'reset' ? 'template.reset' : 'common.delete'), danger: true })) return
    try { await enhance.deleteTemplate({ id: d.id! }); onClose() } catch (e) { toastError(e) }
  }
  return (
    <Dialog open width={600} onClose={onClose} title={t(d.id ? 'template.edit' : 'template.new')} footer={<>
      {d.id && edited && <Button variant="danger" className="mr-auto" icon={starter(d) ? RotateCcw : Trash2} onClick={() => void remove()}>{t(starter(d) ? 'template.reset' : 'common.delete')}</Button>}
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!d.name.trim()} onClick={() => void save()}>{t('common.save')}</Button></>}>
      <div className="space-y-4">
        <Field label={t('template.name')}><Input autoFocus maxLength={80} value={d.name} onChange={(e) => onChange({ ...d, name: e.target.value })} /></Field>
        <Field label={t('template.context')} hint={t('template.context.hint')}><Textarea maxLength={4000} value={d.context} onChange={(e) => onChange({ ...d, context: e.target.value })} /></Field>
        <fieldset><legend className="mb-1.5 text-[13px] font-medium">{t('style.title')}</legend>
          <div className="grid grid-cols-2 gap-3 max-[520px]:grid-cols-1">
            {choose(t('style.length'), 'length', [{ value: AS_USUAL, label: t('style.normal') }, { value: 'short', label: t('style.pick.short') }, { value: 'full', label: t('style.pick.full') }])}
            {choose(t('style.shape'), 'shape', [{ value: AS_USUAL, label: t('style.pick.topics') }, { value: 'text', label: t('style.pick.text') }])}
            {choose(t('style.tone'), 'tone', [{ value: AS_USUAL, label: t('style.normal') }, { value: 'formal', label: t('style.pick.formal') }, { value: 'plain', label: t('style.pick.plain') }])}
            {choose(t('enhance.set.language'), 'language', [{ value: AS_USUAL, label: t('style.language.usual') }, { value: '', label: t('enhance.language.meeting') }, ...LANGUAGES.map((c) => ({ value: c as string, label: languageLabel(c, lang) }))])}
          </div>
        </fieldset>
        <fieldset><legend className="mb-1.5 text-[12px] font-medium text-ink-2">{t('template.sections')}</legend>
          <ol className="space-y-2">{sections.map((s, i) => (
            <li key={s.key} className="flex items-start gap-1 rounded-xl border border-line p-2">
              <div className="flex-1 space-y-1.5"><Input aria-label={t('template.section', { n: i + 1 })} maxLength={120} value={s.title} onChange={(e) => set(i, { title: e.target.value })} />
                <Input aria-label={t('template.section.hint', { n: i + 1 })} placeholder={t('template.section.placeholder')} maxLength={2000} value={s.instructions} onChange={(e) => set(i, { instructions: e.target.value })} /></div>
              <div className="flex flex-col gap-1"><IconButton icon={ArrowUp} label={t('template.up', { n: i + 1 })} disabled={i === 0} onClick={() => { const next = [...sections]; [next[i - 1], next[i]] = [next[i]!, next[i - 1]!]; onChange({ ...d, sections: next }) }} />
                <IconButton icon={Trash2} label={t('template.remove', { n: i + 1 })} onClick={() => onChange({ ...d, sections: sections.filter((_, k) => k !== i) })} /></div>
            </li>))}</ol>
          <Button size="sm" className="mt-2" icon={Plus} disabled={sections.length >= 20} onClick={() => onChange({ ...d, sections: [...sections, { key: nextKey++, title: '', instructions: '' }] })}>{t('template.add')}</Button>
        </fieldset>
      </div>
    </Dialog>
  )
}
