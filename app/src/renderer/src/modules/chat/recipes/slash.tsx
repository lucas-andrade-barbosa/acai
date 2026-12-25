import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { called, completed, fieldsOf, fits, matching, runOf, slashOf, type Run } from '@shared/recipes'
import type { ChatScope, Recipe } from '@shared/types'
import { useT } from '../../../core/i18n'
import { go } from '../../../core/router'
import { Button, cx, Dialog, Field, Input } from '../../../ui'
import { serviceAndModel, useAiStatus } from '../../../ui/ModelPicker'
import { recipes, useRecipes } from './live'

/** Recipes in the question box: `/` lists them, a name runs one, and what follows the name goes along. `usual` is the service that answers when a recipe names none. */
export function useSlash({ text, setText, scope, usual, onRun }: { text: string; setText: (t: string) => void; scope: ChatScope; usual: string; onRun: (r: Run) => Promise<boolean> }) {
  const { t } = useT()
  const { list, reload } = useRecipes()
  const { status } = useAiStatus()
  const id = useId()
  const [at, setAt] = useState(0)
  const [closed, setClosed] = useState(false)
  // whatever changes the text, the list starts over at the top
  const [seen, setSeen] = useState(text)
  if (seen !== text) { setSeen(text); setAt(0); setClosed(false) }
  const [filling, setFilling] = useState<{ recipe: Recipe; extra: string } | null>(null)
  const now = useRef(text)
  useEffect(() => { now.current = text })
  const after = closed ? undefined : /^\/([^\n]*)$/.exec(text)?.[1]
  const all = after === undefined ? [] : matching(list, after, scope)
  // past a space it is either the rest of a name or what goes along with the recipe
  const naming = after === undefined || !/\s/.test(after) || all.some((r) => fits(r, scope) && slashOf(r.name).startsWith(slashOf(after)))
  const typed = naming ? after : undefined
  const found = naming ? all : []
  const active = found[Math.min(at, found.length - 1)]

  const leaves = (r: Recipe) => r.scope === 'folder' && !(scope.kind === 'folder' && scope.folderId === r.folderId)
  const goesTo = (r: Recipe) => t('recipe.goesTo', { name: r.model ? serviceAndModel(r.model, status, t) : usual })

  const start = (recipe: Recipe, extra = '') => {
    if (!fits(recipe, scope)) return
    if (fieldsOf(recipe.prompt).length) { setText(''); setFilling({ recipe, extra }); return }
    setText('')
    void onRun(runOf(recipe, {}, extra)).then((ok) => { if (!ok) setText(`/${slashOf(recipe.name)} ${extra}`) })
  }
  /** The recipes are being asked for because of an Enter: another one, or the send button, waits for what the first does. */
  const asking = useRef(false)
  /** The recipes as they are kept now: one saved a moment ago may not be in the list on screen yet. Null when the person went on writing meanwhile. */
  const fresh = async (): Promise<Recipe[] | null> => {
    const before = text
    asking.current = true
    const found = await recipes.list().then((r) => r.recipes, () => list).finally(() => { asking.current = false })
    return now.current === before ? found : null
  }
  /** `/name and more` runs the recipe; false when the text is an ordinary question */
  const sent = async (value: string): Promise<boolean> => {
    let run = called(list, value, scope)
    if (!run && /^\/\S/.test(value)) {
      const kept = await fresh()
      if (!kept) return true
      run = called(kept, value, scope)
    }
    if (run) start(run.recipe, run.extra)
    return !!run
  }
  /** Enter with nothing in the list: only the whole name runs a recipe the person does not see; any other is shown for them to choose */
  const lookAgain = async () => {
    const kept = await fresh()
    if (!kept) return
    const run = called(kept, text.trim(), scope)
    if (run) start(run.recipe, run.extra)
    else if (matching(kept, after ?? '', scope).length) reload()
    else setClosed(true)
  }
  const onKey = (e: KeyboardEvent): boolean => {
    if (typed === undefined || e.nativeEvent.isComposing) return false
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step && found.length) setAt((Math.min(at, found.length - 1) + step + found.length) % found.length)
    else if (e.key === 'Escape') setClosed(true)
    else if (e.key === 'Enter' && !e.shiftKey && (asking.current || !active)) { if (!asking.current) void lookAgain() }
    else if (e.key === 'Enter' && !e.shiftKey && active) start(active)
    else if (e.key === 'Tab' && !e.shiftKey) {
      // it only writes the name; with nothing left to write it goes on to the next button, as always
      const whole = completed(text, active, scope)
      if (whole === null) return false
      setText(whole)
    } else return false
    e.preventDefault(); e.stopPropagation()
    return true
  }
  const menu = typed !== undefined && (
    <div className="mb-1.5 border-b border-line pb-1.5">
      <ul id={id} role="listbox" data-menu aria-label={t('recipe.title')} className="max-h-60 overflow-y-auto">
        {found.map((r) => {
          const ok = fits(r, scope), away = ok && leaves(r)
          return <li key={r.id} id={`${id}-${r.id}`} role="option" aria-selected={r === active} aria-disabled={!ok} ref={(el) => { if (r === active) el?.scrollIntoView({ block: 'nearest' }) }} onMouseDown={(e) => { e.preventDefault(); start(r) }}
            className={cx('rounded-lg px-2 py-1.5 text-[13px]/5', ok ? 'cursor-pointer hover:bg-fill' : 'opacity-60', r === active && 'bg-fill')}>
            <span className="flex items-baseline gap-2"><span className="max-w-full shrink-0 truncate font-medium">{r.name}</span><span className="min-w-0 truncate text-[11px] text-ink-3">/{slashOf(r.name)}</span></span>
            <span className={cx('block text-[12px] text-ink-2', !away && 'truncate')}>{[ok ? r.description : t(r.scope === 'folder' && !r.folderId ? 'recipe.folder.gone' : r.scope === 'note' ? 'recipe.only.note' : 'recipe.only.many'), away && t('recipe.leaves'), r.model && goesTo(r)].filter(Boolean).join(' · ')}</span>
          </li>
        })}
      </ul>
      {!found.length && <p className="px-2 py-1.5 text-[12px] text-ink-2">{t('recipe.none')}</p>}
      <button type="button" onClick={() => go('/settings/recipes')} className="mt-1 rounded-lg px-2 py-1 text-[12px] text-ink-2 hover:bg-fill hover:text-ink">{t('recipe.manage')}</button>
    </div>
  )
  // with the list gone, what Enter would run and where that goes is still said
  const going = menu ? null : called(list, text.trim(), scope)?.recipe
  const note = going && <p role="status" className="mb-1.5 border-b border-line px-2 pb-1.5 text-[12px] break-words text-ink-2">{[going.name, leaves(going) && t('recipe.leaves'), goesTo(going)].filter(Boolean).join(' · ')}</p>
  const form = filling && <Fill {...filling} goesTo={goesTo(filling.recipe)} onClose={() => { if (filling.extra) setText(`/${slashOf(filling.recipe.name)} ${filling.extra}`); setFilling(null) }} onRun={async (values) => { if (await onRun(runOf(filling.recipe, values, filling.extra))) setFilling(null) }} />
  return { menu, note, form, onKey, sent, asking, aria: menu ? { 'aria-autocomplete': 'list' as const, 'aria-controls': id, ...(active ? { 'aria-activedescendant': `${id}-${active.id}` } : {}) } : {} }
}

/** Asks for the values a recipe needs before it runs. */
function Fill({ recipe, goesTo, onRun, onClose }: { recipe: Recipe; goesTo: string; onRun: (values: Record<string, string>) => Promise<void>; onClose: () => void }) {
  const { t } = useT()
  const fields = fieldsOf(recipe.prompt)
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, f.usual])))
  const ready = fields.every((f) => values[f.name]?.trim() || f.usual)
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) void onRun(values) }
  return (
    <Dialog open onClose={onClose} title={recipe.name} {...(recipe.description ? { description: recipe.description } : {})}>
      <form onSubmit={submit} className="space-y-4">
        {fields.map((f, i) => <Field key={f.name} label={f.name}><Input autoFocus={i === 0} maxLength={500} placeholder={f.usual} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} /></Field>)}
        <p className="text-[12px] text-ink-2">{goesTo}</p>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={!ready}>{t('chat.send')}</Button></div>
      </form>
    </Dialog>
  )
}
