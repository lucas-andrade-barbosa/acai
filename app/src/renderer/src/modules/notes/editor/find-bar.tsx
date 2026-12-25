import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { useEditorState } from '@tiptap/react'
import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, X } from 'lucide-react'
import { useT } from '../../../core/i18n'
import { keyLabel, mainKey, replaceKeys } from '../../../core/platform'
import { Button, IconButton, Input } from '../../../ui'
import { END, findState } from './find'

export interface FindAsk { /** changes each time the bar is asked for */ n: number; replace: boolean }

/** Find in note, and replace. Enter goes to the next match, Shift+Enter to the previous one; in the second field Enter replaces. Escape closes. */
export function FindBar({ editor, asked, onClose }: { editor: Editor; asked: FindAsk; onClose: () => void }) {
  const { t } = useT()
  const input = useRef<HTMLInputElement>(null), other = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(() => { const { from, to, empty } = editor.state.selection; return empty ? '' : editor.state.doc.textBetween(from, to, ' ').slice(0, 100) })
  const [exact, setExact] = useState(false)
  const [open, setOpen] = useState(asked.replace)
  const [text, setText] = useState('')
  const [done, setDone] = useState<number | null>(null)
  /** replacements made since anything was typed: these are what Ctrl+Z in the bar takes back, and then what Ctrl+Y does again */
  const steps = useRef({ back: 0, again: 0 })
  const { count, current, editable } = useEditorState({ editor, selector: ({ editor: e }) => { const s = findState(e.state); return { count: s.matches.length, current: s.current, editable: e.isEditable } } })
  const replacing = open && editable
  const reveal = () => requestAnimationFrame(() => { if (!editor.isDestroyed) editor.view.dom.querySelector('.find-hit-current')?.scrollIntoView({ block: 'center' }) })
  useEffect(() => {
    if (asked.replace) setOpen(true)
    // with something to look for already there, the person goes on to what takes its place
    const to = asked.replace && input.current?.value.trim() ? other.current ?? input.current : input.current
    to?.focus(); to?.select()
  }, [asked])
  useEffect(() => { editor.commands.find(query, exact); setDone(null); reveal() }, [editor, query, exact]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (!editor.isDestroyed) editor.commands.find('') }, [editor])
  useEffect(() => { const forget = () => { steps.current = { back: 0, again: 0 } }; editor.on('focus', forget); return () => { editor.off('focus', forget) } }, [editor])
  const step = (by: 1 | -1) => { setDone(null); editor.commands.findStep(by); reveal() }
  // with nothing left the buttons are off, and a button that is off lets go of the keyboard
  const stay = () => { if (!findState(editor.state).matches[findState(editor.state).current] && document.activeElement !== other.current) input.current?.focus() }
  const replaced = () => { steps.current = { back: steps.current.back + 1, again: 0 }; stay() }
  const replace = () => { setDone(null); if (editor.commands.replaceMatch(text)) { reveal(); replaced() } }
  const replaceAll = () => { const n = count; if (editor.commands.replaceMatches(text)) { setDone(n); replaced() } }
  /** True when the key took back a replacement, or did it again. Otherwise it belongs to the field. */
  const undo = (again: boolean): boolean => {
    const s = steps.current
    if (!(again ? s.again : s.back)) return false
    if (again) { s.again--; s.back++; editor.commands.redo() } else {
      s.back--; s.again++
      let at = 0
      const where = ({ transaction: tr }: { transaction: Transaction }) => { if (tr.mapping.maps.length === 1) tr.mapping.maps[0]!.forEach((_a, _b, from) => { at = from }) }
      editor.on('transaction', where)
      editor.commands.undo()
      editor.off('transaction', where)
      // the words that are back are the current ones again
      editor.commands.findFrom(at)
    }
    setDone(null); reveal()
    return true
  }
  const typed = () => { steps.current = { back: 0, again: 0 } }
  return (
    <div role="search" className="absolute top-1 right-4 z-30 flex max-w-[calc(100%-2rem)] items-start gap-1 rounded-xl border border-line bg-elevated p-1.5 shadow-pop"
      onKeyDown={(e) => {
        const letter = mainKey(e) && !e.altKey ? e.key.toLowerCase() : ''
        if ((letter === 'z' || letter === 'y') && undo(letter === 'y' || e.shiftKey)) e.preventDefault()
        else if (e.key === 'Escape') { e.preventDefault(); onClose() }
        else if (e.key === 'Enter' && e.target === input.current) { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
        else if (e.key === 'Enter' && e.target === other.current) { e.preventDefault(); replace() }
      }}>
      {editable && <IconButton icon={open ? ChevronDown : ChevronRight} label={`${t('editor.replace')} (${keyLabel(replaceKeys())})`} aria-expanded={open} onClick={() => setOpen(!open)} />}
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-1">
          <Input ref={input} aria-label={t('editor.find')} placeholder={t('editor.find')} value={query} onChange={(e) => { typed(); setQuery(e.target.value) }} className="!h-7 !w-48 min-w-0" />
          <span role="status" className="min-w-12 text-center text-[12px] text-ink-2 tabular-nums">{done !== null ? t('editor.replaced', { n: done }) : current === END ? t('editor.findEnd') : query.trim() ? `${count ? current + 1 : 0}/${count}` : ''}</span>
          <IconButton icon={CaseSensitive} label={t('editor.findExact')} aria-pressed={exact} active={exact} onClick={() => setExact(!exact)} />
          <IconButton icon={ChevronUp} label={t('editor.findPrevious')} disabled={!count} onClick={() => step(-1)} />
          <IconButton icon={ChevronDown} label={t('editor.findNext')} disabled={!count} onClick={() => step(1)} />
          <IconButton icon={X} label={t('common.close')} onClick={onClose} />
        </div>
        {replacing && (
          <div className="flex flex-wrap items-center gap-1">
            <Input ref={other} aria-label={t('editor.replaceWith')} placeholder={t('editor.replaceWith')} value={text} onChange={(e) => { typed(); setText(e.target.value) }} className="!h-7 !w-48 min-w-0" />
            <Button size="sm" disabled={!count || current === END} onClick={replace}>{t('editor.replaceOne')}</Button>
            <Button size="sm" disabled={!count} onClick={replaceAll}>{t('editor.replaceAll')}</Button>
          </div>
        )}
      </div>
    </div>
  )
}
