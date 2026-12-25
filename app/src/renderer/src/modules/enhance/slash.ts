import { LayoutTemplate, Sparkles, Star } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { useT } from '../../core/i18n'
import type { SlashEntry } from '../../core/module'
import { toast, toastError } from '../../ui'
import { flushAll } from '../notes/autosave'
import { enhance, useTemplates, write } from './live'

/** words a person may type after "/" to find a template, besides its name */
const WORDS = 'modelo modelos template templates nota notas ia ai'

/** Chooses the template of a note's next AI notes, says so and offers to write them. Writes nothing by itself. */
export function pickTemplate(t: (key: string, vars?: Record<string, string>) => string, note: NoteDetail, templateId: string | null, name: string): void {
  const id = note.id
  void (async () => {
    await enhance.choose({ noteId: id, templateId })
    // what was typed right before is part of what there is to write from
    await flushAll()
    const { material, phase } = await enhance.state({ noteId: id })
    const canWrite = material && phase === 'idle' && note.status !== 'recording' && note.status !== 'paused'
    toast(templateId ? t('enhance.chosen', { name }) : t('enhance.chosen.auto'), canWrite ? { action: { label: t('enhance.chosen.write'), run: () => write(id, { templateId }) }, ms: 8000 } : {})
  })().catch(toastError)
}

/** The templates in the editor's "/" menu. Picking one only chooses it: the person may still be typing, so writing is offered, never started. */
export function useSlashTemplates(note: NoteDetail): SlashEntry[] {
  const { t } = useT()
  const templates = useTemplates().data ?? []
  const pick = (templateId: string | null, name: string) => pickTemplate(t, note, templateId, name)
  const entry = (templateId: string | null, name: string, icon: SlashEntry['icon']): SlashEntry => ({ id: `template:${templateId ?? 'auto'}`, label: t('enhance.slash', { name }), icon, words: WORDS, run: () => pick(templateId, name) })
  return [
    ...templates.filter((x) => x.enabled).map((x) => entry(x.id, x.name, x.favorite ? Star : LayoutTemplate)),
    entry(null, t('enhance.auto.template'), Sparkles),
  ]
}
