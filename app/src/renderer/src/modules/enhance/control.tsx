import { useState } from 'react'
import { ChevronDown, History, Languages, LayoutTemplate, Lightbulb, MessageSquarePlus, RefreshCw, Settings2, Sparkles, Square, Star, TriangleAlert, Undo2, X } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { LANGUAGES } from '@shared/languages'
import type { TemplateStyle } from '@shared/types'
import { useT } from '../../core/i18n'
import { mainKey } from '../../core/platform'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, Chip, Dialog, Field, IconButton, Menu, Spinner, Textarea, toast, toastError, type MenuEntry } from '../../ui'
import { VersionsDialog } from '../../ui/versions'
import { enhance, useAiReady, useEnhance, useTemplates, write } from './live'
import { ruleName } from './rules'
import { pickTemplate } from './slash'

/** `pt-BR` -> `português (Brasil)` */
export const languageLabel = (code: string, lang: string): string => { const n = new Intl.DisplayNames(lang, { type: 'language' }).of(code) ?? code; return n.charAt(0).toUpperCase() + n.slice(1) }

/** How a template writes, in a few words: "curtas, texto corrido, em inglês". Nothing for one that writes as usual. */
export function styleText(t: (key: string, vars?: Record<string, string>) => string, { length, shape, tone, language }: TemplateStyle, lang: string): string {
  return [
    length && t(`style.length.${length}`), shape && t(`style.shape.${shape}`), tone && t(`style.tone.${tone}`),
    language === undefined ? '' : language ? t('style.in', { name: new Intl.DisplayNames(lang, { type: 'language' }).of(language) ?? language }) : t('style.meeting'),
  ].filter(Boolean).join(', ')
}

/** The style as a note gets it: what the note says itself about the language comes before the template. */
export const styleOn = (note: Pick<NoteDetail, 'summaryLanguage'>, style: TemplateStyle): TemplateStyle => (note.summaryLanguage === null ? style : { ...style, language: undefined })

/** Under a note's title: writes the AI notes, shows progress and holds everything one can do with them. */
export function NotesControl({ note }: { note: NoteDetail }) {
  const { t, lang } = useT()
  const id = note.id
  const s = useEnhance(id)
  const templates = useTemplates().data ?? []
  const ready = useAiReady()
  const [usual] = useSetting<string>('enhance.language')
  const [asking, setAsking] = useState(false)
  const [browsing, setBrowsing] = useState(false)
  if (!s || note.trashedAt) return null
  // offered before and during the meeting too, when there is nothing to write from yet
  const offered = ready && s.suggestion && templates.find((x) => x.id === s.suggestion!.templateId)
  const suggestion = offered ? (
    <div role="group" aria-label={t('enhance.suggest', { name: offered.name })} className="order-last flex basis-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-accent-soft py-1.5 pr-1.5 pl-3 text-[12px]">
      <Lightbulb size={13} className="shrink-0 text-accent" aria-hidden />
      <p className="min-w-0 flex-1 basis-60"><span className="font-medium">{t('enhance.suggest', { name: offered.name })}</span> <span className="text-ink-2">({t(`enhance.suggest.why.${s.suggestion!.why}`)})</span></p>
      <Button size="sm" variant="primary" onClick={() => pickTemplate(t, note, offered.id, offered.name)}>{t('enhance.suggest.use')}</Button>
      <IconButton icon={X} label={t('enhance.suggest.no')} onClick={() => { enhance.dismissSuggestion({ noteId: id }).catch(toastError) }} />
    </div>
  ) : null
  if (note.status === 'recording' || note.status === 'paused') return suggestion

  if (s.phase !== 'idle') return (
    <span className="inline-flex h-7 items-center gap-2 rounded-full bg-accent-soft pr-1 pl-2.5 text-[12px]">
      <Spinner size={12} /><span role="status">{s.part ? t('enhance.part', s.part) : t(`enhance.${s.phase}`)}</span>
      <button type="button" onClick={() => { enhance.stop({ noteId: id }).catch(toastError) }} className="inline-flex h-5 items-center gap-1 rounded-full px-2 text-ink-2 hover:bg-fill hover:text-ink"><Square size={10} aria-hidden />{t('enhance.stop')}</button>
    </span>
  )
  if (!s.material && !note.aiDoc) return suggestion
  if (!ready) return <Chip icon={Sparkles} onClick={() => go('/settings/ai')}>{t('enhance.connect')}</Chip>

  const has = !!note.aiDoc
  // after a failure this is another try at what was asked for then
  const plain = () => write(id, s.error ? { again: true } : {})
  const { templateId, from, next } = s.template
  const chosen = templates.find((x) => x.id === templateId), style = chosen?.style ?? {}
  const template = chosen?.name ?? t('enhance.auto.template')
  // notes already there may have been written another way: about them it is only said how an update would be
  const how = styleText(t, styleOn(note, style), lang)
  const given = style.language ?? usual
  const reason = from.by === 'rule' ? ruleName(t, from.rule.when) : t(`enhance.why.${from.by}`, from.by === 'folder' ? { name: from.folder } : {})
  const why = next ? t('enhance.why.next', { why: reason }) : reason
  const undo = () => { enhance.restore({ noteId: id }).then(() => toast(t('enhance.restored'), { action: { label: t('common.undo'), run: () => { enhance.restore({ noteId: id }).catch(toastError) } } }), toastError) }
  const items: (MenuEntry | '-')[] = [
    { label: t('enhance.auto.template'), icon: Sparkles, checked: !templateId, run: () => write(id, { templateId: null }) },
    ...templates.filter((x) => x.enabled || x.id === templateId)
      .map((x) => ({ label: x.name, hint: styleText(t, styleOn(note, x.style), lang), icon: x.favorite ? Star : LayoutTemplate, checked: x.id === templateId, run: () => write(id, { templateId: x.id }) })),
    '-',
    { label: t('enhance.instruct'), icon: MessageSquarePlus, run: () => setAsking(true) },
    { label: t('enhance.language'), icon: Languages, children: [
      ...(given || style.language !== undefined ? [{ label: `${t(style.language === undefined ? 'enhance.language.default' : 'enhance.language.template')} (${given ? languageLabel(given, lang) : t('enhance.language.meeting')})`, checked: note.summaryLanguage === null, run: () => write(id, { language: null }) }] : []),
      // an empty language on a note means "as spoken", whatever the usual one is
      { label: t('enhance.language.meeting'), checked: given || style.language !== undefined ? note.summaryLanguage === '' : !note.summaryLanguage, run: () => write(id, { language: given || style.language !== undefined ? '' : null }) },
      ...LANGUAGES.map((code) => ({ label: languageLabel(code, lang), checked: note.summaryLanguage === code, run: () => write(id, { language: code }) })),
    ] },
    ...(s.versions ? ['-' as const, { label: t('enhance.undo'), icon: Undo2, run: undo }, { label: t('enhance.versions'), icon: History, run: () => setBrowsing(true) }] : []),
    '-',
    { label: t('enhance.manage'), icon: Settings2, run: () => go('/settings/ai-notes') },
  ]
  const menu = <Menu align="start" items={items} trigger={<button type="button" aria-label={`${t('enhance.options')}: ${template}, ${why}`} title={`${template}, ${why}`} className="inline-flex h-7 max-w-96 items-center gap-1.5 rounded-full border border-line px-2.5 text-[12px] text-ink-2 hover:bg-fill hover:text-ink">
    <Sparkles size={13} className="shrink-0" aria-hidden /><span className="max-w-[60%] shrink-0 truncate">{template}</span><span className="min-w-0 truncate text-ink-3">{why}</span><ChevronDown size={13} className="shrink-0" aria-hidden /></button>} />

  return (
    <>
      {!has && <Button size="sm" variant="primary" icon={Sparkles} onClick={plain}>{t('enhance.write')}</Button>}
      {menu}
      {how && (!has || next) && <span className="text-[12px] text-ink-2"><span className="sr-only">{t('style.title')}: </span>{how}</span>}
      {has && s.outdated && <Chip icon={RefreshCw} title={t('enhance.outdated')} onClick={plain}>{t('enhance.update')}</Chip>}
      {has && !next && s.outdated && how && <span className="text-[12px] text-ink-2">{t('enhance.update.style', { how })}</span>}
      {(s.error || s.cut) && (
        <p role="alert" className="flex basis-full items-center gap-2 text-[12px] text-ink-2"><TriangleAlert size={13} className="shrink-0 text-warning" aria-hidden /><span>{s.error ? t(`error.${s.error}`) : t(`enhance.cut.${s.cut!}`)}</span>
          {s.error && <button type="button" className="font-medium text-accent hover:underline" onClick={plain}>{t('common.retry')}</button>}</p>
      )}
      <Instruct open={asking} onClose={() => setAsking(false)} onGo={(instructions) => { setAsking(false); write(id, { instructions }) }} />
      {browsing && <Versions noteId={id} onClose={() => setBrowsing(false)} />}
      {suggestion}
    </>
  )
}

function Instruct({ open, onClose, onGo }: { open: boolean; onClose: () => void; onGo: (text: string) => void }) {
  const { t } = useT()
  const [text, setText] = useState('')
  const submit = () => { if (text.trim()) { onGo(text.trim()); setText('') } }
  return (
    <Dialog open={open} onClose={onClose} title={t('enhance.instruct.title')} description={t('enhance.instruct.body')} footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!text.trim()} onClick={submit}>{t('enhance.instruct.go')}</Button></>}>
      <Field label={t('enhance.instruct.label')}><Textarea autoFocus maxLength={4000} value={text} placeholder={t('enhance.instruct.example')} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && mainKey(e)) submit() }} /></Field>
    </Dialog>
  )
}

function Versions({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  const { t } = useT()
  const { data } = useQuery(`versions:${noteId}`, () => enhance.versions({ noteId }))
  const use = async (versionId: string) => { await enhance.restore({ noteId, versionId }); toast(t('enhance.restored')) }
  return <VersionsDialog list={data?.map((v) => ({ ...v, detail: v.templateName ?? t('enhance.auto.template') }))} words={{ title: t('enhance.versions.title'), body: t('enhance.versions.body'), use: t('enhance.versions.use'), none: t('enhance.versions.none') }} onUse={use} onClose={onClose} />
}
